import { describe, expect, it } from 'vitest';
import { publicMedia } from './public-address.js';

const pathFor = (key: string): string => `/media/${key}`;

describe('publicMedia', () => {
  it('gives a platform the whole https address of an image', () => {
    const media = publicMedia('https://social.example.test', pathFor);
    expect(media.publiclyReachable).toBe(true);
    expect(media.publicUrl('w/a.jpg')).toBe('https://social.example.test/media/w/a.jpg');
  });

  it('ignores a path or trailing slash on the setting', () => {
    const media = publicMedia('https://social.example.test/app/', pathFor);
    expect(media.publicUrl('w/a.jpg')).toBe('https://social.example.test/media/w/a.jpg');
  });

  it.each([undefined, '', 'not an address', 'http://localhost:8787'])(
    'marks images as not reachable when the setting is %j',
    (setting) => {
      const media = publicMedia(setting, pathFor);
      expect(media.publiclyReachable).toBe(false);
      expect(media.publicUrl('w/a.jpg')).toBe('/media/w/a.jpg');
    },
  );
});
