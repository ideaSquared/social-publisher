import { createHash } from 'node:crypto';
import { inList } from '../db/in-list.js';
import { and, asc, eq, lt, or, sql } from 'drizzle-orm';
import {
  VIDEO_EXTENSION,
  VIDEO_MAX_BYTES,
  VIDEO_PART_BYTES,
  VIDEO_UPLOAD_ABANDONED_AFTER_MS,
  videoPartCount,
  videoPartLength,
} from '@sp/contracts';
import type {
  StartVideoUploadRequest,
  VideoAssetDto,
  VideoMimeType,
  VideoUploadDto,
} from '@sp/contracts';
import type { Database, MediaAsset } from '../db/index.js';
import type { MediaUpload } from '../db/schema.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, notFound } from '../http/errors.js';
import { Mp4Error, readMp4 } from './mp4.js';
import type { Mp4Info } from './mp4.js';
import { MEDIA_KEY_PATTERN, MEDIA_ROUTE } from './storage.js';
import type { VideoStorage } from './video-storage.js';

const { mediaAssets, mediaUploads, mediaUploadParts } = schema;

/** At most this many unfinished uploads per workspace, so abandoned ones cannot pile up. */
export const MAX_OPEN_UPLOADS = 10;
/** A finishing upload that has not moved for this long is taken to have crashed. */
const COMPLETING_STALE_MS = 2 * 60 * 1000;
/** At most this many uploads are cleaned in one run, so a run stays short. */
const BATCH = 50;

export interface VideoDeps {
  readonly db: Database;
  readonly storage: VideoStorage;
  readonly now?: () => Date;
}

const clock = (deps: VideoDeps): Date => deps.now?.() ?? new Date();

/** The public address of a stored video: `/media/<key>`. */
export function videoPublicUrl(storageKey: string): string {
  if (!MEDIA_KEY_PATTERN.test(storageKey)) throw new Error('Invalid storage key');
  return `${MEDIA_ROUTE}/${storageKey}`;
}

const unavailable = (what: string): HttpError =>
  new HttpError(503, 'worker_unavailable', `${what} Try again in a moment.`);

// ---------- Descriptions ----------

/**
 * Things in a stored video that will probably stop a platform accepting it. The limits come
 * from Meta's reels documentation (see docs/setup/meta-app.md). A warning does not stop the
 * upload: the person decides.
 */
export function videoWarnings(asset: {
  readonly durationMs: number;
  readonly width: number;
  readonly height: number;
  readonly videoCodec: string;
  readonly fastStart: boolean;
  readonly fileSize: number;
}): string[] {
  const warnings: string[] = [];
  if (!['avc1', 'avc3', 'hvc1', 'hev1'].includes(asset.videoCodec)) {
    warnings.push(
      'This video does not use H.264 or H.265. Instagram and Facebook may refuse it. Export it as H.264 in an MP4.',
    );
  }
  if (!asset.fastStart) {
    warnings.push(
      'The index of this file is at the end, and Instagram needs it at the start. Export it again with "fast start" (or "optimise for web") switched on.',
    );
  }
  if (asset.durationMs < 3000) {
    warnings.push('This video is shorter than 3 seconds, the least that reels allow.');
  }
  if (asset.durationMs > 90_000) {
    warnings.push('This video is longer than 90 seconds, the most that Facebook reels allow.');
  }
  if (asset.height < asset.width) {
    warnings.push('This video is wider than it is tall. Reels are made for tall (9:16) video.');
  } else if (asset.width < 540 || asset.height < 960) {
    warnings.push('This video is smaller than 540 by 960 pixels, the least Facebook reels allow.');
  }
  if (asset.fileSize > 300 * 1024 * 1024) {
    warnings.push('This file is larger than 300 MB, the most Instagram reels allow.');
  }
  return warnings;
}

