import { useState } from 'react';
import type { MediaAssetDto } from '@sp/contracts';
import { checkPublicAccess } from '../media/publicAccess.js';
import type { PublicAccessResult } from '../media/publicAccess.js';

export const IMAGE_FAILED_HEADING = 'The image was uploaded but cannot be shown.';
export const IMAGE_FAILED_DETAIL =
  'The app could not load it from its public address. If the app is behind Cloudflare Access, the path /media/* needs a Bypass rule. See docs/DEPLOY.md, section 5.';

/** What replaces an image that did not load. `announce` makes screen readers read it out. */
export function ImageLoadFailure({ announce }: { readonly announce: boolean }) {
  return (
    <div className="image-failure" {...(announce ? { role: 'alert' } : {})}>
      <p>
        <strong>{IMAGE_FAILED_HEADING}</strong>
      </p>
      <p>{IMAGE_FAILED_DETAIL}</p>
    </div>
  );
}

/** The full address a platform would fetch the image from. */
export function absoluteMediaUrl(media: Pick<MediaAssetDto, 'url'>): string {
  return new URL(media.url, window.location.origin).href;
}

type CheckState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'checking' }
  | { readonly phase: 'done'; readonly result: PublicAccessResult };

/**
 * The uploaded image, with its size, a way to remove it, and a way to check that its
 * public address works without signing in. If the image will not load, it says so.
 */
export function MediaPreview({
  media,
  onRemove,
}: {
  readonly media: MediaAssetDto;
  readonly onRemove: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const [check, setCheck] = useState<CheckState>({ phase: 'idle' });
  const [copy, setCopy] = useState<string>('');
  const address = absoluteMediaUrl(media);

  async function runCheck() {
    setCheck({ phase: 'checking' });
    setCheck({ phase: 'done', result: await checkPublicAccess(address) });
  }

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      setCopy('Copied');
    } catch {
      setCopy('Could not copy');
    }
  }

  return (
    <div className="preview">
      {failed ? (
        <ImageLoadFailure announce />
      ) : (
        <img
          key={media.url}
          src={media.url}
          alt={`Preview of ${media.filename}`}
          onError={() => setFailed(true)}
        />
      )}
      <p className="meta">
        {media.width} x {media.height} pixels
      </p>
      <p>
        Public address: <span className="media-address">{address}</span>
      </p>
      <div className="actions">
        <button type="button" onClick={onRemove}>
          Remove image
        </button>
        <button type="button" disabled={check.phase === 'checking'} onClick={() => void runCheck()}>
          Check public access
        </button>
        <button type="button" onClick={() => void copyAddress()}>
          Copy address
        </button>
      </div>
      <p aria-live="polite">
        {check.phase === 'checking'
          ? 'Checking.'
          : check.phase === 'done'
            ? check.result.message
            : ''}
      </p>
      <p aria-live="polite">{copy}</p>
    </div>
  );
}
