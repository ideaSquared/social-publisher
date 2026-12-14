import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PostDto, ReadyToPostDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import type { PublicationVariant } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import {
  MISSED_AFTER_MS,
  findDueVariantIds,
  markManualVariantsReady,
  nextWakeTime,
  publishVariant,
  runTick,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import type { MockProvider } from '../src/publishing/mock-provider.js';
import { ContentClient, scheduleSpy } from './content-helpers.js';
import {
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';

/**
 * Posts to X are made by hand. The engine only marks them "ready to post" when they are
 * due; a person posts them and ticks them off through the API.
 *
 *   Org A: alice (owner), bob (member; editor in A1); workspace A1 with brand "one"
 *   Org B: dave (owner); workspace B1 with brand "four"
 */
const NOW = new Date('2026-12-14T12:00:00.000Z');
const HOUR = 60 * 60_000;
const at = (offsetMs: number): Date => new Date(NOW.getTime() + offsetMs);
const FUTURE = '2099-06-01T09:00:00.000Z';

const ids = { a1: '', b1: '', one: '', four: '' };
let alice: ContentClient;
let bob: ContentClient;
let dave: ContentClient;
let xProvider: MockProvider;
let instagramProvider: MockProvider;
let counter = 0;

function run<T>(call: (deps: EngineDeps) => T | Promise<T>, now: Date = NOW): Promise<T> {
  return withDb((db) =>
    call({
      db,
      // An X provider is registered only to prove that it is never called.
      providers: new Map([
        ['instagram', instagramProvider],
        ['x', xProvider],
      ]),
      logger: silentLogger,
      media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
      now: () => now,
    }),
  );
}

/** An account of the given platform, and a post with one variant for it. */
function variant(
  platform: 'x' | 'instagram',
  values: Partial<typeof schema.publicationVariants.$inferInsert> = {},
  workspaceId = ids.a1,
  brandId = ids.one,
): Promise<{ variantId: string; accountId: string; postId: string }> {
  counter += 1;
  return withDb((db) => {
    const accountId = db
      .insert(schema.socialAccounts)
      .values({ workspaceId, brandId, platform, handle: `manual_${counter}` })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
    const postId = db
      .insert(schema.posts)
      .values({ workspaceId, brandId, title: `Post ${counter}` })
      .returning({ id: schema.posts.id })
      .get().id;
    const variantId = db
      .insert(schema.publicationVariants)
      .values({
        workspaceId,
        postId,
        socialAccountId: accountId,
        caption: 'Caption',
        status: 'scheduled',
        scheduledAt: at(-HOUR),
        ...values,
      })
      .returning({ id: schema.publicationVariants.id })
      .get().id;
    return { variantId, accountId, postId };
  });
}

async function read(variantId: string): Promise<PublicationVariant> {
  const row = await withDb((db) =>
    db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.id, variantId))
      .get(),
  );
  if (row === undefined) throw new Error('Variant not found');
  return row;
}

beforeAll(async () => {
  const orgA = await createOrganisation('Manual a');
  const orgB = await createOrganisation('Manual b');
  const aliceUser = await createUser('manual_alice', { organisationId: orgA, role: 'owner' });
  const bobUser = await createUser('manual_bob', { organisationId: orgA, role: 'member' });
  const daveUser = await createUser('manual_dave', { organisationId: orgB, role: 'owner' });
  ids.a1 = await createWorkspace(orgA, 'manual a1');
  ids.b1 = await createWorkspace(orgB, 'manual b1');
  ids.one = await createBrand(ids.a1, 'Manual one');
  ids.four = await createBrand(ids.b1, 'Manual four');
  await addWorkspaceMember(ids.a1, bobUser.id, 'editor');
  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  dave = new ContentClient().as(daveUser.id);
});

beforeEach(async () => {
  xProvider = createMockProvider('x');
  instagramProvider = createMockProvider('instagram');
  // Each test starts with nothing waiting, so one test never affects the next.
  await withDb((db) => {
    db.update(schema.publicationVariants).set({ status: 'cancelled' }).run();
  });
  scheduleSpy.reset();
});

