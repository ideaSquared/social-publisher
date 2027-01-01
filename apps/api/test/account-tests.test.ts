import { env } from 'cloudflare:workers';
import { runDurableObjectAlarm } from 'cloudflare:test';
import { eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  ACCOUNT_TEST_HOURLY_LIMIT,
  DEFAULT_TEST_CAPTION,
  INSTAGRAM_DELETE_PERMISSION_MESSAGE,
} from '@sp/contracts';
import type { AccountTestDto, Platform, StartAccountTestsResponse } from '@sp/contracts';
import { advanceAccountTests, startAccountTests } from '../src/account-tests/service.js';
import type { AccountTestDeps } from '../src/account-tests/service.js';
import { schema } from '../src/db/index.js';
import { brandsOf, resolveBrand } from '../src/import/matching.js';
import { runTick } from '../src/publishing/engine.js';
import { silentLogger } from '../src/logger.js';
import { createR2Storage } from '../src/media/storage.js';
import {
  Client,
  addWorkspaceMember,
  appStub,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  inApp,
  turnOffRealAlarm,
  withDb,
} from './helpers.js';

turnOffRealAlarm();

/**
 * "Test this account" end to end: the real scheduler, engine, database and R2, with the mock
 * platform. Captions steer the mock (see publishing/mock-provider.ts).
 *
 *   Org: alice (owner), wendy (admin of the workspace only), eddie (editor), olga (other org owner)
 */
const { accountTests, mediaAssets, posts, publicationVariants, socialAccounts, workspaces } =
  schema;

let orgId = '';
let workspaceId = '';
let brandId = '';
let alice: Client;
let wendy: Client;
let eddie: Client;
let olga: Client;
let aliceId = '';
let counter = 0;

beforeAll(async () => {
  orgId = await createOrganisation('Tests Org');
  workspaceId = await createWorkspace(orgId, 'Tests Workspace');
  brandId = await createBrand(workspaceId, 'Tests Brand');
  const a = await createUser('alice-t', { organisationId: orgId, role: 'owner' });
  aliceId = a.id;
  const w = await createUser('wendy-t', { organisationId: orgId, role: 'member' });
  const e = await createUser('eddie-t', { organisationId: orgId, role: 'member' });
  const otherOrg = await createOrganisation('Other Tests Org');
  const o = await createUser('olga-t', { organisationId: otherOrg, role: 'owner' });
  await addWorkspaceMember(workspaceId, w.id, 'admin');
  await addWorkspaceMember(workspaceId, e.id, 'editor');
  alice = await new Client().signIn(a.email);
  wendy = await new Client().signIn(w.email);
  eddie = await new Client().signIn(e.email);
  olga = await new Client().signIn(o.email);
});

/** An account the app posts to: linked and connected. Each test gets its own. */
async function makeAccount(
  platform: Platform = 'instagram',
  options: { linked?: boolean; instagramState?: 'unknown' | 'works' | 'refused' } = {},
): Promise<string> {
  counter += 1;
  return withDb((db) => {
    const linked = options.linked ?? true;
    const connectionId =
      linked && platform !== 'discord'
        ? db
            .insert(schema.metaConnections)
            .values({
              organisationId: orgId,
              tokenCiphertext: 'not-used-by-the-mock',
              expiresAt: new Date(Date.now() + 86_400_000),
              instagramDeleteState: options.instagramState ?? 'unknown',
            })
            .returning({ id: schema.metaConnections.id })
            .get().id
        : null;
    return db
      .insert(socialAccounts)
      .values({
        workspaceId,
        brandId,
        platform,
        handle: `test_account_${counter}`,
        connectionStatus: 'connected',
        metaConnectionId: connectionId,
        discordWebhookCiphertext: linked && platform === 'discord' ? 'not-a-real-webhook' : null,
      })
      .returning({ id: socialAccounts.id })
      .get().id;
  });
}

