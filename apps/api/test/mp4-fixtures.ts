/**
 * Builds small, structurally valid MP4 files in memory for tests. They contain no real video
 * frames: only the boxes the reader looks at, and padding in `mdat` so a file can be made any size.
 */

const encoder = new TextEncoder();

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

function u16(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value);
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function box(type: string, ...content: Uint8Array[]): Uint8Array {
  const body = concat(content);
  return concat([u32(body.length + 8), encoder.encode(type), body]);
}

const zeros = (length: number): Uint8Array => new Uint8Array(length);

/** Fixed-point 16.16 matrix for a rotation, as it is stored in `tkhd`. */
function matrix(rotation: 0 | 90 | 180 | 270): Uint8Array {
  const out = new Uint8Array(36);
  const view = new DataView(out.buffer);
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.round(Math.cos(radians));
  const sin = Math.round(Math.sin(radians));
  view.setInt32(0, cos * 65536);
  view.setInt32(4, sin * 65536);
  view.setInt32(12, -sin * 65536);
  view.setInt32(16, cos * 65536);
  view.setInt32(32, 0x40000000);
  return out;
}

export interface Mp4Options {
  readonly durationSec?: number;
  readonly width?: number;
  readonly height?: number;
  readonly rotation?: 0 | 90 | 180 | 270;
  readonly audio?: boolean;
  /** The sample entry type of the sound track. Default `mp4a` (AAC). */
  readonly audioCodec?: string;
  /** Frames per second, written as a sample table. Left out, the file has no sample table. */
  readonly fps?: number;
  /** The sample entry type of the video track. */
  readonly codec?: string;
  readonly moovAtEnd?: boolean;
  /** Padding inside `mdat`, so the file reaches a size. */
  readonly mdatBytes?: number;
  readonly brand?: string;
  /** Leaves out the video track. */
  readonly noVideoTrack?: boolean;
  /** Writes the movie header with a zero duration and an `mvex` box, like a fragmented file. */
  readonly fragmented?: boolean;
  /** Use 64-bit (version 1) headers. */
  readonly version1?: boolean;
}

function track(
  handler: 'vide' | 'soun',
  options: Required<Pick<Mp4Options, 'width' | 'height' | 'rotation' | 'codec'>>,
  trackId: number,
  timescale: number,
  duration: number,
  version1: boolean,
  sampleTable?: { readonly count: number; readonly delta: number },
): Uint8Array {
  const isVideo = handler === 'vide';
  const tkhd = version1
    ? box(
        'tkhd',
        u32(0x01000003),
        zeros(8),
        zeros(8),
        u32(trackId),
        zeros(4),
        zeros(4),
        u32(duration),
        zeros(8),
        zeros(8),
        matrix(isVideo ? options.rotation : 0),
        u32(isVideo ? options.width * 65536 : 0),
        u32(isVideo ? options.height * 65536 : 0),
      )
    : box(
        'tkhd',
        u32(0x00000003),
        u32(0),
        u32(0),
        u32(trackId),
        u32(0),
        u32(duration),
        zeros(8),
        zeros(8),
        matrix(isVideo ? options.rotation : 0),
        u32(isVideo ? options.width * 65536 : 0),
        u32(isVideo ? options.height * 65536 : 0),
      );
  const mdhd = version1
    ? box(
        'mdhd',
        u32(0x01000000),
        zeros(8),
        zeros(8),
        u32(timescale),
        zeros(4),
        u32(duration),
        zeros(4),
        u32(0),
        u16(0),
        u16(0),
      )
    : box('mdhd', u32(0), u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0));
  const hdlr = box('hdlr', u32(0), u32(0), encoder.encode(handler), zeros(12), zeros(1));
  const entryType = options.codec;
  const entry = concat([u32(16), encoder.encode(entryType), zeros(6), u16(1)]);
  const stsd = box('stsd', u32(0), u32(1), entry);
  const stts =
    sampleTable === undefined
      ? undefined
      : box('stts', u32(0), u32(1), u32(sampleTable.count), u32(sampleTable.delta));
  const minf = box('minf', box('stbl', ...(stts === undefined ? [stsd] : [stsd, stts])));
  return box('trak', tkhd, box('mdia', mdhd, hdlr, minf));
}

/** A small valid MP4. By default 1080x1920 H.264, 5 seconds, with audio, index at the start. */
export function buildMp4(options: Mp4Options = {}): Uint8Array {
  const durationSec = options.durationSec ?? 5;
  const width = options.width ?? 1080;
  const height = options.height ?? 1920;
  const rotation = options.rotation ?? 0;
  const codec = options.codec ?? 'avc1';
  const version1 = options.version1 ?? false;
  const timescale = 1000;
  const duration = options.fragmented === true ? 0 : Math.round(durationSec * timescale);

  const mvhd = version1
    ? box(
        'mvhd',
        u32(0x01000000),
        zeros(8),
        zeros(8),
        u32(timescale),
        zeros(4),
        u32(duration),
        u32(0x00010000),
        u16(0x0100),
        zeros(10),
        matrix(0),
        zeros(24),
        u32(3),
      )
    : box(
        'mvhd',
        u32(0),
        u32(0),
        u32(0),
        u32(timescale),
        u32(duration),
        u32(0x00010000),
        u16(0x0100),
        zeros(10),
        matrix(0),
        zeros(24),
        u32(3),
      );
  const tracks: Uint8Array[] = [];
  if (options.noVideoTrack !== true) {
    tracks.push(
      track(
        'vide',
        { width, height, rotation, codec },
        1,
        timescale,
        duration,
        version1,
        options.fps === undefined
          ? undefined
          : {
              count: Math.round(durationSec * options.fps),
              delta: Math.round(timescale / options.fps),
            },
      ),
    );
  }
  if (options.audio ?? true) {
    tracks.push(
      track(
        'soun',
        { width, height, rotation: 0, codec: options.audioCodec ?? 'mp4a' },
        2,
        48000,
        duration * 48,
        version1,
      ),
    );
  }
  const moovParts = [mvhd, ...tracks];
  if (options.fragmented === true) moovParts.push(box('mvex', box('trex', zeros(24))));
  const moov = box('moov', ...moovParts);
  const ftyp = box(
    'ftyp',
    encoder.encode((options.brand ?? 'isom').padEnd(4, ' ')),
    u32(512),
    encoder.encode('isomiso2avc1mp41'),
  );
  const mdat = box('mdat', zeros(options.mdatBytes ?? 64));
  return options.moovAtEnd === true ? concat([ftyp, mdat, moov]) : concat([ftyp, moov, mdat]);
}

/** A file of at least `bytes` bytes, made by padding `mdat`. */
export function buildMp4OfSize(bytes: number, options: Mp4Options = {}): Uint8Array {
  const base = buildMp4({ ...options, mdatBytes: 0 });
  return buildMp4({ ...options, mdatBytes: Math.max(0, bytes - base.length) });
}
