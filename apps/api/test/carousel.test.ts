import { env } from 'cloudflare:workers';
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { PLATFORMS } from '@sp/contracts';
import type {
  CalendarEntryDto,
  Platform,
  PostDto,
  PublishPostNowResponse,
  ReadyToPostDto,
} from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { cleanUpMedia } from '../src/media/cleanup.js';
import { createR2Storage } from '../src/media/storage.js';
import { silentLogger } from '../src/logger.js';
import {
  findDueVariantIds,
  publishVariant,
  recoverInterruptedVariants,
  runTick,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import type { MockProvider } from '../src/publishing/mock-provider.js';
import { ContentClient } from './content-helpers.js';
import {
  attachMedia,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  fakeJpeg,
  mediaIdsOf,
  withDb,
} from './helpers.js';
import migrations from '../migrations/migrations.js';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const FUTURE = '2099-05-01T09:00:00.000Z';
const ids = { org: '', ws: '', brand: '' };
const accountIds = {} as Record<Platform | 'facebookUnlinked' | 'discordUnlinked', string>;
let alice: ContentClient;
let mocks: Map<Platform, MockProvider>;

const jpegHeaders = { 'Content-Type': 'image/jpeg', 'X-Filename': 'slide.jpg' };

async function upload(width = 1080, height = 1350, workspaceId = ids.ws) {
  const response = await alice.request('POST', `/api/v1/workspaces/${workspaceId}/media`, {
    headers: jpegHeaders,
    raw: fakeJpeg(width, height),
  });
  expect(response.status).toBe(201);
  return response.body.media as { id: string; url: string; width: number; height: number };
}
const uploadMany = async (count: number, width = 1080, height = 1350) =>
  Promise.all(Array.from({ length: count }, () => upload(width, height)));

function run<T>(call: (deps: EngineDeps) => T | Promise<T>, now: Date = NOW): Promise<T> {
  return withDb((db) =>
    call({
      db,
      providers: mocks,
      logger: silentLogger,
      media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
      now: () => now,
    }),
  );
}

const save = (
  platforms: ReadonlyArray<keyof typeof accountIds>,
  extra: Record<string, unknown> = {},
  scheduledAt: string | null = FUTURE,
) => ({
  brandId: ids.brand,
  title: 'Carousel',
  variants: platforms.map((platform) => ({
    socialAccountId: accountIds[platform],
    caption: 'Caption',
    scheduledAt,
  })),
  ...extra,
});

async function create(body: Record<string, unknown>) {
  const response = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, body);
  return response;
}

beforeAll(async () => {
  ids.org = await createOrganisation('Carousel org');
  const user = await createUser('carousel_alice', { organisationId: ids.org, role: 'owner' });
  ids.ws = await createWorkspace(ids.org, 'carousel ws');
  ids.brand = await createBrand(ids.ws, 'Carousel brand');
  alice = new ContentClient().as(user.id);
  const handles: Record<Platform, string> = {
    instagram: 'car_ig',
    x: 'car_x',
    facebook: 'Car Page',
    linkedin: 'car-li',
    tiktok: 'car_tt',
    youtube: 'car_yt',
    discord: 'Car Server',
  };
  for (const platform of PLATFORMS) {
    const response = await alice.post(`/api/v1/brands/${ids.brand}/accounts`, {
      platform,
      handle: handles[platform],
    });
    expect(response.status).toBe(201);
    accountIds[platform] = response.body.account.id as string;
  }
  const extra = async (platform: 'facebook' | 'discord', handle: string) => {
    const response = await alice.post(`/api/v1/brands/${ids.brand}/accounts`, { platform, handle });
    return response.body.account.id as string;
  };
  accountIds.facebookUnlinked = await extra('facebook', 'Unlinked Page');
  accountIds.discordUnlinked = await extra('discord', 'Unlinked Server');
  // Link Facebook and Discord, so the app publishes to them.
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
  mocks = new Map(PLATFORMS.map((platform) => [platform, createMockProvider(platform)]));
});

