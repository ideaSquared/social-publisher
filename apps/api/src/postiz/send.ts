/**
 * Sending one stored video to a TikTok channel in Postiz: upload it to Postiz (TikTok takes only
 * media Postiz holds), then create the post. Used by scheduled publishing (`DIRECT_POST`) and by
 * "Send to TikTok" on the Trends page (`UPLOAD`, to the TikTok inbox).
 */
import { eq } from 'drizzle-orm';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { VideoStorage } from '../media/video-storage.js';
import type { PostizClient, PostizFailure, PostizMedia, TiktokPostOptions } from './client.js';
import type { ConfiguredPostiz } from './config.js';

const { socialAccounts } = schema;

/** The only video type Postiz's public API accepts. https://docs.postiz.com/general/troubleshooting/uploads */
export const POSTIZ_VIDEO_TYPE = 'video/mp4';

export const POSTIZ_MP4_ONLY_MESSAGE =
  'Postiz accepts only MP4 videos, and this video is not an MP4. Nothing was sent. Export the video as MP4 and add it to the post again.';

/** TikTok counts the caption in UTF-16 units: up to 2,200. */
export const TIKTOK_CAPTION_MAX = 2200;

export interface PostizLink {
  readonly integrationId: string;
  readonly channelName: string;
}

/** The Postiz channel an account is linked to, or undefined. */
export function postizLinkOf(db: Database, accountId: string): PostizLink | undefined {
  const row = db
    .select({
      integrationId: socialAccounts.postizIntegrationId,
      channelName: socialAccounts.postizChannelName,
    })
    .from(socialAccounts)
    .where(eq(socialAccounts.id, accountId))
    .get();
  if (row === undefined || row.integrationId === null) return undefined;
  return { integrationId: row.integrationId, channelName: row.channelName ?? '' };
}

export interface StoredVideo {
  readonly storageKey: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly fileSize: number;
}

export type UploadResult =
  | { readonly kind: 'uploaded'; readonly media: PostizMedia }
  /** The stored video is gone. Nothing was sent. */
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly failure: PostizFailure };

/** Uploads the stored video to Postiz, streamed from storage. */
export async function uploadVideo(
  deps: {
    readonly client: PostizClient;
    readonly videoStorage: Pick<VideoStorage, 'stream'>;
  },
  postiz: ConfiguredPostiz,
  video: StoredVideo,
): Promise<UploadResult> {
  let stream: ReadableStream<Uint8Array> | null;
  try {
    stream = await deps.videoStorage.stream(video.storageKey);
  } catch {
    stream = null;
  }
  if (stream === null) return { kind: 'missing' };
  const opened = stream;
  const reply = await deps.client.upload(postiz, {
    filename: video.filename,
    contentType: POSTIZ_VIDEO_TYPE,
    size: video.fileSize,
    open: () => Promise.resolve(opened),
  });
  if (!reply.ok) return { kind: 'failed', failure: reply.failure };
  return { kind: 'uploaded', media: reply.data };
}

/**
 * The settings of a post that publishes. Postiz's TikTok app is audited, so posts can be public:
 * that is why Postiz is used. The person does not choose them per post for an account that posts
 * through Postiz, so they are fixed: public, comments on, duet and stitch off, no commercial
 * content disclosure. The composer says so.
 */
export const DIRECT_POST_OPTIONS: TiktokPostOptions = {
  method: 'DIRECT_POST',
  privacy: 'PUBLIC_TO_EVERYONE',
  allowComment: true,
  allowDuet: false,
  allowStitch: false,
  brandOrganic: false,
  brandContent: false,
};

/**
 * The settings of a video sent to the TikTok inbox. Postiz requires every field; TikTok keeps only
 * the caption and discards the rest, as the person chooses them in the TikTok app.
 */
export const INBOX_OPTIONS: TiktokPostOptions = {
  method: 'UPLOAD',
  privacy: 'PUBLIC_TO_EVERYONE',
  allowComment: true,
  allowDuet: false,
  allowStitch: false,
  brandOrganic: false,
  brandContent: false,
};
