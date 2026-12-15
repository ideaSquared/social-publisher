import { useId } from 'react';
import type { RefObject } from 'react';
import type { MediaAssetDto } from '@sp/contracts';
import { MediaPreview } from '../components/MediaPreview.js';

/**
 * The image of the post. With none: the file chooser and its hint. With one: a thumbnail, its
 * size, "Replace image" and "Remove image". The file chooser stays in the page, out of sight,
 * so "Replace image" can open it.
 */
export function ImageStep({
  media,
  busyText,
  error,
  fieldError,
  fileInput,
  onChoose,
  onRemove,
}: {
  readonly media: MediaAssetDto | null;
  /** "Preparing image" or "Uploading image" while one is under way. */
  readonly busyText: string | undefined;
  readonly error: string | undefined;
  readonly fieldError: string | undefined;
  readonly fileInput: RefObject<HTMLInputElement | null>;
  readonly onChoose: (file: File) => void;
  readonly onRemove: () => void;
}) {
  const id = useId();
  const hidden = media !== null;
  return (
    <div className="field image-step">
      <label htmlFor={id} className={hidden ? 'visually-hidden' : undefined}>
        Image
      </label>
      {!hidden && (
        <p className="hint" id={`${id}-hint`}>
          Choose a JPEG, PNG, WebP or GIF file. It is converted to JPEG in your browser before it is
          uploaded.
        </p>
      )}
      <input
        id={id}
        ref={fileInput}
        type="file"
        accept="image/*"
        data-field-key="mediaAssetId"
        disabled={busyText !== undefined}
        className={hidden ? 'visually-hidden' : undefined}
        tabIndex={hidden ? -1 : undefined}
        aria-describedby={hidden ? undefined : `${id}-hint`}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file !== undefined) onChoose(file);
        }}
      />
      {busyText !== undefined && <p role="status">{busyText}.</p>}
      {error !== undefined && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {error}
        </p>
      )}
      {fieldError !== undefined && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {fieldError}
        </p>
      )}
      {media !== null && (
        <MediaPreview
          key={media.id}
          media={media}
          busy={busyText !== undefined}
          onReplace={() => fileInput.current?.click()}
          onRemove={onRemove}
        />
      )}
    </div>
  );
}