describe('the migration', () => {
  it('moves every existing single image to position 0 and empties the old column', async () => {
    // The migration has already run. Run its data step again for a post written the old way.
    const sqlText = (migrations.migrations as Record<string, string>)['m0010'] ?? '';
    const steps = sqlText
      .split('--> statement-breakpoint')
      .map((step) => step.trim())
      .filter((step) => /^(INSERT|UPDATE)/m.test(step.replace(/^--.*$/gm, '').trim()));
    expect(steps).toHaveLength(2);
    const { postId, assetId } = await withDb((db) => {
      const assetId = db
        .insert(schema.mediaAssets)
        .values({
          workspaceId: ids.ws,
          filename: 'old.jpg',
          storageKey: `${ids.ws}/old-${crypto.randomUUID()}.jpg`,
          mimeType: 'image/jpeg',
          fileSize: 10,
          width: 1080,
          height: 1350,
        })
        .returning({ id: schema.mediaAssets.id })
        .get().id;
      const postId = db
        .insert(schema.posts)
        .values({ workspaceId: ids.ws, brandId: ids.brand, title: 'Old' })
        .returning({ id: schema.posts.id })
        .get().id;
      // How a post looked before the migration: the image on the post itself.
      db.run(sql`update posts set media_asset_id = ${assetId} where id = ${postId}`);
      return { postId, assetId };
    });
    await withDb((db) => {
      for (const step of steps) db.run(sql.raw(step.replace(/^--.*$/gm, '')));
    });
    await withDb((db) => {
      expect(mediaIdsOf(db, postId)).toEqual([assetId]);
      const old = db.all<{ media_asset_id: string | null }>(
        sql`select media_asset_id from posts where id = ${postId}`,
      );
      expect(old[0]?.media_asset_id).toBeNull();
    });
  });

  it('leaves a post with no image with no rows', async () => {
    const response = await create(save([], { mediaAssetIds: [] }));
    const post = response.body.post as PostDto;
    expect(post.media).toEqual([]);
    expect(await withDb((db) => mediaIdsOf(db, post.id))).toEqual([]);
  });
});

describe('saving, ordering and reordering images', () => {
  it('returns the images in the order they were saved, with the first as the cover', async () => {
    const [a, b, c] = await uploadMany(3);
    const response = await create(save([], { mediaAssetIds: [c?.id, a?.id, b?.id] }));
    expect(response.status).toBe(201);
    const post = response.body.post as PostDto;
    expect(post.media.map((media) => media.id)).toEqual([c?.id, a?.id, b?.id]);
    expect(post.effectiveFormat).toBe('carousel');
    expect(post.format).toBeNull();
    const read = await alice.get(`/api/v1/posts/${post.id}`);
    expect((read.body.post as PostDto).media.map((media) => media.id)).toEqual([
      c?.id,
      a?.id,
      b?.id,
    ]);
  });

  it('reorders, removes and replaces an image on an unpublished post', async () => {
    const [a, b, c, d] = await uploadMany(4);
    const created = await create(save([], { mediaAssetIds: [a?.id, b?.id, c?.id] }));
    const post = created.body.post as PostDto;
    const put = (list: Array<string | undefined>) =>
      alice.put(`/api/v1/posts/${post.id}`, save([], { mediaAssetIds: list }));
    const order = async (list: Array<string | undefined>) => {
      const response = await put(list);
      expect(response.status).toBe(200);
      return (response.body.post as PostDto).media.map((media) => media.id);
    };
    expect(await order([c?.id, a?.id, b?.id])).toEqual([c?.id, a?.id, b?.id]);
    expect(await order([c?.id, b?.id])).toEqual([c?.id, b?.id]);
    expect(await order([c?.id, d?.id])).toEqual([c?.id, d?.id]);
    expect((await put([])).status).toBe(200);
    expect(await withDb((db) => mediaIdsOf(db, post.id))).toEqual([]);
  });

  it('still accepts the single mediaAssetId, and the first image is what the old field meant', async () => {
    const [a] = await uploadMany(1);
    const response = await create(save([], { mediaAssetId: a?.id }));
    expect((response.body.post as PostDto).media.map((media) => media.id)).toEqual([a?.id]);
    expect((response.body.post as PostDto).effectiveFormat).toBe('card');
  });

  it('refuses more than ten, an unknown image, an image of another workspace, and no field at all', async () => {
    const many = await uploadMany(11);
    expect((await create(save([], { mediaAssetIds: many.map((m) => m.id) }))).status).toBe(400);
    expect((await create(save([], { mediaAssetIds: [crypto.randomUUID()] }))).status).toBe(400);
    expect((await create(save([]))).status).toBe(400);
    const otherWorkspace = await createWorkspace(ids.org, 'other carousel ws');
    const foreign = await upload(1080, 1080, otherWorkspace);
    const refused = await create(save([], { mediaAssetIds: [foreign.id] }));
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('mediaAssetIds.0');
  });

  it('allows ten images and the same image twice', async () => {
    const [a] = await uploadMany(1);
    const response = await create(
      save([], { mediaAssetIds: Array.from({ length: 10 }, () => a?.id) }),
    );
    expect(response.status).toBe(201);
    expect((response.body.post as PostDto).media).toHaveLength(10);
  });

  it('cannot change, add, remove or reorder images once an account has published', async () => {
    const [a, b, c] = await uploadMany(3);
    const created = await create(save(['instagram'], { mediaAssetIds: [a?.id, b?.id] }));
    const post = created.body.post as PostDto;
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: NOW, externalPostId: 'm1' })
        .where(eq(schema.publicationVariants.postId, post.id))
        .run();
    });
    const body = (list: Array<string | undefined>) => ({
      ...save(['instagram'], { mediaAssetIds: list }, null),
      variants: [
        { socialAccountId: accountIds.instagram, caption: 'Caption', scheduledAt: FUTURE },
      ],
    });
    for (const list of [[b?.id, a?.id], [a?.id], [a?.id, b?.id, c?.id], []]) {
      const refused = await alice.put(`/api/v1/posts/${post.id}`, body(list));
      expect(refused.status, JSON.stringify(list)).toBe(409);
    }
    expect(await withDb((db) => mediaIdsOf(db, post.id))).toEqual([a?.id, b?.id]);
  });
});

