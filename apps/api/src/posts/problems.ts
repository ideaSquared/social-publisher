import { eq } from 'drizzle-orm';
import { schedulingProblems, tiktokScheduleProblems, youtubeScheduleProblems } from '@sp/contracts';
import type {
  PostFormat,
  TiktokPostSettings,
  VideoFacts,
  YoutubePostSettings,
} from '@sp/contracts';
import { variantModeOf } from '../accounts/publish-mode.js';
import type { LinkColumns } from '../accounts/publish-mode.js';
import type { Database, MediaAsset, SocialAccount, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';
import type { PostContent } from '../media/post-media.js';
import { POSTIZ_VIDEO_TYPE } from '../postiz/send.js';

/** Said when a video for an account that posts through Postiz is not an MP4. */
export const POSTIZ_MP4_ONLY_PROBLEM =
  'This TikTok account posts through Postiz, which accepts only MP4 videos. Export the video as MP4 and add it again.';

const { tiktokConnections } = schema;

/** What the video rules need, from a stored video's row. */
export function videoFactsOf(asset: MediaAsset): VideoFacts {
  return {
    durationMs: asset.durationMs ?? 0,
    fileSize: asset.fileSize,
    width: asset.width,
    height: asset.height,
    videoCodec: asset.videoCodec ?? '',
    hasAudio: asset.hasAudio ?? false,
    audioCodec: asset.audioCodec,
    frameRate: asset.frameRate,
    fastStart: asset.fastStart ?? false,
  };
}

/** What a variant is, for the checks: its caption, its account, and (TikTok) what was chosen for it. */
export interface VariantToCheck {
  readonly caption: string;
  readonly socialAccountId: string;
  readonly tiktokSettings?: TiktokPostSettings | null | undefined;
  readonly youtubeSettings?: YoutubePostSettings | null | undefined;
}

/**
 * Why a variant of this account cannot be scheduled yet: `schedulingProblems`, given what the
 * post holds and how the variant would go out (the video rules apply to an account the app posts
 * to). For a TikTok account the app posts to, the settings TikTok's guidelines make the person
 * choose must be there, and they and the video are checked against what TikTok last said about
 * the account (its visibility options, its switches, the longest video it can post). A TikTok
 * account linked to Postiz is not asked for those settings, but its video must be an MP4. Every place
 * that checks a variant before scheduling it calls this.
 */
export function variantProblems(
  db: Database | Transaction,
  account: Pick<SocialAccount, 'platform'> & LinkColumns,
  variant: VariantToCheck,
  content: PostContent,
  format: PostFormat | null,
): string[] {
  const video = content.video === null ? null : videoFactsOf(content.video.video);
  const publishMode = variantModeOf(account, format, content.images.length, null, video !== null);
  const problems = schedulingProblems(account.platform, variant, content.images, format, {
    video,
    publishMode,
  });
  const viaPostiz = account.platform === 'tiktok' && account.postizIntegrationId !== null;
  if (viaPostiz && publishMode === 'automatic' && content.video !== null) {
    // Postiz publishes these. Its TikTok app chooses no visibility per post (every post is
    // public), so the settings of the account's own TikTok login are not asked for.
    if (content.video.video.mimeType !== POSTIZ_VIDEO_TYPE) problems.push(POSTIZ_MP4_ONLY_PROBLEM);
  }
  if (
    account.platform === 'tiktok' &&
    publishMode === 'automatic' &&
    video !== null &&
    !viaPostiz
  ) {
    const creator =
      db
        .select({ facts: tiktokConnections.creatorFacts })
        .from(tiktokConnections)
        .where(eq(tiktokConnections.socialAccountId, variant.socialAccountId))
        .get()?.facts ?? null;
    problems.push(
      ...tiktokScheduleProblems({
        settings: variant.tiktokSettings ?? null,
        creator,
        durationMs: video.durationMs,
      }),
    );
  }
  if (account.platform === 'youtube' && publishMode === 'automatic' && video !== null) {
    problems.push(
      ...youtubeScheduleProblems({
        settings: variant.youtubeSettings ?? null,
        caption: variant.caption,
      }),
    );
  }
  return problems;
}
