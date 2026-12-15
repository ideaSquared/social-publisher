import { and, eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { PLATFORMS } from '@sp/contracts';
import type {
  CalendarEntryDto,
  Platform,
  PostDto,
  PostFormat,
  ReadyToPostDto,
} from '@sp/contracts';
import {
  variantIsAutomatic,
  variantIsManual,
  variantModeOf,
} from '../src/accounts/publish-mode.js';
import { schema } from '../src/db/index.js';
import { ContentClient } from './content-helpers.js';
import {
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  fakeJpeg,
  withDb,
} from './helpers.js';
import { storeVideo } from './video-helpers.js';
import type { StoredVideoFacts } from './video-helpers.js';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const FUTURE = '2099-05-01T09:00:00.000Z';
const ids = { org: '', ws: '', brand: '', otherWs: '' };
const accountIds = {} as Record<Platform | 'facebookUnlinked' | 'discordUnlinked', string>;
let alice: ContentClient;

async function image(workspaceId = ids.ws) {
  const response = await alice.request('POST', `/api/v1/workspaces/${workspaceId}/media`, {
    headers: { 'Content-Type': 'image/jpeg', 'X-Filename': 'cover.jpg' },
    raw: fakeJpeg(1080, 1920),
  });
  expect(response.status).toBe(201);
  return response.body.media as { id: string; url: string };
}

const save = (
  platforms: ReadonlyArray<keyof typeof accountIds>,
  extra: Record<string, unknown> = {},
  scheduledAt: string | null = FUTURE,
) => ({
  brandId: ids.brand,
  title: 'Reel',
  variants: platforms.map((platform) => ({
    socialAccountId: accountIds[platform],
    caption: 'Caption',
    scheduledAt,
  })),
  ...extra,
});

const create = (body: Record<string, unknown>) =>
  alice.post(`/api/v1/workspaces/${ids.ws}/posts`, body);

beforeAll(async () => {
  ids.org = await createOrganisation('Video org');
  const user = await createUser('video_alice', { organisationId: ids.org, role: 'owner' });
  ids.ws = await createWorkspace(ids.org, 'video ws');
  ids.otherWs = await createWorkspace(ids.org, 'other video ws');
  ids.brand = await createBrand(ids.ws, 'Video brand');
  alice = new ContentClient().as(user.id);
  const handles: Record<Platform, string> = {
    instagram: 'vid_ig',
    x: 'vid_x',
    facebook: 'Vid Page',
    linkedin: 'vid-li',
    tiktok: 'vid_tt',
    youtube: 'vid_yt',
    discord: 'Vid Server',
  };
  for (const platform of PLATFORMS) {
    const response = await alice.post(`/api/v1/brands/${ids.brand}/accounts`, {
      platform,
      handle: handles[platform],
    });
    accountIds[platform] = response.body.account.id as string;
  }
  const extra = async (platform: 'facebook' | 'discord', handle: string) =>
    (await alice.post(`/api/v1/brands/${ids.brand}/accounts`, { platform, handle })).body.account
      .id as string;
  accountIds.facebookUnlinked = await extra('facebook', 'Unlinked Page');
  accountIds.discordUnlinked = await extra('discord', 'Unlinked Server');
  await withDb((db) => {
    const connectionId = crypto.randomUUID();
    db.insert(schema.metaConnections)
      .values({
        id: connectionId,
        organisationId: ids.org,
        tokenCiphertext: 'x',
        expiresAt: new Date('2099-01-01T00:00:00Z'),
      })
      .run();
    db.update(schema.socialAccounts)
      .set({ platformAccountId: '99001', metaConnectionId: connectionId })
      .where(eq(schema.socialAccounts.id, accountIds.facebook))
      .run();
    db.update(schema.socialAccounts)
      .set({ discordWebhookCiphertext: 'cipher' })
      .where(eq(schema.socialAccounts.id, accountIds.discord))
      .run();
  });
});

describe('an image path never takes a video, and a video path never takes an image', () => {
  it('refuses a video where images are expected, in mediaAssetIds and in mediaAssetId', async () => {
    const video = await storeVideo(ids.ws);
    for (const body of [{ mediaAssetIds: [video.id] }, { mediaAssetId: video.id }]) {
      const refused = await create(save([], body));
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain('That file is a video, not an image');
    }
    const photo = await image();
    const mixed = await create(save([], { mediaAssetIds: [photo.id, video.id] }));
    expect(mixed.status).toBe(400);
    expect(JSON.stringify(mixed.body)).toContain('mediaAssetIds.1');
  });

  it('refuses an image as the video, a video as the cover, and a cover from another workspace', async () => {
    const photo = await image();
    const video = await storeVideo(ids.ws);
    const asVideo = await create(save([], { videoAssetId: photo.id }));
    expect(asVideo.status).toBe(400);
    expect(JSON.stringify(asVideo.body)).toContain('That file is an image, not a video');
    const asCover = await create(save([], { videoAssetId: video.id, coverMediaAssetId: video.id }));
    expect(asCover.status).toBe(400);
    expect(JSON.stringify(asCover.body)).toContain('coverMediaAssetId');
    const foreign = await image(ids.otherWs);
    const foreignCover = await create(
      save([], { videoAssetId: video.id, coverMediaAssetId: foreign.id }),
    );
    expect(foreignCover.status).toBe(400);
    const foreignVideo = await storeVideo(ids.otherWs);
    expect((await create(save([], { videoAssetId: foreignVideo.id }))).status).toBe(400);
  });

  it('refuses images and a video together, and a cover with no video', async () => {
    const photo = await image();
    const video = await storeVideo(ids.ws);
    const both = await create(save([], { mediaAssetIds: [photo.id], videoAssetId: video.id }));
    expect(both.status).toBe(400);
    expect(JSON.stringify(both.body)).toContain('images or a video, not both');
    const lone = await create(save([], { mediaAssetIds: [], coverMediaAssetId: photo.id }));
    expect(lone.status).toBe(400);
  });
});

describe('a post with a video', () => {
  it('has the video and its cover, no images, and is a video whatever format was chosen', async () => {
    const cover = await image();
    const video = await storeVideo(ids.ws, { durationMs: 32_000 });
    const created = await create(
      save([], { videoAssetId: video.id, coverMediaAssetId: cover.id, format: 'card' }, null),
    );
    expect(created.status).toBe(201);
    const post = created.body.post as PostDto;
    expect(post.media).toEqual([]);
    expect(post.effectiveFormat).toBe('video');
    expect(post.format).toBe('card');
    expect(post.video).toMatchObject({
      id: video.id,
      url: `/media/${video.storageKey}`,
      durationMs: 32_000,
      width: 1080,
      height: 1920,
      fileSize: 5_000_000,
      cover: { id: cover.id },
    });
    const read = (await alice.get(`/api/v1/posts/${post.id}`)).body.post as PostDto;
    expect(read.video?.id).toBe(video.id);
    const rows = await withDb((db) =>
      db
        .select({ id: schema.postMedia.mediaAssetId, role: schema.postMedia.role })
        .from(schema.postMedia)
        .where(eq(schema.postMedia.postId, post.id))
        .orderBy(schema.postMedia.position)
        .all(),
    );
    expect(rows).toEqual([
      { id: video.id, role: 'video' },
      { id: cover.id, role: 'cover' },
    ]);
  });

  it("uses the video's own cover when none is sent, and no cover when null is sent", async () => {
    const own = await image();
    const video = await storeVideo(ids.ws, { coverMediaAssetId: own.id });
    const inherited = (await create(save([], { videoAssetId: video.id }, null))).body
      .post as PostDto;
    expect(inherited.video?.cover?.id).toBe(own.id);
    const bare = (await create(save([], { videoAssetId: video.id, coverMediaAssetId: null }, null)))
      .body.post as PostDto;
    expect(bare.video?.cover).toBeNull();
  });

  it('switches between images and a video, each save replacing the other', async () => {
    const photo = await image();
    const video = await storeVideo(ids.ws);
    const post = (await create(save([], { mediaAssetIds: [photo.id] }, null))).body.post as PostDto;
    const toVideo = (
      await alice.put(`/api/v1/posts/${post.id}`, save([], { videoAssetId: video.id }, null))
    ).body.post as PostDto;
    expect(toVideo.media).toEqual([]);
    expect(toVideo.video?.id).toBe(video.id);
    const back = (
      await alice.put(`/api/v1/posts/${post.id}`, save([], { mediaAssetIds: [photo.id] }, null))
    ).body.post as PostDto;
    expect(back.video).toBeNull();
    expect(back.media.map((media) => media.id)).toEqual([photo.id]);
    const none = (
      await alice.put(`/api/v1/posts/${post.id}`, save([], { mediaAssetIds: [] }, null))
    ).body.post as PostDto;
    expect(none.video).toBeNull();
    expect(none.media).toEqual([]);
  });

  it('keeps its cover when a save leaves the cover out', async () => {
    const cover = await image();
    const video = await storeVideo(ids.ws);
    const post = (
      await create(save([], { videoAssetId: video.id, coverMediaAssetId: cover.id }, null))
    ).body.post as PostDto;
    const again = (
      await alice.put(`/api/v1/posts/${post.id}`, save([], { videoAssetId: video.id }, null))
    ).body.post as PostDto;
    expect(again.video?.cover?.id).toBe(cover.id);
  });
});

describe('who posts a video: the predicate for every platform and every kind of content', () => {
  it.each([
    ['instagram', 'automatic'],
    ['facebook', 'automatic'],
    ['discord', 'automatic'],
    ['facebookUnlinked', 'manual'],
    ['discordUnlinked', 'manual'],
    ['x', 'manual'],
    ['linkedin', 'manual'],
    ['tiktok', 'manual'],
    ['youtube', 'manual'],
  ] as const)('%s is %s', async (platform, mode) => {
    const video = await storeVideo(ids.ws);
    const response = await create(save([platform], { videoAssetId: video.id }, null));
    expect(response.status).toBe(201);
    expect((response.body.post as PostDto).variants[0]?.publishMode).toBe(mode);
  });

  it('keeps a video format with no video stored by hand, everywhere', async () => {
    const response = await create(
      save(['instagram', 'facebook', 'discord'], { mediaAssetIds: [], format: 'video' }, null),
    );
    expect((response.body.post as PostDto).variants.map((v) => v.publishMode)).toEqual([
      'manual',
      'manual',
      'manual',
    ]);
  });

  it('agrees between the TypeScript rule and both database conditions, for every platform and every content', async () => {
    const photo = await image();
    const cover = await image();
    const video = await storeVideo(ids.ws);
    const contents: ReadonlyArray<{
      readonly name: string;
      readonly format: PostFormat | null;
      readonly images: number;
      readonly video: boolean;
    }> = [
      { name: 'text', format: null, images: 0, video: false },
      { name: 'card', format: null, images: 1, video: false },
      { name: 'carousel', format: null, images: 3, video: false },
      { name: 'empty carousel', format: 'carousel', images: 0, video: false },
      { name: 'one-image carousel', format: 'carousel', images: 1, video: false },
      { name: 'video format, no video', format: 'video', images: 0, video: false },
      { name: 'video format, images', format: 'video', images: 2, video: false },
      { name: 'video', format: null, images: 0, video: true },
      { name: 'video, card format', format: 'card', images: 0, video: true },
      { name: 'video, carousel format', format: 'carousel', images: 0, video: true },
      { name: 'video, video format', format: 'video', images: 0, video: true },
    ];
    const accounts = [...PLATFORMS, 'facebookUnlinked', 'discordUnlinked'] as const;
    const mismatches: string[] = [];
    await withDb((db) => {
      for (const content of contents) {
        const post = db
          .insert(schema.posts)
          .values({
            workspaceId: ids.ws,
            brandId: ids.brand,
            title: content.name,
            format: content.format,
          })
          .returning()
          .get();
        if (content.video) {
          db.insert(schema.postMedia)
            .values([
              { postId: post.id, mediaAssetId: video.id, position: 0, role: 'video' },
              { postId: post.id, mediaAssetId: cover.id, position: 1, role: 'cover' },
            ])
            .run();
        }
        for (let position = 0; position < content.images; position += 1) {
          db.insert(schema.postMedia)
            .values({ postId: post.id, mediaAssetId: photo.id, position, role: 'image' })
            .run();
        }
        for (const key of accounts) {
          const variant = db
            .insert(schema.publicationVariants)
            .values({
              workspaceId: ids.ws,
              postId: post.id,
              socialAccountId: accountIds[key],
              caption: 'c',
            })
            .returning()
            .get();
          const account = db
            .select()
            .from(schema.socialAccounts)
            .where(eq(schema.socialAccounts.id, accountIds[key]))
            .get();
          if (account === undefined) throw new Error('no account');
          const expected = variantModeOf(
            account,
            content.format,
            content.images,
            null,
            content.video,
          );
          const automatic =
            db
              .select({ id: schema.publicationVariants.id })
              .from(schema.publicationVariants)
              .where(and(eq(schema.publicationVariants.id, variant.id), variantIsAutomatic(db)))
              .get() !== undefined;
          const manual =
            db
              .select({ id: schema.publicationVariants.id })
              .from(schema.publicationVariants)
              .where(and(eq(schema.publicationVariants.id, variant.id), variantIsManual(db)))
              .get() !== undefined;
          if (automatic !== (expected === 'automatic') || manual !== (expected === 'manual')) {
            mismatches.push(
              `${content.name} on ${key}: expected ${expected}, sql ${automatic}/${manual}`,
            );
          }
        }
      }
    });
    expect(mismatches).toEqual([]);
  });
});

describe('platform video rules at scheduling', () => {
  const video = (facts: Partial<StoredVideoFacts>) => storeVideo(ids.ws, facts);

  it('says what is wrong with an Instagram video and how to fix the index, with the ffmpeg flag', async () => {
    const stored = await video({ fastStart: false });
    const refused = await create(save(['instagram'], { videoAssetId: stored.id }));
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('-movflags +faststart');
    expect(JSON.stringify(refused.body)).toContain('moov');
    // As a draft it is saved, with the same video.
    expect((await create(save(['instagram'], { videoAssetId: stored.id }, null))).status).toBe(201);
    // With the index at the start it is accepted.
    const fine = await video({ fastStart: true });
    expect((await create(save(['instagram'], { videoAssetId: fine.id }))).status).toBe(201);
  });

  it('applies the Facebook length and shape limits to a linked Page only', async () => {
    const long = await video({ durationMs: 120_000 });
    const refused = await create(save(['facebook'], { videoAssetId: long.id }));
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('at most 90 seconds');
    // An unlinked Page is posted by hand: the person decides.
    expect((await create(save(['facebookUnlinked'], { videoAssetId: long.id }))).status).toBe(201);
    const wide = await video({ width: 1920, height: 1080 });
    const tooWide = await create(save(['facebook'], { videoAssetId: wide.id }));
    expect(tooWide.status).toBe(422);
    expect(JSON.stringify(tooWide.body)).toContain('must be tall (9:16)');
  });

  it('does not block on a value it could not read, such as the frame rate or the sound format', async () => {
    const unknown = await video({ frameRate: null, audioCodec: null });
    expect(
      (await create(save(['instagram', 'facebook'], { videoAssetId: unknown.id }))).status,
    ).toBe(201);
  });

  it('refuses a frame rate it did read that the platform does not take', async () => {
    const slow = await video({ frameRate: 15 });
    const refused = await create(save(['instagram'], { videoAssetId: slow.id }));
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('15 frames per second');
  });

  it('applies TikTok length to a video that is posted by hand there', async () => {
    const long = await video({ durationMs: 11 * 60 * 1000 });
    const refused = await create(save(['tiktok'], { videoAssetId: long.id }));
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('TikTok allows up to 10 minutes');
  });

  it('keeps room in a Discord caption for the link to a video too big to attach', async () => {
    const big = await video({ fileSize: 30 * 1024 * 1024 });
    const body = { videoAssetId: big.id };
    const longCaption = 'x'.repeat(1950);
    const refused = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
      ...save(['discord'], body),
      variants: [
        { socialAccountId: accountIds.discord, caption: longCaption, scheduledAt: FUTURE },
      ],
    });
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('the link to the video takes about 120');
    const small = await video({ fileSize: 5 * 1024 * 1024 });
    const fine = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
      ...save(['discord'], { videoAssetId: small.id }),
      variants: [
        { socialAccountId: accountIds.discord, caption: longCaption, scheduledAt: FUTURE },
      ],
    });
    expect(fine.status).toBe(201);
  });
});