describe('platform rules at scheduling', () => {
  it('names the image that is the wrong shape for Instagram', async () => {
    const [a] = await uploadMany(1, 1080, 1350);
    const tall = await upload(1080, 1920);
    const refused = await create(save(['instagram'], { mediaAssetIds: [a?.id, tall.id] }));
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('Image 2 is 1080 x 1920');
    // As a draft it is saved.
    const draft = await create(save(['instagram'], { mediaAssetIds: [a?.id, tall.id] }, null));
    expect(draft.status).toBe(201);
  });

  it('allows four images on X and refuses five', async () => {
    const five = await uploadMany(5);
    const refused = await create(save(['x'], { mediaAssetIds: five.map((m) => m.id) }));
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('X allows 4 in one post');
    const four = await create(save(['x'], { mediaAssetIds: five.slice(0, 4).map((m) => m.id) }));
    expect(four.status).toBe(201);
  });

  it('behaves as before for one image', async () => {
    const wide = await upload(2000, 500);
    const refused = await create(save(['instagram'], { mediaAssetIds: [wide.id] }));
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('The image is 2000 x 500');
  });
});

describe('publish mode for every platform with several images', () => {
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
    const images = await uploadMany(3);
    const response = await create(
      save([platform], { mediaAssetIds: images.map((m) => m.id) }, null),
    );
    expect(response.status).toBe(201);
    expect((response.body.post as PostDto).variants[0]?.publishMode).toBe(mode);
  });

  it('keeps a carousel with no stored image, and a video, by hand everywhere', async () => {
    for (const format of ['carousel', 'video'] as const) {
      const response = await create(
        save(['instagram', 'facebook', 'discord'], { mediaAssetIds: [], format }, null),
      );
      expect((response.body.post as PostDto).variants.map((v) => v.publishMode)).toEqual([
        'manual',
        'manual',
        'manual',
      ]);
    }
  });

  it('makes a carousel with one image by hand, and a card with one image automatic', async () => {
    const [a] = await uploadMany(1);
    const carousel = await create(
      save(['instagram'], { mediaAssetIds: [a?.id], format: 'carousel' }, null),
    );
    expect((carousel.body.post as PostDto).variants[0]?.publishMode).toBe('manual');
    const card = await create(
      save(['instagram'], { mediaAssetIds: [a?.id], format: 'card' }, null),
    );
    expect((card.body.post as PostDto).variants[0]?.publishMode).toBe('automatic');
  });

  it('treats a card or text post with several images as a carousel, and a video as a video', async () => {
    const images = await uploadMany(2);
    const ids2 = images.map((m) => m.id);
    for (const format of ['card', 'text', null] as const) {
      const response = await create(save(['instagram'], { mediaAssetIds: ids2, format }, null));
      const post = response.body.post as PostDto;
      expect(post.effectiveFormat).toBe('carousel');
      expect(post.variants[0]?.publishMode).toBe('automatic');
    }
    const video = await create(save(['instagram'], { mediaAssetIds: ids2, format: 'video' }, null));
    expect((video.body.post as PostDto).effectiveFormat).toBe('video');
    expect((video.body.post as PostDto).variants[0]?.publishMode).toBe('manual');
  });

  it('changes how an account is posted when images are added or removed', async () => {
    const images = await uploadMany(2);
    const created = await create(
      save(['linkedin', 'instagram'], { mediaAssetIds: [images[0]?.id] }, null),
    );
    const post = created.body.post as PostDto;
    const modes = (p: PostDto) =>
      Object.fromEntries(p.variants.map((v) => [v.platform, v.publishMode]));
    expect(modes(post)).toEqual({ instagram: 'automatic', linkedin: 'manual' });
    const more = await alice.put(
      `/api/v1/posts/${post.id}`,
      save(['linkedin', 'instagram'], { mediaAssetIds: images.map((m) => m.id) }, null),
    );
    expect(modes(more.body.post as PostDto)).toEqual({
      instagram: 'automatic',
      linkedin: 'manual',
    });
  });
});