export function toVideoDto(asset: MediaAsset, cover: MediaAsset | undefined | null): VideoAssetDto {
  const info = {
    durationMs: asset.durationMs ?? 0,
    width: asset.width,
    height: asset.height,
    videoCodec: asset.videoCodec ?? '',
    fastStart: asset.fastStart ?? false,
    fileSize: asset.fileSize,
  };
  return {
    id: asset.id,
    workspaceId: asset.workspaceId,
    filename: asset.filename,
    url: videoPublicUrl(asset.storageKey),
    mimeType: asset.mimeType as VideoMimeType,
    fileSize: asset.fileSize,
    width: asset.width,
    height: asset.height,
    durationMs: info.durationMs,
    videoCodec: info.videoCodec,
    hasAudio: asset.hasAudio ?? false,
    audioCodec: asset.audioCodec,
    frameRate: asset.frameRate,
    fastStart: info.fastStart,
    cover:
      cover === undefined || cover === null
        ? null
        : {
            id: cover.id,
            url: `${MEDIA_ROUTE}/${cover.storageKey}`,
            width: cover.width,
            height: cover.height,
          },
    warnings: videoWarnings(info),
  };
}

/** A stored video as the API describes it, with its cover looked up. */
export function readVideoDto(db: Database, asset: MediaAsset): VideoAssetDto {
  const cover =
    asset.coverMediaAssetId === null
      ? undefined
      : db.select().from(mediaAssets).where(eq(mediaAssets.id, asset.coverMediaAssetId)).get();
  return toVideoDto(asset, cover);
}

export function toUploadDto(db: Database, upload: MediaUpload): VideoUploadDto {
  const parts = db
    .select({ partNumber: mediaUploadParts.partNumber, size: mediaUploadParts.size })
    .from(mediaUploadParts)
    .where(eq(mediaUploadParts.uploadId, upload.id))
    .orderBy(asc(mediaUploadParts.partNumber))
    .all();
  return {
    uploadId: upload.id,
    workspaceId: upload.workspaceId,
    state: upload.state,
    filename: upload.filename,
    fileSize: upload.fileSize,
    mimeType: upload.mimeType as VideoMimeType,
    partSize: VIDEO_PART_BYTES,
    totalParts: videoPartCount(upload.fileSize),
    parts,
    mediaAssetId: upload.mediaAssetId,
  };
}

// ---------- Lookups ----------

export function findUpload(
  db: Database,
  workspaceId: string,
  uploadId: string,
): MediaUpload | undefined {
  return db
    .select()
    .from(mediaUploads)
    .where(and(eq(mediaUploads.id, uploadId), eq(mediaUploads.workspaceId, workspaceId)))
    .get();
}

export function requireUpload(db: Database, workspaceId: string, uploadId: string): MediaUpload {
  const upload = findUpload(db, workspaceId, uploadId);
  if (upload === undefined) throw notFound('No such upload. It may have expired. Start again.');
  return upload;
}

/** A cover must be an image in the same workspace. */
export function assertCover(db: Database, workspaceId: string, coverId: string): MediaAsset {
  const cover = db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, coverId), eq(mediaAssets.workspaceId, workspaceId)))
    .get();
  if (cover === undefined) {
    throw new HttpError(422, 'validation_failed', 'The cover image does not exist.', [
      { path: 'coverMediaAssetId', message: 'No image in this workspace has that id.' },
    ]);
  }
  if (cover.kind !== 'image') {
    throw new HttpError(422, 'validation_failed', 'The cover must be an image, not a video.', [
      { path: 'coverMediaAssetId', message: 'Choose an image.' },
    ]);
  }
  return cover;
}

function findVideoBySha(db: Database, workspaceId: string, sha256: string): MediaAsset | undefined {
  return db
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.workspaceId, workspaceId),
        eq(mediaAssets.kind, 'video'),
        eq(mediaAssets.sha256, sha256),
      ),
    )
    .get();
}

// ---------- Start ----------

export type StartResult =
  | { readonly kind: 'reused'; readonly asset: MediaAsset }
  | { readonly kind: 'started'; readonly upload: MediaUpload };

export interface StartInput extends StartVideoUploadRequest {
  readonly workspaceId: string;
  readonly uploadedBy: string | null;
}

/**
 * Starts an upload. When the file's SHA-256 is declared and a video with it is already stored
 * in the workspace, nothing is started and that video is returned: the same bytes are never
 * stored twice and never need sending again.
 */