describe('locking after publishing', () => {
  it('cannot change the video, its cover, or swap it for images once an account has published', async () => {
    const cover = await image();
    const otherCover = await image();
    const video = await storeVideo(ids.ws);
    const other = await storeVideo(ids.ws);
    const photo = await image();
    const created = await create(
      save(['instagram'], { videoAssetId: video.id, coverMediaAssetId: cover.id }),
    );
    const post = created.body.post as PostDto;
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: NOW, externalPostId: 'm1' })
        .where(eq(schema.publicationVariants.postId, post.id))
        .run();
    });
    const same = save(['instagram'], { videoAssetId: video.id, coverMediaAssetId: cover.id });
    for (const body of [
      save(['instagram'], { videoAssetId: other.id, coverMediaAssetId: cover.id }),
      save(['instagram'], { videoAssetId: video.id, coverMediaAssetId: otherCover.id }),
      save(['instagram'], { videoAssetId: video.id, coverMediaAssetId: null }),
      save(['instagram'], { mediaAssetIds: [photo.id] }),
      save(['instagram'], { mediaAssetIds: [] }),
    ]) {
      const refused = await alice.put(`/api/v1/posts/${post.id}`, body);
      expect(refused.status, JSON.stringify(body)).toBe(409);
    }
    expect((await alice.put(`/api/v1/posts/${post.id}`, same)).status).toBe(200);
    const rows = await withDb((db) =>
      db
        .select({ id: schema.postMedia.mediaAssetId })
        .from(schema.postMedia)
        .where(eq(schema.postMedia.postId, post.id))
        .all(),
    );
    expect(rows.map((row) => row.id).sort()).toEqual([video.id, cover.id].sort());
  });
});

