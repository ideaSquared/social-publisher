import { env } from 'cloudflare:workers';
import { eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_TEST_CAPTION,
  DEFAULT_TIKTOK_TEST_CAPTION,
  TIKTOK_TEST_NO_PRIVATE_MESSAGE,
  tiktokLeftForYouMessage,
} from '@sp/contracts';
import type {
  AccountTestDto,
  SocialAccountDto,
  StartAccountTestsResponse,
  TiktokCreatorFacts,
} from '@sp/contracts';
import { advanceAccountTests } from '../src/account-tests/service.js';
import { testVideoBytes } from '../src/account-tests/test-video.js';
import { schema } from '../src/db/index.js';
import { bufferReader, readMp4 } from '../src/media/mp4.js';
import {
  Client,
  ORIGIN,
  addWorkspaceMember,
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
 * "Test this account" for a TikTok account: the real engine, TikTok provider, access code and
 * database against the stand-in TikTok (`MOCK_PUBLISHING`). Captions steer the stand-in
 * (`[tiktok-processing]`, `[tiktok-fail:<reason>]`, `[tiktok-init:<code>]`).
 *
 *   Org: alice (owner), eddie (editor of the workspace), olga (other org owner)
 */
const { accountTests, mediaAssets, posts, publicationVariants, tiktokConnections, workspaces } =
  schema;

let workspaceId = '';
let alice: Client;
let eddie: Client;
let olga: Client;
let brandId = '';
let counter = 0;

beforeAll(async () => {
  const orgId = await createOrganisation('TikTok tests org');
  workspaceId = await createWorkspace(orgId, 'TikTok tests ws');
  brandId = await createBrand(workspaceId, 'TikTok tests brand');
  const a = await createUser('ttt-alice', { organisationId: orgId, role: 'owner' });
  const e = await createUser('ttt-eddie', { organisationId: orgId, role: 'member' });
  const otherOrg = await createOrganisation('TikTok tests other org');
  const o = await createUser('ttt-olga', { organisationId: otherOrg, role: 'owner' });
  await addWorkspaceMember(workspaceId, e.id, 'editor');
  alice = await new Client().signIn(a.email);
  eddie = await new Client().signIn(e.email);
  olga = await new Client().signIn(o.email);
});

const pathOf = (location: string | null): string => {
  const url = new URL(location ?? '', ORIGIN);
  return `${url.pathname}${url.search}`;
};

/** A TikTok account connected through the real login against the stand-in TikTok. */
async function makeAccount(flags = ''): Promise<string> {
  counter += 1;
  const created = await alice.post(`/api/v1/brands/${brandId}/accounts`, {
    platform: 'tiktok',
    handle: `ttt_${counter}`,
  });
  expect(created.status).toBe(201);
  const accountId = (created.body.account as SocialAccountDto).id;
  const person = `mock-code${flags}@p${accountId.replaceAll('-', '').slice(0, 12)}`;
  const start = await alice.getRedirect(
    `/api/v1/oauth/tiktok/start?accountId=${accountId}&mockCode=${encodeURIComponent(person)}`,
  );
  expect(start.status).toBe(302);
  const end = await alice.getRedirect(pathOf(start.headers.get('location')));
  expect(end.status).toBe(302);
  return accountId;
}

interface StartOptions {
  readonly caption?: string;
  readonly consent?: boolean;
  readonly confirm?: boolean;
  readonly client?: Client;
}

async function start(
  accountId: string,
  options: StartOptions = {},
): Promise<{ status: number; body: StartAccountTestsResponse & { error?: { message: string } } }> {
  const response = await (options.client ?? alice).post('/api/v1/account-tests', {
    accountIds: [accountId],
    ...(options.caption === undefined ? {} : { caption: options.caption }),
    confirmManualDeletion: options.confirm === false ? [] : [accountId],
    tiktokConsent: options.consent === false ? [] : [accountId],
  });
  return { status: response.status, body: response.body };
}

const read = (testId: string) =>
  withDb((db) => {
    const row = db.select().from(accountTests).where(eq(accountTests.id, testId)).get();
    if (row === undefined) throw new Error('No such test');
    return row;
  });

/** Lets the engine's processing wait pass, so each wake-up asks TikTok again. */
const skipWait = () =>
  withDb((db) => {
    db.update(publicationVariants)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(publicationVariants.status, 'scheduled'))
      .run();
  });

