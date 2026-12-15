import { MEDIA_CACHE_CONTROL } from './storage.js';

type ByteRange = { readonly start: number; readonly end: number };

/**
 * Reads a `Range` header for an object of `size` bytes.
 * - `null`: no range was asked for, or it is one this server does not take (another unit, or
 *   several ranges), so the whole object is sent. RFC 9110 allows ignoring a Range header.
 * - `'unsatisfiable'`: a single range that lies outside the object.
 */
export function parseRange(
  header: string | null,
  size: number,
): ByteRange | 'unsatisfiable' | null {
  if (header === null) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return null;
  const first = match[1] ?? '';
  const last = match[2] ?? '';
  if (first === '' && last === '') return null;
  if (first === '') {
    // A suffix: the last N bytes.
    const count = Number(last);
    if (!Number.isSafeInteger(count) || count === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - count), end: size - 1 };
  }
  const start = Number(first);
  if (!Number.isSafeInteger(start) || start >= size) return 'unsatisfiable';
  if (last === '') return { start, end: size - 1 };
  const end = Number(last);
  if (!Number.isSafeInteger(end) || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

/**
 * Serves a stored video for `GET` or `HEAD /media/<key>`, with byte ranges so that a browser can
 * seek and a platform can fetch it in pieces. The object is streamed from R2, never buffered.
 *
 * Only a single range is answered with 206. A request for several ranges gets the whole file.
 */
export async function serveVideo(
  request: Request,
  bucket: R2Bucket,
  key: string,
  notFound: () => Response,
): Promise<Response> {
  const head = await bucket.head(key);
  if (head === null) return notFound();
  const size = head.size;

  const baseHeaders: Record<string, string> = {
    'Content-Type': head.httpMetadata?.contentType ?? 'video/mp4',
    'Cache-Control': MEDIA_CACHE_CONTROL,
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
    ETag: head.httpEtag,
  };

  const ifNoneMatch = request.headers.get('If-None-Match');
  if (ifNoneMatch !== null && ifNoneMatch.split(',').some((tag) => tag.trim() === head.httpEtag)) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  // If-Range: the range only applies while the file is the one the client saw.
  const ifRange = request.headers.get('If-Range');
  const rangeHeader =
    ifRange !== null && ifRange.trim() !== head.httpEtag ? null : request.headers.get('Range');
  const range = parseRange(rangeHeader, size);

  if (range === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...baseHeaders, 'Content-Range': `bytes */${size}` },
    });
  }

  const isHead = request.method === 'HEAD';
  if (range === null) {
    const headers = new Headers({ ...baseHeaders, 'Content-Length': String(size) });
    if (isHead) return new Response(null, { status: 200, headers });
    const object = await bucket.get(key);
    if (object === null) return notFound();
    return new Response(object.body, { status: 200, headers });
  }

  const length = range.end - range.start + 1;
  const headers = new Headers({
    ...baseHeaders,
    'Content-Length': String(length),
    'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
  });
  if (isHead) return new Response(null, { status: 206, headers });
  const object = await bucket.get(key, { range: { offset: range.start, length } });
  if (object === null) return notFound();
  return new Response(object.body, { status: 206, headers });
}
