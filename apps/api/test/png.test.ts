import { decode } from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { readJpegSize } from '../src/media/jpeg.js';
import { MAX_PIXELS, PngError, decodePng, looksLikePng, pngToJpeg } from '../src/media/png.js';
import { PNG_FIXTURES, PNG_HEIGHT, PNG_WIDTH } from './png-fixtures.js';

const fromBase64 = (value: string): Uint8Array =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
const toHex = (bytes: Uint8Array): string =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A PNG with unfiltered rows. `rows` holds the bytes of each row, without the filter byte. */
async function makePng(options: {
  width: number;
  height: number;
  colourType: number;
  depth: number;
  rows: Uint8Array;
  rowBytes: number;
  interlace?: number;
}): Promise<Uint8Array> {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, options.width);
  view.setUint32(4, options.height);
  header[8] = options.depth;
  header[9] = options.colourType;
  header[12] = options.interlace ?? 0;
  const raw = new Uint8Array((options.rowBytes + 1) * options.height);
  for (let y = 0; y < options.height; y += 1) {
    raw.set(
      options.rows.subarray(y * options.rowBytes, (y + 1) * options.rowBytes),
      y * (options.rowBytes + 1) + 1,
    );
  }
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', await deflate(raw)),
    chunk('IEND', new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

describe('decodePng against files written by Pillow', () => {
  for (const [name, fixture] of Object.entries(PNG_FIXTURES)) {
    it(`reads ${name} to the same pixels Pillow does`, async () => {
      const image = await decodePng(fromBase64(fixture.png));
      expect(image.width).toBe(PNG_WIDTH);
      expect(image.height).toBe(PNG_HEIGHT);
      const rgb = new Uint8Array(image.width * image.height * 3);
      for (let i = 0; i < image.width * image.height; i += 1) {
        rgb.set(image.rgba.subarray(i * 4, i * 4 + 3), i * 3);
        expect(image.rgba[i * 4 + 3]).toBe(255);
      }
      // Compositing may differ by one in the last place between two correct implementations.
      const expected = fixture.rgb;
      const actual = toHex(rgb);
      let worst = 0;
      for (let i = 0; i < expected.length; i += 2) {
        worst = Math.max(
          worst,
          Math.abs(parseInt(expected.slice(i, i + 2), 16) - parseInt(actual.slice(i, i + 2), 16)),
        );
      }
      expect(worst).toBeLessThanOrEqual(1);
    });
  }
});

describe('decodePng', () => {
  it('reads 16-bit RGB by its high bytes', async () => {
    const rows = new Uint8Array([
      // (255, 0, 128) and (0, 255, 64), each sample as two bytes
      0xff, 0xee, 0x00, 0x11, 0x80, 0x00, 0x00, 0x22, 0xff, 0xff, 0x40, 0x40,
    ]);
    const image = await decodePng(
      await makePng({ width: 2, height: 1, colourType: 2, depth: 16, rows, rowBytes: 12 }),
    );
    expect([...image.rgba]).toEqual([255, 0, 128, 255, 0, 255, 64, 255]);
  });

  it('flattens transparency onto white', async () => {
    const rows = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 255]);
    const image = await decodePng(
      await makePng({ width: 2, height: 1, colourType: 6, depth: 8, rows, rowBytes: 8 }),
    );
    expect([...image.rgba]).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
  });

  it.each([
    ['not a PNG', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])],
    ['empty', new Uint8Array()],
    ['a JPEG', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])],
  ])('refuses %s', async (_label, bytes) => {
    await expect(decodePng(bytes)).rejects.toBeInstanceOf(PngError);
  });

  it('refuses an interlaced PNG with a message that says what to do', async () => {
    const png = await makePng({
      width: 1,
      height: 1,
      colourType: 2,
      depth: 8,
      rows: new Uint8Array([1, 2, 3]),
      rowBytes: 3,
      interlace: 1,
    });
    await expect(decodePng(png)).rejects.toThrow(/interlac/i);
  });

  it('refuses a picture with too many pixels before inflating anything', async () => {
    const header = new Uint8Array(13);
    new DataView(header.buffer).setUint32(0, 4000);
    new DataView(header.buffer).setUint32(4, 4000);
    header[8] = 8;
    header[9] = 0;
    expect(4000 * 4000).toBeGreaterThan(MAX_PIXELS);
    const bytes = new Uint8Array([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...chunk('IHDR', header),
    ]);
    await expect(decodePng(bytes)).rejects.toThrow(/pixels/);
  });

  it('refuses data that inflates to more than the header says', async () => {
    const header = new Uint8Array(13);
    new DataView(header.buffer).setUint32(0, 2);
    new DataView(header.buffer).setUint32(4, 2);
    header[8] = 8;
    header[9] = 0;
    // 2 x 2 grey needs 6 bytes. This stream holds a megabyte.
    const bomb = await deflate(new Uint8Array(1_000_000));
    const parts = [
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', header),
      chunk('IDAT', bomb),
      chunk('IEND', new Uint8Array()),
    ];
    const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.length;
    }
    await expect(decodePng(bytes)).rejects.toBeInstanceOf(PngError);
  });

  it('refuses a PNG cut short', async () => {
    const whole = fromBase64(PNG_FIXTURES['rgb']?.png ?? '');
    await expect(decodePng(whole.subarray(0, 60))).rejects.toBeInstanceOf(PngError);
  });

  it('recognises the PNG signature', () => {
    expect(looksLikePng(fromBase64(PNG_FIXTURES['rgb']?.png ?? ''))).toBe(true);
    expect(looksLikePng(new Uint8Array([0xff, 0xd8, 0xff]))).toBe(false);
  });
});

