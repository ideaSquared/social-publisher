import { describe, expect, it } from 'vitest';
import { publicMedia } from './public-address.js';
import { MEDIA_KEY_PATTERN, createR2Storage, isVideoKey } from './storage.js';
import { videoPublicUrl } from './video-uploads.js';

const key = '0a1b2c3d-0000-4000-8000-000000000001/0a1b2c3d-0000-4000-8000-000000000002.mp4';

describe('video addresses', () => {
  it('gives a video the full https address, as an image', () => {
    const media = publicMedia('https://social.example.test', videoPublicUrl);
    expect(media.publiclyReachable).toBe(true);
    expect(media.publicUrl(key)).toBe(`https://social.example.test/media/${key}`);
  });

  it('gives only the path when the site address is not https', () => {
    const media = publicMedia('http://localhost:8787', videoPublicUrl);
    expect(media.publiclyReachable).toBe(false);
    expect(media.publicUrl(key)).toBe(`/media/${key}`);
  });

  it('works through the image storage address helper too, which the engine uses', () => {
    const storage = createR2Storage({} as R2Bucket);
    expect(storage.publicUrl(key)).toBe(`/media/${key}`);
    expect(
      publicMedia('https://social.example.test', (k) => storage.publicUrl(k)).publicUrl(key),
    ).toBe(`https://social.example.test/media/${key}`);
  });

  it('knows a video key, and accepts only the three shapes', () => {
    expect(isVideoKey(key)).toBe(true);
    expect(isVideoKey('a/b.jpg')).toBe(false);
    expect(MEDIA_KEY_PATTERN.test('a/b.mov')).toBe(true);
    expect(MEDIA_KEY_PATTERN.test('a/b.webm')).toBe(false);
    expect(MEDIA_KEY_PATTERN.test('a/b.mp4.jpg.exe')).toBe(false);
    expect(MEDIA_KEY_PATTERN.test('../b.mp4')).toBe(false);
    expect(() => videoPublicUrl('../../etc/passwd')).toThrow();
  });
});