export async function startVideoUpload(deps: VideoDeps, input: StartInput): Promise<StartResult> {
  const { db, storage } = deps;
  if (input.fileSize > VIDEO_MAX_BYTES) {
    throw new HttpError(413, 'payload_too_large', 'That video is too large to upload.');
  }
  if (input.coverMediaAssetId !== undefined) {
    assertCover(db, input.workspaceId, input.coverMediaAssetId);
  }
  if (input.sha256 !== undefined) {
    const same = findVideoBySha(db, input.workspaceId, input.sha256);
    if (same !== undefined) return { kind: 'reused', asset: same };
  }
  const open = db
    .select({ count: sql<number>`count(*)` })
    .from(mediaUploads)
    .where(
      and(
        eq(mediaUploads.workspaceId, input.workspaceId),
        inList(mediaUploads.state, ['uploading', 'completing']),
      ),
    )
    .get();
  if ((open?.count ?? 0) >= MAX_OPEN_UPLOADS) {
    throw conflict(
      `This workspace already has ${MAX_OPEN_UPLOADS} unfinished video uploads. Finish or cancel one first.`,
    );
  }

  const extension = VIDEO_EXTENSION[input.mimeType];
  const storageKey = `${input.workspaceId}/${crypto.randomUUID()}.${extension}`;
  let r2UploadId: string;
  try {
    r2UploadId = await storage.createUpload(storageKey, input.mimeType);
  } catch {
    throw unavailable('The video store did not answer.');
  }
  try {
    const now = clock(deps);
    const upload = db
      .insert(mediaUploads)
      .values({
        workspaceId: input.workspaceId,
        uploadedBy: input.uploadedBy,
        filename: input.filename,
        mimeType: input.mimeType,
        fileSize: input.fileSize,
        sha256: input.sha256 ?? null,
        coverMediaAssetId: input.coverMediaAssetId ?? null,
        storageKey,
        r2UploadId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return { kind: 'started', upload };
  } catch (error) {
    await storage.abort(storageKey, r2UploadId);
    throw error;
  }
}

// ---------- Parts ----------

/**
 * Stores one part. The part must have exactly the length the file's size dictates, and its
 * body is streamed to R2 without being read into memory. Sending a part again replaces it.
 */
export async function putVideoPart(
  deps: VideoDeps,
  upload: MediaUpload,
  partNumber: number,
  body: ReadableStream<Uint8Array> | null,
  contentLength: number | undefined,
): Promise<{ readonly partNumber: number; readonly size: number }> {
  const { db, storage } = deps;
  const total = videoPartCount(upload.fileSize);
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > total) {
    throw new HttpError(
      400,
      'validation_failed',
      `This upload has parts 1 to ${total}. Part ${partNumber} is not one of them.`,
    );
  }
  if (upload.state !== 'uploading') {
    throw conflict('This upload is already being finished, so no more parts can be added.');
  }
  const expected = videoPartLength(upload.fileSize, partNumber);
  if (contentLength === undefined || !Number.isInteger(contentLength)) {
    throw new HttpError(
      411,
      'validation_failed',
      `Send part ${partNumber} with a Content-Length of ${expected} bytes. Chunked bodies are not accepted.`,
    );
  }
  if (contentLength !== expected) {
    throw new HttpError(
      400,
      'validation_failed',
      `Part ${partNumber} must be exactly ${expected} bytes (parts are ${VIDEO_PART_BYTES} bytes, except the last). It was ${contentLength}.`,
    );
  }
  if (body === null) {
    throw new HttpError(400, 'validation_failed', 'The part was empty.');
  }

  let stored;
  try {
    stored = await storage.uploadPart(
      upload.storageKey,
      upload.r2UploadId,
      partNumber,
      body,
      expected,
    );
  } catch {
    throw unavailable(`Part ${partNumber} could not be stored.`);
  }
  // The upload may have been aborted or cleaned up while the part was in flight.
  const current = db.select().from(mediaUploads).where(eq(mediaUploads.id, upload.id)).get();
  if (current === undefined) throw notFound('This upload was cancelled.');
  db.transaction((tx) => {
    tx.insert(mediaUploadParts)
      .values({ uploadId: upload.id, partNumber, etag: stored.etag, size: expected })
      .onConflictDoUpdate({
        target: [mediaUploadParts.uploadId, mediaUploadParts.partNumber],
        set: { etag: stored.etag, size: expected },
      })
      .run();
    tx.update(mediaUploads)
      .set({ updatedAt: clock(deps) })
      .where(eq(mediaUploads.id, upload.id))
      .run();
  });
  return { partNumber, size: expected };
}

// ---------- Complete ----------

async function sha256Of(stream: ReadableStream<Uint8Array>): Promise<string> {
  const hash = createHash('sha256');
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
  }
  return hash.digest('hex');
}