describe('a reel the platform is still processing', () => {
  async function processing() {
    const video = await storeVideo(ids.ws);
    const post = (await create(save(['instagram'], { videoAssetId: video.id }))).body
      .post as PostDto;
    const variantId = post.variants[0]?.id ?? '';
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ processingStartedAt: NOW, providerCheckpoint: { stage: 'container' } })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    return { post, variantId };
  }

  it('cannot be cancelled, published again, or changed, because it may go public by itself', async () => {
    const { post, variantId } = await processing();
    const cancel = await alice.post(`/api/v1/variants/${variantId}/cancel`);
    expect(cancel.status).toBe(409);
    expect(JSON.stringify(cancel.body)).toContain('already processing this video');
    expect((await alice.post(`/api/v1/variants/${variantId}/publish-now`, {})).status).toBe(409);
    const now = await alice.post(`/api/v1/posts/${post.id}/publish-now`, {});
    expect(JSON.stringify(now.body)).toContain('still processing this video');
    const changed = await alice.put(`/api/v1/posts/${post.id}`, {
      ...save(['instagram'], { videoAssetId: post.video?.id }),
      variants: [{ socialAccountId: accountIds.instagram, caption: 'Other', scheduledAt: FUTURE }],
    });
    expect(changed.status).toBe(409);
    const row = await withDb((db) =>
      db
        .select()
        .from(schema.publicationVariants)
        .where(eq(schema.publicationVariants.id, variantId))
        .get(),
    );
    expect(row?.status).toBe('scheduled');
    expect(row?.providerCheckpoint).toEqual({ stage: 'container' });
  });
});

