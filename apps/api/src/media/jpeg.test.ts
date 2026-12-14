import { describe, expect, it } from 'vitest';
import { fakeJpeg } from '../../test/helpers.js';
import { readJpegSize } from './jpeg.js';

function concat(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

describe('readJpegSize', () => {
  it('reads width and height from the frame header', () => {
    expect(readJpegSize(fakeJpeg(1080, 1350))).toEqual({ width: 1080, height: 1350 });
  });

  it('skips over other segments first', () => {
    const jpeg = fakeJpeg(640, 480);
    const comment = new Uint8Array([0xff, 0xfe, 0x00, 0x05, 0x61, 0x62, 0x63]);
    const withComment = concat(jpeg.subarray(0, 2), comment, jpeg.subarray(2));
    expect(readJpegSize(withComment)).toEqual({ width: 640, height: 480 });
  });

  it.each([
    ['empty', new Uint8Array(0)],
    ['a PNG', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])],
    ['HTML', new TextEncoder().encode('<html><script>alert(1)</script></html>')],
    ['a JPEG start with nothing after it', new Uint8Array([0xff, 0xd8, 0xff])],
    ['a truncated frame header', fakeJpeg(10, 10).subarray(0, 12)],
    [
      'a segment length that runs past the end',
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0x00]),
    ],
    ['a zero-sized frame', fakeJpeg(0, 10)],
  ])('returns undefined for %s', (_label, bytes) => {
    expect(readJpegSize(bytes)).toBeUndefined();
  });
});