const deps = (app: Parameters<Parameters<typeof inApp>[0]>[0]): AccountTestDeps => {
  const mock = app.mockProvider;
  if (mock === undefined) throw new Error('The tests need MOCK_PUBLISHING');
  return {
    db: app.db,
    storage: createR2Storage(env.MEDIA),
    providers: new Map([
      ['instagram', mock],
      ['facebook', mock],
      ['discord', mock],
    ]),
    logger: silentLogger,
  };
};

/** Queues tests without going through HTTP, so no alarm is set and nothing runs by itself. */
function queue(
  accountIds: string[],
  options: { caption?: string; confirm?: string[] } = {},
): Promise<StartAccountTestsResponse> {
  return inApp((app) =>
    startAccountTests(deps(app), aliceId, {
      accountIds,
      ...(options.caption === undefined ? {} : { caption: options.caption }),
      ...(options.confirm === undefined ? {} : { confirmManualDeletion: options.confirm }),
    }),
  );
}

const read = (testId: string) =>
  withDb((db) => {
    const row = db.select().from(accountTests).where(eq(accountTests.id, testId)).get();
    if (row === undefined) throw new Error('No such test');
    return row;
  });

/** Wakes the scheduler until no test is queued or running. */
async function settle(): Promise<void> {
  for (let round = 0; round < 25; round += 1) {
    await inApp((app) => app.scheduler.wake());
    const active = await withDb(
      (db) =>
        db
          .select({ id: accountTests.id })
          .from(accountTests)
          .where(inArray(accountTests.status, ['queued', 'running']))
          .all().length,
    );
    if (active === 0) return;
  }
  throw new Error('The tests did not finish');
}

async function runOne(
  platform: Platform = 'instagram',
  caption?: string,
): Promise<ReturnType<typeof read>> {
  const accountId = await makeAccount(platform);
  const started = await queue([accountId], caption === undefined ? {} : { caption });
  const test = started.tests[0];
  if (test === undefined) throw new Error(`Not started: ${JSON.stringify(started.refused)}`);
  await settle();
  return read(test.id);
}

const hiddenRows = () =>
  withDb((db) => ({
    posts: db.select().from(posts).where(eq(posts.title, 'Connection test')).all().length,
    variants: db
      .select({ id: publicationVariants.id })
      .from(publicationVariants)
      .innerJoin(workspaces, eq(workspaces.id, publicationVariants.workspaceId))
      .where(eq(workspaces.isInternal, true))
      .all().length,
    media: db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(eq(mediaAssets.filename, 'connection-test.jpg'))
      .all().length,
  }));

const mockPosts = (variantId: string | null) =>
  inApp(
    (app) =>
      app.mockProvider?.published.filter((post) => post.variantId === variantId).length ?? -1,
  );

async function r2Keys(): Promise<number> {
  const listed = await env.MEDIA.list({ prefix: '' });
  return listed.objects.length;
}

describe('the real alarm in these tests', () => {
  it('leaves a started test alone, so only the wake-ups written here move it on', async () => {
    const accountId = await makeAccount('instagram');
    const started = await alice.post('/api/v1/account-tests', { accountIds: [accountId] });
    const id = (started.body as StartAccountTestsResponse).tests[0]?.id ?? '';
    await runDurableObjectAlarm(appStub());
    expect((await read(id)).status).toBe('queued');
    await settle();
    expect((await read(id)).status).toBe('passed');
  });
});

