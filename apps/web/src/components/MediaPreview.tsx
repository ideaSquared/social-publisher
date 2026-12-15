import { useState } from 'react';
import type { MediaAssetDto } from '@sp/contracts';
import type { ImageSlot } from '../composer/useImageSlots.js';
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
 * One image of the post: its place in the order, a thumbnail, its size, and the buttons that
 * change it: "Move earlier", "Move later", "Replace" and "Remove". The public address and the
 * check that it works without signing in are tools for checking, so they sit in a closed
 * disclosure. If the image will not load, the page says so. A file that is still on its way
 * shows what it is doing, and one that failed shows why, with "Try again".
 */
export function ImageRow({
  slot,
  position,
  total,
  statusText,
  onEarlier,
  onLater,
  onReplace,
  onRemove,
  onRetry,
}: {
  readonly slot: ImageSlot;
  /** From 1. */
  readonly position: number;
  readonly total: number;
  readonly statusText: string;
  readonly onEarlier: () => void;
  readonly onLater: () => void;
  readonly onReplace: () => void;
  readonly onRemove: () => void;
  readonly onRetry: () => void;
}) {
  const media = slot.media;
  const working = ['waiting', 'preparing', 'uploading'].includes(slot.phase);
  const label = `image ${position}`;
  return (
    <div className="preview image-row" data-key={slot.key} aria-busy={working}>
      <p className="image-position">
        <strong>
          Image {position} of {total}
        </strong>
        {position === 1 && ' (the cover)'}
        {` · ${slot.fileName}`}
      </p>
      <div className="preview-row">
        {media !== null && <Thumbnail media={media} />}
        <div>
          {media !== null && (
            <p className="meta">
              {media.width} x {media.height} pixels
            </p>
          )}
          {working && <p role="status">{statusText}.</p>}
          {slot.error !== undefined && (
            <p className="field-error" role="alert">
              <span className="error-prefix">Error: </span>
              {slot.error}
            </p>
          )}
          <div className="actions">
            <button
              type="button"
              className="sm"
              data-action="earlier"
              disabled={position === 1 || working}
              onClick={onEarlier}
            >
              Move {label} earlier
            </button>
            <button
              type="button"
              className="sm"
              data-action="later"
              disabled={position === total || working}
              onClick={onLater}
            >
              Move {label} later
            </button>
            <button type="button" className="sm" disabled={working} onClick={onReplace}>
              Replace {label}
            </button>
            {slot.phase === 'failed' && slot.file !== undefined && (
              <button type="button" className="sm" onClick={onRetry}>
                Try {label} again
              </button>
            )}
            <button type="button" className="sm" onClick={onRemove}>
              Remove {label}
            </button>
          </div>
        </div>
      </div>
      {media !== null && <ImageTools media={media} />}
    </div>
  );
}

function Thumbnail({ media }: { readonly media: MediaAssetDto }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <ImageLoadFailure announce />;
  return (
    <img
      key={media.url}
      src={media.url}
      alt={`Preview of ${media.filename}`}
      onError={() => setFailed(true)}
    />
  );
}

function ImageTools({ media }: { readonly media: MediaAssetDto }) {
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
    <details className="image-tools">
      <summary>Image address and public access</summary>
      <p>
        Public address: <span className="media-address">{address}</span>
      </p>
      <div className="actions">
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
    </details>
  );
}