describe('the engine and posts made by hand', () => {
  it('moves a due X variant to ready to post without calling any provider', async () => {
    const { variantId } = await variant('x');
    expect(await run((deps) => markManualVariantsReady(deps))).toBe(1);
    expect(await read(variantId)).toMatchObject({ status: 'ready_to_post', attemptCount: 0 });
    expect(xProvider.callCount(variantId)).toBe(0);
    expect(xProvider.published).toEqual([]);
  });

  it('leaves an X variant alone until its time, and does the move only once', async () => {
    const { variantId } = await variant('x', { scheduledAt: at(HOUR) });
    expect(await run((deps) => markManualVariantsReady(deps))).toBe(0);
    expect((await read(variantId)).status).toBe('scheduled');
    expect(await run((deps) => markManualVariantsReady(deps), at(HOUR))).toBe(1);
    expect(await run((deps) => markManualVariantsReady(deps), at(HOUR))).toBe(0);
  });

  it('never offers an X variant for publishing, and never claims it', async () => {
    const x = await variant('x');
    const instagram = await variant('instagram', {});
    const due = await run((deps) => findDueVariantIds(deps.db, NOW));
    expect(due).toContain(instagram.variantId);
    expect(due).not.toContain(x.variantId);
    expect(await run((deps) => publishVariant(deps, x.variantId))).toEqual({ kind: 'skipped' });
    expect(await read(x.variantId)).toMatchObject({ status: 'scheduled', attemptCount: 0 });
  });

  it('a tick marks X ready and still publishes Instagram, never calling the X provider', async () => {
    const x = await variant('x');
    const instagram = await variant('instagram', {});
    const result = await run((deps) => runTick(deps));
    expect(result.ready).toBe(1);
    expect(result.results).toHaveLength(1);
    expect((await read(x.variantId)).status).toBe('ready_to_post');
    expect((await read(instagram.variantId)).status).toBe('published');
    expect(xProvider.callCount(x.variantId)).toBe(0);
    expect(xProvider.published).toEqual([]);
  });

  it('never fails an X variant as missed, however late it is', async () => {
    const { variantId } = await variant('x', { scheduledAt: at(-30 * 24 * HOUR) });
    const result = await run((deps) => runTick(deps));
    expect(result.missed).toBe(0);
    expect(result.ready).toBe(1);
    expect(await read(variantId)).toMatchObject({
      status: 'ready_to_post',
      failureKind: null,
      failureReason: null,
    });
  });

  it('still fails a late Instagram variant as missed', async () => {
    const { variantId } = await variant('instagram', { scheduledAt: at(-MISSED_AFTER_MS - HOUR) });
    const result = await run((deps) => runTick(deps));
    expect(result.missed).toBe(1);
    expect((await read(variantId)).failureKind).toBe('missed');
  });

  it('keeps a ready item ready on later ticks, a year on', async () => {
    const { variantId } = await variant('x');
    await run((deps) => runTick(deps));
    const later = new Date(NOW.getTime() + 365 * 24 * HOUR);
    const result = await run((deps) => runTick(deps), later);
    expect(result).toMatchObject({ ready: 0, missed: 0, recovered: 0, results: [] });
    expect((await read(variantId)).status).toBe('ready_to_post');
  });

  it('wakes the scheduler for a scheduled X variant, and not for one that is ready', async () => {
    await variant('x', { scheduledAt: at(2 * HOUR) });
    expect((await withDb((db) => nextWakeTime(db)))?.getTime()).toBe(at(2 * HOUR).getTime());
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'ready_to_post' })
        .where(eq(schema.publicationVariants.status, 'scheduled'))
        .run();
    });
    expect(await withDb((db) => nextWakeTime(db))).toBeNull();
  });
});