describe('a test that works', () => {
  it('posts, checks, deletes and checks again, through the engine, and cleans up', async () => {
    const before = await r2Keys();
    const test = await runOne('instagram');
    expect(test.status).toBe('passed');
    expect(test.postState).toBe('deleted');
    expect(test.failure).toBeNull();
    for (const step of ['posting', 'on_platform', 'deleting', 'gone'] as const) {
      const stored = test.steps[step];
      expect(stored?.status).toBe('done');
      expect(stored?.startedAt).not.toBeNull();
      expect(stored?.finishedAt).not.toBeNull();
    }
    expect(test.externalPostId).toMatch(/^mock_/);
    expect(test.caption).toBe(DEFAULT_TEST_CAPTION);
    // It really went through the provider, once, and was really removed there.
    expect(await mockPosts(test.hiddenVariantId)).toBe(1);
    const gone = await inApp(
      (app) => app.mockProvider?.removeCalls(test.hiddenVariantId ?? '') ?? -1,
    );
    expect(gone).toBe(1);
    // The hidden post, its variant and the test image are gone, and so is the file in R2.
    expect(await hiddenRows()).toEqual({ posts: 0, variants: 0, media: 0 });
    expect(await r2Keys()).toBe(before);
    expect(test.hiddenPostId).toBeNull();
  });

  it('works on Facebook and Discord too', async () => {
    expect((await runOne('facebook')).status).toBe('passed');
    expect((await runOne('discord')).status).toBe('passed');
  });

  it('sends the test image and the caption the person chose', async () => {
    const accountId = await makeAccount('instagram');
    const started = await queue([accountId], { caption: 'Hello from the test' });
    const first = started.tests[0];
    expect(first?.caption).toBe('Hello from the test');
    await inApp((app) => advanceAccountTests(deps(app)));
    const sent = await withDb((db) => {
      const variant = db
        .select()
        .from(publicationVariants)
        .innerJoin(workspaces, eq(workspaces.id, publicationVariants.workspaceId))
        .where(eq(workspaces.isInternal, true))
        .get();
      return variant?.publication_variants;
    });
    expect(sent?.caption).toBe('Hello from the test');
    expect(sent?.status).toBe('scheduled');
    await settle();
    expect((await read(first?.id ?? '')).status).toBe('passed');
  });
});

