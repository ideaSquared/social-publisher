import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CAPTION_MAX_LENGTH, MANUAL_PLATFORMS, PLATFORM_RULES } from '@sp/contracts';
import type {
  Platform,
  PostDto,
  PublishPostNowResponse,
  ReadyToPostDto,
  SocialAccountDto,
} from '@sp/contracts';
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
  anonymous,
  attachMedia,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';

/**
 * Posts to X, Facebook, LinkedIn, TikTok, YouTube and Discord are made by hand. The engine only marks them "ready to post" when they are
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
  platform: Platform,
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
    const fromNow = (offsetMs: number): Date => new Date(Date.now() + offsetMs);
    const soon = await variant('x', { status: 'scheduled', scheduledAt: fromNow(HOUR) });
    // Further off than 14 days: not listed yet.
    await variant('x', { status: 'scheduled', scheduledAt: fromNow(15 * 24 * HOUR) });
    await variant('instagram', { status: 'ready_to_post' });

    const response = await alice.get('/api/v1/ready-to-post');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = response.body as ReadyToPostDto;
    expect(body.count).toBe(3);
    expect(body.items.map((item) => item.variantId)).toEqual([
      older.variantId,
      newer.variantId,
      soon.variantId,
    ]);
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

  it('marks a scheduled variant early, and undo puts it back to scheduled', async () => {
    const { variantId } = await variant('x', {
      status: 'scheduled',
      scheduledAt: new Date(Date.now() + HOUR),
    });
    expect((await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {})).status).toBe(200);
    expect((await read(variantId)).status).toBe('published');
    expect((await alice.post(`/api/v1/variants/${variantId}/undo-posted`, {})).status).toBe(200);
    expect((await read(variantId)).status).toBe('scheduled');
  });

  it('only marks a variant that is ready to post or scheduled', async () => {
    const draft = await variant('x', { status: 'draft', scheduledAt: null });
    const instagram = await variant('instagram', { status: 'ready_to_post' });
    for (const { variantId } of [draft, instagram]) {
      const response = await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {});
      expect(response.status).toBe(409);
    }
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

describe('save and post now: one call for every account of a post', () => {
  type VariantValues = Partial<typeof schema.publicationVariants.$inferInsert>;
  interface Account {
    readonly platform: Platform;
    readonly values?: VariantValues;
    readonly caption?: string;
  }

  /** A post with one variant per entry, with an image of the given shape or none. */
  function postWith(
    accounts: readonly Account[],
    image: { width: number; height: number } | null = { width: 1080, height: 1350 },
    workspaceId = ids.a1,
    brandId = ids.one,
  ): Promise<{ postId: string; variantIds: string[]; accountIds: string[] }> {
    return withDb((db) => {
      counter += 1;
      const mediaAssetId =
        image === null
          ? null
          : db
              .insert(schema.mediaAssets)
              .values({
                workspaceId,
                filename: 'a.jpg',
                storageKey: `${workspaceId}/pn-${counter}.jpg`,
                mimeType: 'image/jpeg',
                fileSize: 10,
                ...image,
              })
              .returning({ id: schema.mediaAssets.id })
              .get().id;
      const postId = db
        .insert(schema.posts)
        .values({ workspaceId, brandId, title: `Now ${counter}` })
        .returning({ id: schema.posts.id })
        .get().id;
      if (mediaAssetId !== null) attachMedia(db, postId, [mediaAssetId]);
      const variantIds: string[] = [];
      const accountIds: string[] = [];
      accounts.forEach((account, index) => {
        const accountId = db
          .insert(schema.socialAccounts)
          .values({
            workspaceId,
            brandId,
            platform: account.platform,
            handle: `pn_${counter}_${index}`,
          })
          .returning({ id: schema.socialAccounts.id })
          .get().id;
        variantIds.push(
          db
            .insert(schema.publicationVariants)
            .values({
              workspaceId,
              postId,
              socialAccountId: accountId,
              caption: account.caption ?? 'Caption',
              status: 'draft',
              ...account.values,
            })
            .returning({ id: schema.publicationVariants.id })
            .get().id,
        );
        accountIds.push(accountId);
      });
      return { postId, variantIds, accountIds };
    });
  }

  const publishAll = async (postId: string, body: unknown = {}) => {
    const response = await alice.post(`/api/v1/posts/${postId}/publish-now`, body);
    return { status: response.status, data: response.body as PublishPostNowResponse };
  };

  it('posts a mixed Instagram and X post: one scheduled for now, one ready at once', async () => {
    const { postId, variantIds } = await postWith([
      {
        platform: 'instagram',
        values: { status: 'scheduled', scheduledAt: new Date('2099-01-01T00:00:00Z') },
      },
      { platform: 'x' },
    ]);
    scheduleSpy.reset();
    const before = Date.now();
    const { status, data } = await publishAll(postId);
    expect(status).toBe(200);
    expect(data.results.map((r) => [r.platform, r.outcome, r.reasons])).toEqual([
      ['instagram', 'publishing', []],
      ['x', 'ready_to_post', []],
    ]);
    expect(data.post.id).toBe(postId);
    const [instagram, x] = await Promise.all(variantIds.map(read));
    expect(instagram).toMatchObject({ status: 'scheduled', attemptCount: 0 });
    expect(instagram?.scheduledAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(instagram?.scheduledAt?.getTime()).toBeLessThanOrEqual(Date.now());
    expect(x).toMatchObject({ status: 'ready_to_post' });
    expect(x?.scheduledAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(scheduleSpy.calls).toBe(1);
    expect(data.post.variants.map((v) => v.status).sort()).toEqual(['ready_to_post', 'scheduled']);
    // The scheduler then publishes Instagram and leaves X waiting for a person.
    const tick = await run((deps) => runTick(deps), new Date(Date.now() + 1000));
    expect(tick.results).toHaveLength(1);
    expect((await read(variantIds[0] ?? '')).status).toBe('published');
    expect((await read(variantIds[1] ?? '')).status).toBe('ready_to_post');
    expect(xProvider.published).toEqual([]);
  });

  it('skips published, publishing, ready and already due variants with a reason', async () => {
    const { postId, variantIds } = await postWith([
      {
        platform: 'instagram',
        values: { status: 'published', publishedAt: new Date(), scheduledAt: new Date() },
      },
      { platform: 'instagram', values: { status: 'publishing', scheduledAt: new Date() } },
      { platform: 'x', values: { status: 'ready_to_post', scheduledAt: at(-HOUR) } },
      {
        platform: 'instagram',
        values: { status: 'scheduled', scheduledAt: new Date(Date.now() - 1000) },
      },
      { platform: 'instagram', values: { status: 'cancelled' } },
      {
        platform: 'x',
        values: { status: 'failed', failureKind: 'rejected', failureReason: 'No.' },
      },
    ]);
    const { data } = await publishAll(postId);
    const byOutcome = data.results.map((r) => r.outcome);
    expect(byOutcome.filter((o) => o === 'skipped')).toHaveLength(4);
    for (const result of data.results.filter((r) => r.outcome === 'skipped')) {
      expect(result.reasons.length).toBeGreaterThan(0);
    }
    expect((await read(variantIds[0] ?? '')).status).toBe('published');
    expect((await read(variantIds[1] ?? '')).status).toBe('publishing');
    expect((await read(variantIds[4] ?? '')).status).toBe('scheduled');
    expect(await read(variantIds[5] ?? '')).toMatchObject({
      status: 'ready_to_post',
      failureKind: null,
      failureReason: null,
    });
  });

  it('skips an uncertain variant, and one the caller says was uncertain before saving', async () => {
    const { postId, variantIds, accountIds } = await postWith([
      {
        platform: 'instagram',
        values: { status: 'failed', failureKind: 'uncertain', failureReason: 'Lost.' },
      },
      { platform: 'instagram' },
      { platform: 'x' },
    ]);
    const { data } = await publishAll(postId, { uncertainAccountIds: [accountIds[2]] });
    expect(data.results.map((r) => r.outcome)).toEqual(['skipped', 'publishing', 'skipped']);
    expect(data.results[0]?.reasons.join(' ')).toContain('may have been published');
    expect(await read(variantIds[0] ?? '')).toMatchObject({
      status: 'failed',
      failureKind: 'uncertain',
    });
    expect((await read(variantIds[2] ?? '')).status).toBe('draft');
    expect((await read(variantIds[1] ?? '')).status).toBe('scheduled');
  });

  it('skips variants with scheduling problems and posts the rest', async () => {
    const { postId, variantIds } = await postWith(
      [{ platform: 'instagram' }, { platform: 'x', caption: 'x'.repeat(281) }, { platform: 'x' }],
      null,
    );
    const { data } = await publishAll(postId);
    expect(data.results.map((r) => r.outcome)).toEqual(['skipped', 'skipped', 'ready_to_post']);
    expect(data.results[0]?.reasons).toEqual(['Instagram posts need an image.']);
    expect(data.results[1]?.reasons.join(' ')).toContain('X allows 280');
    expect((await read(variantIds[0] ?? '')).status).toBe('draft');
    expect((await read(variantIds[1] ?? '')).status).toBe('draft');
  });

  it('does nothing the second time', async () => {
    const { postId, variantIds } = await postWith([{ platform: 'instagram' }, { platform: 'x' }]);
    await publishAll(postId);
    const first = await Promise.all(variantIds.map(read));
    const { status, data } = await publishAll(postId);
    expect(status).toBe(200);
    expect(data.results.map((r) => r.outcome)).toEqual(['skipped', 'skipped']);
    expect(await Promise.all(variantIds.map(read))).toEqual(first);
  });

  it('answers with no results for a post with no accounts', async () => {
    const { postId } = await postWith([]);
    const { status, data } = await publishAll(postId);
    expect(status).toBe(200);
    expect(data.results).toEqual([]);
  });

  it('lets only managers post, and hides the post from outsiders', async () => {
    const { postId, variantIds } = await postWith([{ platform: 'x' }]);
    scheduleSpy.reset();
    const asEditor = await bob.post(`/api/v1/posts/${postId}/publish-now`, {});
    expect(asEditor.status).toBe(403);
    expect((await dave.post(`/api/v1/posts/${postId}/publish-now`, {})).status).toBe(404);
    expect((await anonymous().post(`/api/v1/posts/${postId}/publish-now`, {})).status).toBe(401);
    expect((await alice.post(`/api/v1/posts/${crypto.randomUUID()}/publish-now`, {})).status).toBe(
      404,
    );
    expect((await read(variantIds[0] ?? '')).status).toBe('draft');
    expect(scheduleSpy.calls).toBe(0);
  });
});

