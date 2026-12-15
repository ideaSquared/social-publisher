import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { VariantStatus } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { ABANDONED_AFTER_MS, PUBLISHED_RETENTION_MS, cleanUpMedia } from '../src/media/cleanup.js';
import { createR2Storage } from '../src/media/storage.js';
import { createR2VideoStorage } from '../src/media/video-storage.js';
import { cleanUpVideoUploads, startVideoUpload } from '../src/media/video-uploads.js';
import { createBrand, createOrganisation, createWorkspace, withDb } from './helpers.js';

/** Removing videos and covers, through the post-media relation, against the real database and R2. */
const NOW = new Date('2030-06-01T12:00:00.000Z');
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const DAY = 24 * 60 * 60 * 1000;

let workspaceId: string;
let brandId: string;
let counter = 0;

interface Stored {
  readonly id: string;
  readonly key: string;
}

async function asset(kind: 'image' | 'video', createdAt: Date, coverId?: string): Promise<Stored> {
  const key = `${workspaceId}/${crypto.randomUUID()}.${kind === 'video' ? 'mp4' : 'jpg'}`;
  await env.MEDIA.put(key, new Uint8Array([1, 2, 3]));
  const id = await withDb(
    (db) =>
      db
        .insert(schema.mediaAssets)
        .values({
          workspaceId,
          filename: kind === 'video' ? 'a.mp4' : 'a.jpg',
          storageKey: key,
          mimeType: kind === 'video' ? 'video/mp4' : 'image/jpeg',
          fileSize: 3,
          width: 1080,
          height: 1920,
          kind,
          ...(kind === 'video'
            ? { durationMs: 10_000, videoCodec: 'avc1', fastStart: true, hasAudio: true }
            : {}),
          ...(coverId === undefined ? {} : { coverMediaAssetId: coverId }),
          createdAt,
        })
        .returning({ id: schema.mediaAssets.id })
        .get().id,
  );
  return { id, key };
}

