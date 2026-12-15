import { z } from 'zod';
import type { AccountPublishMode, Platform } from './index.js';
import { LINKEDIN_VIDEO_RULES } from './linkedin.js';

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
  /** The sample entry type of the first sound track, such as `mp4a` (AAC). Null when unknown or none. */
  readonly audioCodec: string | null;
  /** Average frames per second. Null when it could not be worked out: nothing then blocks on it. */
  readonly frameRate: number | null;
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

// ---------- Per-platform video rules ----------
//
// The numbers come from Meta's documentation (docs/setup/meta-app.md, "Video reels") and TikTok's
// (docs/tiktok-integration-notes.md). They are checked when a variant is scheduled, as
// `schedulingProblems` does for images, so a video that the platform would refuse is caught
// before it is sent. A value the app could not read (the frame rate of a file with no usable
// sample table, the sound format of a file without sound) never blocks.

/** What the checks need to know about a stored video. */
export interface VideoFacts {
  readonly durationMs: number;
  readonly fileSize: number;
  /** The size as shown, after rotation. */
  readonly width: number;
  readonly height: number;
  readonly videoCodec: string;
  readonly hasAudio: boolean;
  readonly audioCodec: string | null;
  readonly frameRate: number | null;
  readonly fastStart: boolean;
}

const MIB = 1024 * 1024;

/** Instagram reels: https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media */
export const INSTAGRAM_REEL_RULES = {
  minDurationMs: 3000,
  maxDurationMs: 15 * 60 * 1000,
  maxBytes: 300 * MIB,
  maxWidth: 1920,
  minFps: 23,
  maxFps: 60,
} as const;

/** Facebook Page reels: https://developers.facebook.com/docs/video-api/guides/reels-publishing/ */
export const FACEBOOK_REEL_RULES = {
  minDurationMs: 3000,
  maxDurationMs: 90 * 1000,
  minWidth: 540,
  minHeight: 960,
  /** 24 fps, with room for 23.976. */
  minFps: 23.9,
  maxFps: 60,
  /** A video wider than this (width over height) is not a tall video at all. */
  maxRatio: 0.75,
} as const;

/** TikTok: "up to 10 minutes" (some creators 3 or 5). The app posts there by hand. */
export const TIKTOK_VIDEO_MAX_DURATION_MS = 10 * 60 * 1000;

/** What Discord accepts for one attached file through a webhook: "20 MiB for all users". */
export const DISCORD_ATTACHMENT_MAX_BYTES = 20 * MIB;
/** Room kept in a Discord message for the link to a video that is too big to attach. */
export const DISCORD_LINK_RESERVE = 120;

/** The codecs Instagram and Facebook accept for the picture, by sample entry type. */
const MP4_VIDEO_CODECS: Readonly<Record<string, string>> = {
  avc1: 'H.264',
  avc3: 'H.264',
  hvc1: 'H.265 (HEVC)',
  hev1: 'H.265 (HEVC)',
};
const FACEBOOK_EXTRA_CODECS: Readonly<Record<string, string>> = { vp09: 'VP9', av01: 'AV1' };
/** `mp4a` is MPEG-4 audio, which is AAC in practice. */
const AAC_SAMPLE_ENTRIES: readonly string[] = ['mp4a'];

const NINE_BY_SIXTEEN = 9 / 16;

