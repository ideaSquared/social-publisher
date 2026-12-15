import type { RangeReader } from './mp4.js';
import { MEDIA_CACHE_CONTROL, MEDIA_KEY_PATTERN } from './storage.js';

/** One finished part of a multipart upload, as R2 reports it. */
export interface StoredPart {
  readonly partNumber: number;
  readonly etag: string;
}

/**
 * Where videos are kept while they are sent in parts, and after. Nothing here ever holds a
 * whole video in memory: a part is streamed in, a file is read by range or as a stream.
 */
export interface VideoStorage {
  /** Starts a multipart upload. Returns R2's id for it. */
  createUpload(key: string, contentType: string): Promise<string>;
  /**
   * Streams one part to R2. `length` must be the exact length of the body: R2 needs it known.
   * Sending the same part number again replaces it.
   */
  uploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: ReadableStream<Uint8Array>,
    length: number,
  ): Promise<StoredPart>;
  /** Joins the parts into the stored object. */
  complete(key: string, uploadId: string, parts: readonly StoredPart[]): Promise<void>;
  /** Throws away the parts. Aborting an upload that is already gone is not an error. */
  abort(key: string, uploadId: string): Promise<void>;
  /** The size of the stored object, or null when there is none. */
  size(key: string): Promise<number | null>;
  /** A reader for the stored object, by range. */
  reader(key: string, size: number): RangeReader;
  /** The stored object as a stream, from the start. Null when there is none. */
  stream(key: string): Promise<ReadableStream<Uint8Array> | null>;
  delete(key: string): Promise<void>;
}

function assertSafeKey(key: string): void {
  if (!MEDIA_KEY_PATTERN.test(key)) throw new Error('Invalid storage key');
}

/** Keeps videos in the R2 bucket bound to the Worker. */
export function createR2VideoStorage(bucket: R2Bucket): VideoStorage {
  return {
    async createUpload(key, contentType) {
      assertSafeKey(key);
      const upload = await bucket.createMultipartUpload(key, {
        httpMetadata: { contentType, cacheControl: MEDIA_CACHE_CONTROL },
      });
      return upload.uploadId;
    },
    async uploadPart(key, uploadId, partNumber, body, length) {
      assertSafeKey(key);
      // R2 needs a stream of known length. A fixed-length stream gives it one without
      // reading the part into memory first.
      const fixed = new FixedLengthStream(length);
      const piping = body.pipeTo(fixed.writable);
      const upload = bucket.resumeMultipartUpload(key, uploadId);
      const [part] = await Promise.all([upload.uploadPart(partNumber, fixed.readable), piping]);
      return { partNumber: part.partNumber, etag: part.etag };
    },
    async complete(key, uploadId, parts) {
      assertSafeKey(key);
      await bucket.resumeMultipartUpload(key, uploadId).complete([...parts]);
    },
    async abort(key, uploadId) {
      assertSafeKey(key);
      try {
        await bucket.resumeMultipartUpload(key, uploadId).abort();
      } catch {
        // Already completed, aborted or expired: nothing is left to throw away.
      }
    },
    async size(key) {
      assertSafeKey(key);
      const head = await bucket.head(key);
      return head === null ? null : head.size;
    },
    reader(key, size) {
      assertSafeKey(key);
      return {
        size,
        async read(offset, length) {
          if (offset >= size) return new Uint8Array();
          const object = await bucket.get(key, {
            range: { offset, length: Math.min(length, size - offset) },
          });
          if (object === null) throw new Error('The stored video is missing.');
          return new Uint8Array(await object.arrayBuffer());
        },
      };
    },
    async stream(key) {
      assertSafeKey(key);
      const object = await bucket.get(key);
      return object === null ? null : object.body;
    },
    async delete(key) {
      assertSafeKey(key);
      await bucket.delete(key);
    },
  };
}
