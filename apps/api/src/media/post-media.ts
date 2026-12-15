import { and, asc, eq } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import type { Database, MediaAsset, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';

const { mediaAssets, postMedia } = schema;

type Reader = Database | Transaction;

/**
 * What a post holds: either a list of images or one video with an optional cover (see
 * `postMedia` in db/schema.ts). Everything that reads or writes it goes through this file.
 */

/**
 * The images of each post, in order (position 0 first). A post with no image, or with a video,
 * has no entry. The same asset at two positions appears twice.
 */
export function loadPostMedia(db: Reader, postIds: readonly string[]): Map<string, MediaAsset[]> {
  const result = new Map<string, MediaAsset[]>();
  if (postIds.length === 0) return result;
  const rows = db
    .select({ postId: postMedia.postId, asset: mediaAssets })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(and(inList(postMedia.postId, [...postIds]), eq(postMedia.role, 'image')))
    .orderBy(asc(postMedia.postId), asc(postMedia.position))
    .all();
  for (const row of rows) {
    const list = result.get(row.postId) ?? [];
    list.push(row.asset);
    result.set(row.postId, list);
  }
  return result;
}

/** A post's video and the cover image chosen for it. */
export interface PostVideo {
  readonly video: MediaAsset;
  readonly cover: MediaAsset | null;
}

/** The video of each post that has one. */
export function loadPostVideos(db: Reader, postIds: readonly string[]): Map<string, PostVideo> {
  const result = new Map<string, PostVideo>();
  if (postIds.length === 0) return result;
  const rows = db
    .select({ postId: postMedia.postId, role: postMedia.role, asset: mediaAssets })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(and(inList(postMedia.postId, [...postIds]), inList(postMedia.role, ['video', 'cover'])))
    .all();
  const covers = new Map<string, MediaAsset>();
  for (const row of rows) if (row.role === 'cover') covers.set(row.postId, row.asset);
  for (const row of rows) {
    if (row.role === 'video') {
      result.set(row.postId, { video: row.asset, cover: covers.get(row.postId) ?? null });
    }
  }
  return result;
}

/** The image ids of one post, in order. */
export function postMediaIds(db: Reader, postId: string): string[] {
  return db
    .select({ id: postMedia.mediaAssetId })
    .from(postMedia)
    .where(and(eq(postMedia.postId, postId), eq(postMedia.role, 'image')))
    .orderBy(asc(postMedia.position))
    .all()
    .map((row) => row.id);
}

/** The ids of one post's video and its cover, or null when it has no video. */
export function postVideoIds(
  db: Reader,
  postId: string,
): { readonly videoId: string; readonly coverId: string | null } | null {
  const rows = db
    .select({ id: postMedia.mediaAssetId, role: postMedia.role })
    .from(postMedia)
    .where(and(eq(postMedia.postId, postId), inList(postMedia.role, ['video', 'cover'])))
    .all();
  const video = rows.find((row) => row.role === 'video');
  if (video === undefined) return null;
  return { videoId: video.id, coverId: rows.find((row) => row.role === 'cover')?.id ?? null };
}

/** Replaces everything a post holds with these images, in this order. Writes nothing if unchanged. */
export function setPostMedia(tx: Transaction, postId: string, assetIds: readonly string[]): void {
  const current = postMediaIds(tx, postId);
  const sameImages =
    current.length === assetIds.length && current.every((id, index) => id === assetIds[index]);
  if (sameImages && postVideoIds(tx, postId) === null) return;
  tx.delete(postMedia).where(eq(postMedia.postId, postId)).run();
  assetIds.forEach((mediaAssetId, position) => {
    tx.insert(postMedia).values({ postId, mediaAssetId, position, role: 'image' }).run();
  });
}

/** Replaces everything a post holds with one video and its cover. Writes nothing if unchanged. */
export function setPostVideo(
  tx: Transaction,
  postId: string,
  videoId: string,
  coverId: string | null,
): void {
  const current = postVideoIds(tx, postId);
  if (current !== null && current.videoId === videoId && current.coverId === coverId) return;
  tx.delete(postMedia).where(eq(postMedia.postId, postId)).run();
  tx.insert(postMedia).values({ postId, mediaAssetId: videoId, position: 0, role: 'video' }).run();
  if (coverId !== null) {
    tx.insert(postMedia)
      .values({ postId, mediaAssetId: coverId, position: 1, role: 'cover' })
      .run();
  }
}

/** The assets of one workspace that a request names, of any kind. */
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
    .where(and(inList(mediaAssets.id, unique), eq(mediaAssets.workspaceId, workspaceId)))
    .all();
  return new Map(rows.map((asset) => [asset.id, asset]));
}

/**
 * Why an asset cannot be used where `wanted` is expected, or null when it can. An image path
 * never accepts a video and a video path never accepts an image: the same asset table holds both.
 */
export function assetProblem(
  asset: MediaAsset | undefined,
  wanted: 'image' | 'video',
): string | null {
  if (asset === undefined) return `That ${wanted} is not in this workspace.`;
  if (asset.kind === wanted) return null;
  return wanted === 'image'
    ? 'That file is a video, not an image. Attach it as the post video instead.'
    : 'That file is an image, not a video.';
}

/**
 * For each post that has media: the address to show as its picture (the first image's key, or
 * the video's cover key, which is null for a video without a cover) and how many images there
 * are (none for a video).
 */
export function coverImages(
  db: Reader,
  postIds: readonly string[],
): Map<
  string,
  { readonly storageKey: string | null; readonly count: number; readonly hasVideo: boolean }
> {
  const result = new Map<string, { storageKey: string | null; count: number; hasVideo: boolean }>();
  for (const [postId, assets] of loadPostMedia(db, postIds)) {
    const first = assets[0];
    if (first !== undefined) {
      result.set(postId, { storageKey: first.storageKey, count: assets.length, hasVideo: false });
    }
  }
  for (const [postId, { cover }] of loadPostVideos(db, postIds)) {
    result.set(postId, { storageKey: cover?.storageKey ?? null, count: 0, hasVideo: true });
  }
  return result;
}

/** Everything a post holds, for code that needs to treat images and a video alike. */
export interface PostContent {
  readonly images: readonly MediaAsset[];
  readonly video: PostVideo | null;
}

export function loadPostContent(db: Reader, postIds: readonly string[]): Map<string, PostContent> {
  const images = loadPostMedia(db, postIds);
  const videos = loadPostVideos(db, postIds);
  const result = new Map<string, PostContent>();
  for (const postId of postIds) {
    result.set(postId, { images: images.get(postId) ?? [], video: videos.get(postId) ?? null });
  }
  return result;
}

export const emptyContent: PostContent = { images: [], video: null };
