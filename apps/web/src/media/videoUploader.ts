import { VIDEO_PART_BYTES } from '@sp/contracts';
import type { VideoAssetDto, VideoUploadDto } from '@sp/contracts';
import { ApiError } from '../api/client.js';
import { videoMimeTypeOf } from './videoFile.js';
import type { VideoUploadApi } from './videoApi.js';

/** Remembers which upload belongs to which file, so that a reload can carry on. */
export interface UploadStore {
  get(fingerprint: string): string | undefined;
  set(fingerprint: string, uploadId: string): void;
  remove(fingerprint: string): void;
  /** The unfinished uploads remembered for a workspace, for a reminder. */
  list(workspaceId: string): ReadonlyArray<{ readonly name: string; readonly size: number }>;
}

const STORE_PREFIX = 'sp.video-upload.';

/** Keeps the uploads in `localStorage`. A browser that will not store anything just never resumes. */
export function localUploadStore(storage: Storage | undefined = safeStorage()): UploadStore {
  return {
    get: (fingerprint) => {
      try {
        return storage?.getItem(STORE_PREFIX + fingerprint) ?? undefined;
      } catch {
        return undefined;
      }
    },
    set: (fingerprint, uploadId) => {
      try {
        storage?.setItem(STORE_PREFIX + fingerprint, uploadId);
      } catch {
        // Not being able to remember is not an error.
      }
    },
    remove: (fingerprint) => {
      try {
        storage?.removeItem(STORE_PREFIX + fingerprint);
      } catch {
        // As above.
      }
    },
    list: (workspaceId) => {
      const found: Array<{ name: string; size: number }> = [];
      try {
        if (storage === undefined) return found;
        for (let i = 0; i < storage.length; i += 1) {
          const key = storage.key(i);
          if (key === null || !key.startsWith(`${STORE_PREFIX}${workspaceId}|`)) continue;
          const [, name, size] = key.slice(STORE_PREFIX.length).split('|');
          if (name !== undefined && size !== undefined) found.push({ name, size: Number(size) });
        }
      } catch {
        // Nothing to list.
      }
      return found;
    },
  };
}

function safeStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** What identifies a file across reloads: the workspace, its name and size, and its date. */
export function fingerprintOf(
  workspaceId: string,
  file: Pick<File, 'name' | 'size' | 'lastModified'>,
): string {
  return `${workspaceId}|${file.name.replaceAll('|', '_')}|${file.size}|${file.lastModified}`;
}

/** The upload stopped on one part, after trying it again. */
export class PartFailedError extends Error {
  constructor(
    readonly partNumber: number,
    override readonly cause: ApiError | undefined,
  ) {
    super(cause?.message ?? `Part ${partNumber} could not be sent.`);
    this.name = 'PartFailedError';
  }
}

export interface UploadProgress {
  readonly sentBytes: number;
  readonly totalBytes: number;
  readonly partsDone: number;
  readonly totalParts: number;
}

export interface UploadOptions {
  readonly file: File;
  readonly workspaceId: string;
  readonly api: VideoUploadApi;
  readonly store: UploadStore;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: UploadProgress) => void;
  /** Called with a short plain sentence when something worth saying happens, such as a resume. */
  readonly onNote?: (note: string) => void;
  /** How many times a part is tried. */
  readonly attempts?: number;
  /** Waits before trying a part again. Replaced in tests. */
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly coverMediaAssetId?: string | undefined;
}

const isAbort = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError';

/** Network trouble and server trouble are worth another try. A refusal is not. */
function worthRetrying(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

function defaultWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Sends a video in parts, and resolves with the stored video. It carries on from an earlier
 * attempt when the server remembers one (after a pause, a failure or a reload), sends only the
 * parts the server does not have, and tries each part again a few times before giving up.
 *
 * Aborting the signal stops it at once and leaves the upload on the server to be resumed.
 * Throws `PartFailedError` when a part keeps failing, and the API's own error for a refusal.
 */
export async function uploadVideo(options: UploadOptions): Promise<VideoAssetDto> {
  const { file, workspaceId, api, store, signal, onProgress } = options;
  const attempts = options.attempts ?? 3;
  const wait = options.wait ?? defaultWait;
  const fingerprint = fingerprintOf(workspaceId, file);

  // Find an earlier upload of this same file, if the server still has it.
  let upload: VideoUploadDto | undefined;
  const remembered = store.get(fingerprint);
  if (remembered !== undefined) {
    try {
      const found = await api.status(workspaceId, remembered, signal);
      if (found.fileSize === file.size && found.state !== 'completing') upload = found;
      if (upload !== undefined && upload.parts.length > 0) {
        options.onNote?.(
          `Carrying on from an earlier upload of this file: ${upload.parts.length} of ${upload.totalParts} parts are already stored.`,
        );
      }
    } catch (error) {
      if (isAbort(error)) throw error;
      // Gone or unreadable: start again.
      store.remove(fingerprint);
    }
  }

  if (upload === undefined) {
    const started = await api.start(
      workspaceId,
      {
        filename: file.name,
        fileSize: file.size,
        mimeType: videoMimeTypeOf(file),
        ...(options.coverMediaAssetId === undefined
          ? {}
          : { coverMediaAssetId: options.coverMediaAssetId }),
      },
      signal,
    );
    if ('media' in started) {
      options.onNote?.('This video was uploaded before, so nothing needed to be sent.');
      return started.media;
    }
    upload = started.upload;
    store.set(fingerprint, upload.uploadId);
  }

  const { uploadId, totalParts } = upload;
  const partSize = upload.partSize > 0 ? upload.partSize : VIDEO_PART_BYTES;
  const stored = new Map(upload.parts.map((part) => [part.partNumber, part.size]));
  let sentBytes = [...stored.values()].reduce((sum, size) => sum + size, 0);
  const report = (current = 0): void =>
    onProgress({
      sentBytes: Math.min(file.size, sentBytes + current),
      totalBytes: file.size,
      partsDone: stored.size,
      totalParts,
    });
  report();

  if (upload.state !== 'completed') {
    for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
      if (stored.has(partNumber)) continue;
      const blob = file.slice((partNumber - 1) * partSize, partNumber * partSize);
      for (let attempt = 1; ; attempt += 1) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        try {
          await api.putPart(workspaceId, uploadId, partNumber, blob, {
            signal,
            onProgress: (loaded) => report(loaded),
          });
          break;
        } catch (error) {
          if (isAbort(error) || signal.aborted) throw new DOMException('Aborted', 'AbortError');
          if (!worthRetrying(error) || attempt >= attempts) {
            if (error instanceof ApiError && !worthRetrying(error)) throw error;
            throw new PartFailedError(partNumber, error instanceof ApiError ? error : undefined);
          }
          options.onNote?.(`Part ${partNumber} did not go through. Trying it again.`);
          await wait(1000 * 2 ** (attempt - 1), signal);
        }
      }
      stored.set(partNumber, blob.size);
      sentBytes += blob.size;
      report();
    }
  }

  try {
    const media = await api.complete(workspaceId, uploadId, options.coverMediaAssetId, signal);
    store.remove(fingerprint);
    return media;
  } catch (error) {
    // The server refused the file itself: the same upload would be refused again.
    if (error instanceof ApiError && (error.status === 415 || error.status === 422)) {
      store.remove(fingerprint);
    }
    throw error;
  }
}

export { isAbort };