describe('a test that fails', () => {
  it('stops at posting when the platform rejects it: nothing was posted', async () => {
    const test = await runOne('instagram', 'Connection test [reject]');
    expect(test.status).toBe('failed');
    expect(test.failure).toBe('not_posted');
    expect(test.postState).toBe('not_posted');
    expect(test.steps.posting?.status).toBe('failed');
    expect(test.steps.on_platform?.status).toBe('skipped');
    expect(test.message).toContain('nothing was posted to Instagram');
    expect(test.message).toContain('The mock platform rejected this post.');
    expect(await hiddenRows()).toEqual({ posts: 0, variants: 0, media: 0 });
  });

  it('does not wait for the engine to retry a temporary error', async () => {
    const test = await runOne('instagram', 'Connection test [retry]');
    expect(test.status).toBe('failed');
    expect(test.postState).toBe('not_posted');
    expect(test.message).toContain('Run the test again later.');
    expect(await hiddenRows()).toEqual({ posts: 0, variants: 0, media: 0 });
  });

  it('keeps an unclear posting result unresolved, and never posts again', async () => {
    const test = await runOne('instagram', 'Connection test [uncertain]');
    expect(test.status).toBe('failed');
    expect(test.failure).toBe('posting_unclear');
    expect(test.postState).toBe('unknown');
    expect(test.message).toContain('It is not known whether the test post reached Instagram.');
    expect(await mockPosts(test.hiddenVariantId)).toBe(0);
    const attention = await alice.get('/api/v1/attention');
    expect(attention.body.counts.testPostsLeftLive).toBeGreaterThan(0);
    // Marking it as dealt with (there is no post ID to ask about) takes the person's word.
    const resolved = await alice.post(`/api/v1/account-tests/${test.id}/resolve`);
    expect(resolved.status).toBe(200);
    expect(resolved.body.test.unresolved).toBe(false);
  });

  it('says exactly what state the platform is in when deleting fails, and offers another go', async () => {
    const test = await runOne('instagram', 'Connection test [delete-fail]');
    expect(test.status).toBe('failed');
    expect(test.failure).toBe('delete_failed');
    expect(test.postState).toBe('live');
    expect(test.steps.posting?.status).toBe('done');
    expect(test.steps.on_platform?.status).toBe('done');
    expect(test.steps.deleting?.status).toBe('failed');
    expect(test.steps.gone?.status).toBe('skipped');
    expect(test.message).toBe(
      'The test post was published but could not be deleted. It is still on Instagram. Delete it there. The mock platform refused to delete the post.',
    );
    const dto = await alice.get(`/api/v1/account-tests/${test.id}`);
    expect(dto.body.test.canRetryDelete).toBe(true);
    expect(dto.body.test.unresolved).toBe(true);
  });

  it('gives the distinct permission message when the platform has not allowed deleting', async () => {
    const test = await runOne('instagram', 'Connection test [delete-permission]');
    expect(test.failure).toBe('permission_refused');
    expect(test.postState).toBe('live');
    expect(test.message).toContain(INSTAGRAM_DELETE_PERMISSION_MESSAGE);
    expect(test.message).toContain('It is still on Instagram');
    // The account is not marked as needing to be connected again.
    const account = await withDb(
      (db) =>
        db
          .select({ status: socialAccounts.connectionStatus })
          .from(socialAccounts)
          .where(eq(socialAccounts.id, test.socialAccountId))
          .get()?.status,
    );
    expect(account).toBe('connected');
  });

  it('settles a temporary delete error by asking, and fails it as not deleted', async () => {
    const test = await runOne('facebook', 'Connection test [delete-retry]');
    expect(test.failure).toBe('delete_failed');
    expect(test.postState).toBe('live');
  });

  it('notices when the platform says it deleted the post but still shows it', async () => {
    const test = await runOne('discord', 'Connection test [delete-ignored]');
    expect(test.failure).toBe('still_there');
    expect(test.postState).toBe('live');
    expect(test.steps.deleting?.status).toBe('done');
    expect(test.steps.gone?.status).toBe('failed');
    expect(test.message).toContain('still shows it');
  });

  it('still deletes the post when it could not be checked, and does not pass', async () => {
    const test = await runOne('instagram', 'Connection test [exists-unknown]');
    // Asking after deleting also cannot be answered, so the result is "not confirmed".
    expect(test.steps.on_platform?.status).toBe('failed');
    expect(test.steps.deleting?.status).toBe('done');
    expect(test.status).toBe('failed');
    expect(test.postState).toBe('unknown');
    expect(test.failure).toBe('not_confirmed');
  });

  it('deleting again works once the platform lets it, and then the test is dealt with', async () => {
    const test = await runOne('instagram', 'Connection test [delete-fail]');
    expect(test.status).toBe('failed');
    const retried = await alice.post(`/api/v1/account-tests/${test.id}/retry-delete`);
    expect(retried.status).toBe(200);
    expect(retried.body.test.status).toBe('running');
    await inApp(async (app) => {
      app.mockProvider?.scriptRemove(test.hiddenVariantId ?? '', [{ kind: 'removed' }]);
    });
    await settle();
    const after = await read(test.id);
    expect(after.status).toBe('passed');
    expect(after.postState).toBe('deleted');
    expect(after.failure).toBeNull();
    expect(after.steps.deleting?.status).toBe('done');
    expect(after.steps.gone?.status).toBe('done');
  });

  it('marking it as deleted is refused while it is still there, and accepted once it is gone', async () => {
    const test = await runOne('instagram', 'Connection test [delete-fail]');
    const refused = await alice.post(`/api/v1/account-tests/${test.id}/resolve`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe(
      'This test post is still on Instagram. Delete it there first.',
    );
    await inApp(async (app) => {
      app.mockProvider?.deleteExternally(test.externalPostId ?? '');
    });
    const accepted = await alice.post(`/api/v1/account-tests/${test.id}/resolve`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.test.unresolved).toBe(false);
    const attention = await alice.get('/api/v1/attention');
    expect(
      attention.body.testPostsLeftLive.some((item: { testId: string }) => item.testId === test.id),
    ).toBe(false);
  });

  it('keeps an undeleted test post on the Accounts list and in "Needs you" until it is dealt with', async () => {
    const test = await runOne('instagram', 'Connection test [delete-permission]');
    const attention = await alice.get('/api/v1/attention');
    const item = attention.body.testPostsLeftLive.find(
      (entry: { testId: string }) => entry.testId === test.id,
    );
    expect(item.message).toContain(INSTAGRAM_DELETE_PERMISSION_MESSAGE);
    const accounts = await alice.get('/api/v1/accounts');
    const row = accounts.body.accounts.find(
      (entry: { id: string }) => entry.id === test.socialAccountId,
    );
    expect(row.lastTest.status).toBe('failed');
    expect(row.lastTest.unresolved).toBe(true);
  });
});

describe('restarts and long processing', () => {
  it('carries on after a restart between steps, because the run is in the database', async () => {
    const accountId = await makeAccount('instagram');
    const started = await queue([accountId]);
    const id = started.tests[0]?.id ?? '';
    // Wake once: posted and checked, then stop as a restart would, with deleting still to do.
    await inApp((app) => advanceAccountTests(deps(app)));
    expect((await read(id)).status).toBe('running');
    await inApp((app) => app.scheduler.wake());
    await settle();
    expect((await read(id)).status).toBe('passed');
  });

  it('is still waiting while the platform processes the post, and does not post again', async () => {
    const accountId = await makeAccount('instagram');
    const id = (await queue([accountId])).tests[0]?.id ?? '';
    await inApp((app) => advanceAccountTests(deps(app)));
    const variantId = (await read(id)).hiddenVariantId ?? '';
    await inApp(async (app) => {
      app.mockProvider?.script(variantId, [
        {
          kind: 'in_progress',
          message: 'The mock platform is processing the post.',
          retryAfterMs: 15_000,
          mayPublish: false,
        },
      ]);
      await app.scheduler.wake();
    });
    const waiting = await read(id);
    expect(waiting.status).toBe('running');
    expect(waiting.steps.posting?.status).toBe('running');
    expect(await mockPosts(variantId)).toBe(0);
    // The wait is over: the engine asks again, the post goes out once, and the test finishes.
    await withDb((db) => {
      db.update(publicationVariants)
        .set({ nextAttemptAt: new Date(Date.now() - 1000) })
        .where(eq(publicationVariants.id, variantId))
        .run();
    });
    await settle();
    expect((await read(id)).status).toBe('passed');
    expect(await mockPosts(variantId)).toBe(1);
  });

  it('treats an adapter that dies after sending as unclear, and never sends the post again', async () => {
    const accountId = await makeAccount('instagram');
    const id = (await queue([accountId])).tests[0]?.id ?? '';
    await inApp((app) => advanceAccountTests(deps(app)));
    const variantId = (await read(id)).hiddenVariantId ?? '';
    // The platform got the post, then the app crashed before it heard back.
    await inApp(async (app) => {
      app.mockProvider?.script(variantId, [{ kind: 'crash_after_publishing' }]);
      await app.scheduler.wake();
    });
    await settle();
    const done = await read(id);
    expect(done.status).toBe('failed');
    expect(done.failure).toBe('posting_unclear');
    expect(done.postState).toBe('unknown');
    expect(await mockPosts(variantId)).toBe(1);
    expect(await inApp((app) => app.mockProvider?.callCount(variantId) ?? -1)).toBe(1);
  });

  it('settles a publish interrupted by a restart by asking the platform, and never sends twice', async () => {
    const accountId = await makeAccount('instagram');
    const id = (await queue([accountId])).tests[0]?.id ?? '';
    await inApp((app) => advanceAccountTests(deps(app)));
    const variantId = (await read(id)).hiddenVariantId ?? '';
    // Sent and recorded, then the process died: the variant is left "publishing".
    await inApp(async (app) => {
      app.mockProvider?.script(variantId, [{ kind: 'crash_after_publishing' }]);
      // Only the engine runs here: the test's own step is not moved on, as in a crash.
      await runTick({
        ...deps(app),
        media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
      });
    });
    await withDb((db) => {
      db.update(publicationVariants)
        .set({
          status: 'publishing',
          publishStartedAt: new Date(Date.now() - 11 * 60_000),
          providerCheckpoint: { stage: 'sending' },
          failureKind: null,
          failureReason: null,
        })
        .where(eq(publicationVariants.id, variantId))
        .run();
      db.update(accountTests)
        .set({
          status: 'running',
          failure: null,
          message: null,
          postState: 'not_posted',
          finishedAt: null,
          steps: {
            posting: { status: 'running', startedAt: Date.now(), finishedAt: null, message: null },
            on_platform: { status: 'pending', startedAt: null, finishedAt: null, message: null },
            deleting: { status: 'pending', startedAt: null, finishedAt: null, message: null },
            gone: { status: 'pending', startedAt: null, finishedAt: null, message: null },
          },
        })
        .where(eq(accountTests.id, id))
        .run();
    });
    await settle();
    const done = await read(id);
    expect(done.status).toBe('passed');
    expect(await mockPosts(variantId)).toBe(1);
  });
});

describe('who may test, and when', () => {
  it('lets an organisation owner and a venture admin start a test, and nobody else', async () => {
    const accountId = await makeAccount('instagram');
    const asOwner = await alice.post('/api/v1/account-tests', { accountIds: [accountId] });
    expect(asOwner.status).toBe(201);
    expect(asOwner.body.tests).toHaveLength(1);
    expect(asOwner.body.tests[0].status).toMatch(/queued|running|passed/);
    await settle();

    const second = await makeAccount('instagram');
    expect((await wendy.post('/api/v1/account-tests', { accountIds: [second] })).status).toBe(201);
    await settle();

    const third = await makeAccount('instagram');
    const editor = await eddie.post('/api/v1/account-tests', { accountIds: [third] });
    expect(editor.status).toBe(403);
    const stranger = await olga.post('/api/v1/account-tests', { accountIds: [third] });
    expect(stranger.status).toBe(404);
    expect((await new Client().post('/api/v1/account-tests', { accountIds: [third] })).status).toBe(
      401,
    );
  });

  it('only lets people who can manage the account retry or resolve', async () => {
    const test = await runOne('instagram', 'Connection test [delete-fail]');
    expect((await eddie.post(`/api/v1/account-tests/${test.id}/retry-delete`)).status).toBe(403);
    expect((await olga.post(`/api/v1/account-tests/${test.id}/resolve`)).status).toBe(404);
    expect((await olga.get(`/api/v1/account-tests/${test.id}`)).status).toBe(404);
    // Anyone who can see the account may read the result.
    expect((await eddie.get(`/api/v1/account-tests/${test.id}`)).status).toBe(200);
  });

  it('says there is nothing to test where the app does not post', async () => {
    const byHand = await makeAccount('facebook', { linked: false });
    const result = await queue([byHand]);
    expect(result.tests).toHaveLength(0);
    expect(result.refused[0]?.message).toBe(
      'The app does not post here, so there is nothing to test.',
    );
  });

  it('runs one test per account at a time', async () => {
    const accountId = await makeAccount('instagram');
    expect((await queue([accountId])).tests).toHaveLength(1);
    const again = await queue([accountId]);
    expect(again.refused[0]?.message).toContain('is already being tested');
    await settle();
  });

  it('limits tests per account per hour, with a literal message', async () => {
    const accountId = await makeAccount('instagram');
    for (let index = 0; index < ACCOUNT_TEST_HOURLY_LIMIT; index += 1) {
      expect((await queue([accountId])).tests).toHaveLength(1);
      await settle();
    }
    const over = await queue([accountId]);
    expect(over.tests).toHaveLength(0);
    expect(over.refused[0]?.message).toMatch(
      new RegExp(
        `has been tested ${ACCOUNT_TEST_HOURLY_LIMIT} times in the last hour\\. A test is a real post and counts toward Instagram's limits\\. Try again in \\d+ minutes?\\.$`,
      ),
    );
  });

  it('refuses a new test while an earlier test post may still be live', async () => {
    const test = await runOne('instagram', 'Connection test [delete-fail]');
    const again = await queue([test.socialAccountId]);
    expect(again.tests).toHaveLength(0);
    expect(again.refused[0]?.message).toContain('An earlier test post may still be on Instagram');
  });

  it('skips an Instagram account that has refused deleting unless the person agrees', async () => {
    const accountId = await makeAccount('instagram', { instagramState: 'refused' });
    const skipped = await queue([accountId]);
    expect(skipped.tests).toHaveLength(0);
    expect(skipped.refused[0]?.message).toContain('Tick the account to test it anyway.');
    const agreed = await queue([accountId], { confirm: [accountId] });
    expect(agreed.tests).toHaveLength(1);
    await settle();
  });

  it('runs several accounts one after another, never together', async () => {
    const accountIds = [
      await makeAccount('instagram'),
      await makeAccount('facebook'),
      await makeAccount('discord'),
    ];
    const result = await queue(accountIds);
    expect(result.tests).toHaveLength(3);
    expect(new Set(result.tests.map((test) => test.batchId)).size).toBe(1);
    await settle();
    const rows = await Promise.all(result.tests.map((test) => read(test.id)));
    expect(rows.every((row) => row.status === 'passed')).toBe(true);
    const ordered = [...rows].sort(
      (a, b) => (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0),
    );
    for (let index = 1; index < ordered.length; index += 1) {
      expect(ordered[index]?.startedAt?.getTime() ?? 0).toBeGreaterThanOrEqual(
        ordered[index - 1]?.finishedAt?.getTime() ?? Infinity,
      );
    }
  });

  it('validates the caption', async () => {
    const accountId = await makeAccount('instagram');
    expect(
      (await alice.post('/api/v1/account-tests', { accountIds: [accountId], caption: '   ' }))
        .status,
    ).toBe(400);
  });
});

describe('test posts stay out of sight', () => {
  it('appear in no list, count, calendar, search or workspace list while being published', async () => {
    const accountId = await makeAccount('instagram');
    await queue([accountId]);
    // One pass: the hidden post now exists and is due, but has not been sent.
    await inApp((app) => advanceAccountTests(deps(app)));
    expect((await hiddenRows()).variants).toBe(1);

    const workspacesList = await alice.get('/api/v1/workspaces');
    expect(workspacesList.body.workspaces.map((item: { name: string }) => item.name)).not.toContain(
      'Connection tests',
    );
    const postsList = await alice.get('/api/v1/posts');
    expect(
      postsList.body.posts.some((post: { title: string }) => post.title === 'Connection test'),
    ).toBe(false);
    const calendar = await alice.get(
      `/api/v1/calendar?from=${encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`,
    );
    expect(calendar.body.entries).toHaveLength(0);
    const search = await alice.get('/api/v1/search?q=Connection');
    expect(search.body.posts).toHaveLength(0);
    const summary = await alice.get('/api/v1/publishing/summary');
    expect(summary.body.summary.scheduled ?? 0).toBe(0);
    const ready = await alice.get('/api/v1/ready-to-post');
    expect(ready.body.count).toBe(0);
    const attention = await alice.get('/api/v1/attention');
    expect(attention.body.counts.failed).toBe(0);
    await settle();
    expect(await hiddenRows()).toEqual({ posts: 0, variants: 0, media: 0 });
  });

  it('are not reachable by the import API or the Meta assignment, which skip the hidden workspace', async () => {
    await runOne('instagram');
    const brandNames = await withDb((db) => brandsOf(db, orgId).map((entry) => entry.brand.name));
    expect(brandNames).toContain('Tests Brand');
    expect(brandNames).not.toContain('Connection tests');
    const resolved = await withDb((db) => {
      try {
        return resolveBrand(db, orgId, { brand: 'Connection tests' }).brand.name;
      } catch {
        return 'not found';
      }
    });
    expect(resolved).toBe('not found');
  });
});

describe('the list', () => {
  it('shows active, unresolved and recent tests to people who can see the account', async () => {
    const test = await runOne('instagram', 'Connection test [delete-fail]');
    const list = await alice.get('/api/v1/account-tests');
    expect(list.status).toBe(200);
    const found = list.body.tests.find((item: AccountTestDto) => item.id === test.id);
    expect(found.unresolved).toBe(true);
    expect(found.steps.map((step: { step: string }) => step.step)).toEqual([
      'posting',
      'on_platform',
      'deleting',
      'gone',
    ]);
    const stranger = await olga.get('/api/v1/account-tests');
    expect(stranger.body.tests.some((item: AccountTestDto) => item.id === test.id)).toBe(false);
  });
});
