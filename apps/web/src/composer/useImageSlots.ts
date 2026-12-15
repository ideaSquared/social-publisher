import { useCallback, useEffect, useRef, useState } from 'react';
import { MEDIA_MAX_PER_POST } from '@sp/contracts';
import type { MediaAssetDto } from '@sp/contracts';
import { ApiError, uploadMedia } from '../api/client.js';
import { ImageConversionError, toJpeg } from '../media/toJpeg.js';

/** Shown when the upload never reached the app, which is what an expired Cloudflare Access sign-in looks like. */
export const UPLOAD_NOT_REACHED_MESSAGE =
  'The upload did not reach the app. Your Cloudflare Access sign-in may have expired. Reload the page and try again.';

export function describeMediaError(error: unknown): string {
  if (error instanceof ImageConversionError) return error.message;
  if (error instanceof ApiError) {
    if (error.kind === 'redirect' || error.kind === 'unreadable') return UPLOAD_NOT_REACHED_MESSAGE;
    if (error.kind === 'network') {
      return 'The upload could not reach the server. Check your connection and try again. If your connection is fine, your Cloudflare Access sign-in may have expired: reload the page.';
    }
    if (error.code === 'payload_too_large' || error.status === 413) {
      return 'The server says this image is too large. Choose a smaller image.';
    }
    if (error.code === 'unsupported_media' || error.status === 415) {
      return 'The server does not accept this type of image. Choose a JPEG, PNG, WebP or GIF file.';
    }
    if (error.code === 'forbidden' || error.status === 403) {
      return 'You do not have permission to upload images to this venture.';
    }
    if (error.code === 'not_found' || error.status === 404) {
      return 'The venture was not found, so the image could not be uploaded. Reload the page and try again.';
    }
    if (error.code === 'unauthenticated' || error.status === 401) {
      return 'You are signed out, so the image could not be uploaded. Sign in and try again.';
    }
    return error.message;
  }
  return 'The image could not be added. Try again.';
}

/**
 * One place in the post's list of images.
 *
 * - `waiting`, `preparing`, `uploading`: a file was chosen and is on its way. `media` is null,
 *   or the image being replaced, which stays until the new one is uploaded.
 * - `ready`: stored on the server. `media` is set.
 * - `failed`: the file could not be added. `error` says why and `file` is kept so it can be tried
 *   again. A failed replacement keeps the old image in `media`.
 */
export interface ImageSlot {
  readonly key: string;
  readonly phase: 'waiting' | 'preparing' | 'uploading' | 'ready' | 'failed';
  readonly fileName: string;
  readonly media: MediaAssetDto | null;
  readonly error: string | undefined;
  readonly file: File | undefined;
}

export const PHASE_TEXT: Readonly<Record<ImageSlot['phase'], string>> = {
  waiting: 'Waiting',
  preparing: 'Preparing image',
  uploading: 'Uploading image',
  ready: 'Uploaded',
  failed: 'Failed',
};

let slotCounter = 0;
const nextKey = (): string => {
  slotCounter += 1;
  return `slot-${slotCounter}`;
};

const readySlot = (media: MediaAssetDto): ImageSlot => ({
  key: nextKey(),
  phase: 'ready',
  fileName: media.filename,
  media,
  error: undefined,
  file: undefined,
});

/** Moves the item with `key` by `delta` places. Out of range leaves the list as it is. */
export function moveSlot<T extends { readonly key: string }>(
  items: readonly T[],
  key: string,
  delta: number,
): readonly T[] {
  const from = items.findIndex((item) => item.key === key);
  const to = from + delta;
  const moving = items[from];
  if (moving === undefined || to < 0 || to >= items.length) return items;
  const next = items.filter((item) => item.key !== key);
  next.splice(to, 0, moving);
  return next;
}

export interface ImageSlots {
  readonly slots: readonly ImageSlot[];
  /** The images that are stored, in order. What a save sends. */
  readonly media: readonly MediaAssetDto[];
  /** True while any file is being prepared or uploaded. */
  readonly busy: boolean;
  /** Said when more files were chosen than fit. Cleared by the next choice. */
  readonly notice: string | undefined;
  add(files: readonly File[]): void;
  replace(key: string, file: File): void;
  remove(key: string): void;
  move(key: string, delta: number): void;
  retry(key: string): void;
  /** Starts again from the images the server holds. */
  reset(media: readonly MediaAssetDto[]): void;
}

/**
 * The composer's list of images and their uploads. Files are prepared and uploaded one at a
 * time, in the order they were chosen, so the images keep that order.
 */
