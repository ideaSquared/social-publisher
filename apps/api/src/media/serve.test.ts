import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { serveMedia } from './serve.js';

const KEY = '0b9a2f5e-1111-4222-8333-444455556666/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg';
const BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3]);
const get = (path: string, method = 'GET') =>
  serveMedia(new Request(`https://app.test${path}`, { method }), env.MEDIA);

async function expectNotFound(path: string): Promise<void> {
  const response = await get(path);
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: { code: 'not_found', message: 'Not found.' } });
}

describe('serveMedia', () => {
  it('serves a stored image with long-lived caching and no sniffing', async () => {
    await env.MEDIA.put(KEY, BYTES, { httpMetadata: { contentType: 'image/jpeg' } });
    const response = await get(`/media/${KEY}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('etag')).toMatch(/^"?[0-9a-f]+"?$/);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
  });

  it('answers HEAD with the same headers and no body', async () => {
    const response = await get(`/media/${KEY}`, 'HEAD');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('etag')).not.toBeNull();
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  it('defaults the content type to JPEG when the object has none', async () => {
    const key = '0b9a2f5e-1111-4222-8333-444455556666/bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg';
    await env.MEDIA.put(key, BYTES);
    expect((await get(`/media/${key}`)).headers.get('content-type')).toBe('image/jpeg');
  });

  it('answers 404 in the API error shape for a well-formed key that is not stored', async () => {
    await expectNotFound('/media/0b9a2f5e-1111-4222-8333-444455556666/missing.jpg');
  });

  it.each([
    ['a path that climbs out', '/media/../x'],
    ['an encoded climb', '/media/%2e%2e/x.jpg'],
    ['an encoded slash', '/media/a%2fb/c.jpg'],
    ['too many parts', '/media/a/b/c.jpg'],
    ['upper case', '/media/A/B.jpg'],
    ['no folder', '/media/image.jpg'],
    ['another extension', '/media/a/b.png'],
    ['an empty key', '/media/'],
    ['a trailing slash', `/media/${KEY}/`],
    ['another prefix', `/other/${KEY}`],
  ])('refuses %s without asking the bucket', async (_label, path) => {
    await expectNotFound(path);
  });

  it('refuses other methods with 405', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const response = await get(`/media/${KEY}`, method);
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('GET, HEAD');
    }
    expect((await env.MEDIA.head(KEY))?.size).toBe(BYTES.length);
  });
});