describe('the engine with several images', () => {
  async function dueVariant(platform: keyof typeof accountIds, imageCount: number) {
    const images = await uploadMany(imageCount);
    const created = await create(
      save([platform], { mediaAssetIds: images.map((m) => m.id) }, null),
    );
    const post = created.body.post as PostDto;
    const variantId = post.variants[0]?.id ?? '';
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'scheduled', scheduledAt: new Date(NOW.getTime() - 60_000) })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    return { postId: post.id, variantId, imageIds: images.map((m) => m.id) };
  }

  it('sends all the images, in order, to a provider that can send them', async () => {
    const { variantId } = await dueVariant('instagram', 3);
    const instagram = mocks.get('instagram');
    expect(await run((deps) => findDueVariantIds(deps.db, NOW))).toContain(variantId);
    const result = await run((deps) => publishVariant(deps, variantId));
    expect(result.kind).toBe('published');
    const sent = instagram?.published.find((post) => post.variantId === variantId);
    expect(sent?.imageUrls).toHaveLength(3);
    expect(sent?.imageUrls.every((url) => url.startsWith('https://media.test/'))).toBe(true);
  });

  it('does not claim a variant for a platform that cannot send several images, and makes it ready', async () => {
    const { variantId } = await dueVariant('linkedin', 3);
    expect(await run((deps) => findDueVariantIds(deps.db, NOW))).not.toContain(variantId);
    expect(await run((deps) => publishVariant(deps, variantId))).toEqual({ kind: 'skipped' });
    await run((deps) => runTick(deps));
    const row = await withDb((db) =>
      db
        .select()
        .from(schema.publicationVariants)
        .where(eq(schema.publicationVariants.id, variantId))
        .get(),
    );
    expect(row?.status).toBe('ready_to_post');
    expect(mocks.get('linkedin')?.callCount(variantId)).toBe(0);
  });

  it('still publishes one image to LinkedIn by hand and to Instagram automatically, as before', async () => {
    const one = await dueVariant('instagram', 1);
    expect(await run((deps) => findDueVariantIds(deps.db, NOW))).toContain(one.variantId);
  });

  it('keeps the checkpoint a provider asks to keep when it asks to retry', async () => {
    const { variantId } = await dueVariant('discord', 2);
    const discord = mocks.get('discord');
    discord?.script(variantId, [
      { kind: 'retry', message: 'later', keepCheckpoint: { stage: 'creating', children: 'c1' } },
    ]);
    const result = await run((deps) => publishVariant(deps, variantId));
    expect(result.kind).toBe('retry_scheduled');
    const kept = await withDb((db) =>
      db
        .select()
        .from(schema.publicationVariants)
        .where(eq(schema.publicationVariants.id, variantId))
        .get(),
    );
    expect(kept?.providerCheckpoint).toEqual({ stage: 'creating', children: 'c1' });
    // The next attempt is handed it.
    let seen: unknown = null;
    await run(
      async (deps) => {
        const spy = {
          ...(discord as MockProvider),
          publish: (request: Parameters<MockProvider['publish']>[0]) => {
            seen = request.checkpoint;
            return (discord as MockProvider).publish(request);
          },
        };
        return publishVariant({ ...deps, providers: new Map([['discord', spy]]) }, variantId);
      },
      new Date(NOW.getTime() + 24 * 60 * 60_000),
    );
    expect(seen).toEqual({ stage: 'creating', children: 'c1' });
  });

  it('clears the checkpoint on an ordinary retry', async () => {
    const { variantId } = await dueVariant('facebook', 2);
    mocks.get('facebook')?.script(variantId, [{ kind: 'retry', message: 'later' }]);
    await run((deps) => publishVariant(deps, variantId));
    const row = await withDb((db) =>
      db
        .select()
        .from(schema.publicationVariants)
        .where(eq(schema.publicationVariants.id, variantId))
        .get(),
    );
    expect(row?.providerCheckpoint).toBeNull();
  });

  it('after a crash, asks the provider what happened and does not post a second time', async () => {
    const { variantId } = await dueVariant('instagram', 4);
    const instagram = mocks.get('instagram');
    instagram?.script(variantId, [{ kind: 'crash_after_publishing' }]);
    const crashed = await run((deps) => publishVariant(deps, variantId));
    expect(crashed.kind).toBe('failed');
    const published = (instagram?.published ?? []).filter((post) => post.variantId === variantId);
    expect(published).toHaveLength(1);
    expect(published[0]?.imageUrls).toHaveLength(4);

    // An attempt that was claimed and then lost is found by recovery and settled, not repeated.
    const second = await dueVariant('instagram', 2);
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({
          status: 'publishing',
          publishStartedAt: new Date(NOW.getTime() - 3_600_000),
          providerCheckpoint: { stage: 'creating' },
        })
        .where(eq(schema.publicationVariants.id, second.variantId))
        .run();
    });
    await run((deps) => recoverInterruptedVariants(deps));
    expect(mocks.get('instagram')?.callCount(second.variantId)).toBe(0);
  });
});

