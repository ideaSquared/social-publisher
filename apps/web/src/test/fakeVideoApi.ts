import { vi } from 'vitest';
import type { VideoAssetDto, VideoUploadDto } from '@sp/contracts';
import { ApiError } from '../api/client.js';
import type { VideoUploadApi } from '../media/videoApi.js';
import type { UploadStore } from '../media/videoUploader.js';

export const WORKSPACE = '3e1d2c3e-1111-4222-8333-444455556601';
/** A small part size keeps test files small. The uploader uses the server's size. */
export const PART = 1000;

export function videoDto(extra: Partial<VideoAssetDto> = {}): VideoAssetDto {
  return {
    id: 'media-1',
    workspaceId: WORKSPACE,
    filename: 'clip.mp4',
    url: '/media/ws/clip.mp4',
    mimeType: 'video/mp4',
    fileSize: 2500,
    width: 1080,
    height: 1920,
    durationMs: 30_000,
    videoCodec: 'avc1',
    hasAudio: true,
    audioCodec: 'mp4a',
    frameRate: 30,
    fastStart: true,
    cover: null,
    warnings: [],
    ...extra,
  };
}

export function uploadDto(fileSize: number, parts: number[] = []): VideoUploadDto {
  return {
    uploadId: 'upload-1',
    workspaceId: WORKSPACE,
    state: 'uploading',
    filename: 'clip.mp4',
    fileSize,
    mimeType: 'video/mp4',
    partSize: PART,
    totalParts: Math.ceil(fileSize / PART),
    parts: parts.map((partNumber) => ({ partNumber, size: PART })),
    mediaAssetId: null,
  };
}

export function fakeFile(size = 2500, name = 'clip.mp4', type = 'video/mp4'): File {
  return new File([new Uint8Array(size)], name, { type, lastModified: 1_700_000_000_000 });
}

export function memoryStore(initial: Record<string, string> = {}): UploadStore & {
  readonly entries: Map<string, string>;
} {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    get: (fingerprint) => entries.get(fingerprint),
    set: (fingerprint, uploadId) => void entries.set(fingerprint, uploadId),
    remove: (fingerprint) => void entries.delete(fingerprint),
    list: (workspaceId) =>
      [...entries.keys()]
        .filter((key) => key.startsWith(`${workspaceId}|`))
        .map((key) => {
          const [, name, size] = key.split('|');
          return { name: name ?? '', size: Number(size) };
        }),
  };
}

export const apiError = (status: number, message = 'Failed.'): ApiError =>
  new ApiError(
    status,
    status === 415 ? 'unsupported_media' : 'internal_error',
    message,
    [],
    status === 0 ? 'network' : undefined,
  );

/** An API that succeeds. Tests replace single functions to make something fail. */
export function fakeApi(
  fileSize = 2500,
): { [K in keyof VideoUploadApi]: ReturnType<typeof vi.fn> } & VideoUploadApi {
  return {
    start: vi.fn(() => Promise.resolve({ upload: uploadDto(fileSize) })),
    status: vi.fn(() => Promise.reject(apiError(404, 'No such upload.'))),
    putPart: vi.fn(() => Promise.resolve()),
    complete: vi.fn(() => Promise.resolve(videoDto({ fileSize }))),
    cancel: vi.fn(() => Promise.resolve()),
    setCover: vi.fn((_w: string, _m: string, cover: string | null) =>
      Promise.resolve(
        videoDto({
          fileSize,
          cover:
            cover === null
              ? null
              : { id: cover, url: `/media/ws/${cover}.jpg`, width: 1080, height: 1920 },
        }),
      ),
    ),
  } as never;
}
