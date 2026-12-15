import { createHash } from 'node:crypto';
import { VIDEO_PART_BYTES } from '@sp/contracts';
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
