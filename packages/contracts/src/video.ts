import { z } from 'zod';

/**
 * Video upload: shared limits, request shapes and answers.
 *
 * A video is too large for one request, so it is sent in fixed-size parts. The server decides
 * the part size and says so when the upload starts. See docs/ARCHITECTURE.md, "Video".
 */

/** Every part but the last is exactly this long. R2 needs equal parts of at least 5 MiB. */
export const VIDEO_PART_BYTES = 8 * 1024 * 1024;
/** The largest file accepted: 500 MiB. Instagram reels allow 300 MB, TikTok 4 GB. */
export const VIDEO_MAX_BYTES = 500 * 1024 * 1024;
/** Most parts an upload can have. */
export const VIDEO_MAX_PARTS = Math.ceil(VIDEO_MAX_BYTES / VIDEO_PART_BYTES);
/** MP4 is recommended. QuickTime (.mov) is read the same way. */
export const VIDEO_MIME_TYPES = ['video/mp4', 'video/quicktime'] as const;
export type VideoMimeType = (typeof VIDEO_MIME_TYPES)[number];
/** The file extension a stored video gets in its address. */
export const VIDEO_EXTENSION: Readonly<Record<VideoMimeType, string>> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
};
/** An unfinished upload nobody has touched for this long is aborted and removed. */
export const VIDEO_UPLOAD_ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;

export function isVideoMimeType(value: string): value is VideoMimeType {
  return (VIDEO_MIME_TYPES as readonly string[]).includes(value);
}

/** The number of parts a file of this size is sent in. */
export function videoPartCount(fileSize: number): number {
  return Math.ceil(fileSize / VIDEO_PART_BYTES);
}

/** The exact length part `partNumber` (from 1) must have for a file of this size. */
export function videoPartLength(fileSize: number, partNumber: number): number {
  const total = videoPartCount(fileSize);
  if (partNumber < total) return VIDEO_PART_BYTES;
  return fileSize - VIDEO_PART_BYTES * (total - 1);
}

const sha256Schema = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/, 'Send the SHA-256 of the whole file as 64 hexadecimal characters.')
  .transform((value) => value.toLowerCase());

export const startVideoUploadRequestSchema = z.object({
  filename: z.string().trim().min(1).max(200),
  fileSize: z.number().int().min(1).max(VIDEO_MAX_BYTES),
  mimeType: z.enum(VIDEO_MIME_TYPES),
  /** Optional in the app, required by the import API. Checked when the upload is completed. */
  sha256: sha256Schema.optional(),
  /** An image already uploaded to the same workspace, used as the video's cover. */
  coverMediaAssetId: z.uuid().optional(),
});
export type StartVideoUploadRequest = z.infer<typeof startVideoUploadRequestSchema>;

export const completeVideoUploadRequestSchema = z.object({
  coverMediaAssetId: z.uuid().nullable().optional(),
});
export type CompleteVideoUploadRequest = z.infer<typeof completeVideoUploadRequestSchema>;

export const setVideoCoverRequestSchema = z.object({
  coverMediaAssetId: z.uuid().nullable(),
});
export type SetVideoCoverRequest = z.infer<typeof setVideoCoverRequestSchema>;

export type VideoUploadState = 'uploading' | 'completing' | 'completed';

/** The state of an upload, so a client can carry on after a reload. */
export interface VideoUploadDto {
  readonly uploadId: string;
  readonly workspaceId: string;
  readonly state: VideoUploadState;
  readonly filename: string;
  readonly fileSize: number;
  readonly mimeType: VideoMimeType;
  readonly partSize: number;
  readonly totalParts: number;
  /** The parts stored so far, by number from 1. */
  readonly parts: ReadonlyArray<{ readonly partNumber: number; readonly size: number }>;
  /** Set once the upload is complete. */
  readonly mediaAssetId: string | null;
}

export interface VideoCoverDto {
  readonly id: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

/** A stored video. `url` is the public address, which supports byte ranges. */
export interface VideoAssetDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly filename: string;
  readonly url: string;
  readonly mimeType: VideoMimeType;
  readonly fileSize: number;
  /** The size as shown, after any rotation. */
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
  /** For example `avc1` (H.264) or `hvc1` (H.265). */
  readonly videoCodec: string;
  readonly hasAudio: boolean;
  /** True when the index (`moov`) is at the start of the file. Instagram requires that. */
  readonly fastStart: boolean;
  readonly cover: VideoCoverDto | null;
  /** Things that will probably stop a platform accepting the file, in plain words. */
  readonly warnings: readonly string[];
}

export interface StartVideoUploadResponse {
  readonly upload: VideoUploadDto;
}

export interface CompleteVideoUploadResponse {
  readonly media: VideoAssetDto;
}

/** Checks a file against the limits before any bytes are sent. Returns the problem, or null. */
export function videoFileProblem(file: {
  readonly size: number;
  readonly type: string;
}): string | null {
  if (file.size === 0) return 'That file is empty.';
  if (!isVideoMimeType(file.type)) return 'Choose an MP4 video. QuickTime (.mov) also works.';
  if (file.size > VIDEO_MAX_BYTES) {
    return `That video is larger than ${VIDEO_MAX_BYTES / (1024 * 1024)} MB. Export a smaller file.`;
  }
  return null;
}