describe('every platform posted by hand', () => {
  const POST_ADDRESSES: Readonly<Record<string, { good: string; bad: string }>> = {
    x: { good: 'https://x.com/a/status/1', bad: 'https://www.facebook.com/a' },
    facebook: { good: 'https://www.facebook.com/a/posts/1', bad: 'https://x.com/a/status/1' },
    linkedin: {
      good: 'https://www.linkedin.com/feed/update/urn:li:activity:1',
      bad: 'https://www.facebook.com/a',
    },
    tiktok: { good: 'https://www.tiktok.com/@a/video/1', bad: 'https://youtube.com/watch?v=1' },
    youtube: { good: 'https://www.youtube.com/watch?v=abc', bad: 'https://www.tiktok.com/@a' },
    discord: { good: 'https://discord.com/channels/1/2/3', bad: 'https://evil.test/discord.com' },
  };

  it('makes a due variant ready to post for each platform, never calling a provider', async () => {
    for (const platform of MANUAL_PLATFORMS) {
      const { variantId } = await variant(platform);
      expect(await run((deps) => markManualVariantsReady(deps)), platform).toBe(1);
      expect((await read(variantId)).status, platform).toBe('ready_to_post');
    }
  });

  it('lists each platform in ready to post, with the account profile address', async () => {
    const ids2: string[] = [];
    for (const platform of MANUAL_PLATFORMS) {
      const created = await variant(platform, { status: 'ready_to_post' });
      await withDb((db) => {
        db.update(schema.socialAccounts)
          .set({ profileUrl: `https://${PLATFORM_RULES[platform].hosts[0]}/page` })
          .where(eq(schema.socialAccounts.id, created.accountId))
          .run();
      });
      ids2.push(created.variantId);
    }
    const body = (await alice.get('/api/v1/ready-to-post')).body as ReadyToPostDto;
    expect(body.items.map((item) => item.platform).sort()).toEqual([...MANUAL_PLATFORMS].sort());
    for (const item of body.items) {
      expect(item.profileUrl).toBe(`https://${PLATFORM_RULES[item.platform].hosts[0]}/page`);
    }
  });

  it('marks posted with an address on the platform, and refuses one elsewhere', async () => {
    for (const platform of MANUAL_PLATFORMS) {
      const addresses = POST_ADDRESSES[platform];
      if (addresses === undefined) throw new Error(`No addresses for ${platform}`);
      const { variantId } = await variant(platform, { status: 'ready_to_post' });
      const refused = await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {
        postUrl: addresses.bad,
      });
      expect(refused.status, platform).toBe(400);
      expect(refused.body.error.fields[0].path).toBe('postUrl');
      expect(refused.body.error.fields[0].message).toContain(PLATFORM_RULES[platform].hosts[0]);
      expect((await read(variantId)).status).toBe('ready_to_post');
      const accepted = await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {
        postUrl: addresses.good,
      });
      expect(accepted.status, platform).toBe(200);
      expect((await read(variantId)).externalUrl).toBe(addresses.good);
    }
  });

  it('can post to every manual platform at once with post now', async () => {
    const { postId } = await withDb((db) => {
      counter += 1;
      const postId = db
        .insert(schema.posts)
        .values({ workspaceId: ids.a1, brandId: ids.one, title: `All ${counter}` })
        .returning({ id: schema.posts.id })
        .get().id;
      for (const platform of MANUAL_PLATFORMS) {
        const accountId = db
          .insert(schema.socialAccounts)
          .values({
            workspaceId: ids.a1,
            brandId: ids.one,
            platform,
            handle: `all_${counter}`,
          })
          .returning({ id: schema.socialAccounts.id })
          .get().id;
        db.insert(schema.publicationVariants)
          .values({
            workspaceId: ids.a1,
            postId,
            socialAccountId: accountId,
            caption: 'Hello',
            status: 'draft',
          })
          .run();
      }
      return { postId };
    });
    const response = await alice.post(`/api/v1/posts/${postId}/publish-now`, {});
    const data = response.body as PublishPostNowResponse;
    expect(data.results.map((result) => result.outcome)).toEqual(
      MANUAL_PLATFORMS.map(() => 'ready_to_post'),
    );
  });
});