describe('pngToJpeg', () => {
  it('turns a Pillow PNG into a JPEG of the same size that looks like it', async () => {
    const png = fromBase64(PNG_FIXTURES['rgb']?.png ?? '');
    const jpeg = await pngToJpeg(png);
    expect(readJpegSize(jpeg)).toEqual({ width: PNG_WIDTH, height: PNG_HEIGHT });
    const back = decode(jpeg, { useTArray: true, formatAsRGBA: true });
    const source = await decodePng(png);
    let total = 0;
    for (let i = 0; i < source.rgba.length; i += 4) {
      for (let c = 0; c < 3; c += 1) {
        total += Math.abs((back.data[i + c] ?? 0) - (source.rgba[i + c] ?? 0));
      }
    }
    // A noisy 19 x 13 test picture is the worst case for JPEG; flat cards are far closer.
    expect(total / (PNG_WIDTH * PNG_HEIGHT * 3)).toBeLessThan(25);
  });

  it('converts a 1080 x 1350 card within the Worker, to a small JPEG', async () => {
    const width = 1080;
    const height = 1350;
    const rowBytes = width * 3;
    const rows = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const at = y * rowBytes + x * 3;
        // A blue card with a lighter block of "text" in it.
        const inBlock = x > 100 && x < 980 && y > 400 && y < 900 && (x + y) % 9 < 3;
        rows[at] = inBlock ? 240 : 20;
        rows[at + 1] = inBlock ? 240 : 60;
        rows[at + 2] = inBlock ? 255 : 140;
      }
    }
    const png = await makePng({ width, height, colourType: 2, depth: 8, rows, rowBytes });
    const started = Date.now();
    const jpeg = await pngToJpeg(png);
    const elapsed = Date.now() - started;
    expect(readJpegSize(jpeg)).toEqual({ width, height });
    expect(jpeg.length).toBeLessThan(8 * 1024 * 1024);
    expect(jpeg.length).toBeGreaterThan(1000);
    // Generous: a slow shared runner must not fail this. It is here to catch a blow-up.
    expect(elapsed).toBeLessThan(15_000);
  });
});
