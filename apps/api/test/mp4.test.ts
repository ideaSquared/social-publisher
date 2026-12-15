import { describe, expect, it } from 'vitest';
import { Mp4Error, bufferReader, readMp4 } from '../src/media/mp4.js';
import { box, buildMp4 } from './mp4-fixtures.js';

const read = (bytes: Uint8Array) => readMp4(bufferReader(bytes));

describe('MP4 reader', () => {
  it('reads a video whose index is at the start', async () => {
    const info = await read(buildMp4({ durationSec: 12.5 }));
    expect(info).toMatchObject({
      durationMs: 12500,
      width: 1080,
      height: 1920,
      rotation: 0,
      videoCodec: 'avc1',
      hasAudio: true,
      fastStart: true,
      brand: 'isom',
    });
  });

  it('reads a video whose index is at the end', async () => {
    const info = await read(buildMp4({ moovAtEnd: true, mdatBytes: 5000 }));
    expect(info.fastStart).toBe(false);
    expect(info.durationMs).toBe(5000);
    expect(info.width).toBe(1080);
  });

  it('reads the index with range reads only, never the media data', async () => {
    const bytes = buildMp4({ moovAtEnd: true, mdatBytes: 300_000 });
    let read = 0;
    const reader = {
      size: bytes.length,
      read: (offset: number, length: number) => {
        const slice = bytes.subarray(offset, offset + length);
        read += slice.length;
        return Promise.resolve(slice);
      },
    };
    await readMp4(reader);
    expect(read).toBeLessThan(5000);
  });

  it.each([
    [90, 1920, 1080],
    [270, 1920, 1080],
    [180, 1080, 1920],
  ] as const)('reports the shown size of a video rotated %i degrees', async (rotation, w, h) => {
    const info = await read(buildMp4({ rotation, width: 1080, height: 1920 }));
    expect(info.rotation).toBe(rotation);
    expect({ width: info.width, height: info.height }).toEqual({ width: w, height: h });
  });

  it('says whether there is audio', async () => {
    expect((await read(buildMp4({ audio: false }))).hasAudio).toBe(false);
    expect((await read(buildMp4({ audio: true }))).hasAudio).toBe(true);
  });

  it('reports the sound format, and none when there is no sound', async () => {
    expect((await read(buildMp4())).audioCodec).toBe('mp4a');
    expect((await read(buildMp4({ audioCodec: 'ac-3' }))).audioCodec).toBe('ac-3');
    expect((await read(buildMp4({ audio: false }))).audioCodec).toBeNull();
  });

  it('works out the frame rate from the sample table, and leaves it null without one', async () => {
    expect((await read(buildMp4({ fps: 50, durationSec: 10 }))).frameRate).toBe(50);
    expect((await read(buildMp4({ fps: 25, durationSec: 4 }))).frameRate).toBe(25);
    expect((await read(buildMp4())).frameRate).toBeNull();
  });

  it('reports the codec and reads 64-bit (version 1) headers', async () => {
    const info = await read(buildMp4({ codec: 'hvc1', version1: true, durationSec: 7 }));
    expect(info).toMatchObject({ videoCodec: 'hvc1', durationMs: 7000, width: 1080 });
  });

  it('reads a QuickTime brand', async () => {
    expect((await read(buildMp4({ brand: 'qt' }))).brand).toBe('qt');
  });

  it('refuses a file that is not a video, in plain words', async () => {
    const text = new TextEncoder().encode('This is just a text file, not a video at all.');
    await expect(read(text)).rejects.toThrow('That file is not an MP4 or MOV video.');
    await expect(read(new Uint8Array(4))).rejects.toBeInstanceOf(Mp4Error);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array<number>(40).fill(0)]);
    await expect(read(jpeg)).rejects.toThrow('not an MP4 or MOV');
  });

  it('refuses a file cut short in the media data', async () => {
    const bytes = buildMp4({ mdatBytes: 5000 });
    await expect(read(bytes.subarray(0, bytes.length - 1000))).rejects.toThrow(
      'The video file is incomplete',
    );
  });

  it('refuses a file cut short before the index', async () => {
    const bytes = buildMp4({ moovAtEnd: true, mdatBytes: 5000 });
    const cut = bytes.subarray(0, bytes.length - 40);
    await expect(read(cut)).rejects.toThrow('The video file is incomplete');
  });

  it('refuses a file that has media data but no index', async () => {
    const ftyp = buildMp4().subarray(0, 32);
    const bytes = new Uint8Array([...ftyp, ...box('mdat', new Uint8Array(100))]);
    await expect(read(bytes)).rejects.toThrow('no index');
  });

  it('refuses a file with only audio', async () => {
    await expect(read(buildMp4({ noVideoTrack: true }))).rejects.toThrow('no video track');
  });

  it('refuses a fragmented file with a zero length, saying why', async () => {
    await expect(read(buildMp4({ fragmented: true }))).rejects.toThrow('fragmented MP4');
  });

  it('refuses a box that claims to be larger than the file', async () => {
    const bytes = buildMp4();
    const broken = bytes.slice();
    // The first box (ftyp) claims to be 100 MB.
    new DataView(broken.buffer).setUint32(0, 100_000_000);
    await expect(read(broken)).rejects.toThrow('incomplete');
  });
});
