import { encode } from 'jpeg-js';

/**
 * PNG to JPEG, inside the Worker, with no native code.
 *
 * Decoding is done here: a PNG is a zlib stream (inflated by the runtime's own
 * `DecompressionStream`) of filtered scanlines, which is short to undo. Encoding is `jpeg-js`,
 * a pure JavaScript baseline encoder (4:4:4, so text edges stay sharp). A 1080 x 1350 card takes
 * well under a second. The Durable Object does nothing else meanwhile, which is acceptable for
 * one person's tool and is why the pixel count is capped.
 *
 * Deliberately not supported, with a clear message instead of a wrong picture: interlaced PNGs,
 * and anything over `MAX_PIXELS`. Colour profiles and gamma are ignored, so the picture is read
 * as sRGB, which is what a screen-made card is. Transparency is flattened onto white.
 */

export class PngError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PngError';
  }
}

/** 2160 x 2700, twice the size of an Instagram portrait post. Keeps memory (about 5 bytes a pixel) low. */
export const MAX_PIXELS = 2160 * 2700;
export const JPEG_QUALITY = 92;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** True when the bytes start with the PNG signature. */
export function looksLikePng(bytes: Uint8Array): boolean {
  return SIGNATURE.every((byte, index) => bytes[index] === byte);
}

const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

interface Header {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colourType: number;
}

function readHeader(data: Uint8Array): Header {
  if (data.length !== 13) throw new PngError('The PNG header is damaged.');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const width = view.getUint32(0);
  const height = view.getUint32(4);
  const depth = data[8] ?? 0;
  const colourType = data[9] ?? -1;
  if (width === 0 || height === 0) throw new PngError('The PNG has no pixels.');
  // Check each side first, so width * height cannot be huge before it is compared.
  if (width > MAX_PIXELS || height > MAX_PIXELS || width * height > MAX_PIXELS) {
    throw new PngError(
      `The PNG is ${width} x ${height}. Send an image of at most ${MAX_PIXELS} pixels (for example 2160 x 2700).`,
    );
  }
  if (!DEPTHS[colourType]?.includes(depth)) throw new PngError('That kind of PNG is not valid.');
  if (data[10] !== 0 || data[11] !== 0) throw new PngError('That kind of PNG is not valid.');
  if (data[12] !== 0) {
    throw new PngError('Interlaced PNGs are not supported. Save the image without interlacing.');
  }
  return { width, height, depth, colourType };
}

/** Inflates a zlib stream, stopping with an error rather than producing more than `limit` bytes. */
async function inflate(compressed: Uint8Array, limit: number): Promise<Uint8Array> {
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const out = new Uint8Array(limit);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > limit) {
        throw new PngError('The PNG holds more data than its header says.');
      }
      out.set(value, length);
      length += value.length;
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof PngError) throw error;
    throw new PngError('The PNG data is damaged.');
  }
  if (length !== limit) throw new PngError('The PNG holds less data than its header says.');
  return out;
}

/** Undoes the per-row filters, in place. Returns the same array. */
function unfilter(raw: Uint8Array, rowBytes: number, height: number, bpp: number): Uint8Array {
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (rowBytes + 1);
    const filter = raw[rowStart] ?? 0;
    const start = rowStart + 1;
    const prev = y === 0 ? -1 : start - (rowBytes + 1);
    for (let x = 0; x < rowBytes; x += 1) {
      const left = x >= bpp ? (raw[start + x - bpp] ?? 0) : 0;
      const up = prev < 0 ? 0 : (raw[prev + x] ?? 0);
      const upLeft = prev < 0 || x < bpp ? 0 : (raw[prev + x - bpp] ?? 0);
      let add: number;
      switch (filter) {
        case 0:
          add = 0;
          break;
        case 1:
          add = left;
          break;
        case 2:
          add = up;
          break;
        case 3:
          add = (left + up) >> 1;
          break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
          break;
        }
        default:
          throw new PngError('The PNG data is damaged.');
      }
      raw[start + x] = ((raw[start + x] ?? 0) + add) & 0xff;
    }
  }
  return raw;
}

export interface FlatImage {
  readonly width: number;
  readonly height: number;
  /** RGBA, with alpha always 255: transparency was flattened onto white. */
  readonly rgba: Uint8Array;
}

