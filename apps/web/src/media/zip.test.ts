import { describe, expect, it } from 'vitest';
import { buildZip, crc32 } from './zip.js';

const text = (value: string) => new TextEncoder().encode(value);

/** Reads a zip back, enough to check what buildZip wrote. */
function readZip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files: Array<{ name: string; data: Uint8Array; crc: number }> = [];
  for (let index = 0; index < count; index += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.slice(at + 46, at + 46 + nameLength));
    expect(view.getUint32(local, true)).toBe(0x04034b50);
    const localName = view.getUint16(local + 26, true);
    const start = local + 30 + localName;
    files.push({ name, data: bytes.slice(start, start + size), crc });
    at += 46 + nameLength;
  }
  return files;
}

describe('crc32', () => {
  it('matches the standard check values', () => {
    expect(crc32(text('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(text('hello'))).toBe(0x3610a686);
  });
});

describe('buildZip', () => {
  it('stores each file under its name, in order, with a matching checksum', () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const zip = buildZip([
      { name: '1-first.jpg', data: jpeg },
      { name: '2-second.jpg', data: text('second') },
    ]);
    const files = readZip(zip);
    expect(files.map((file) => file.name)).toEqual(['1-first.jpg', '2-second.jpg']);
    expect([...(files[0]?.data ?? [])]).toEqual([...jpeg]);
    expect(new TextDecoder().decode(files[1]?.data)).toBe('second');
    expect(files[0]?.crc).toBe(crc32(jpeg));
  });

  it('keeps folders out of a name, and writes an empty zip for no files', () => {
    expect(readZip(buildZip([{ name: '../a/b.jpg', data: text('x') }]))[0]?.name).toBe(
      '..-a-b.jpg',
    );
    expect(buildZip([])).toHaveLength(22);
  });
});
