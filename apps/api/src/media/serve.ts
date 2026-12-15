import type { ErrorBody } from '@sp/contracts';
import { serveVideo } from './serve-video.js';
import { MEDIA_CACHE_CONTROL, MEDIA_KEY_PATTERN, MEDIA_ROUTE, isVideoKey } from './storage.js';

function errorResponse(status: number, body: ErrorBody, headers: HeadersInit = {}): Response {
  return Response.json(body, { status, headers });
}

const notFoundResponse = (): Response =>
  errorResponse(404, { error: { code: 'not_found', message: 'Not found.' } });

/**
 * Serves a stored image for `GET` or `HEAD /media/<key>`.
 *
 * There is no sign-in: these addresses are public by design, so that Instagram can fetch
 * the image when it publishes. The keys contain a random UUID, so they cannot be guessed.
 */
export async function serveMedia(request: Request, bucket: R2Bucket): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return errorResponse(
      405,
      { error: { code: 'forbidden', message: 'Use GET to fetch an image.' } },
      { Allow: 'GET, HEAD' },
    );
  }
  const { pathname } = new URL(request.url);
  const prefix = `${MEDIA_ROUTE}/`;
  if (!pathname.startsWith(prefix)) return notFoundResponse();
  const key = pathname.slice(prefix.length);
  // Anything that is not exactly the shape of a key is refused before R2 is asked.
  if (!MEDIA_KEY_PATTERN.test(key)) return notFoundResponse();

  // Videos are large and are fetched in ranges: see serve-video.ts. Images are unchanged.
  if (isVideoKey(key)) return serveVideo(request, bucket, key, notFoundResponse);

  const object = await bucket.get(key);
  if (object === null) return notFoundResponse();

  const headers = new Headers({
    'Content-Type': object.httpMetadata?.contentType ?? 'image/jpeg',
    'Cache-Control': MEDIA_CACHE_CONTROL,
    'X-Content-Type-Options': 'nosniff',
    ETag: object.httpEtag,
    'Content-Length': String(object.size),
  });
  return new Response(request.method === 'HEAD' ? null : object.body, { status: 200, headers });
}