/** Reads a PNG into opaque RGBA pixels. Throws `PngError` with a plain message. */
export async function decodePng(bytes: Uint8Array): Promise<FlatImage> {
  if (!looksLikePng(bytes)) throw new PngError('That is not a PNG image.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let header: Header | undefined;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  const parts: Uint8Array[] = [];
  let compressedLength = 0;
  let ended = false;

  let offset = 8;
  while (offset + 12 <= bytes.length && !ended) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const start = offset + 8;
    if (length > bytes.length - start - 4) throw new PngError('The PNG is cut short.');
    const data = bytes.subarray(start, start + length);
    if (type === 'IHDR') header = readHeader(data);
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') transparency = data;
    else if (type === 'IDAT') {
      parts.push(data);
      compressedLength += length;
    } else if (type === 'IEND') ended = true;
    offset = start + length + 4;
  }
  if (header === undefined || parts.length === 0 || !ended) {
    throw new PngError('The PNG is incomplete.');
  }
  const { width, height, depth, colourType } = header;
  if (colourType === 3 && palette === undefined) throw new PngError('The PNG has no palette.');

  const bitsPerPixel = (CHANNELS[colourType] ?? 1) * depth;
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const compressed = new Uint8Array(compressedLength);
  let at = 0;
  for (const part of parts) {
    compressed.set(part, at);
    at += part.length;
  }
  const raw = unfilter(await inflate(compressed, (rowBytes + 1) * height), rowBytes, height, bpp);

  const rgba = new Uint8Array(width * height * 4);
  const maxValue = 2 ** depth - 1;
  const sample = (row: number, index: number): number => {
    // The index-th sample of a row, as its full value (16-bit samples keep only the high byte).
    if (depth === 8) return raw[row + index] ?? 0;
    if (depth === 16) return raw[row + index * 2] ?? 0;
    const bit = index * depth;
    const byte = raw[row + (bit >> 3)] ?? 0;
    return (byte >> (8 - depth - (bit & 7))) & maxValue;
  };
  const scale = (value: number): number =>
    depth >= 8 ? value : Math.round((value * 255) / maxValue);

  for (let y = 0; y < height; y += 1) {
    const row = y * (rowBytes + 1) + 1;
    for (let x = 0; x < width; x += 1) {
      const out = (y * width + x) * 4;
      let r: number;
      let g: number;
      let b: number;
      let alpha = 255;
      if (colourType === 0) {
        r = g = b = scale(sample(row, x));
      } else if (colourType === 4) {
        r = g = b = sample(row, x * 2);
        alpha = sample(row, x * 2 + 1);
      } else if (colourType === 2) {
        r = sample(row, x * 3);
        g = sample(row, x * 3 + 1);
        b = sample(row, x * 3 + 2);
      } else if (colourType === 6) {
        r = sample(row, x * 4);
        g = sample(row, x * 4 + 1);
        b = sample(row, x * 4 + 2);
        alpha = sample(row, x * 4 + 3);
      } else {
        const index = sample(row, x);
        r = palette?.[index * 3] ?? 0;
        g = palette?.[index * 3 + 1] ?? 0;
        b = palette?.[index * 3 + 2] ?? 0;
        alpha = transparency?.[index] ?? 255;
      }
      if (alpha < 255) {
        // Flatten onto white.
        r = Math.round((r * alpha + 255 * (255 - alpha)) / 255);
        g = Math.round((g * alpha + 255 * (255 - alpha)) / 255);
        b = Math.round((b * alpha + 255 * (255 - alpha)) / 255);
      }
      rgba[out] = r;
      rgba[out + 1] = g;
      rgba[out + 2] = b;
      rgba[out + 3] = 255;
    }
  }
  return { width, height, rgba };
}

/** Encodes pixels as a baseline JPEG. */
export function encodeJpeg(image: FlatImage): Uint8Array {
  const { data } = encode(
    { width: image.width, height: image.height, data: image.rgba },
    JPEG_QUALITY,
  );
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/** Converts a PNG to a JPEG. Throws `PngError` with a plain message when it cannot. */
export async function pngToJpeg(bytes: Uint8Array): Promise<Uint8Array> {
  return encodeJpeg(await decodePng(bytes));
}