function removeUpload(db: Database, uploadId: string): void {
  db.delete(mediaUploads).where(eq(mediaUploads.id, uploadId)).run();
}

export interface CompleteResult {
  readonly asset: MediaAsset;
  /** True when the same bytes were already stored, so this upload was discarded. */
  readonly reused: boolean;
}

/**
 * Joins the parts, then checks what was stored: its size, that it is a readable MP4 or MOV
 * with a video track (by reading only the boxes needed, through range reads), and its SHA-256
 * when one was declared. A file that fails is deleted and its upload removed, because sending
 * the parts again would give the same file.
 *
 * Safe to repeat: a completed upload returns its asset, and an interrupted one carries on.
 */
export async function completeVideoUpload(
  deps: VideoDeps,
  upload: MediaUpload,
  options: { readonly coverMediaAssetId?: string | null | undefined } = {},
): Promise<CompleteResult> {
  const { db, storage } = deps;
  if (upload.state === 'completed' && upload.mediaAssetId !== null) {
    const done = db.select().from(mediaAssets).where(eq(mediaAssets.id, upload.mediaAssetId)).get();
    if (done !== undefined) return { asset: done, reused: false };
    throw notFound('The finished video no longer exists. Upload it again.');
  }

  const coverId =
    options.coverMediaAssetId === undefined ? upload.coverMediaAssetId : options.coverMediaAssetId;
  if (coverId !== null) assertCover(db, upload.workspaceId, coverId);

  const total = videoPartCount(upload.fileSize);
  const parts = db
    .select()
    .from(mediaUploadParts)
    .where(eq(mediaUploadParts.uploadId, upload.id))
    .orderBy(asc(mediaUploadParts.partNumber))
    .all();
  const have = new Set(parts.map((part) => part.partNumber));
  const missing: number[] = [];
  for (let number = 1; number <= total; number += 1) if (!have.has(number)) missing.push(number);
  if (missing.length > 0) {
    throw conflict(
      `Parts ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ' and more' : ''} have not been uploaded yet.`,
    );
  }

  // Only one request finishes an upload. A finish that stopped moving is taken over.
  const now = clock(deps);
  const claimed = db
    .update(mediaUploads)
    .set({ state: 'completing', updatedAt: now })
    .where(
      and(
        eq(mediaUploads.id, upload.id),
        or(
          eq(mediaUploads.state, 'uploading'),
          and(
            eq(mediaUploads.state, 'completing'),
            lt(mediaUploads.updatedAt, new Date(now.getTime() - COMPLETING_STALE_MS)),
          ),
        ),
      ),
    )
    .returning({ id: mediaUploads.id })
    .all();
  if (claimed.length === 0) throw conflict('This upload is already being finished.');

  const release = (): void => {
    db.update(mediaUploads)
      .set({ state: 'uploading', updatedAt: clock(deps) })
      .where(eq(mediaUploads.id, upload.id))
      .run();
  };
  const discard = async (): Promise<void> => {
    await storage.delete(upload.storageKey).catch(() => undefined);
    removeUpload(db, upload.id);
  };

  let size: number | null;
  try {
    // An earlier attempt may have joined the parts already.
    size = await storage.size(upload.storageKey);
    if (size === null) {
      await storage.complete(
        upload.storageKey,
        upload.r2UploadId,
        parts.map((part) => ({ partNumber: part.partNumber, etag: part.etag })),
      );
      size = await storage.size(upload.storageKey);
    }
  } catch {
    release();
    throw unavailable('The video parts could not be joined.');
  }
  if (size === null) {
    release();
    throw unavailable('The video store did not keep the file.');
  }
  if (size !== upload.fileSize) {
    await discard();
    throw new HttpError(
      422,
      'validation_failed',
      `The stored video is ${size} bytes, not the ${upload.fileSize} that was declared. Upload it again.`,
    );
  }

  let info: Mp4Info;
  try {
    info = await readMp4(storage.reader(upload.storageKey, size));
  } catch (error) {
    if (error instanceof Mp4Error) {
      await discard();
      throw new HttpError(415, 'unsupported_media', error.message);
    }
    release();
    throw unavailable('The stored video could not be read.');
  }

  let sha256 = upload.sha256;
  if (upload.sha256 !== null) {
    let actual: string;
    try {
      const stream = await storage.stream(upload.storageKey);
      if (stream === null) throw new Error('missing');
      actual = await sha256Of(stream);
    } catch {
      release();
      throw unavailable('The stored video could not be checked.');
    }
    if (actual !== upload.sha256) {
      await discard();
      throw new HttpError(
        422,
        'validation_failed',
        'The video that arrived does not match the SHA-256 that was declared. Upload it again.',
      );
    }
    sha256 = actual;
    // The same bytes may have been stored by another upload while this one was running.
    const same = findVideoBySha(db, upload.workspaceId, actual);
    if (same !== undefined) {
      await discard();
      return { asset: same, reused: true };
    }
  }

  try {
    const asset = db.transaction((tx) => {
      const created = tx
        .insert(mediaAssets)
        .values({
          workspaceId: upload.workspaceId,
          uploadedBy: upload.uploadedBy,
          filename: upload.filename,
          storageKey: upload.storageKey,
          mimeType: upload.mimeType,
          fileSize: size,
          width: info.width,
          height: info.height,
          sha256,
          kind: 'video',
          durationMs: info.durationMs,
          videoCodec: info.videoCodec,
          hasAudio: info.hasAudio,
          audioCodec: info.audioCodec,
          frameRate: info.frameRate,
          fastStart: info.fastStart,
          coverMediaAssetId: coverId,
        })
        .returning()
        .get();
      tx.update(mediaUploads)
        .set({ state: 'completed', mediaAssetId: created.id, updatedAt: clock(deps) })
        .where(eq(mediaUploads.id, upload.id))
        .run();
      return created;
    });
    return { asset, reused: false };
  } catch (error) {
    release();
    throw error;
  }
}