export function useImageSlots(workspaceId: string, initial: readonly MediaAssetDto[]): ImageSlots {
  const [slots, setSlots] = useState<readonly ImageSlot[]>(() => initial.map(readySlot));
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const queue = useRef<Promise<void>>(Promise.resolve());
  /** The image a slot showed before a replacement began, so a failure can put it back. */
  const previous = useRef(new Map<string, MediaAssetDto>());
  const workspace = useRef(workspaceId);
  const latest = useRef(slots);
  useEffect(() => {
    workspace.current = workspaceId;
    latest.current = slots;
  });

  const patch = useCallback((key: string, change: Partial<ImageSlot>) => {
    setSlots((current) =>
      current.map((slot) => (slot.key === key ? { ...slot, ...change } : slot)),
    );
  }, []);

  const upload = useCallback(
    async (key: string, file: File) => {
      patch(key, { phase: 'preparing', error: undefined });
      try {
        const jpeg = await toJpeg(file);
        patch(key, { phase: 'uploading' });
        const media = await uploadMedia(workspace.current, jpeg.blob, file.name);
        previous.current.delete(key);
        patch(key, {
          phase: 'ready',
          media,
          fileName: media.filename,
          file: undefined,
          error: undefined,
        });
      } catch (error) {
        const before = previous.current.get(key);
        previous.current.delete(key);
        // A failed replacement keeps the image that was there. A failed new image stays as a
        // row with its error, so the person sees which one failed and can try it again.
        patch(
          key,
          before === undefined
            ? { phase: 'failed', error: describeMediaError(error), file }
            : { phase: 'ready', media: before, error: describeMediaError(error), file: undefined },
        );
      }
    },
    [patch],
  );

  const enqueue = useCallback(
    (key: string, file: File) => {
      queue.current = queue.current.then(() => upload(key, file));
    },
    [upload],
  );

  const add = useCallback(
    (files: readonly File[]) => {
      setNotice(undefined);
      const room = Math.max(0, MEDIA_MAX_PER_POST - latest.current.length);
      const chosen = files.slice(0, room);
      if (files.length > room) {
        setNotice(
          room === 0
            ? `A post can have ${MEDIA_MAX_PER_POST} images, so nothing was added.`
            : `A post can have ${MEDIA_MAX_PER_POST} images. ${files.length - room} of the ${files.length} files chosen were not added.`,
        );
      }
      const created = chosen.map((file): ImageSlot => ({
        key: nextKey(),
        phase: 'waiting',
        fileName: file.name,
        media: null,
        error: undefined,
        file,
      }));
      // Count the new rows at once, so a second choice before the next render sees them.
      latest.current = [...latest.current, ...created];
      setSlots((current) => [...current, ...created]);
      // The uploads run one after another, in the order chosen.
      for (const slot of created) {
        if (slot.file !== undefined) enqueue(slot.key, slot.file);
      }
    },
    [enqueue],
  );

  const replace = useCallback(
    (key: string, file: File) => {
      setNotice(undefined);
      setSlots((current) => {
        const slot = current.find((item) => item.key === key);
        if (slot?.media != null) previous.current.set(key, slot.media);
        return current.map((item) =>
          item.key === key
            ? { ...item, phase: 'waiting', fileName: file.name, error: undefined, file }
            : item,
        );
      });
      enqueue(key, file);
    },
    [enqueue],
  );

  const retry = useCallback(
    (key: string) => {
      const slot = slots.find((item) => item.key === key);
      if (slot?.file !== undefined) {
        patch(key, { phase: 'waiting', error: undefined });
        enqueue(key, slot.file);
      }
    },
    [slots, patch, enqueue],
  );

  const remove = useCallback((key: string) => {
    setNotice(undefined);
    previous.current.delete(key);
    setSlots((current) => current.filter((slot) => slot.key !== key));
  }, []);

  const move = useCallback((key: string, delta: number) => {
    setSlots((current) => moveSlot(current, key, delta));
  }, []);

  const reset = useCallback((media: readonly MediaAssetDto[]) => {
    previous.current.clear();
    setNotice(undefined);
    setSlots(media.map(readySlot));
  }, []);

  const ready = slots.flatMap((slot) => (slot.media === null ? [] : [slot.media]));
  const busy = slots.some((slot) => ['waiting', 'preparing', 'uploading'].includes(slot.phase));
  return {
    slots,
    media: ready,
    busy,
    notice,
    add,
    replace,
    remove,
    move,
    retry,
    reset,
  };
}
