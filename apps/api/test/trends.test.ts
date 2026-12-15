import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  AttentionDto,
  CalendarEntryDto,
  CreatedImportKeyDto,
  PostDto,
  ReadyToPostDto,
  TrendItemDto,
  TrendListDto,
} from '@sp/contracts';
import { variantIsAutomatic, variantIsManual } from '../src/accounts/publish-mode.js';
import { schema } from '../src/db/index.js';
import { inList } from '../src/db/in-list.js';
import { contentHashOf } from '../src/import/content-hash.js';
import type { HashedContent } from '../src/import/content-hash.js';
import { silentLogger } from '../src/logger.js';
import {
  failMissedVariants,
  findDueVariantIds,
  markManualVariantsReady,
  publishVariant,
  runTick,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import {
  Client,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';
import { importCall } from './import-helpers.js';
import { testTimes } from './schedule-helpers.js';
import { storeVideo } from './video-helpers.js';

/**
 * Trend posts: posted by hand from the Trends page with the platform's trending sound. Never
 * approved, scheduled, claimed or published by the app.
 *
 *   Org: tina (owner); workspace "Trend Studio" (week 1 starts Monday 5 Jan 2099); brand "Trend
 *   Brand": Instagram tb_ig and Facebook "TB Page" (both linked to Meta, so the app would publish
 *   them), X tb_x (by hand).
 */
const ids = { org: '', ws: '', brand: '', ig: '', fb: '', x: '' };
let tina: Client;
let fullKey = '';
let buildKey = '';

const FUTURE = '2099-03-02T09:30:00.000Z';
const NOW = new Date('2026-12-15T12:00:00.000Z');
const instagram = createMockProvider('instagram');
const facebook = createMockProvider('facebook');
const xProvider = createMockProvider('x');

const run = <T>(call: (deps: EngineDeps) => T | Promise<T>, now: Date): Promise<T> =>
  withDb((db) =>
    call({
      db,
      providers: new Map([
        ['instagram', instagram],
        ['facebook', facebook],
        ['x', xProvider],
      ]),
      logger: silentLogger,
      media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
      now: () => now,
    }),
  );

async function imageAsset(): Promise<string> {
  return withDb(
    (db) =>
      db
        .insert(schema.mediaAssets)
        .values({
          workspaceId: ids.ws,
          filename: 'card.jpg',
          storageKey: `${ids.ws}/${crypto.randomUUID()}.jpg`,
          mimeType: 'image/jpeg',
          fileSize: 1000,
          width: 1080,
          height: 1350,
        })
        .returning({ id: schema.mediaAssets.id })
        .get().id,
  );
}

interface PostOptions {
  readonly kind?: 'trend' | 'standard';
  readonly title?: string;
  readonly scheduledAt?: string | null;
  readonly holdForApproval?: boolean;
  readonly trendSound?: string | null;
  readonly trendUseBy?: string | null;
  readonly video?: boolean;
  readonly accounts?: readonly string[];
}

async function createPost(options: PostOptions = {}): Promise<PostDto> {
  const media = options.video === true ? null : await imageAsset();
  const video = options.video === true ? await storeVideo(ids.ws) : null;
  const response = await tina.post(`/api/v1/workspaces/${ids.ws}/posts`, {
    brandId: ids.brand,
    title: options.title ?? 'A post',
    ...(video === null ? { mediaAssetIds: [media] } : { videoAssetId: video.id }),
    variants: (options.accounts ?? [ids.ig, ids.x]).map((socialAccountId) => ({
      socialAccountId,
      caption: `Caption for ${socialAccountId === ids.ig ? 'Instagram' : 'X'}`,
      scheduledAt: options.scheduledAt === undefined ? FUTURE : options.scheduledAt,
    })),
    ...(options.kind === undefined ? {} : { kind: options.kind }),
    ...(options.holdForApproval === undefined ? {} : { holdForApproval: options.holdForApproval }),
    ...(options.trendSound === undefined ? {} : { trendSound: options.trendSound }),
    ...(options.trendUseBy === undefined ? {} : { trendUseBy: options.trendUseBy }),
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.post as PostDto;
}

const getPost = async (postId: string): Promise<PostDto> =>
  (await tina.get(`/api/v1/posts/${postId}`)).body.post as PostDto;

/** Saves the post as it is, with the changes given: what the composer sends. */
async function savePost(post: PostDto, changes: Record<string, unknown>) {
  return tina.put(`/api/v1/posts/${post.id}`, {
    brandId: post.brandId,
    title: post.title,
    ...(post.video === null
      ? { mediaAssetIds: post.media.map((item) => item.id) }
      : { videoAssetId: post.video.id }),
    variants: post.variants.map((variant) => ({
      socialAccountId: variant.socialAccountId,
      caption: variant.caption,
      scheduledAt: variant.scheduledAt,
    })),
    ...changes,
  });
}

const trends = async (): Promise<TrendListDto> =>
  (await tina.get(`/api/v1/trends?workspaceId=${ids.ws}`)).body as TrendListDto;
const trendOf = async (postId: string): Promise<TrendItemDto | undefined> =>
  (await trends()).items.find((item) => item.postId === postId);
const variantOf = (post: PostDto, accountId: string) => {
  const found = post.variants.find((variant) => variant.socialAccountId === accountId);
  if (found === undefined) throw new Error('No such variant');
  return found;
};

beforeAll(async () => {
  ids.org = await createOrganisation('Trend org');
  await createUser('trend_tina', { organisationId: ids.org, role: 'owner' });
  ids.ws = await createWorkspace(ids.org, 'Trend Studio');
  ids.brand = await createBrand(ids.ws, 'Trend Brand');
  await withDb((db) => {
    const meta = db
      .insert(schema.metaConnections)
      .values({
        organisationId: ids.org,
        tokenCiphertext: 'not-used-by-the-mock',
        expiresAt: new Date('2099-01-01T00:00:00Z'),
      })
      .returning({ id: schema.metaConnections.id })
      .get();
    for (const [platform, handle, key] of [
      ['instagram', 'tb_ig', 'ig'],
      ['facebook', 'TB Page', 'fb'],
      ['x', 'tb_x', 'x'],
    ] as const) {
      ids[key] = db
        .insert(schema.socialAccounts)
        .values({
          workspaceId: ids.ws,
          brandId: ids.brand,
          platform,
          handle,
          ...(platform === 'x' ? {} : { metaConnectionId: meta.id }),
        })
        .returning({ id: schema.socialAccounts.id })
        .get().id;
    }
  });
  tina = await new Client().signIn('trend_tina@example.test');
  for (const scope of ['full', 'build'] as const) {
    const made = await tina.post(`/api/v1/organisations/${ids.org}/import-keys`, {
      name: `Trend ${scope}`,
      scope,
    });
    expect(made.status).toBe(201);
    if (scope === 'full') fullKey = (made.body as CreatedImportKeyDto).secret;
    else buildKey = (made.body as CreatedImportKeyDto).secret;
  }
  const settings = await tina.put(`/api/v1/workspaces/${ids.ws}/schedule-settings`, {
    week1Start: '2099-01-05',
    breakStart: null,
    breakWeeks: 0,
    times: testTimes,
  });
  expect(settings.status).toBe(200);
});

describe('a trend post', () => {
  it('needs no approval and has no times, whatever is sent; every account is by hand', async () => {
    const post = await createPost({
      kind: 'trend',
      holdForApproval: true,
      trendSound: 'I’m only staying for one drink (original sound)',
      trendUseBy: '2099-01-31',
    });
    expect(post).toMatchObject({
      kind: 'trend',
      approvalState: 'not_needed',
      trendSound: 'I’m only staying for one drink (original sound)',
      trendUseBy: '2099-01-31',
    });
    for (const variant of post.variants) {
      expect(variant).toMatchObject({
        status: 'draft',
        scheduledAt: null,
        plannedAt: null,
        publishMode: 'manual',
      });
    }
  });

  it('cannot be published now, for one account or the whole post', async () => {
    const post = await createPost({ kind: 'trend' });
    const one = await tina.post(`/api/v1/variants/${variantOf(post, ids.ig).id}/publish-now`, {});
    expect(one.status).toBe(409);
    expect(one.body.error.message).toContain('trend');
    const all = await tina.post(`/api/v1/posts/${post.id}/publish-now`, {});
    expect(all.status).toBe(200);
    expect(
      (all.body.results as Array<{ outcome: string }>).every((r) => r.outcome === 'skipped'),
    ).toBe(true);
    expect((await getPost(post.id)).variants.every((v) => v.status === 'draft')).toBe(true);
  });

  it('cannot be approved', async () => {
    const post = await createPost({ kind: 'trend' });
    const approved = await tina.post(`/api/v1/posts/${post.id}/approve`, {});
    expect(approved.status).toBe(409);
  });
});

describe('the engine never claims or publishes a trend post', () => {
  it('is not due, not claimed, not missed and not marked ready, even if its row were made due', async () => {
    const post = await createPost({ kind: 'trend', accounts: [ids.ig, ids.fb, ids.x] });
    const variantIds = post.variants.map((variant) => variant.id);
    // Corrupt the rows on purpose: due, scheduled variants of linked accounts, on an approved post.
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'scheduled', scheduledAt: new Date(NOW.getTime() - 60_000) })
        .where(inList(schema.publicationVariants.id, variantIds))
        .run();
      db.update(schema.posts)
        .set({ approvalState: 'approved' })
        .where(eq(schema.posts.id, post.id))
        .run();
    });
    const claimable = await withDb((db) =>
      db
        .select({ id: schema.publicationVariants.id })
        .from(schema.publicationVariants)
        .where(and(inList(schema.publicationVariants.id, variantIds), variantIsAutomatic(db)))
        .all(),
    );
    const manual = await withDb((db) =>
      db
        .select({ id: schema.publicationVariants.id })
        .from(schema.publicationVariants)
        .where(and(inList(schema.publicationVariants.id, variantIds), variantIsManual(db)))
        .all(),
    );
    expect(claimable).toEqual([]);
    expect(manual).toHaveLength(3);
    const due = await run((deps) => findDueVariantIds(deps.db, NOW), NOW);
    expect(due.some((id) => variantIds.includes(id))).toBe(false);
    for (const id of variantIds) {
      expect(await run((deps) => publishVariant(deps, id), NOW)).toEqual({ kind: 'skipped' });
    }
    // Far later: nothing is missed, nothing is made ready to post.
    const later = new Date('2100-06-01T00:00:00Z');
    await run((deps) => failMissedVariants(deps), later);
    await run((deps) => markManualVariantsReady(deps), later);
    const stillScheduled = await withDb((db) =>
      db
        .select({ status: schema.publicationVariants.status })
        .from(schema.publicationVariants)
        .where(inList(schema.publicationVariants.id, variantIds))
        .all(),
    );
    expect(stillScheduled.every((row) => row.status === 'scheduled')).toBe(true);
    // A tick puts them back to drafts with no time, and sends nothing.
    const tick = await run((deps) => runTick(deps), later);
    expect(tick.results).toEqual([]);
    for (const id of variantIds) {
      expect(instagram.callCount(id)).toBe(0);
      expect(facebook.callCount(id)).toBe(0);
      expect(xProvider.callCount(id)).toBe(0);
    }
    const after = await getPost(post.id);
    for (const variant of after.variants) {
      expect(variant).toMatchObject({ status: 'draft', scheduledAt: null, externalPostId: null });
    }
    const ready = (await tina.get('/api/v1/ready-to-post')).body as ReadyToPostDto;
    expect(ready.items.some((item) => item.postId === post.id)).toBe(false);
  });
});

