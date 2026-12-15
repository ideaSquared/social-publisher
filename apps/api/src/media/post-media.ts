import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Database, MediaAsset, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';

const { mediaAssets, postMedia } = schema;

type Reader = Database | Transaction;

/**
 * The images of each post, in order (position 0 first). A post with no image has no entry.
 * The same asset at two positions appears twice.
 */
export function loadPostMedia(db: Reader, postIds: readonly string[]): Map<string, MediaAsset[]> {
  const result = new Map<string, MediaAsset[]>();
  if (postIds.length === 0) return result;
  const rows = db
    .select({ postId: postMedia.postId, asset: mediaAssets })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(inArray(postMedia.postId, [...postIds]))
    .orderBy(asc(postMedia.postId), asc(postMedia.position))
    .all();
  for (const row of rows) {
    const list = result.get(row.postId) ?? [];
    list.push(row.asset);
    result.set(row.postId, list);
  }
  return result;
}

/** The asset ids of one post, in order. */
export function postMediaIds(db: Reader, postId: string): string[] {
  return db
    .select({ id: postMedia.mediaAssetId })
    .from(postMedia)
    .where(eq(postMedia.postId, postId))
    .orderBy(asc(postMedia.position))
    .all()
    .map((row) => row.id);
}

/** Replaces a post's images with these, in this order. Writes nothing when it is already so. */
export function setPostMedia(tx: Transaction, postId: string, assetIds: readonly string[]): void {
  const current = postMediaIds(tx, postId);
  if (current.length === assetIds.length && current.every((id, index) => id === assetIds[index])) {
    return;
  }
  tx.delete(postMedia).where(eq(postMedia.postId, postId)).run();
  assetIds.forEach((mediaAssetId, position) => {
    tx.insert(postMedia).values({ postId, mediaAssetId, position }).run();
  });
}

/** The images of one post a request names, all of which must belong to the workspace. */
export function findWorkspaceAssets(
  tx: Reader,
  workspaceId: string,
  assetIds: readonly string[],
): Map<string, MediaAsset> {
  const unique = [...new Set(assetIds)];
  if (unique.length === 0) return new Map();
  const rows = tx
    .select()
    .from(mediaAssets)
    .where(and(inArray(mediaAssets.id, unique), eq(mediaAssets.workspaceId, workspaceId)))
    .all();
  return new Map(rows.map((asset) => [asset.id, asset]));
}

/** For each post that has images: the first image's storage key and how many there are. */
export function coverImages(
  db: Reader,
  postIds: readonly string[],
): Map<string, { readonly storageKey: string; readonly count: number }> {
  const result = new Map<string, { storageKey: string; count: number }>();
  for (const [postId, assets] of loadPostMedia(db, postIds)) {
    const first = assets[0];
    if (first !== undefined)
      result.set(postId, { storageKey: first.storageKey, count: assets.length });
  }
  return result;
}