describe('ready to post, over the API', () => {
  async function readyItem(
    overrides: Partial<typeof schema.publicationVariants.$inferInsert> = {},
    scope: { workspaceId?: string; brandId?: string } = {},
  ) {
    return variant(
      'x',
      { status: 'ready_to_post', ...overrides },
      scope.workspaceId ?? ids.a1,
      scope.brandId ?? ids.one,
    );
  }

  it('lists what is waiting, oldest first, with what is needed to post it', async () => {
    const newer = await readyItem({ scheduledAt: at(-HOUR), caption: 'Newer' });
    const older = await readyItem({ scheduledAt: at(-5 * HOUR), caption: 'Older' });
    await variant('x', { status: 'scheduled', scheduledAt: at(HOUR) });
    await variant('instagram', { status: 'ready_to_post' });

    const response = await alice.get('/api/v1/ready-to-post');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = response.body as ReadyToPostDto;
    expect(body.count).toBe(2);
    expect(body.items.map((item) => item.variantId)).toEqual([older.variantId, newer.variantId]);
    expect(body.items[0]).toMatchObject({
      platform: 'x',
      caption: 'Older',
      brandName: 'Manual one',
      workspaceId: ids.a1,
      workspaceTimezone: 'Europe/London',
      scheduledAt: at(-5 * HOUR).toISOString(),
      image: null,
    });
  });

  it('shows each person only their own workspaces', async () => {
    await readyItem();
    const theirs = await readyItem({}, { workspaceId: ids.b1, brandId: ids.four });
    const mine = (await alice.get('/api/v1/ready-to-post')).body as ReadyToPostDto;
    expect(mine.items.map((item) => item.variantId)).not.toContain(theirs.variantId);
    const daves = (await dave.get('/api/v1/ready-to-post')).body as ReadyToPostDto;
    expect(daves.items.map((item) => item.variantId)).toEqual([theirs.variantId]);
    expect((await new ContentClient().get('/api/v1/ready-to-post')).status).toBe(401);
  });

  it('counts ready to post in the publishing summary', async () => {
    await readyItem();
    await readyItem();
    const summary = (await alice.get('/api/v1/publishing/summary')).body.summary;
    expect(summary.readyToPost).toBe(2);
    expect((await dave.get('/api/v1/publishing/summary')).body.summary.readyToPost).toBe(0);
  });

  it('marks a post as posted, with the time now and an optional address', async () => {
    const { variantId } = await readyItem();
    const before = Date.now();
    const response = await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {
      postUrl: ' https://x.com/someone/status/123 ',
    });
    expect(response.status).toBe(200);
    const variantDto = (response.body.post as PostDto).variants.find((v) => v.id === variantId);
    expect(variantDto).toMatchObject({
      status: 'published',
      externalUrl: 'https://x.com/someone/status/123',
    });
    const row = await read(variantId);
    expect(row.publishedAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(row.publishedAt?.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await alice.get('/api/v1/ready-to-post')).body.items).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ variantId })]),
    );
  });

  it('marks a post as posted with no address, or an empty one', async () => {
    const first = await readyItem();
    expect((await alice.post(`/api/v1/variants/${first.variantId}/mark-posted`, {})).status).toBe(
      200,
    );
    expect((await read(first.variantId)).externalUrl).toBeNull();
    const second = await readyItem();
    expect(
      (await alice.post(`/api/v1/variants/${second.variantId}/mark-posted`, { postUrl: '' }))
        .status,
    ).toBe(200);
    const third = await readyItem();
    expect(
      (await alice.post(`/api/v1/variants/${third.variantId}/mark-posted`, { postUrl: null }))
        .status,
    ).toBe(200);
  });

  it('refuses an address that is not an https x.com or twitter.com one, and changes nothing', async () => {
    const { variantId } = await readyItem();
    for (const postUrl of [
      'http://x.com/a/status/1',
      'https://example.com/a/status/1',
      'https://x.com.evil.test/a',
      'https://evil.test/x.com',
      'https://user@x.com/a',
      'javascript:alert(1)',
      'not an address',
    ]) {
      const response = await alice.post(`/api/v1/variants/${variantId}/mark-posted`, { postUrl });
      expect(response.status, postUrl).toBe(400);
      expect(response.body.error.code).toBe('validation_failed');
    }
    expect((await read(variantId)).status).toBe('ready_to_post');
    for (const postUrl of ['https://twitter.com/a/status/1', 'https://www.x.com/a/status/2']) {
      const next = await readyItem();
      expect(
        (await alice.post(`/api/v1/variants/${next.variantId}/mark-posted`, { postUrl })).status,
      ).toBe(200);
    }
  });

  it('only marks a variant that is ready to post', async () => {
    const scheduled = await variant('x', { status: 'scheduled', scheduledAt: at(HOUR) });
    const draft = await variant('x', { status: 'draft', scheduledAt: null });
    const instagram = await variant('instagram', { status: 'ready_to_post' });
    for (const { variantId } of [scheduled, draft, instagram]) {
      const response = await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {});
      expect(response.status).toBe(409);
    }
    expect((await read(scheduled.variantId)).status).toBe('scheduled');
    expect((await read(draft.variantId)).status).toBe('draft');
    expect((await read(instagram.variantId)).status).toBe('ready_to_post');
  });

  it('answers 409 to a second mark, and keeps the first time', async () => {
    const { variantId } = await readyItem();
    expect((await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {})).status).toBe(200);
    const first = (await read(variantId)).publishedAt;
    expect((await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {})).status).toBe(409);
    expect((await read(variantId)).publishedAt).toEqual(first);
  });

  it('undoes a mark: back to ready to post, with the time and address cleared', async () => {
    const { variantId } = await readyItem();
    await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {
      postUrl: 'https://x.com/a/status/9',
    });
    const response = await alice.post(`/api/v1/variants/${variantId}/undo-posted`, {});
    expect(response.status).toBe(200);
    expect(await read(variantId)).toMatchObject({
      status: 'ready_to_post',
      publishedAt: null,
      externalUrl: null,
    });
    expect((await alice.get('/api/v1/ready-to-post')).body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ variantId })]),
    );
    // Nothing left to undo.
    expect((await alice.post(`/api/v1/variants/${variantId}/undo-posted`, {})).status).toBe(409);
  });

  it('refuses to undo a variant the app published itself', async () => {
    const { variantId } = await variant('instagram', {
      status: 'published',
      publishedAt: at(-HOUR),
    });
    expect((await alice.post(`/api/v1/variants/${variantId}/undo-posted`, {})).status).toBe(409);
    expect((await read(variantId)).status).toBe('published');
  });

  it('lets only managers change it, and hides it from outsiders', async () => {
    const { variantId } = await readyItem();
    for (const action of ['mark-posted', 'undo-posted']) {
      expect((await bob.post(`/api/v1/variants/${variantId}/${action}`, {})).status).toBe(403);
      expect((await dave.post(`/api/v1/variants/${variantId}/${action}`, {})).status).toBe(404);
      expect(
        (await new ContentClient().post(`/api/v1/variants/${variantId}/${action}`, {})).status,
      ).toBe(401);
      expect(
        (await alice.post(`/api/v1/variants/${crypto.randomUUID()}/${action}`, {})).status,
      ).toBe(404);
    }
    expect((await read(variantId)).status).toBe('ready_to_post');
    // A member may read the list of a workspace they can see.
    expect(((await bob.get('/api/v1/ready-to-post')).body as ReadyToPostDto).count).toBeGreaterThan(
      0,
    );
  });

  it('can be cancelled from the ready list', async () => {
    const { variantId } = await readyItem();
    expect((await alice.post(`/api/v1/variants/${variantId}/cancel`, {})).status).toBe(200);
    expect((await read(variantId)).status).toBe('cancelled');
  });
});

