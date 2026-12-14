import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { MediaStorage } from './storage.js';

const { mediaAssets, posts, publicationVariants } = schema;

/** An upload never attached to a saved post is removed after this long. */
export const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;
/** A post's image is removed this long after the last account it was going to has published. */
export const PUBLISHED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** At most this many files are removed in one run, so a run stays short. */
const BATCH = 50;

export interface CleanupResult {
  readonly abandoned: number;
  readonly published: number;
}

/**
 * Removes images that are no longer needed, so storage only holds what is queued plus the
 * last month. A platform keeps its own copy of what it published, so the original is not
 * needed after that.
 *
 * - Abandoned: uploaded more than a day ago and not used by any post.
 * - Published: every variant of the post is published, cancelled or deleted, at least one is
 *   published or deleted (a deleted post was published first), and the last one went out more
 *   than 30 days ago. A deleted variant keeps its publish time.
 *
 * The file is deleted from storage before its record, so a failed delete is tried again on
 * the next run instead of leaving a file that nothing points to.
 */
export async function cleanUpMedia(
  db: Database,
  storage: MediaStorage,
  now = new Date(),
): Promise<CleanupResult> {
  const abandoned = db
    .select({ id: mediaAssets.id, storageKey: mediaAssets.storageKey })
    .from(mediaAssets)
    .leftJoin(posts, eq(posts.mediaAssetId, mediaAssets.id))
    .where(
      and(
        isNull(posts.id),
        lt(mediaAssets.createdAt, new Date(now.getTime() - ABANDONED_AFTER_MS)),
      ),
    )
    .limit(BATCH)
    .all();

  // Posts whose publishing is entirely finished, and finished long enough ago.
  const finished = db
    .select({ postId: posts.id, assetId: mediaAssets.id, storageKey: mediaAssets.storageKey })
    .from(posts)
    .innerJoin(mediaAssets, eq(mediaAssets.id, posts.mediaAssetId))
    .innerJoin(publicationVariants, eq(publicationVariants.postId, posts.id))
    .groupBy(posts.id, mediaAssets.id, mediaAssets.storageKey)
    .having(
      and(
        sql`sum(case when ${publicationVariants.status} not in ('published', 'cancelled', 'deleted') then 1 else 0 end) = 0`,
        sql`sum(case when ${publicationVariants.status} in ('published', 'deleted') then 1 else 0 end) > 0`,
        sql`max(${publicationVariants.publishedAt}) < ${now.getTime() - PUBLISHED_RETENTION_MS}`,
      ),
    )
    .limit(BATCH)
    .all();

  // One image can belong to several posts. It goes only when every post using it is finished.
  const finishedAssets = new Map<string, { storageKey: string; postIds: string[] }>();
  for (const row of finished) {
    const entry = finishedAssets.get(row.assetId) ?? { storageKey: row.storageKey, postIds: [] };
    entry.postIds.push(row.postId);
    finishedAssets.set(row.assetId, entry);
  }

  let abandonedCount = 0;
  for (const asset of abandoned) {
    await storage.delete(asset.storageKey);
    db.delete(mediaAssets).where(eq(mediaAssets.id, asset.id)).run();
    abandonedCount += 1;
  }

  let publishedCount = 0;
  for (const [assetId, { storageKey, postIds }] of finishedAssets) {
    const users = db
      .select({ id: posts.id })
      .from(posts)
      .where(eq(posts.mediaAssetId, assetId))
      .all()
      .map((post) => post.id);
    if (users.some((postId) => !postIds.includes(postId))) continue;
    await storage.delete(storageKey);
    db.transaction((tx) => {
      tx.update(posts).set({ mediaAssetId: null }).where(inArray(posts.id, users)).run();
      tx.delete(mediaAssets).where(eq(mediaAssets.id, assetId)).run();
    });
    publishedCount += 1;
  }

  return { abandoned: abandonedCount, published: publishedCount };
}