describe('where the post shows up', () => {
  it('lists a video on Ready to post for an account posted by hand, with its cover', async () => {
    const cover = await image();
    const video = await storeVideo(ids.ws, { durationMs: 41_000, filename: 'Launch.mp4' });
    const post = (
      await create(save(['tiktok'], { videoAssetId: video.id, coverMediaAssetId: cover.id }, null))
    ).body.post as PostDto;
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'ready_to_post', scheduledAt: new Date(NOW.getTime() - 60_000) })
        .where(eq(schema.publicationVariants.postId, post.id))
        .run();
    });
    const list = (await alice.get('/api/v1/ready-to-post')).body as ReadyToPostDto;
    const item = list.items.find((entry) => entry.postId === post.id);
    expect(item?.postFormat).toBe('video');
    expect(item?.images).toEqual([]);
    expect(item?.image).toBeNull();
    expect(item?.video).toMatchObject({
      url: `/media/${video.storageKey}`,
      filename: 'Launch.mp4',
      durationMs: 41_000,
      mimeType: 'video/mp4',
      cover: { url: cover.url },
    });
  });

  it('puts a video on the calendar with its cover as the picture, and no cover as none', async () => {
    const cover = await image();
    const withCover = await storeVideo(ids.ws);
    const bare = await storeVideo(ids.ws);
    const first = (
      await create(save(['instagram'], { videoAssetId: withCover.id, coverMediaAssetId: cover.id }))
    ).body.post as PostDto;
    const second = (await create(save(['instagram'], { videoAssetId: bare.id }))).body
      .post as PostDto;
    const response = await alice.get(
      `/api/v1/calendar?from=2099-04-01T00:00:00.000Z&to=2099-05-10T00:00:00.000Z&workspaceId=${ids.ws}`,
    );
    const entries = response.body.entries as CalendarEntryDto[];
    const one = entries.find((entry) => entry.postId === first.id);
    const two = entries.find((entry) => entry.postId === second.id);
    expect(one).toMatchObject({
      hasVideo: true,
      imageCount: 0,
      format: 'video',
      imageUrl: cover.url,
    });
    expect(two).toMatchObject({ hasVideo: true, imageCount: 0, format: 'video', imageUrl: null });
  });

  it('checks the platform rules again when a held post is approved', async () => {
    const stored = await storeVideo(ids.ws, { fastStart: false });
    const held = (
      await create(save(['instagram'], { videoAssetId: stored.id, holdForApproval: true }))
    ).body.post as PostDto;
    const refused = await alice.post(`/api/v1/posts/${held.id}/approve`, {});
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('-movflags +faststart');
  });

  it('refuses to mark an Instagram video as posted by hand, because the app posts it', async () => {
    const stored = await storeVideo(ids.ws);
    const post = (await create(save(['instagram'], { videoAssetId: stored.id }, null))).body
      .post as PostDto;
    const variantId = post.variants[0]?.id ?? '';
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'ready_to_post' })
        .where(inArray(schema.publicationVariants.id, [variantId]))
        .run();
    });
    const refused = await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {});
    expect(refused.status).toBe(409);
  });
});