describe('X accounts and posts', () => {
  async function addAccount(handle: string, platform = 'x') {
    return alice.post(`/api/v1/brands/${ids.one}/accounts`, { platform, handle });
  }

  it('adds an X account by handle, with no connection', async () => {
    const response = await addAccount('@Manual_Handle');
    expect(response.status).toBe(201);
    expect(response.body.account).toMatchObject({
      platform: 'x',
      handle: 'manual_handle',
      connectionStatus: 'not_connected',
    });
  });

  it('refuses a handle X would not accept', async () => {
    expect((await addAccount('has.dots')).status).toBe(400);
    expect((await addAccount('a'.repeat(16))).status).toBe(400);
  });

  async function savePost(accountId: string, caption: string, scheduledAt: string | null) {
    return alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
      brandId: ids.one,
      title: 'X post',
      mediaAssetId: null,
      variants: [{ socialAccountId: accountId, caption, scheduledAt }],
    });
  }

  it('schedules an X post with no image, though the account is not connected', async () => {
    const accountId = (await addAccount('sched_x')).body.account.id as string;
    const response = await savePost(accountId, 'Short and sweet', FUTURE);
    expect(response.status).toBe(201);
    expect((response.body.post as PostDto).variants[0]?.status).toBe('scheduled');
  });

  it('checks the 280 character limit when scheduling, but lets a draft run over', async () => {
    const accountId = (await addAccount('limit_x')).body.account.id as string;
    expect((await savePost(accountId, 'x'.repeat(280), FUTURE)).status).toBe(201);
    const over = await savePost(accountId, 'x'.repeat(281), FUTURE);
    expect(over.status).toBe(422);
    expect(JSON.stringify(over.body)).toContain('X allows 280');
    expect((await savePost(accountId, 'x'.repeat(400), null)).status).toBe(201);
  });

  it('keeps a ready post ready when it is saved again with the same time', async () => {
    const accountId = (await addAccount('resave_x')).body.account.id as string;
    const created = (await savePost(accountId, 'First', FUTURE)).body.post as PostDto;
    const variantId = created.variants[0]?.id ?? '';
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'ready_to_post', scheduledAt: at(-HOUR) })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    const response = await alice.put(`/api/v1/posts/${created.id}`, {
      brandId: ids.one,
      title: 'X post',
      mediaAssetId: null,
      variants: [
        { socialAccountId: accountId, caption: 'Edited', scheduledAt: at(-HOUR).toISOString() },
      ],
    });
    expect(response.status).toBe(200);
    expect(await read(variantId)).toMatchObject({ status: 'ready_to_post', caption: 'Edited' });
  });
});