// ---------- Abort ----------

export async function abortVideoUpload(deps: VideoDeps, upload: MediaUpload): Promise<void> {
  if (upload.state !== 'uploading') {
    throw conflict(
      upload.state === 'completed'
        ? 'This upload is finished. Remove the video instead.'
        : 'This upload is being finished and cannot be cancelled.',
    );
  }
  await deps.storage.abort(upload.storageKey, upload.r2UploadId);
  removeUpload(deps.db, upload.id);
}

// ---------- Cover ----------

/** Sets or clears the cover of a stored video. */
export function setVideoCover(
  db: Database,
  video: MediaAsset,
  coverMediaAssetId: string | null,
): MediaAsset {
  if (video.kind !== 'video') throw notFound('That is not a video.');
  if (coverMediaAssetId !== null) assertCover(db, video.workspaceId, coverMediaAssetId);
  return db
    .update(mediaAssets)
    .set({ coverMediaAssetId })
    .where(eq(mediaAssets.id, video.id))
    .returning()
    .get();
}

// ---------- Housekeeping ----------

export interface VideoCleanupResult {
  /** Unfinished uploads aborted, with their parts thrown away. */
  readonly aborted: number;
  /** Records of finished uploads removed. */
  readonly forgotten: number;
}

/**
 * Aborts uploads nobody has touched for 24 hours, and forgets finished ones after the same time.
 * A finished video that no post uses is removed by `cleanUpMedia`, by the same rule as images.
 */
export async function cleanUpVideoUploads(
  deps: VideoDeps,
  now = clock(deps),
): Promise<VideoCleanupResult> {
  const { db, storage } = deps;
  const cutoff = new Date(now.getTime() - VIDEO_UPLOAD_ABANDONED_AFTER_MS);
  const stale = db
    .select()
    .from(mediaUploads)
    .where(
      and(
        inList(mediaUploads.state, ['uploading', 'completing']),
        lt(mediaUploads.updatedAt, cutoff),
      ),
    )
    .limit(BATCH)
    .all();
  let aborted = 0;
  for (const upload of stale) {
    await storage.abort(upload.storageKey, upload.r2UploadId);
    // An upload that stopped while finishing may have left the joined file behind.
    await storage.delete(upload.storageKey);
    removeUpload(db, upload.id);
    aborted += 1;
  }
  const finished = db
    .select({ id: mediaUploads.id })
    .from(mediaUploads)
    .where(and(eq(mediaUploads.state, 'completed'), lt(mediaUploads.updatedAt, cutoff)))
    .limit(BATCH)
    .all();
  if (finished.length > 0) {
    db.delete(mediaUploads)
      .where(
        inList(
          mediaUploads.id,
          finished.map((row) => row.id),
        ),
      )
      .run();
  }
  return { aborted, forgotten: finished.length };
}
