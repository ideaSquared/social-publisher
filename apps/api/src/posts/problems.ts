import { schedulingProblems } from '@sp/contracts';
import type { PostFormat, VideoFacts } from '@sp/contracts';
import { variantModeOf } from '../accounts/publish-mode.js';
import type { LinkColumns } from '../accounts/publish-mode.js';
import type { MediaAsset, SocialAccount } from '../db/index.js';
import type { PostContent } from '../media/post-media.js';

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

/**
 * Why a variant of this account cannot be scheduled yet: `schedulingProblems`, given what the
 * post holds and how the variant would go out (the video rules apply to an account the app posts
 * to). Every place that checks a variant before scheduling it calls this.
 */
export function variantProblems(
  account: Pick<SocialAccount, 'platform'> & LinkColumns,
  variant: { readonly caption: string },
  content: PostContent,
  format: PostFormat | null,
): string[] {
  const video = content.video === null ? null : videoFactsOf(content.video.video);
  const publishMode = variantModeOf(account, format, content.images.length, null, video !== null);
  return schedulingProblems(account.platform, variant, content.images, format, {
    video,
    publishMode,
  });
}
