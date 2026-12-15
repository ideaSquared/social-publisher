import { useId, useState } from 'react';
import { VideoCover, videoMarkerText } from './VideoMarker.js';
import {
  CAROUSEL_MIN_IMAGES,
  PLATFORM_RULES,
  countHashtags,
  formatAccountName,
} from '@sp/contracts';
import type { MediaAssetDto, Platform, VideoAssetDto } from '@sp/contracts';

const NUMBER = new Intl.NumberFormat('en-GB');

export interface PreviewVariant {
  readonly platform: Platform;
  readonly handle: string;
  readonly caption: string;
}

/**
 * A plain picture of roughly how one account's post will look: the image, the handle and the
 * caption. It is not a copy of any platform's layout, and says so.
 */
export function PostPreview({
  media,
  video = null,
  variant,
}: {
  readonly media: readonly MediaAssetDto[];
  /** The post's video. Shown as its cover (or a placeholder): the preview never plays it. */
  readonly video?: VideoAssetDto | null;
  readonly variant: PreviewVariant | undefined;
}) {
  const headingId = useId();
  const rules = variant === undefined ? undefined : PLATFORM_RULES[variant.platform];
  const length = variant === undefined ? 0 : [...variant.caption].length;
  const hashtags = variant === undefined ? 0 : countHashtags(variant.caption);
  return (
    <aside className="composer-side" aria-labelledby={headingId}>
      <div className="preview-panel">
        <h2 id={headingId}>Preview (approximate)</h2>
        {variant === undefined || rules === undefined ? (
          <p className="meta">Choose an account to see how its post will look.</p>
        ) : (
          <>
            <p className="meta">
              {video === null
                ? describeLayout(variant.platform, media.length)
                : describeVideoLayout(variant.platform)}
            </p>
            <div className="preview-post">
              <p className="preview-handle">
                {formatAccountName(variant.platform, variant.handle)}
              </p>
              {video === null ? (
                <PreviewImage
                  key={media[0]?.url ?? 'none'}
                  media={media[0] ?? null}
                  total={media.length}
                />
              ) : (
                <div className="preview-image">
                  <VideoCover video={video} title="this post" className="preview-video-cover" />
                  <span className="preview-count">{videoMarkerText(video)}</span>
                </div>
              )}
              {variant.caption === '' ? (
                <p className="preview-caption preview-empty">No caption yet.</p>
              ) : (
                <p className="preview-caption">{variant.caption}</p>
              )}
            </div>
            <dl className="preview-counts">
              <div>
                <dt>Characters</dt>
                <dd className={length > rules.captionMaxLength ? 'over-limit' : undefined}>
                  {NUMBER.format(length)} of {NUMBER.format(rules.captionMaxLength)}
                  {length > rules.captionMaxLength ? ' (over the limit)' : ''}
                </dd>
              </div>
              {rules.maxHashtags !== null && (
                <div>
                  <dt>Hashtags</dt>
                  <dd className={hashtags > rules.maxHashtags ? 'over-limit' : undefined}>
                    {hashtags} of {rules.maxHashtags}
                    {hashtags > rules.maxHashtags ? ' (over the limit)' : ''}
                  </dd>
                </div>
              )}
            </dl>
            {rules.publishMode !== 'automatic' && (
              <p className="meta">
                The character count is approximate. {rules.label} counts links and some characters
                differently.
              </p>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

/** One line on how the post will look on the platform, for the number of images it has. */
function describeLayout(platform: Platform, count: number): string {
  const rules = PLATFORM_RULES[platform];
  if (count >= CAROUSEL_MIN_IMAGES) {
    if (!rules.multiImagePublishing) {
      return `${rules.label} account, posted by hand: ${count} images to download and upload yourself. The first image is shown.`;
    }
    if (platform === 'instagram') {
      return `${rules.label} account, shown as a carousel of ${count} images, cropped to the shape of the first. The first image is shown.`;
    }
    if (platform === 'facebook') {
      return `${rules.label} account, shown as one post with ${count} photos. The first image is shown.`;
    }
    return `${rules.label} account, shown as one message with ${count} images, one under another. The first image is shown.`;
  }
  return !rules.imageRequired
    ? `${rules.label} account, shown as the caption with the image, if there is one, below it.`
    : `${rules.label} account, shown as one square image with the caption below.`;
}

/** One line on how a post with a video will look on the platform. */
function describeVideoLayout(platform: Platform): string {
  const rules = PLATFORM_RULES[platform];
  if (!rules.videoPublishing) {
    return `${rules.label} account, posted by hand: the video is downloaded and uploaded on ${rules.label} yourself. The cover is shown.`;
  }
  if (platform === 'instagram') {
    return `${rules.label} account, posted as a reel. The cover is shown.`;
  }
  if (platform === 'facebook') {
    return `${rules.label} account, posted as a Page reel. The cover is shown.`;
  }
  if (platform === 'youtube') {
    return `${rules.label} account, uploaded as a video (a Short when it is vertical and short), with the caption as its description. The cover is shown.`;
  }
  return `${rules.label} account, posted as one message with the video. The cover is shown.`;
}

function PreviewImage({
  media,
  total,
}: {
  readonly media: MediaAssetDto | null;
  readonly total: number;
}) {
  const [failed, setFailed] = useState(false);
  if (media === null) return <div className="preview-image preview-empty">No image chosen.</div>;
  if (failed) return <div className="preview-image preview-empty">Image not available.</div>;
  return (
    <div className="preview-image">
      <img src={media.url} alt="" onError={() => setFailed(true)} />
      {total >= CAROUSEL_MIN_IMAGES && <span className="preview-count">1 of {total}</span>}
    </div>
  );
}