/** "7.5 seconds", "1 minute 5 seconds". */
export function formatVideoDuration(durationMs: number): string {
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${Math.round(seconds * 10) / 10} seconds`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds - minutes * 60);
  const m = `${minutes} minute${minutes === 1 ? '' : 's'}`;
  return rest === 0 ? m : `${m} ${rest} second${rest === 1 ? '' : 's'}`;
}

/** "12.4 MB" (mebibytes, as the rest of the app counts). */
export function formatVideoSize(bytes: number): string {
  const mb = bytes / MIB;
  return `${mb >= 100 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
}

const codecName = (code: string): string =>
  MP4_VIDEO_CODECS[code] ?? FACEBOOK_EXTRA_CODECS[code] ?? code;

/** True when a video would be sent to Discord as a link and not attached. */
export function discordSendsVideoAsLink(fileSize: number): boolean {
  return fileSize >= DISCORD_ATTACHMENT_MAX_BYTES;
}

/**
 * What stops a platform taking this video, in plain words, each ending with what to do. Empty
 * when nothing known is wrong. Instagram and Facebook are checked only for an account the app
 * posts to (`mode` automatic); for an account posted by hand the person decides.
 */
export function videoProblems(
  platform: Platform,
  video: VideoFacts,
  mode: AccountPublishMode = 'automatic',
): string[] {
  const problems: string[] = [];
  if (platform === 'tiktok' && video.durationMs > TIKTOK_VIDEO_MAX_DURATION_MS) {
    problems.push(
      `The video is ${formatVideoDuration(video.durationMs)} long. TikTok allows up to 10 minutes.`,
    );
  }
  if (mode !== 'automatic') return problems;
  if (platform === 'instagram') {
    const rules = INSTAGRAM_REEL_RULES;
    if (video.videoCodec !== '' && !(video.videoCodec in MP4_VIDEO_CODECS)) {
      problems.push(
        `Instagram reels need H.264 or H.265 (HEVC) video. This video is ${codecName(video.videoCodec)}. Export it again as H.264 in an MP4.`,
      );
    }
    if (
      video.hasAudio &&
      video.audioCodec !== null &&
      !AAC_SAMPLE_ENTRIES.includes(video.audioCodec)
    ) {
      problems.push(
        `Instagram reels need AAC audio. This video's sound is ${video.audioCodec}. Export it again with AAC audio, or without sound.`,
      );
    }
    if (video.durationMs < rules.minDurationMs) {
      problems.push(
        `The video is ${formatVideoDuration(video.durationMs)} long. Instagram reels must be at least 3 seconds.`,
      );
    }
    if (video.durationMs > rules.maxDurationMs) {
      problems.push(
        `The video is ${formatVideoDuration(video.durationMs)} long. Instagram reels can be at most 15 minutes.`,
      );
    }
    if (video.fileSize > rules.maxBytes) {
      problems.push(
        `The video file is ${formatVideoSize(video.fileSize)}. Instagram reels can be at most 300 MB. Export it at a lower bitrate.`,
      );
    }
    if (video.width > rules.maxWidth) {
      problems.push(
        `The video is ${video.width} pixels wide. Instagram reels can be at most 1920 pixels wide. Export it at 1080 x 1920.`,
      );
    }
    if (
      video.frameRate !== null &&
      (video.frameRate < rules.minFps || video.frameRate > rules.maxFps)
    ) {
      problems.push(
        `The video runs at ${Math.round(video.frameRate * 100) / 100} frames per second. Instagram reels need 23 to 60.`,
      );
    }
    if (!video.fastStart) {
      problems.push(
        'The index (the "moov" atom) of this video is at the end of the file, and Instagram only accepts videos with it at the start. Export the video again with fast start switched on (in ffmpeg: -movflags +faststart).',
      );
    }
  }
  if (platform === 'linkedin') {
    // Videos API: MP4, 3 seconds to 30 minutes, 75 KB to 500 MB.
    const rules = LINKEDIN_VIDEO_RULES;
    if (video.durationMs < rules.minDurationMs) {
      problems.push(
        `The video is ${formatVideoDuration(video.durationMs)} long. LinkedIn videos must be at least 3 seconds.`,
      );
    }
    if (video.durationMs > rules.maxDurationMs) {
      problems.push(
        `The video is ${formatVideoDuration(video.durationMs)} long. LinkedIn videos can be at most 30 minutes.`,
      );
    }
    if (video.fileSize < rules.minBytes) {
      problems.push(
        `The video file is ${formatVideoSize(video.fileSize)}. LinkedIn videos must be at least 75 KB. Export it at a higher quality.`,
      );
    }
    if (video.fileSize > rules.maxBytes) {
      problems.push(
        `The video file is ${formatVideoSize(video.fileSize)}. LinkedIn videos can be at most 500 MB. Export it at a lower bitrate.`,
      );
    }
  }
  if (platform === 'facebook') {
    const rules = FACEBOOK_REEL_RULES;
    if (video.videoCodec !== '' && codecName(video.videoCodec) === video.videoCodec) {
      problems.push(
        `Facebook reels need H.264 or H.265 (HEVC) video. This video is ${video.videoCodec}. Export it again as H.264 in an MP4.`,
      );
    }
    if (
      video.hasAudio &&
      video.audioCodec !== null &&
      !AAC_SAMPLE_ENTRIES.includes(video.audioCodec)
    ) {
      problems.push(
        `Facebook reels need AAC audio. This video's sound is ${video.audioCodec}. Export it again with AAC audio, or without sound.`,
      );
    }
    if (video.durationMs < rules.minDurationMs) {
      problems.push(
        `The video is ${formatVideoDuration(video.durationMs)} long. Facebook reels must be at least 3 seconds.`,
      );
    }
    if (video.durationMs > rules.maxDurationMs) {
      problems.push(
        `The video is ${formatVideoDuration(video.durationMs)} long. Facebook reels can be at most 90 seconds.`,
      );
    }
    if (video.width / video.height > rules.maxRatio) {
      problems.push(
        `The video is ${video.width} x ${video.height}. Facebook reels must be tall (9:16). Export it at 1080 x 1920.`,
      );
    } else if (video.width < rules.minWidth || video.height < rules.minHeight) {
      problems.push(
        `The video is ${video.width} x ${video.height}. Facebook reels need at least 540 x 960. Export it at 1080 x 1920.`,
      );
    }
    if (
      video.frameRate !== null &&
      (video.frameRate < rules.minFps || video.frameRate > rules.maxFps)
    ) {
      problems.push(
        `The video runs at ${Math.round(video.frameRate * 100) / 100} frames per second. Facebook reels need 24 to 60.`,
      );
    }
  }
  return problems;
}

/**
 * Advice that is not a refusal: Meta recommends 9:16 and says what happens to other shapes in
 * no stated terms, so a different shape is a note and never blocks. Empty when there is nothing
 * to say.
 */
export function videoNotes(
  platform: Platform,
  video: VideoFacts,
  mode: AccountPublishMode = 'automatic',
): string[] {
  const notes: string[] = [];
  if (mode !== 'automatic') return notes;
  const ratio = video.width / video.height;
  const near = Math.abs(ratio - NINE_BY_SIXTEEN) / NINE_BY_SIXTEEN <= 0.05;
  if (platform === 'instagram' && !near) {
    notes.push(
      `Instagram recommends 9:16 (tall) for reels. This video is ${video.width} x ${video.height}, so it may be cropped or shown with bars.`,
    );
  }
  if (platform === 'facebook' && !near && ratio <= FACEBOOK_REEL_RULES.maxRatio) {
    notes.push(
      `Facebook reels are 9:16 (tall). This video is ${video.width} x ${video.height}, which Facebook may refuse or crop.`,
    );
  }
  if (platform === 'discord' && discordSendsVideoAsLink(video.fileSize)) {
    notes.push(
      `The video is ${formatVideoSize(video.fileSize)}, over the 20 MB Discord allows for a file. The message holds a link to the video instead of the file.`,
    );
  }
  return notes;
}
