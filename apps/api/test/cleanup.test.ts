import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { VariantStatus } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { ABANDONED_AFTER_MS, PUBLISHED_RETENTION_MS, cleanUpMedia } from '../src/media/cleanup.js';
import { createR2Storage } from '../src/media/storage.js';
import type { MediaStorage } from '../src/media/storage.js';
import {
  attachMedia,
  createBrand,
  createOrganisation,
  createWorkspace,
  mediaIdsOf,
  withDb,
} from './helpers.js';

/** Removing images that are no longer needed, against the real database and R2. */
const NOW = new Date('2030-06-01T12:00:00.000Z');
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const DAY = 24 * 60 * 60 * 1000;

let workspaceId: string;
let brandId: string;
let counter = 0;

async function image(createdAt: Date): Promise<{ id: string; key: string }> {
  const key = `${workspaceId}/${crypto.randomUUID()}.jpg`;
  await env.MEDIA.put(key, new Uint8Array([0xff, 0xd8]));
  const id = await withDb(
    (db) =>
      db
        .insert(schema.mediaAssets)
        .values({
          workspaceId,
          filename: 'a.jpg',
          storageKey: key,
          mimeType: 'image/jpeg',
          fileSize: 2,
          width: 1,
          height: 1,
          createdAt,
        })
        .returning({ id: schema.mediaAssets.id })
        .get().id,
  );
  return { id, key };
}

/** A post using the image, with one variant per given status. */
function post(
  mediaAssetIds: string | readonly string[],
  variants: ReadonlyArray<{ status: VariantStatus; publishedAt?: Date }>,
): Promise<string> {
  return withDb((db) => {
    const postId = db
      .insert(schema.posts)
      .values({ workspaceId, brandId })
      .returning({ id: schema.posts.id })
      .get().id;
    attachMedia(db, postId, typeof mediaAssetIds === 'string' ? [mediaAssetIds] : mediaAssetIds);
    for (const variant of variants) {
      counter += 1;
      const socialAccountId = db
        .insert(schema.socialAccounts)
        .values({ workspaceId, brandId, platform: 'instagram', handle: `cleanup_${counter}` })
        .returning({ id: schema.socialAccounts.id })
        .get().id;
      db.insert(schema.publicationVariants)
        .values({
          workspaceId,
          postId,
          socialAccountId,
          status: variant.status,
          scheduledAt: variant.publishedAt ?? NOW,
          publishedAt: variant.publishedAt ?? null,
        })
        .run();
    }
    return postId;
  });
}

const run = () => withDb((db) => cleanUpMedia(db, createR2Storage(env.MEDIA), NOW));
const stored = async (key: string): Promise<boolean> => (await env.MEDIA.head(key)) !== null;
const recorded = (id: string) =>
  withDb(
    (db) =>
      db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, id)).get() !== undefined,
  );
const mediaOf = (postId: string) => withDb((db) => mediaIdsOf(db, postId));

beforeAll(async () => {
  const organisationId = await createOrganisation('Cleanup');
  workspaceId = await createWorkspace(organisationId, 'Cleanup');
  brandId = await createBrand(workspaceId, 'Cleanup');
});

describe('abandoned uploads', () => {
  it('removes an upload that no post uses after a day, file and record', async () => {
    const old = await image(ago(ABANDONED_AFTER_MS + 1000));
    const result = await run();
    expect(result.abandoned).toBeGreaterThanOrEqual(1);
    expect(await stored(old.key)).toBe(false);
    expect(await recorded(old.id)).toBe(false);
  });

  it('keeps a recent upload, which may still be attached to a post being written', async () => {
    const recent = await image(ago(ABANDONED_AFTER_MS - 60_000));
    await run();
    expect(await stored(recent.key)).toBe(true);
    expect(await recorded(recent.id)).toBe(true);
  });

  it('keeps an old upload that a draft uses', async () => {
    const used = await image(ago(90 * DAY));
    await post(used.id, [{ status: 'draft' }]);
    await run();
    expect(await stored(used.key)).toBe(true);
  });
});

