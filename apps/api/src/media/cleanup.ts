import { and, eq, isNull, lt, notExists, sql } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { MediaStorage } from './storage.js';

const { mediaAssets, posts, postMedia, publicationVariants } = schema;

/** An upload never attached to a saved post is removed after this long. */
export const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;
/** A post's images, or its video and cover, are removed this long after the last account it was going to has published. */
export const PUBLISHED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** At most this many files are removed in one run, so a run stays short. */
const BATCH = 50;

export interface CleanupResult {
  readonly abandoned: number;
  readonly published: number;
}

/**
 * Removes images and videos that are no longer needed, so storage only holds what is queued plus
 * the last month. A platform keeps its own copy of what it published, so the original is not
 * needed after that. A post's media is whatever its `post_media` rows name: its images, or its
 * video and its cover. Every rule below treats those rows alike.
 *
 * - Abandoned: uploaded more than a day ago and not used by any post (as an image, video or
 *   cover). A video's own cover is kept for as long as the video exists. Unfinished multipart
 *   uploads are not here: `cleanUpVideoUploads` aborts them.
 * - Published: every variant of the post is published, cancelled or deleted, at least one is
 *   published or deleted (a deleted post was published first), and the last one went out more
 *   than 30 days ago. A deleted variant keeps its publish time. Every image of the post (or its
 *   video and cover) goes together, unless another post that is not finished still uses it.
 *
 * The file is deleted from storage before its record, so a failed delete is tried again on
 * the next run instead of leaving a file that nothing points to.
 */
export async function cleanUpMedia(
  db: Database,
  storage: MediaStorage,
  now = new Date(),
): Promise<CleanupResult> {
  // A video's cover is an image that no post uses. It stays while its video does.
  const video = alias(mediaAssets, 'video');
  const abandoned = db
    .select({ id: mediaAssets.id, storageKey: mediaAssets.storageKey })
    .from(mediaAssets)
    .leftJoin(postMedia, eq(postMedia.mediaAssetId, mediaAssets.id))
    .where(
      and(
        isNull(postMedia.postId),
        lt(mediaAssets.createdAt, new Date(now.getTime() - ABANDONED_AFTER_MS)),
        notExists(
          db
            .select({ one: sql`1` })
            .from(video)
            .where(eq(video.coverMediaAssetId, mediaAssets.id)),
        ),
      ),
    )
    .limit(BATCH)
    .all();

  // Posts whose publishing is entirely finished, and finished long enough ago.
  const finished = db
    .select({ postId: posts.id })
    .from(posts)
    .innerJoin(publicationVariants, eq(publicationVariants.postId, posts.id))
    .groupBy(posts.id)
    .having(
      and(
        sql`sum(case when ${publicationVariants.status} not in ('published', 'cancelled', 'deleted') then 1 else 0 end) = 0`,
        sql`sum(case when ${publicationVariants.status} in ('published', 'deleted') then 1 else 0 end) > 0`,
        sql`max(${publicationVariants.publishedAt}) < ${now.getTime() - PUBLISHED_RETENTION_MS}`,
      ),
    )
    .limit(BATCH)
    .all();

  // One image can belong to several posts, or to one post twice. It goes only when every post
  // using it is finished.
  const finishedIds = new Set(finished.map((row) => row.postId));
  const finishedAssets = new Map<string, string>();
  if (finishedIds.size > 0) {
    const used = db
      .select({ assetId: mediaAssets.id, storageKey: mediaAssets.storageKey })
      .from(postMedia)
      .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
      .where(inList(postMedia.postId, [...finishedIds]))
      .all();
    for (const row of used) finishedAssets.set(row.assetId, row.storageKey);
  }

  let abandonedCount = 0;
  for (const asset of abandoned) {
    await storage.delete(asset.storageKey);
    db.delete(mediaAssets).where(eq(mediaAssets.id, asset.id)).run();
    abandonedCount += 1;
  }

  let publishedCount = 0;
  for (const [assetId, storageKey] of finishedAssets) {
    const users = db
      .select({ id: postMedia.postId })
      .from(postMedia)
      .where(eq(postMedia.mediaAssetId, assetId))
      .all()
      .map((row) => row.id);
    if (users.some((postId) => !finishedIds.has(postId))) continue;
    // An image that a video outside this clean-up names as its cover stays with that video.
    const coverOf = db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(eq(mediaAssets.coverMediaAssetId, assetId))
      .all();
    if (coverOf.some((row) => !finishedAssets.has(row.id))) continue;
    await storage.delete(storageKey);
    db.transaction((tx) => {
      tx.delete(postMedia).where(eq(postMedia.mediaAssetId, assetId)).run();
      tx.delete(mediaAssets).where(eq(mediaAssets.id, assetId)).run();
    });
    publishedCount += 1;
  }

  return { abandoned: abandonedCount, published: publishedCount };
}