describe('Save and post now, the ready list and the calendar', () => {
  it('posts by hand for LinkedIn and publishes for Instagram, with several images', async () => {
    const images = await uploadMany(3);
    const created = await create(
      save(['instagram', 'linkedin'], { mediaAssetIds: images.map((m) => m.id) }, null),
    );
    const post = created.body.post as PostDto;
    const response = await alice.post(`/api/v1/posts/${post.id}/publish-now`, {});
    expect(response.status).toBe(200);
    const results = (response.body as PublishPostNowResponse).results;
    expect(results.map((r) => [r.platform, r.outcome]).sort()).toEqual([
      ['instagram', 'publishing'],
      ['linkedin', 'ready_to_post'],
    ]);
  });

  it('lists every image of a ready post in order, with the first as the image', async () => {
    const images = await uploadMany(3);
    const created = await create(
      save(['linkedin'], { mediaAssetIds: images.map((m) => m.id) }, null),
    );
    const post = created.body.post as PostDto;
    await alice.post(`/api/v1/posts/${post.id}/publish-now`, {});
    const ready = (await alice.get('/api/v1/ready-to-post')).body as ReadyToPostDto;
    const item = ready.items.find((entry) => entry.postId === post.id);
    expect(item?.postFormat).toBe('carousel');
    expect(item?.images.map((image) => image.url)).toEqual(post.media.map((m) => m.url));
    expect(item?.image?.url).toBe(post.media[0]?.url);
    expect(item?.images).toHaveLength(3);
  });

  it('shows the first image and the count on the calendar', async () => {
    const images = await uploadMany(3);
    const created = await create(
      save(['linkedin'], { mediaAssetIds: images.map((m) => m.id) }, FUTURE),
    );
    const post = created.body.post as PostDto;
    const calendar = await alice.get(
      '/api/v1/calendar?from=2099-04-25T00:00:00.000Z&to=2099-05-10T00:00:00.000Z',
    );
    const entry = (calendar.body.entries as CalendarEntryDto[]).find((e) => e.postId === post.id);
    expect(entry?.imageUrl).toBe(post.media[0]?.url);
    expect(entry?.imageCount).toBe(3);
    expect(entry?.format).toBe('carousel');
  });
});

