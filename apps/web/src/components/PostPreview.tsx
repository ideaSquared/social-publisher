import { useId, useState } from 'react';
import { PLATFORM_RULES, countHashtags, formatAccountName } from '@sp/contracts';
import type { MediaAssetDto, Platform } from '@sp/contracts';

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
  variant,
}: {
  readonly media: MediaAssetDto | null;
  readonly variant: PreviewVariant | undefined;
}) {
  const headingId = useId();
  const rules = variant === undefined ? undefined : PLATFORM_RULES[variant.platform];
  const length = variant === undefined ? 0 : [...variant.caption].length;
  const hashtags = variant === undefined ? 0 : countHashtags(variant.caption);
  return (
    <aside className="composer-side" aria-labelledby={headingId}>
      <div className="preview-panel">
        <h3 id={headingId}>Preview (approximate)</h3>
        {variant === undefined || rules === undefined ? (
          <p className="meta">Choose an account to see how its post will look.</p>
        ) : (
          <>
            <p className="meta">
              {rules.publishMode === 'manual'
                ? `${rules.label} account, shown as the caption with the image, if there is one, below it.`
                : `${rules.label} account, shown as one square image with the caption below.`}
            </p>
            <div className="preview-post">
              <p className="preview-handle">
                {formatAccountName(variant.platform, variant.handle)}
              </p>
              <PreviewImage key={media?.url ?? 'none'} media={media} />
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
            {rules.publishMode === 'manual' && (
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

function PreviewImage({ media }: { readonly media: MediaAssetDto | null }) {
  const [failed, setFailed] = useState(false);
  if (media === null) return <div className="preview-image preview-empty">No image chosen.</div>;
  if (failed) return <div className="preview-image preview-empty">Image not available.</div>;
  return (
    <div className="preview-image">
      <img src={media.url} alt="" onError={() => setFailed(true)} />
    </div>
  );
}