describe('accounts on the platforms posted by hand', () => {
  async function add(platform: string, handle: string, extra: Record<string, unknown> = {}) {
    return alice.post(`/api/v1/brands/${ids.one}/accounts`, { platform, handle, ...extra });
  }

  it('adds the real accounts on each platform, with spaces and capitals where allowed', async () => {
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ['facebook', 'Adopt Dont Shop', 'Adopt Dont Shop'],
      ['facebook', 'wellybootgames', 'wellybootgames'],
      ['linkedin', 'AdoptDontShop', 'adoptdontshop'],
      ['tiktok', 'ideasquared2', 'ideasquared2'],
      ['youtube', '@WellybootGames', 'wellybootgames'],
      ['discord', 'Wellyboot Games', 'Wellyboot Games'],
    ];
    for (const [platform, handle, stored] of cases) {
      const response = await add(platform, handle);
      expect(response.status, `${platform} ${handle}`).toBe(201);
      expect(response.body.account).toMatchObject({
        platform,
        handle: stored,
        profileUrl: null,
        connectionStatus: 'not_connected',
      });
    }
  });

  it('keeps one account per platform and name, ignoring case, but allows the name elsewhere', async () => {
    expect((await add('facebook', 'Case Page')).status).toBe(201);
    const same = await add('facebook', 'case  PAGE');
    expect(same.status).toBe(409);
    expect((await add('discord', 'Case Page')).status).toBe(201);
    expect((await add('tiktok', 'casepage')).status).toBe(201);
    expect((await add('tiktok', 'CasePage')).status).toBe(409);
  });

  it('refuses names the platform would not accept', async () => {
    expect((await add('tiktok', 'has space')).status).toBe(400);
    expect((await add('linkedin', 'ab')).status).toBe(400);
    expect((await add('facebook', 'x'.repeat(101))).status).toBe(400);
    expect((await add('discord', 'Line\nbreak')).status).toBe(400);
    expect((await add('mastodon', 'a')).status).toBe(400);
  });

  it('stores a profile address on the platform, and refuses one elsewhere', async () => {
    const good = await add('facebook', 'Profile Page', {
      profileUrl: 'https://www.facebook.com/profile.php?id=61558200470900',
    });
    expect(good.status).toBe(201);
    expect(good.body.account.profileUrl).toBe(
      'https://www.facebook.com/profile.php?id=61558200470900',
    );
    const bad = await add('facebook', 'Bad Profile', { profileUrl: 'https://www.linkedin.com/a' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.fields[0]).toMatchObject({ path: 'profileUrl' });
    expect((await add('tiktok', 'badprofile', { profileUrl: 'http://tiktok.com/@a' })).status).toBe(
      400,
    );
    const listed = (await alice.get(`/api/v1/workspaces/${ids.a1}/accounts`)).body
      .accounts as SocialAccountDto[];
    expect(listed.find((account) => account.handle === 'Profile Page')?.profileUrl).toBe(
      'https://www.facebook.com/profile.php?id=61558200470900',
    );
  });

  it('changes and clears the profile address, for managers only', async () => {
    const account = (await add('youtube', 'editprofile')).body.account as SocialAccountDto;
    const url = `/api/v1/accounts/${account.id}`;
    const set = await alice.patch(url, { profileUrl: ' https://www.youtube.com/@editprofile ' });
    expect(set.status).toBe(200);
    expect(set.body.account.profileUrl).toBe('https://www.youtube.com/@editprofile');
    expect((await alice.patch(url, { profileUrl: 'https://www.tiktok.com/@a' })).status).toBe(400);
    expect((await alice.get(`/api/v1/workspaces/${ids.a1}/accounts`)).body.accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: account.id,
          profileUrl: 'https://www.youtube.com/@editprofile',
        }),
      ]),
    );
    expect((await bob.patch(url, { profileUrl: null })).status).toBe(403);
    expect((await dave.patch(url, { profileUrl: null })).status).toBe(404);
    expect((await new ContentClient().patch(url, { profileUrl: null })).status).toBe(401);
    expect((await alice.patch(`/api/v1/accounts/${crypto.randomUUID()}`, {})).status).toBe(404);
    const cleared = await alice.patch(url, { profileUrl: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.account.profileUrl).toBeNull();
  });

  it('applies each platform limit when scheduling', async () => {
    const limits: ReadonlyArray<readonly [string, number]> = [
      ['facebook', 63206],
      ['linkedin', 3000],
      ['tiktok', 2200],
      ['youtube', 5000],
      ['discord', 2000],
    ];
    for (const [platform, limit] of limits) {
      const accountId = (await add(platform, `limit${platform}`)).body.account.id as string;
      const save = (caption: string) =>
        alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
          brandId: ids.one,
          title: 'Limit',
          mediaAssetId: null,
          variants: [{ socialAccountId: accountId, caption, scheduledAt: FUTURE }],
        });
      expect((await save('x'.repeat(limit))).status, platform).toBe(201);
      // Facebook's limit is the largest of all, so one over it is refused earlier, as malformed.
      expect((await save('x'.repeat(limit + 1))).status, platform).toBe(
        limit + 1 > CAPTION_MAX_LENGTH ? 400 : 422,
      );
    }
  });
});