async function settle(): Promise<void> {
  for (let round = 0; round < 40; round += 1) {
    await skipWait();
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

async function runOne(caption?: string, flags = '') {
  const accountId = await makeAccount(flags);
  const started = await start(accountId, caption === undefined ? {} : { caption });
  const queued = started.body.tests[0];
  if (queued === undefined) throw new Error(`Not started: ${JSON.stringify(started.body)}`);
  await settle();
  return { accountId, test: await read(queued.id) };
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
      .where(eq(mediaAssets.filename, 'connection-test.mp4'))
      .all().length,
  }));

const r2Keys = async (): Promise<number> => (await env.MEDIA.list({ prefix: '' })).objects.length;

const tiktokPosts = () => inApp((app) => app.mockTiktok?.posts() ?? []);
const initCalls = () => inApp((app) => app.mockTiktok?.initCalls() ?? -1);

describe('the bundled test video', () => {
  it('is a small vertical MP4 that meets TikTok’s media requirements', async () => {
    const bytes = testVideoBytes();
    expect(bytes.length).toBeLessThan(1_000_000);
    const info = await readMp4(bufferReader(bytes));
    expect(info).toMatchObject({
      videoCodec: 'avc1',
      hasAudio: true,
      fastStart: true,
      width: 540,
      height: 960,
      durationMs: 4000,
    });
    // TikTok: MP4 with H.264, each side 360 to 4096 pixels, 23 to 60 frames per second.
    expect(info.width).toBeGreaterThanOrEqual(360);
    expect(info.height).toBeLessThanOrEqual(4096);
    expect(info.frameRate).toBe(30);
  });
});

