import { describe, expect, it, vi } from 'vitest';
import { checkPublicAccess } from './publicAccess.js';

function fetchReturning(response: Response | Error) {
  return vi.fn<typeof fetch>(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  );
}

/** A response with a type the Response constructor cannot produce itself. */
function withType(response: Response, type: ResponseType): Response {
  Object.defineProperty(response, 'type', { value: type });
  return response;
}

describe('checkPublicAccess', () => {
  const url = 'https://app.test/media/w/i.jpg';

  it('asks without cookies, without following redirects and without the cache', async () => {
    const fetchImpl = fetchReturning(
      new Response('x', { status: 200, headers: { 'content-type': 'image/jpeg' } }),
    );
    await checkPublicAccess(url, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith(url, {
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
    });
  });

  it('says public for a 200 image', async () => {
    const result = await checkPublicAccess(
      url,
      fetchReturning(new Response('x', { status: 200, headers: { 'content-type': 'image/jpeg' } })),
    );
    expect(result.status).toBe('public');
    expect(result.message).toBe(
      'Public. The address answers without signing in, so a platform can fetch the image.',
    );
  });

  it('says not public for an opaque redirect', async () => {
    const result = await checkPublicAccess(
      url,
      fetchReturning(withType(new Response(null, { status: 200 }), 'opaqueredirect')),
    );
    expect(result.status).toBe('not_public');
    expect(result.message.startsWith('Not public.')).toBe(true);
    expect(result.message).toContain('Bypass rule for /media/*');
  });

  it('says not public for a 3xx status', async () => {
    const result = await checkPublicAccess(
      url,
      fetchReturning(new Response(null, { status: 302, headers: { location: 'https://x.test' } })),
    );
    expect(result.status).toBe('not_public');
  });

  it('says not found for a 404', async () => {
    const result = await checkPublicAccess(url, fetchReturning(new Response('', { status: 404 })));
    expect(result).toEqual({ status: 'not_found', message: 'Not found at its address.' });
  });

  it('says could not check when the request throws', async () => {
    const result = await checkPublicAccess(url, fetchReturning(new TypeError('Failed to fetch')));
    expect(result).toEqual({ status: 'failed', message: 'Could not check. The request failed.' });
  });

  it('reports a 200 that is not an image as unexpected', async () => {
    const result = await checkPublicAccess(
      url,
      fetchReturning(
        new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      ),
    );
    expect(result).toEqual({ status: 'unexpected', message: 'Unexpected answer (status 200).' });
  });

  it('reports other statuses as unexpected', async () => {
    const result = await checkPublicAccess(url, fetchReturning(new Response('', { status: 500 })));
    expect(result).toEqual({ status: 'unexpected', message: 'Unexpected answer (status 500).' });
  });

  it('reports a 200 with no content type as unexpected', async () => {
    const response = new Response(null, { status: 200 });
    response.headers.delete('content-type');
    const result = await checkPublicAccess(url, fetchReturning(response));
    expect(result.status).toBe('unexpected');
  });
});