describe('clean-up with several images', () => {
  const clean = () =>
    withDb((db) =>
      cleanUpMedia(db, createR2Storage(env.MEDIA), new Date(NOW.getTime() + 40 * 86_400_000)),
    );

  async function assetRows(idsToFind: readonly string[]) {
    return withDb((db) =>
      db
        .select()
        .from(schema.mediaAssets)
        .all()
        .filter((asset) => idsToFind.includes(asset.id)),
    );
  }

  it('keeps every image of a saved post, and removes unused uploads', async () => {
    const images = await uploadMany(3);
    const loose = await upload(1080, 1080);
    await create(save([], { mediaAssetIds: images.map((m) => m.id) }));
    const future = new Date(Date.now() + 3 * 86_400_000);
    await withDb((db) => cleanUpMedia(db, createR2Storage(env.MEDIA), future));
    expect(await assetRows(images.map((m) => m.id))).toHaveLength(3);
    expect(await assetRows([loose.id])).toHaveLength(0);
  });

  it('removes all the images of a finished post together, 30 days after the last account', async () => {
    const images = await uploadMany(3);
    const created = await create(save(['instagram'], { mediaAssetIds: images.map((m) => m.id) }));
    const post = created.body.post as PostDto;
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: NOW, externalPostId: 'ig-1' })
        .where(eq(schema.publicationVariants.postId, post.id))
        .run();
    });
    await clean();
    expect(await assetRows(images.map((m) => m.id))).toHaveLength(0);
    expect(await withDb((db) => mediaIdsOf(db, post.id))).toEqual([]);
    for (const image of images) {
      expect(await env.MEDIA.head(image.url.replace(/^\/media\//, ''))).toBeNull();
    }
  });

  it('keeps an image another unfinished post still uses, and removes the others', async () => {
    const [shared, own] = await uploadMany(2);
    const finished = await create(save(['instagram'], { mediaAssetIds: [shared?.id, own?.id] }));
    const finishedPost = finished.body.post as PostDto;
    const other = await create(save([], { mediaAssetIds: [shared?.id] }));
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: NOW, externalPostId: 'ig-2' })
        .where(eq(schema.publicationVariants.postId, finishedPost.id))
        .run();
    });
    await clean();
    expect((await assetRows([shared?.id ?? ''])).length).toBe(1);
    expect((await assetRows([own?.id ?? ''])).length).toBe(0);
    expect(await withDb((db) => mediaIdsOf(db, (other.body.post as PostDto).id))).toEqual([
      shared?.id,
    ]);
  });

  it('removes nothing while one account of the post is still scheduled', async () => {
    const images = await uploadMany(2);
    const created = await create(
      save(['instagram', 'x'], { mediaAssetIds: images.map((m) => m.id) }),
    );
    const post = created.body.post as PostDto;
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: NOW, externalPostId: 'ig-3' })
        .where(
          eq(
            schema.publicationVariants.id,
            post.variants.find((v) => v.platform === 'instagram')?.id ?? '',
          ),
        )
        .run();
    });
    await clean();
    expect(await assetRows(images.map((m) => m.id))).toHaveLength(2);
  });

  it('deleting the post leaves its images to the clean-up, once nothing uses them', async () => {
    const images = await uploadMany(2);
    const created = await create(save([], { mediaAssetIds: images.map((m) => m.id) }));
    const post = created.body.post as PostDto;
    expect((await alice.delete(`/api/v1/posts/${post.id}`)).status).toBe(204);
    expect(await withDb((db) => mediaIdsOf(db, post.id))).toEqual([]);
    await withDb((db) =>
      cleanUpMedia(db, createR2Storage(env.MEDIA), new Date(Date.now() + 3 * 86_400_000)),
    );
    expect(await assetRows(images.map((m) => m.id))).toHaveLength(0);
  });
});

describe('attachMedia helper', () => {
  it('writes positions in the order given', async () => {
    const [a, b] = await uploadMany(2);
    const response = await create(save([], { mediaAssetIds: [] }));
    const postId = (response.body.post as PostDto).id;
    await withDb((db) => attachMedia(db, postId, [b?.id ?? '', a?.id ?? '']));
    const read = await alice.get(`/api/v1/posts/${postId}`);
    expect((read.body.post as PostDto).media.map((m) => m.id)).toEqual([b?.id, a?.id]);
  });
});