describe('a TikTok test that works', () => {
  it('posts the video as "Only me" through the engine, ends passed with one thing left for the person, and cleans up', async () => {
    const keysBefore = await r2Keys();
    const { accountId, test } = await runOne();
    expect(test.status).toBe('passed');
    expect(test.postState).toBe('left_for_you');
    expect(test.failure).toBeNull();
    expect(test.caption).toBe(DEFAULT_TIKTOK_TEST_CAPTION);
    expect(test.message).toBe(tiktokLeftForYouMessage(test.externalUrl));
    expect(test.message).toContain('posted to TikTok as private (only this account can see it)');
    expect(test.message).toContain('The app cannot delete TikTok posts. Delete it in TikTok.');
    expect(Object.keys(test.steps)).toEqual(
      expect.arrayContaining(['posting', 'processing', 'published', 'deleting', 'gone']),
    );
    expect(Object.keys(test.steps)).not.toContain('on_platform');
    for (const step of ['posting', 'processing', 'published'] as const) {
      expect(test.steps[step]?.status).toBe('done');
    }
    // Posting ended when TikTok had the video, not when the post was published.
    expect(test.steps.posting?.finishedAt ?? Infinity).toBeLessThanOrEqual(
      test.steps.processing?.finishedAt ?? 0,
    );
    expect(test.steps.deleting).toMatchObject({
      status: 'not_possible',
      message: 'TikTok does not let apps delete posts.',
    });
    expect(test.steps.gone?.status).toBe('not_possible');
    expect(test.externalPostId).not.toBeNull();

    // One post, to the account, private, nothing allowed, sent through the real provider path.
    const sent = await tiktokPosts();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ privacyLevel: 'SELF_ONLY', done: true });
    expect(sent[0]?.videoSize).toBe(testVideoBytes().length);
    expect(sent[0]?.received).toBe(testVideoBytes().length);
    expect(await initCalls()).toBe(1);

    // The hidden post, variant and the video in R2 are gone.
    expect(await hiddenRows()).toEqual({ posts: 0, variants: 0, media: 0 });
    expect(await r2Keys()).toBe(keysBefore);
    expect(test.hiddenPostId).toBeNull();

    // The reminder is on the result and in "Last tested", and is not a test post left live.
    const dto = (await alice.get(`/api/v1/account-tests/${test.id}`)).body.test as AccountTestDto;
    expect(dto).toMatchObject({
      status: 'passed',
      leftForYou: true,
      unresolved: false,
      canRetryDelete: false,
      postState: 'left_for_you',
    });
    const list = await alice.get('/api/v1/account-tests');
    expect(
      (list.body.tests as AccountTestDto[]).find((item) => item.id === test.id)?.leftForYou,
    ).toBe(true);
    const accounts = await alice.get(`/api/v1/workspaces/${workspaceId}/accounts`);
    const row = (accounts.body.accounts as SocialAccountDto[]).find(
      (account) => account.id === accountId,
    );
    expect(row?.lastTest).toMatchObject({ status: 'passed', leftForYou: true, unresolved: false });
    expect(row?.appDeletion).toBe('by_hand');
    const attention = await alice.get('/api/v1/attention');
    expect(attention.body.counts.testPostsLeftLive).toBe(0);
  });

  it('is acknowledged with "I have deleted it", without asking TikTok, and then another test may run', async () => {
    const { accountId, test } = await runOne();
    // Until it is acknowledged, the account is not tested again.
    const refused = await start(accountId);
    expect(refused.body.tests).toEqual([]);
    expect(refused.body.refused[0]?.message).toContain('An earlier test video is still on');
    expect(refused.body.refused[0]?.message).toContain('I have deleted it');

    const forbidden = await eddie.post(`/api/v1/account-tests/${test.id}/resolve`);
    expect(forbidden.status).toBe(403);
    const stranger = await olga.post(`/api/v1/account-tests/${test.id}/resolve`);
    expect(stranger.status).toBe(404);

    const resolved = await alice.post(`/api/v1/account-tests/${test.id}/resolve`);
    expect(resolved.status).toBe(200);
    expect(resolved.body.test).toMatchObject({ status: 'passed', leftForYou: false });
    expect((await read(test.id)).resolvedAt).not.toBeNull();
    const again = await alice.post(`/api/v1/account-tests/${test.id}/resolve`);
    expect(again.status).toBe(409);
    const row = (
      (await alice.get(`/api/v1/workspaces/${workspaceId}/accounts`)).body
        .accounts as SocialAccountDto[]
    ).find((account) => account.id === accountId);
    expect(row?.lastTest?.leftForYou).toBe(false);

    const next = await start(accountId);
    expect(next.body.tests).toHaveLength(1);
    await settle();
  });

  it('uses the caption the person wrote', async () => {
    const { test } = await runOne('My own words');
    expect(test.caption).toBe('My own words');
    expect((await tiktokPosts()).some((post) => post.title === 'My own words')).toBe(true);
  });

  it('turns the default image caption into the TikTok one', async () => {
    const accountId = await makeAccount();
    const started = await start(accountId, { caption: DEFAULT_TEST_CAPTION });
    expect(started.body.tests[0]?.caption).toBe(DEFAULT_TIKTOK_TEST_CAPTION);
    await settle();
  });
});