describe('images of published posts', () => {
  const longAgo = ago(PUBLISHED_RETENTION_MS + 1000);

  it('removes the image 30 days after the last variant was published, and detaches it from the post', async () => {
    const asset = await image(ago(60 * DAY));
    const postId = await post(asset.id, [
      { status: 'published', publishedAt: ago(45 * DAY) },
      { status: 'published', publishedAt: longAgo },
    ]);
    const result = await run();
    expect(result.published).toBeGreaterThanOrEqual(1);
    expect(await stored(asset.key)).toBe(false);
    expect(await recorded(asset.id)).toBe(false);
    expect(await mediaOf(postId)).toEqual([]);
  });

  it('counts a deleted variant as finished, and keeps its publish time', async () => {
    const asset = await image(ago(60 * DAY));
    const postId = await post(asset.id, [
      { status: 'deleted', publishedAt: longAgo },
      { status: 'published', publishedAt: longAgo },
      { status: 'cancelled' },
    ]);
    await run();
    expect(await stored(asset.key)).toBe(false);
    expect(await mediaOf(postId)).toEqual([]);

    // A post whose every published variant has been deleted follows the same 30 days.
    const recent = await image(ago(60 * DAY));
    await post(recent.id, [
      { status: 'deleted', publishedAt: ago(PUBLISHED_RETENTION_MS - 60_000) },
    ]);
    await run();
    expect(await stored(recent.key)).toBe(true);
    const old = await image(ago(60 * DAY));
    await post(old.id, [{ status: 'deleted', publishedAt: longAgo }]);
    await run();
    expect(await stored(old.key)).toBe(false);
  });

  it('keeps the image while the last publication is under 30 days old', async () => {
    const asset = await image(ago(60 * DAY));
    await post(asset.id, [
      { status: 'published', publishedAt: longAgo },
      { status: 'published', publishedAt: ago(PUBLISHED_RETENTION_MS - 60_000) },
    ]);
    await run();
    expect(await stored(asset.key)).toBe(true);
  });

  it.each<VariantStatus>(['draft', 'scheduled', 'publishing', 'failed'])(
    'keeps the image while another variant is still %s, however old the published one',
    async (status) => {
      const asset = await image(ago(90 * DAY));
      const postId = await post(asset.id, [
        { status: 'published', publishedAt: ago(80 * DAY) },
        { status },
      ]);
      await run();
      expect(await stored(asset.key)).toBe(true);
      expect(await mediaOf(postId)).toEqual([asset.id]);
    },
  );

  it('ignores cancelled variants when deciding a post is finished', async () => {
    const asset = await image(ago(90 * DAY));
    await post(asset.id, [{ status: 'published', publishedAt: longAgo }, { status: 'cancelled' }]);
    await run();
    expect(await stored(asset.key)).toBe(false);
  });

  it('keeps a post whose variants were all cancelled: nothing was ever published', async () => {
    const asset = await image(ago(90 * DAY));
    await post(asset.id, [{ status: 'cancelled' }]);
    await run();
    expect(await stored(asset.key)).toBe(true);
  });

  it('keeps the image of a post with no variants: it has not been published', async () => {
    const asset = await image(ago(90 * DAY));
    const postId = await post(asset.id, []);
    await run();
    expect(await stored(asset.key)).toBe(true);
    expect(await recorded(asset.id)).toBe(true);
    expect(await mediaOf(postId)).toEqual([asset.id]);
  });

  it('keeps an image shared with a post that is not finished', async () => {
    const asset = await image(ago(90 * DAY));
    await post(asset.id, [{ status: 'published', publishedAt: longAgo }]);
    const other = await post(asset.id, [{ status: 'scheduled' }]);
    await run();
    expect(await stored(asset.key)).toBe(true);
    expect(await mediaOf(other)).toEqual([asset.id]);
  });
});

describe('when storage fails', () => {
  it('keeps the record, so the file is tried again next time', async () => {
    const old = await image(ago(ABANDONED_AFTER_MS + 1000));
    const broken: MediaStorage = {
      put: async () => undefined,
      delete: async () => {
        throw new Error('R2 is unavailable');
      },
      publicUrl: (key) => key,
    };
    await expect(withDb((db) => cleanUpMedia(db, broken, NOW))).rejects.toThrow();
    expect(await recorded(old.id)).toBe(true);
    await run();
    expect(await recorded(old.id)).toBe(false);
  });
});
