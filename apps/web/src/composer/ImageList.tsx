import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { MEDIA_MAX_PER_POST } from '@sp/contracts';
import { ImageRow } from '../components/MediaPreview.js';
import { PHASE_TEXT } from './useImageSlots.js';
import type { ImageSlot } from './useImageSlots.js';

/** Where focus goes after a move, so the keyboard user can press the same button again. */
interface FocusRequest {
  readonly key: string;
  readonly action: 'earlier' | 'later' | 'add';
}

/**
 * The images of the post, in order. With none: the file chooser and its hint. With some: a
 * numbered list, each with "Move earlier", "Move later", "Replace" and "Remove" buttons, so the
 * order can be changed from the keyboard. The first image is the cover. The file choosers stay
 * in the page, out of sight, so "Add images" and "Replace image" can open them.
 */
export function ImageList({
  slots,
  notice,
  fieldError,
  addInput,
  onAdd,
  onReplace,
  onRemove,
  onMove,
  onRetry,
  automaticNames,
  byHandNames,
  shapeNotes,
}: {
  readonly slots: readonly ImageSlot[];
  /** Said when some of the files chosen did not fit. */
  readonly notice: string | undefined;
  readonly fieldError: string | undefined;
  readonly addInput: RefObject<HTMLInputElement | null>;
  readonly onAdd: (files: readonly File[]) => void;
  readonly onReplace: (key: string, file: File) => void;
  readonly onRemove: (key: string) => void;
  readonly onMove: (key: string, delta: number) => void;
  readonly onRetry: (key: string) => void;
  /** The accounts that will be sent several images by the app. */
  readonly automaticNames: readonly string[];
  /** The accounts that will be posted by hand if the post has several images. */
  readonly byHandNames: readonly string[];
  /** Notes about the shapes of the images on a platform. */
  readonly shapeNotes: readonly string[];
}) {
  const id = useId();
  const replaceInput = useRef<HTMLInputElement | null>(null);
  const replaceKey = useRef<string | undefined>(undefined);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const [announcement, setAnnouncement] = useState('');
  const focusRequest = useRef<FocusRequest | undefined>(undefined);
  const empty = slots.length === 0;
  const full = slots.length >= MEDIA_MAX_PER_POST;
  const busy = slots.some((slot) => ['waiting', 'preparing', 'uploading'].includes(slot.phase));

  // After the list changes, move focus where the request left by `move` or `remove` says.
  useEffect(() => {
    const request = focusRequest.current;
    if (request === undefined) return;
    focusRequest.current = undefined;
    if (request.action === 'add') {
      // With images left, the "Add images" button; with none, the file chooser itself.
      const target = document.getElementById(`${id}-add`) ?? addInput.current;
      if (target instanceof HTMLElement) target.focus();
      return;
    }
    const row = rows.current.get(request.key);
    const wanted = row?.querySelector<HTMLButtonElement>(`[data-action="${request.action}"]`);
    // At the end of the list the button is disabled, so use the other direction.
    const other = row?.querySelector<HTMLButtonElement>(
      `[data-action="${request.action === 'earlier' ? 'later' : 'earlier'}"]`,
    );
    (wanted !== null && wanted !== undefined && !wanted.disabled ? wanted : other)?.focus();
  }, [slots, id, addInput]);

  function move(key: string, delta: number, index: number) {
    const target = index + delta;
    if (target < 0 || target >= slots.length) return;
    onMove(key, delta);
    setAnnouncement(`Image ${index + 1} moved to position ${target + 1} of ${slots.length}.`);
    focusRequest.current = { key, action: delta < 0 ? 'earlier' : 'later' };
  }

  function remove(key: string, index: number) {
    onRemove(key);
    setAnnouncement(`Image ${index + 1} removed.`);
    focusRequest.current = { key, action: 'add' };
  }

  return (
    <fieldset className="field image-list">
      <legend>Images</legend>
      {empty && (
        <p className="hint" id={`${id}-hint`}>
          Choose JPEG, PNG, WebP or GIF files, up to {MEDIA_MAX_PER_POST} in one post. Each is
          converted to JPEG in your browser before it is uploaded. One image makes a card. Two or
          more make a carousel, in the order shown here. The first is the cover.
        </p>
      )}
      <label htmlFor={`${id}-add-input`} className={empty ? undefined : 'visually-hidden'}>
        Add images
      </label>
      <input
        id={`${id}-add-input`}
        ref={addInput}
        type="file"
        multiple
        accept="image/*"
        data-field-key="mediaAssetId"
        disabled={busy || full}
        className={empty ? undefined : 'visually-hidden'}
        tabIndex={empty ? undefined : -1}
        aria-describedby={empty ? `${id}-hint` : undefined}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          if (files.length > 0) onAdd(files);
        }}
      />
      <input
        ref={replaceInput}
        type="file"
        accept="image/*"
        className="visually-hidden"
        tabIndex={-1}
        aria-label="Choose the replacement image"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          const key = replaceKey.current;
          if (file !== undefined && key !== undefined) onReplace(key, file);
        }}
      />
      {notice !== undefined && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {notice}
        </p>
      )}
      {fieldError !== undefined && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {fieldError}
        </p>
      )}
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
      {!empty && (
        <>
          <p className="meta">
            {slots.length} of {MEDIA_MAX_PER_POST} images. The first image is the cover.
          </p>
          <ol className="image-items" aria-label="Images, in the order they are posted">
            {slots.map((slot, index) => (
              <li
                key={slot.key}
                ref={(element) => {
                  if (element === null) rows.current.delete(slot.key);
                  else rows.current.set(slot.key, element);
                }}
              >
                <ImageRow
                  slot={slot}
                  position={index + 1}
                  total={slots.length}
                  statusText={PHASE_TEXT[slot.phase]}
                  onEarlier={() => move(slot.key, -1, index)}
                  onLater={() => move(slot.key, 1, index)}
                  onReplace={() => {
                    replaceKey.current = slot.key;
                    replaceInput.current?.click();
                  }}
                  onRemove={() => remove(slot.key, index)}
                  onRetry={() => onRetry(slot.key)}
                />
              </li>
            ))}
          </ol>
          <div className="actions">
            <button
              type="button"
              id={`${id}-add`}
              disabled={busy || full}
              onClick={() => addInput.current?.click()}
            >
              Add images
            </button>
            {full && <span className="meta">A post can have {MEDIA_MAX_PER_POST} images.</span>}
          </div>
        </>
      )}
      {!empty && (
        <div className="image-rules">
          <p className="meta">
            The app posts several images to Instagram, to Facebook Pages and to Discord channels
            that are linked. Every other account is posted by hand: you download the images and
            upload them yourself.
          </p>
          {slots.length >= 2 && automaticNames.length > 0 && (
            <p className="meta">The app will post this carousel to {automaticNames.join(', ')}.</p>
          )}
          {slots.length >= 2 && byHandNames.length > 0 && (
            <p className="meta">
              Posted by hand, with the images to download on Ready to post: {byHandNames.join(', ')}
              .
            </p>
          )}
          {shapeNotes.map((note) => (
            <p key={note} className="notice" role="note">
              {note}
            </p>
          ))}
        </div>
      )}
    </fieldset>
  );
}