/** A post holding the video and its cover, with one variant per given status. */
function videoPost(
  video: Stored,
  cover: Stored | undefined,
  variants: ReadonlyArray<{ status: VariantStatus; publishedAt?: Date }>,
): Promise<string> {
  return withDb((db) => {
    const postId = db
      .insert(schema.posts)
      .values({ workspaceId, brandId })
      .returning({ id: schema.posts.id })
      .get().id;
    db.insert(schema.postMedia)
      .values({ postId, mediaAssetId: video.id, position: 0, role: 'video' })
      .run();
    if (cover !== undefined) {
      db.insert(schema.postMedia)
        .values({ postId, mediaAssetId: cover.id, position: 1, role: 'cover' })
        .run();
    }
    for (const variant of variants) {
      counter += 1;
      const socialAccountId = db
        .insert(schema.socialAccounts)
        .values({ workspaceId, brandId, platform: 'tiktok', handle: `cleanup_video_${counter}` })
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
const rowsOf = (postId: string) =>
  withDb((db) =>
    db.select().from(schema.postMedia).where(eq(schema.postMedia.postId, postId)).all(),
  );

beforeAll(async () => {
  const organisationId = await createOrganisation('Cleanup video');
  workspaceId = await createWorkspace(organisationId, 'Cleanup video');
  brandId = await createBrand(workspaceId, 'Cleanup video');
});

describe('unused videos and covers', () => {
  it('removes a video that no post uses after a day, file and record', async () => {
    const old = await asset('video', ago(ABANDONED_AFTER_MS + 1000));
    await run();
    expect(await stored(old.key)).toBe(false);
    expect(await recorded(old.id)).toBe(false);
  });

  it('keeps a recent video, which may still be attached to a post being written', async () => {
    const recent = await asset('video', ago(ABANDONED_AFTER_MS - 60_000));
    await run();
    expect(await stored(recent.key)).toBe(true);
  });

  it('keeps an old video and its cover while a draft uses them, however old', async () => {
    const cover = await asset('image', ago(90 * DAY));
    const video = await asset('video', ago(90 * DAY), cover.id);
    await videoPost(video, cover, [{ status: 'draft' }]);
    await run();
    expect(await stored(video.key)).toBe(true);
    expect(await stored(cover.key)).toBe(true);
  });

  it('keeps a cover the post chose even when the video was uploaded with another one', async () => {
    const own = await asset('image', ago(90 * DAY));
    const chosen = await asset('image', ago(90 * DAY));
    const video = await asset('video', ago(90 * DAY), own.id);
    await videoPost(video, chosen, [{ status: 'scheduled' }]);
    await run();
    expect(await stored(video.key)).toBe(true);
    expect(await stored(chosen.key)).toBe(true);
    // The video's own cover is kept for as long as the video exists.
    expect(await stored(own.key)).toBe(true);
  });

  it('removes a video that was attached and then detached, with its cover, once a day old', async () => {
    const cover = await asset('image', ago(2 * DAY));
    const video = await asset('video', ago(2 * DAY), cover.id);
    const postId = await videoPost(video, cover, [{ status: 'draft' }]);
    await withDb((db) => {
      db.delete(schema.postMedia).where(eq(schema.postMedia.postId, postId)).run();
    });
    await run();
    // The video goes first, and its cover is then unused and goes with the next run.
    expect(await stored(video.key)).toBe(false);
    await run();
    expect(await stored(cover.key)).toBe(false);
  });
});

describe('videos of published posts', () => {
  const longAgo = ago(PUBLISHED_RETENTION_MS + 1000);

  it('removes the video and its cover 30 days after the last account published, and detaches them', async () => {
    const cover = await asset('image', ago(60 * DAY));
    const video = await asset('video', ago(60 * DAY), cover.id);
    const postId = await videoPost(video, cover, [
      { status: 'published', publishedAt: ago(45 * DAY) },
      { status: 'published', publishedAt: longAgo },
    ]);
    await run();
    expect(await stored(video.key)).toBe(false);
    expect(await stored(cover.key)).toBe(false);
    expect(await recorded(video.id)).toBe(false);
    expect(await recorded(cover.id)).toBe(false);
    expect(await rowsOf(postId)).toEqual([]);
  });

  it('keeps the video until the last account has published for 30 days', async () => {
    const video = await asset('video', ago(60 * DAY));
    await videoPost(video, undefined, [
      { status: 'published', publishedAt: longAgo },
      { status: 'published', publishedAt: ago(PUBLISHED_RETENTION_MS - DAY) },
    ]);
    await run();
    expect(await stored(video.key)).toBe(true);
  });

  it('keeps the video while any account is still waiting, or ready to be posted by hand', async () => {
    for (const status of ['scheduled', 'ready_to_post', 'draft', 'failed'] as const) {
      const video = await asset('video', ago(60 * DAY));
      await videoPost(video, undefined, [
        { status: 'published', publishedAt: longAgo },
        { status },
      ]);
      await run();
      expect(await stored(video.key), status).toBe(true);
    }
  });

  it('keeps a video that another post which is not finished also uses', async () => {
    const video = await asset('video', ago(60 * DAY));
    const finished = await videoPost(video, undefined, [
      { status: 'published', publishedAt: longAgo },
    ]);
    const waiting = await videoPost(video, undefined, [{ status: 'scheduled' }]);
    await run();
    expect(await stored(video.key)).toBe(true);
    // The finished post keeps its row, because the file is still used.
    expect(await rowsOf(finished)).toHaveLength(1);
    expect(await rowsOf(waiting)).toHaveLength(1);
  });

  it('keeps an image that a video outside the clean-up names as its cover', async () => {
    const cover = await asset('image', ago(60 * DAY));
    const shared = await asset('video', ago(60 * DAY), cover.id);
    // A post finished long ago uses the cover as its own cover; another video still names it.
    const other = await asset('video', ago(60 * DAY), cover.id);
    await videoPost(shared, undefined, [{ status: 'scheduled' }]);
    await videoPost(other, cover, [{ status: 'published', publishedAt: longAgo }]);
    await run();
    expect(await stored(other.key)).toBe(false);
    expect(await stored(shared.key)).toBe(true);
    expect(await stored(cover.key)).toBe(true);
  });

  it('counts a deleted variant as published, from the time it was published', async () => {
    const video = await asset('video', ago(60 * DAY));
    await videoPost(video, undefined, [{ status: 'deleted', publishedAt: longAgo }]);
    await run();
    expect(await stored(video.key)).toBe(false);
  });
});

describe('abandoned multipart uploads', () => {
  it('are still aborted after a day, and a video attached to a post is not touched by that', async () => {
    const attached = await asset('video', ago(90 * DAY));
    await videoPost(attached, undefined, [{ status: 'scheduled' }]);
    const videoStorage = createR2VideoStorage(env.MEDIA);
    const uploadId = await withDb(async (db) => {
      const started = await startVideoUpload(
        { db, storage: videoStorage },
        {
          workspaceId,
          uploadedBy: null,
          filename: 'half.mp4',
          fileSize: 10 * 1024 * 1024,
          mimeType: 'video/mp4',
        },
      );
      if (started.kind !== 'started') throw new Error('not started');
      db.update(schema.mediaUploads)
        .set({ updatedAt: ago(25 * 60 * 60 * 1000) })
        .where(eq(schema.mediaUploads.id, started.upload.id))
        .run();
      return started.upload.id;
    });
    const result = await withDb((db) => cleanUpVideoUploads({ db, storage: videoStorage }, NOW));
    expect(result.aborted).toBeGreaterThanOrEqual(1);
    const left = await withDb((db) =>
      db.select().from(schema.mediaUploads).where(eq(schema.mediaUploads.id, uploadId)).get(),
    );
    expect(left).toBeUndefined();
    await run();
    expect(await stored(attached.key)).toBe(true);
  });
});