describe('where a trend post appears', () => {
  it('is in Trends only: not in Needs approval, Ready to post, the calendar or the counts', async () => {
    const before = (await tina.get(`/api/v1/attention?workspaceId=${ids.ws}`)).body as AttentionDto;
    const post = await createPost({ kind: 'trend', title: 'Copy the pig', video: true });
    // Marked as posted, it would have a time on the calendar if it were shown there.
    const posted = await tina.post(`/api/v1/variants/${variantOf(post, ids.x).id}/mark-posted`, {});
    expect(posted.status).toBe(200);

    const approvals = (await tina.get('/api/v1/approvals')).body.items as Array<{
      post: PostDto;
    }>;
    expect(approvals.some((item) => item.post.id === post.id)).toBe(false);
    const ready = (await tina.get('/api/v1/ready-to-post')).body as ReadyToPostDto;
    expect(ready.items.some((item) => item.postId === post.id)).toBe(false);
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 86_400_000).toISOString();
    const calendar = (
      await tina.get(
        `/api/v1/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      )
    ).body.entries as CalendarEntryDto[];
    expect(calendar.some((entry) => entry.postId === post.id)).toBe(false);

    const after = (await tina.get(`/api/v1/attention?workspaceId=${ids.ws}`)).body as AttentionDto;
    expect(after.counts.readyToPost).toBe(before.counts.readyToPost);
    expect(after.counts.awaitingApproval).toBe(before.counts.awaitingApproval);
    expect(after.counts.failed).toBe(before.counts.failed);
    expect(after.counts.openTrends).toBe((before.counts.openTrends ?? 0) + 1);

    const item = await trendOf(post.id);
    expect(item).toMatchObject({ title: 'Copy the pig', brandName: 'Trend Brand', done: false });
    // The video and its download address, and each account's own caption.
    expect(item?.video?.url).toMatch(/^\/media\//u);
    expect(item?.video?.filename).toBe('clip.mp4');
    expect(item?.accounts.map((account) => account.caption).sort()).toEqual([
      'Caption for Instagram',
      'Caption for X',
    ]);

    // Findable in the posts list and by search.
    const list = (await tina.get(`/api/v1/posts?workspaceId=${ids.ws}`)).body.posts as PostDto[];
    expect(list.find((entry) => entry.id === post.id)?.kind).toBe('trend');
    const found = await tina.get(`/api/v1/search?q=${encodeURIComponent('Copy the pig')}`);
    expect(
      (found.body.posts as Array<{ postId: string }>).some((entry) => entry.postId === post.id),
    ).toBe(true);
  });
});

describe('marking a trend account as posted', () => {
  it('records it with the address, and Undo puts it back; all accounts posted is done', async () => {
    const post = await createPost({ kind: 'trend' });
    const ig = variantOf(post, ids.ig);
    const x = variantOf(post, ids.x);
    const openBefore = (await trends()).openCount;

    const bad = await tina.post(`/api/v1/variants/${ig.id}/mark-posted`, {
      postUrl: 'https://example.com/p/1',
    });
    expect(bad.status).toBe(400);

    const marked = await tina.post(`/api/v1/variants/${ig.id}/mark-posted`, {
      postUrl: 'https://www.instagram.com/reel/abc/',
    });
    expect(marked.status, JSON.stringify(marked.body)).toBe(200);
    expect(variantOf(marked.body.post as PostDto, ids.ig)).toMatchObject({
      status: 'published',
      externalUrl: 'https://www.instagram.com/reel/abc/',
      externalPostId: null,
    });
    const again = await tina.post(`/api/v1/variants/${ig.id}/mark-posted`, {});
    expect(again.status).toBe(409);
    expect((await trendOf(post.id))?.done).toBe(false);

    expect((await tina.post(`/api/v1/variants/${x.id}/mark-posted`, {})).status).toBe(200);
    const done = await trendOf(post.id);
    expect(done?.done).toBe(true);
    expect(done?.accounts.every((account) => account.posted)).toBe(true);
    expect((await trends()).openCount).toBe(openBefore - 1);

    const undone = await tina.post(`/api/v1/variants/${ig.id}/undo-posted`, {});
    expect(undone.status).toBe(200);
    const back = variantOf(undone.body.post as PostDto, ids.ig);
    expect(back).toMatchObject({ status: 'draft', externalUrl: null, publishedAt: null });
    expect((await getPost(post.id)).approvalState).toBe('not_needed');
    expect((await trendOf(post.id))?.done).toBe(false);
    expect((await tina.post(`/api/v1/variants/${ig.id}/undo-posted`, {})).status).toBe(409);
  });

  it('is refused for a draft of a normal post', async () => {
    const post = await createPost({ scheduledAt: null });
    const marked = await tina.post(`/api/v1/variants/${variantOf(post, ids.x).id}/mark-posted`, {});
    expect(marked.status).toBe(409);
  });
});

describe('the order of Trends', () => {
  it('lists open trends newest first, then the ones past their use-by date, then done ones', async () => {
    const old = await createPost({ kind: 'trend', title: 'Past it', trendUseBy: '2020-01-01' });
    const fresh = await createPost({ kind: 'trend', title: 'Fresh', trendUseBy: '2099-12-31' });
    const finished = await createPost({ kind: 'trend', title: 'Finished', accounts: [ids.x] });
    await tina.post(`/api/v1/variants/${variantOf(finished, ids.x).id}/mark-posted`, {});
    const newest = await createPost({ kind: 'trend', title: 'Newest' });

    const order = (await trends()).items
      .filter((item) => [old.id, fresh.id, finished.id, newest.id].includes(item.postId))
      .map((item) => item.title);
    expect(order).toEqual(['Newest', 'Fresh', 'Past it', 'Finished']);
    expect((await trendOf(old.id))?.pastUseBy).toBe(true);
    expect((await trendOf(fresh.id))?.pastUseBy).toBe(false);
  });
});

describe('making a post a trend and back', () => {
  it('takes an approved, scheduled post out of the schedule and approval', async () => {
    const post = await createPost({ scheduledAt: FUTURE, holdForApproval: false });
    expect(post.variants.every((variant) => variant.status === 'scheduled')).toBe(true);
    const switched = await savePost(post, {
      kind: 'trend',
      trendSound: 'https://www.tiktok.com/music/one-drink-123',
    });
    expect(switched.status, JSON.stringify(switched.body)).toBe(200);
    const saved = switched.body.post as PostDto;
    expect(saved).toMatchObject({ kind: 'trend', approvalState: 'not_needed' });
    expect(saved.variants.every((v) => v.status === 'draft' && v.scheduledAt === null)).toBe(true);
    expect(await trendOf(post.id)).toBeDefined();
  });

  it('takes a post waiting for approval out of Needs approval, and back in when switched back', async () => {
    const post = await createPost({ scheduledAt: FUTURE, holdForApproval: true });
    expect(post.approvalState).toBe('awaiting_approval');
    const listed = async () =>
      ((await tina.get('/api/v1/approvals')).body.items as Array<{ post: PostDto }>).some(
        (item) => item.post.id === post.id,
      );
    expect(await listed()).toBe(true);

    const switched = await savePost(post, { kind: 'trend' });
    expect(switched.status).toBe(200);
    const trend = switched.body.post as PostDto;
    expect(trend.variants.every((v) => v.plannedAt === null && v.scheduledAt === null)).toBe(true);
    expect(await listed()).toBe(false);

    const back = await savePost(trend, { kind: 'standard' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.post).toMatchObject({ kind: 'standard', approvalState: 'awaiting_approval' });
    expect(await listed()).toBe(true);
    expect(await trendOf(post.id)).toBeUndefined();
  });

  it('is refused once the app has published, is publishing or may have published an account', async () => {
    for (const change of [
      { status: 'published' as const, externalPostId: 'ig-1', publishedAt: NOW },
      { status: 'publishing' as const, publishStartedAt: NOW },
      { status: 'failed' as const, failureKind: 'uncertain' as const },
    ]) {
      const post = await createPost({ scheduledAt: FUTURE, holdForApproval: false });
      await withDb((db) =>
        db
          .update(schema.publicationVariants)
          .set(change)
          .where(eq(schema.publicationVariants.id, variantOf(post, ids.ig).id))
          .run(),
      );
      const refused = await savePost(await getPost(post.id), { kind: 'trend' });
      expect(refused.status).toBe(409);
      expect((await getPost(post.id)).kind).toBe('standard');
    }
  });

  it('keeps an account posted by hand as posted when the post becomes a trend', async () => {
    const post = await createPost({ scheduledAt: FUTURE, holdForApproval: false });
    await withDb((db) =>
      db
        .update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: NOW, externalPostId: null })
        .where(eq(schema.publicationVariants.id, variantOf(post, ids.x).id))
        .run(),
    );
    const switched = await savePost(await getPost(post.id), { kind: 'trend' });
    expect(switched.status, JSON.stringify(switched.body)).toBe(200);
    expect(variantOf(switched.body.post as PostDto, ids.x).status).toBe('published');
    expect((await trendOf(post.id))?.accounts.find((a) => a.platform === 'x')?.posted).toBe(true);
  });

  it('refuses to go back to approval while an account is marked as posted', async () => {
    const post = await createPost({ kind: 'trend' });
    await tina.post(`/api/v1/variants/${variantOf(post, ids.x).id}/mark-posted`, {});
    const refused = await savePost(await getPost(post.id), { kind: 'standard' });
    expect(refused.status).toBe(409);
    expect((await getPost(post.id)).kind).toBe('trend');
  });
});

describe('the import API', () => {
  const body = (extra: Record<string, unknown> = {}) => ({
    brand: 'Trend Brand',
    title: 'I’m only staying for one drink',
    format: 'text',
    plannedWeek: 1,
    plannedWeekday: 2,
    variants: [
      { platform: 'Instagram', caption: 'One drink.' },
      { platform: 'X', caption: 'One drink, on X.' },
    ],
    ...extra,
  });
  const put = (key: string, payload: unknown, useKey = fullKey) =>
    importCall('PUT', `/posts/${key}`, { key: useKey, body: payload });

  it('creates a trend with its sound and use-by date, from any key that may push posts', async () => {
    const created = await put(
      'WBG-T01',
      body({ kind: 'trend', trendSound: 'One drink sound', trendUseBy: '2099-02-01' }),
      buildKey,
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ kind: 'trend', approvalState: 'not_needed' });
    expect(created.body.message).toContain('Trends');
    const post = await getPost(created.body.postId as string);
    expect(post).toMatchObject({ trendSound: 'One drink sound', trendUseBy: '2099-02-01' });
    expect(post.variants.every((v) => v.status === 'draft' && v.plannedAt === null)).toBe(true);

    const same = await put(
      'WBG-T01',
      body({ kind: 'trend', trendSound: 'One drink sound', trendUseBy: '2099-02-01' }),
    );
    expect(same.body.outcome).toBe('unchanged');
    const read = await importCall('GET', '/posts/WBG-T01', { key: fullKey });
    expect(read.body).toMatchObject({ kind: 'trend', trendSound: 'One drink sound' });
  });

  it('keeps the kind the owner chose when a push leaves kind out', async () => {
    const created = await put('WBG-T02', body());
    expect(created.status).toBe(201);
    expect(created.body.kind).toBe('standard');
    const post = await getPost(created.body.postId as string);
    expect((await savePost(post, { kind: 'trend' })).status).toBe(200);
    const pushed = await put('WBG-T02', body({ title: 'Copy the pig' }));
    expect(pushed.status, JSON.stringify(pushed.body)).toBe(200);
    expect(pushed.body).toMatchObject({ kind: 'trend', approvalState: 'not_needed' });
  });

  it('refuses a use-by date that is not a date', async () => {
    const refused = await put('WBG-T03', body({ kind: 'trend', trendUseBy: 'soon' }));
    expect(refused.status).toBe(400);
  });

  it('does not change the content hash of a post that says nothing about trends', () => {
    const content: HashedContent = {
      brandId: 'b',
      campaign: null,
      title: 'T',
      format: null,
      pillar: '',
      checkNotes: '',
      link: null,
      plannedWeek: null,
      plannedWeekday: null,
      plannedDate: null,
      images: [],
      variants: [{ platform: 'x', accountId: 'a', caption: 'c' }],
    };
    const before = contentHashOf(content);
    expect(
      contentHashOf({
        ...content,
        trend: { kind: undefined, sound: undefined, useBy: undefined },
      }),
    ).toBe(before);
    expect(
      contentHashOf({ ...content, trend: { kind: 'standard', sound: null, useBy: null } }),
    ).toBe(before);
    expect(
      contentHashOf({ ...content, trend: { kind: 'trend', sound: undefined, useBy: undefined } }),
    ).not.toBe(before);
  });
});
