import { createHash } from 'node:crypto';
import { env } from 'cloudflare:workers';
import { VIDEO_PART_BYTES } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { withDb } from './helpers.js';
import type { Client, TestResponse } from './helpers.js';
import { importCall } from './import-helpers.js';

export const sha256Hex = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

/** The bytes of part `partNumber` (from 1) of a file. */
export function partOf(bytes: Uint8Array, partNumber: number): Uint8Array {
  return bytes.subarray((partNumber - 1) * VIDEO_PART_BYTES, partNumber * VIDEO_PART_BYTES);
}

export const partCountOf = (bytes: Uint8Array): number =>
  Math.ceil(bytes.length / VIDEO_PART_BYTES);

export interface SessionVideoTarget {
  readonly client: Client;
  readonly workspaceId: string;
}

export const videoBase = (workspaceId: string): string =>
  `/api/v1/workspaces/${workspaceId}/media/video-uploads`;

export function startUpload(
  target: SessionVideoTarget,
  bytes: Uint8Array,
  extra: Record<string, unknown> = {},
): Promise<TestResponse> {
  return target.client.post(videoBase(target.workspaceId), {
    filename: 'clip.mp4',
    fileSize: bytes.length,
    mimeType: 'video/mp4',
    ...extra,
  });
}

export function putPart(
  target: SessionVideoTarget,
  uploadId: string,
  bytes: Uint8Array,
  partNumber: number,
): Promise<TestResponse> {
  return target.client.request(
    'PUT',
    `${videoBase(target.workspaceId)}/${uploadId}/parts/${partNumber}`,
    { raw: partOf(bytes, partNumber), headers: { 'Content-Type': 'application/octet-stream' } },
  );
}

export const completeUpload = (
  target: SessionVideoTarget,
  uploadId: string,
  body: unknown = {},
): Promise<TestResponse> =>
  target.client.post(`${videoBase(target.workspaceId)}/${uploadId}/complete`, body);

/** Starts, sends every part and completes. Returns the complete response. */
export async function uploadWholeVideo(
  target: SessionVideoTarget,
  bytes: Uint8Array,
  extra: Record<string, unknown> = {},
): Promise<TestResponse> {
  const started = await startUpload(target, bytes, extra);
  if (started.status !== 201) return started;
  const uploadId = (started.body as { upload: { uploadId: string } }).upload.uploadId;
  for (let n = 1; n <= partCountOf(bytes); n += 1) {
    const response = await putPart(target, uploadId, bytes, n);
    if (response.status !== 200) return response;
  }
  return completeUpload(target, uploadId);
}

// ---------- Import API ----------

export const importStart = (
  key: string,
  bytes: Uint8Array,
  extra: Record<string, unknown> = {},
  query = 'brand=Alpha',
): Promise<TestResponse> =>
  importCall('POST', `/media/video/start?${query}`, {
    key,
    body: {
      filename: 'clip.mp4',
      fileSize: bytes.length,
      mimeType: 'video/mp4',
      sha256: sha256Hex(bytes),
      ...extra,
    },
  });

export const importPart = (
  key: string,
  uploadId: string,
  bytes: Uint8Array,
  partNumber: number,
): Promise<TestResponse> =>
  importCall('PUT', `/media/video/${uploadId}/parts/${partNumber}`, {
    key,
    raw: partOf(bytes, partNumber),
    contentType: 'application/octet-stream',
  });

export async function importWholeVideo(
  key: string,
  bytes: Uint8Array,
  extra: Record<string, unknown> = {},
  query = 'brand=Alpha',
): Promise<TestResponse> {
  const started = await importStart(key, bytes, extra, query);
  if (started.status !== 201) return started;
  const uploadId = (started.body as { uploadId: string }).uploadId;
  for (let n = 1; n <= partCountOf(bytes); n += 1) {
    const response = await importPart(key, uploadId, bytes, n);
    if (response.status !== 200) return response;
  }
  return importCall('POST', `/media/video/${uploadId}/complete`, { key });
}

// ---------- Videos stored directly, for tests that are not about uploading ----------

export interface StoredVideoFacts {
  readonly durationMs: number;
  readonly fileSize: number;
  readonly width: number;
  readonly height: number;
  readonly videoCodec: string;
  readonly hasAudio: boolean;
  readonly audioCodec: string | null;
  readonly frameRate: number | null;
  readonly fastStart: boolean;
  readonly coverMediaAssetId: string | null;
  readonly filename: string;
  readonly mimeType: string;
  /** Written to storage under the asset's key, so a provider can read it. */
  readonly bytes: Uint8Array | undefined;
}

/** A video a platform would take: 1080 x 1920, 20 seconds, H.264 and AAC, index at the start. */
export const GOOD_VIDEO: StoredVideoFacts = {
  durationMs: 20_000,
  fileSize: 5_000_000,
  width: 1080,
  height: 1920,
  videoCodec: 'avc1',
  hasAudio: true,
  audioCodec: 'mp4a',
  frameRate: 30,
  fastStart: true,
  coverMediaAssetId: null,
  filename: 'clip.mp4',
  mimeType: 'video/mp4',
  bytes: undefined,
};

/** Inserts a stored video (and writes its bytes when given). Returns the asset's id and key. */
export async function storeVideo(
  workspaceId: string,
  overrides: Partial<StoredVideoFacts> = {},
): Promise<{ readonly id: string; readonly storageKey: string }> {
  const facts = { ...GOOD_VIDEO, ...overrides };
  const storageKey = `${workspaceId}/${crypto.randomUUID()}.${facts.mimeType === 'video/quicktime' ? 'mov' : 'mp4'}`;
  if (facts.bytes !== undefined) {
    await env.MEDIA.put(storageKey, facts.bytes, { httpMetadata: { contentType: facts.mimeType } });
  }
  const id = await withDb(
    (db) =>
      db
        .insert(schema.mediaAssets)
        .values({
          workspaceId,
          filename: facts.filename,
          storageKey,
          mimeType: facts.mimeType,
          fileSize: facts.bytes?.length ?? facts.fileSize,
          width: facts.width,
          height: facts.height,
          kind: 'video',
          durationMs: facts.durationMs,
          videoCodec: facts.videoCodec,
          hasAudio: facts.hasAudio,
          audioCodec: facts.audioCodec,
          frameRate: facts.frameRate,
          fastStart: facts.fastStart,
          coverMediaAssetId: facts.coverMediaAssetId,
        })
        .returning({ id: schema.mediaAssets.id })
        .get().id,
  );
  return { id, storageKey };
}