describe('a TikTok test that waits or fails', () => {
  it('shows Processing at TikTok while TikTok works, asks again, and never posts twice', async () => {
    const accountId = await makeAccount();
    const queued = (await start(accountId, { caption: 'Slow [tiktok-processing]' })).body.tests[0];
    const id = queued?.id ?? '';
    let sawProcessing = false;
    let failedOnce = false;
    for (let round = 0; round < 30; round += 1) {
      await skipWait();
      await inApp((app) => app.scheduler.wake());
      const row = await read(id);
      if (row.status !== 'running') break;
      if (row.steps.processing?.status === 'running') {
        sawProcessing = true;
        expect(row.steps.posting?.status).toBe('done');
        expect(row.steps.published?.status).toBe('pending');
        // A status question that fails changes nothing and sends nothing again.
        if (!failedOnce) {
          failedOnce = true;
          await inApp((app) => app.mockTiktok?.failNextStatus(500));
        }
      }
    }
    expect(sawProcessing).toBe(true);
    expect((await read(id)).status).toBe('passed');
    expect(
      await tiktokPosts().then((all) => all.filter((p) => p.title.startsWith('Slow'))),
    ).toHaveLength(1);
    const calls = await inApp(
      (app) => app.mockTiktok?.posts().filter((post) => post.title.startsWith('Slow')).length,
    );
    expect(calls).toBe(1);
  });

  it('fails at publish when TikTok refuses the video: nothing was posted, and it cleans up', async () => {
    const keysBefore = await r2Keys();
    const { test } = await runOne('Refused [tiktok-fail:file_format_check_failed]');
    expect(test.status).toBe('failed');
    expect(test.failure).toBe('not_posted');
    expect(test.postState).toBe('not_posted');
    expect(test.message).toContain('so nothing was posted to TikTok');
    expect(test.steps.processing?.status).toBe('failed');
    expect(test.steps.deleting?.status).toBe('skipped');
    expect(test.steps.gone?.status).toBe('skipped');
    expect(test.resolvedAt).toBeNull();
    expect(await hiddenRows()).toEqual({ posts: 0, variants: 0, media: 0 });
    expect(await r2Keys()).toBe(keysBefore);
    // Not "may still be live", and not a reminder.
    const dto = (await alice.get(`/api/v1/account-tests/${test.id}`)).body.test as AccountTestDto;
    expect(dto.unresolved).toBe(false);
    expect(dto.leftForYou).toBe(false);
  });

  it('fails when TikTok refuses the post at the start, and does not retry', async () => {
    const before = await initCalls();
    const { test } = await runOne('Capped [tiktok-init:spam_risk_too_many_posts]');
    expect(test.status).toBe('failed');
    expect(test.postState).toBe('not_posted');
    expect(test.steps.posting?.status).toBe('failed');
    expect(test.steps.processing?.status).toBe('skipped');
    expect(await initCalls()).toBe(before + 1);
    expect(await hiddenRows()).toEqual({ posts: 0, variants: 0, media: 0 });
  });

  it('leaves a post that is still processing when the test gives up as unclear, to be marked by hand', async () => {
    const accountId = await makeAccount();
    const id =
      (await start(accountId, { caption: 'Stuck [tiktok-stall]' })).body.tests[0]?.id ?? '';
    // Posted and processing (it never finishes).
    for (let round = 0; round < 4; round += 1) {
      await skipWait();
      await inApp((app) => app.scheduler.wake());
    }
    expect((await read(id)).steps.processing?.status).toBe('running');
    // The test was started two hours ago and nothing finished: it stops waiting.
    await withDb((db) => {
      db.update(accountTests)
        .set({ startedAt: new Date(Date.now() - 3 * 60 * 60 * 1000) })
        .where(eq(accountTests.id, id))
        .run();
    });
    await inApp((app) => advanceAccountTests(app.accountTestDeps));
    const row = await read(id);
    expect(row.status).toBe('failed');
    expect(row.postState).toBe('unknown');
    const dto = (await alice.get(`/api/v1/account-tests/${id}`)).body.test as AccountTestDto;
    expect(dto.unresolved).toBe(true);
    expect(dto.leftForYou).toBe(false);
    await alice.post(`/api/v1/account-tests/${id}/resolve`);
    // The stuck post was not sent twice.
    expect((await tiktokPosts()).filter((post) => post.title.startsWith('Stuck'))).toHaveLength(1);
  });
});

describe('what is refused', () => {
  it('refuses a TikTok test without the consent, saying why, and posts nothing', async () => {
    const accountId = await makeAccount();
    const before = await tiktokPosts();
    const response = await start(accountId, { consent: false });
    expect(response.body.tests).toEqual([]);
    expect(response.body.refused).toHaveLength(1);
    expect(response.body.refused[0]?.message).toContain('Music Usage Confirmation');
    expect(await tiktokPosts()).toHaveLength(before.length);
  });

  it('refuses a TikTok test the person has not ticked as deleted by hand', async () => {
    const accountId = await makeAccount();
    const response = await start(accountId, { confirm: false });
    expect(response.body.tests).toEqual([]);
    expect(response.body.refused[0]?.message).toContain('TikTok does not let the app delete posts');
  });

  it('refuses at once when the last read creator info does not offer "Only me"', async () => {
    const accountId = await makeAccount('+noprivate');
    const response = await start(accountId);
    expect(response.body.tests).toEqual([]);
    expect(response.body.refused).toEqual([{ accountId, message: TIKTOK_TEST_NO_PRIVATE_MESSAGE }]);
  });

  it('asks TikTok again before posting, and refuses with the same words when "Only me" is gone', async () => {
    // The stored facts say "Only me" is offered (they are out of date); TikTok now says it is not.
    const accountId = await makeAccount('+noprivate');
    const facts: TiktokCreatorFacts = {
      privacyOptions: ['SELF_ONLY'],
      commentDisabled: false,
      duetDisabled: true,
      stitchDisabled: true,
      maxVideoDurationSec: 600,
    };
    await withDb((db) => {
      db.update(tiktokConnections)
        .set({ creatorFacts: facts })
        .where(eq(tiktokConnections.socialAccountId, accountId))
        .run();
    });
    const before = (await tiktokPosts()).length;
    const queued = (await start(accountId)).body.tests[0];
    expect(queued).toBeDefined();
    await settle();
    const row = await read(queued?.id ?? '');
    expect(row.status).toBe('failed');
    expect(row.failure).toBe('not_posted');
    expect(row.message).toBe(TIKTOK_TEST_NO_PRIVATE_MESSAGE);
    expect(row.steps.posting?.status).toBe('failed');
    expect((await tiktokPosts()).length).toBe(before);
    expect(await initCalls()).toBeGreaterThanOrEqual(0);
    expect(await hiddenRows()).toEqual({ posts: 0, variants: 0, media: 0 });
  });

  it('is for admins only, one at a time, and three an hour', async () => {
    const accountId = await makeAccount();
    const forbidden = await start(accountId, { client: eddie });
    expect(forbidden.status).toBe(403);
    const stranger = await start(accountId, { client: olga });
    expect(stranger.status).toBe(404);

    const first = await start(accountId);
    expect(first.body.tests).toHaveLength(1);
    const second = await start(accountId);
    expect(second.body.refused[0]?.message).toContain('is already being tested');
    await settle();
    // Three in the hour: acknowledge each so only the limit stops the fourth.
    for (let n = 0; n < 2; n += 1) {
      const ids = await withDb((db) =>
        db
          .select({ id: accountTests.id })
          .from(accountTests)
          .where(eq(accountTests.socialAccountId, accountId))
          .all(),
      );
      for (const { id } of ids) await alice.post(`/api/v1/account-tests/${id}/resolve`);
      const again = await start(accountId);
      expect(again.body.tests).toHaveLength(1);
      await settle();
    }
    const ids = await withDb((db) =>
      db
        .select({ id: accountTests.id })
        .from(accountTests)
        .where(eq(accountTests.socialAccountId, accountId))
        .all(),
    );
    for (const { id } of ids) await alice.post(`/api/v1/account-tests/${id}/resolve`);
    const fourth = await start(accountId);
    expect(fourth.body.refused[0]?.message).toContain('tested 3 times in the last hour');
  });
});

describe('TikTok test posts stay out of sight', () => {
  it('appear in no list, count, calendar, search or "Needs you" while being published', async () => {
    const accountId = await makeAccount();
    await start(accountId, { caption: 'Hidden [tiktok-processing]' });
    await inApp((app) => advanceAccountTests(app.accountTestDeps));
    expect((await hiddenRows()).variants).toBe(1);
    expect((await hiddenRows()).media).toBe(1);

    const postsList = await alice.get('/api/v1/posts');
    expect(
      postsList.body.posts.some((post: { title: string }) => post.title === 'Connection test'),
    ).toBe(false);
    const calendar = await alice.get(
      `/api/v1/calendar?from=${encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`,
    );
    expect(calendar.body.entries).toHaveLength(0);
    expect((await alice.get('/api/v1/search?q=Connection')).body.posts).toHaveLength(0);
    expect((await alice.get('/api/v1/ready-to-post')).body.count).toBe(0);
    expect((await alice.get('/api/v1/attention')).body.counts.failed).toBe(0);
    const names = (await alice.get('/api/v1/workspaces')).body.workspaces.map(
      (item: { name: string }) => item.name,
    );
    expect(names).not.toContain('Connection tests');
    await settle();
    expect(await hiddenRows()).toEqual({ posts: 0, variants: 0, media: 0 });
  });
});

describe('the test video route', () => {
  it('serves the video, and a byte range of it', async () => {
    const whole = await alice.request('GET', '/api/v1/account-tests/video');
    expect(whole.status).toBe(200);
    const ranged = await alice.request('GET', '/api/v1/account-tests/video', {
      headers: { Range: 'bytes=0-99' },
    });
    expect(ranged.status).toBe(206);
  });
});
