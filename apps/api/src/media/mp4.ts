/**
 * A small reader for MP4 and QuickTime files (ISO base media format). It reads only the boxes
 * ("atoms") it needs, through range reads, so a large video is never held in memory: the box
 * headers are read one by one to find `moov` (the index, at the start or the end of the file),
 * and only `moov` is read whole.
 *
 * It reports what the app and the platforms care about: duration, size as shown, rotation, the
 * video codec, whether there is audio, and whether the index is before the media data.
 * It does not decode anything.
 */

/** Reads `length` bytes from `offset`. May return fewer at the end of the file. */
export interface RangeReader {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export class Mp4Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Mp4Error';
  }
}

export interface Mp4Info {
  readonly durationMs: number;
  /** The size as shown to a viewer, after rotation. */
  readonly width: number;
  readonly height: number;
  /** Degrees clockwise: 0, 90, 180 or 270. */
  readonly rotation: 0 | 90 | 180 | 270;
  /** The sample entry type of the video track, for example `avc1`. */
  readonly videoCodec: string;
  readonly hasAudio: boolean;
  /** The sample entry type of the first sound track, for example `mp4a` (AAC). Null with no sound. */
  readonly audioCodec: string | null;
  /**
   * Average frames per second, from the sample table. Null when the table is missing or empty:
   * nothing then relies on it.
   */
  readonly frameRate: number | null;
  /** True when `moov` comes before `mdat`. */
  readonly fastStart: boolean;
  /** The brand in `ftyp`, for example `isom`, `mp42` or `qt`. */
  readonly brand: string;
}

/** A video index larger than this is not a real one. */
const MAX_MOOV_BYTES = 32 * 1024 * 1024;
/** More top-level boxes than this is not a real video. */
const MAX_TOP_LEVEL_BOXES = 2000;

const NOT_VIDEO = 'That file is not an MP4 or MOV video.';
const TRUNCATED =
  'The video file is incomplete: it ends before the data its header describes. Export it again and upload the whole file.';

interface Box {
  readonly type: string;
  /** Where the box starts. */
  readonly start: number;
  /** Where its content starts, after the header. */
  readonly contentStart: number;
  /** Where the box ends. */
  readonly end: number;
}

const fourcc = (bytes: Uint8Array, at: number): string =>
  String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** A 64-bit value as a number. Anything above 2^53 is not a believable file size. */
function u64(view: DataView, at: number): number {
  const high = view.getUint32(at);
  const low = view.getUint32(at + 4);
  if (high > 0x1fffff) throw new Mp4Error(NOT_VIDEO);
  return high * 2 ** 32 + low;
}

/** Reads the boxes in a buffer that holds only box content (inside `moov`, `trak`...). */
function childBoxes(bytes: Uint8Array, from: number, to: number): Box[] {
  const view = viewOf(bytes);
  const boxes: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = view.getUint32(at);
    const type = fourcc(bytes, at + 4);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) throw new Mp4Error(NOT_VIDEO);
      size = u64(view, at + 8);
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header || at + size > to) throw new Mp4Error(NOT_VIDEO);
    boxes.push({ type, start: at, contentStart: at + header, end: at + size });
    at += size;
  }
  return boxes;
}

function find(boxes: readonly Box[], type: string): Box | undefined {
  return boxes.find((box) => box.type === type);
}

interface Track {
  readonly handler: string;
  readonly timescale: number;
  readonly duration: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: 0 | 90 | 180 | 270;
  readonly sampleEntry: string;
  readonly enabled: boolean;
  /** Samples per second, from `stts`, or null. */
  readonly sampleRate: number | null;
}

function rotationFromMatrix(view: DataView, matrixAt: number): 0 | 90 | 180 | 270 {
  // The matrix is nine 32-bit values; a, b, c, d are 16.16 fixed point in the first four.
  const a = view.getInt32(matrixAt);
  const b = view.getInt32(matrixAt + 4);
  const degrees = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  const normalised = ((degrees % 360) + 360) % 360;
  if (normalised === 90 || normalised === 180 || normalised === 270) return normalised;
  return 0;
}

function readTrack(moov: Uint8Array, trak: Box): Track | undefined {
  const view = viewOf(moov);
  const children = childBoxes(moov, trak.contentStart, trak.end);
  const tkhd = find(children, 'tkhd');
  const mdia = find(children, 'mdia');
  if (tkhd === undefined || mdia === undefined) return undefined;

  const version = moov[tkhd.contentStart] ?? 0;
  const flags = view.getUint32(tkhd.contentStart) & 0xffffff;
  // The matrix follows version/flags, times, track id, reserved, duration, 8 reserved bytes and
  // layer, group, volume and 2 more reserved bytes: at 40 for version 0 and 52 for version 1.
  // Width and height (16.16 fixed point) follow the matrix.
  const matrixAt = tkhd.contentStart + (version === 1 ? 52 : 40);
  if (matrixAt + 36 + 8 > tkhd.end) return undefined;
  const width = view.getUint32(matrixAt + 36) / 65536;
  const height = view.getUint32(matrixAt + 40) / 65536;
  const rotation = rotationFromMatrix(view, matrixAt);

  const mdiaChildren = childBoxes(moov, mdia.contentStart, mdia.end);
  const mdhd = find(mdiaChildren, 'mdhd');
  const hdlr = find(mdiaChildren, 'hdlr');
  if (mdhd === undefined || hdlr === undefined) return undefined;
  const mdhdVersion = moov[mdhd.contentStart] ?? 0;
  let timescale: number;
  let duration: number;
  if (mdhdVersion === 1) {
    timescale = view.getUint32(mdhd.contentStart + 20);
    duration = u64(view, mdhd.contentStart + 24);
  } else {
    timescale = view.getUint32(mdhd.contentStart + 12);
    duration = view.getUint32(mdhd.contentStart + 16);
  }
  const handler = fourcc(moov, hdlr.contentStart + 8);

  let sampleEntry = '';
  let sampleRate: number | null = null;
  const minf = find(mdiaChildren, 'minf');
  if (minf !== undefined) {
    const stbl = find(childBoxes(moov, minf.contentStart, minf.end), 'stbl');
    const stblChildren = stbl === undefined ? [] : childBoxes(moov, stbl.contentStart, stbl.end);
    const stsd = find(stblChildren, 'stsd');
    const stts = find(stblChildren, 'stts');
    // stts: version/flags (4), entry count (4), then (sample count, sample duration) pairs.
    if (stts !== undefined && stts.contentStart + 8 <= stts.end && timescale > 0) {
      const entries = view.getUint32(stts.contentStart + 4);
      let samples = 0;
      let ticks = 0;
      for (let index = 0; index < entries; index += 1) {
        const at = stts.contentStart + 8 + index * 8;
        if (at + 8 > stts.end) break;
        samples += view.getUint32(at);
        ticks += view.getUint32(at) * view.getUint32(at + 4);
      }
      if (samples > 0 && ticks > 0) sampleRate = (samples * timescale) / ticks;
    }
    // stsd: version/flags (4), entry count (4), then the first entry: size (4) and its type.
    if (stsd !== undefined && stsd.contentStart + 16 <= stsd.end) {
      sampleEntry = fourcc(moov, stsd.contentStart + 12);
    }
  }
  return {
    handler,
    timescale,
    duration,
    width,
    height,
    rotation,
    sampleEntry,
    enabled: (flags & 1) !== 0,
    sampleRate,
  };
}

/** Reads the header of the box at `at` in the file. */
async function readHeader(reader: RangeReader, at: number): Promise<Box> {
  const bytes = await reader.read(at, 16);
  if (bytes.length < 8) throw new Mp4Error(at === 0 ? NOT_VIDEO : TRUNCATED);
  const view = viewOf(bytes);
  let size = view.getUint32(0);
  const type = fourcc(bytes, 4);
  let header = 8;
  if (size === 1) {
    if (bytes.length < 16) throw new Mp4Error(TRUNCATED);
    size = u64(view, 8);
    header = 16;
  } else if (size === 0) {
    size = reader.size - at;
  }
  if (size < header) throw new Mp4Error(at === 0 ? NOT_VIDEO : TRUNCATED);
  return { type, start: at, contentStart: at + header, end: at + size };
}

/**
 * Reads what is needed from an MP4 or MOV file. Throws `Mp4Error`, with a message fit to show,
 * for a file that is not one, is incomplete, or has no video.
 */
export async function readMp4(reader: RangeReader): Promise<Mp4Info> {
  if (reader.size < 16) throw new Mp4Error(NOT_VIDEO);

  let ftyp: Box | undefined;
  let moovBox: Box | undefined;
  let firstMdat: number | undefined;
  let at = 0;
  for (let count = 0; at < reader.size; count += 1) {
    if (count > MAX_TOP_LEVEL_BOXES) throw new Mp4Error(NOT_VIDEO);
    const box = await readHeader(reader, at);
    if (count === 0) {
      // A video starts with its type box. QuickTime files may start with something else.
      if (
        box.type !== 'ftyp' &&
        box.type !== 'moov' &&
        box.type !== 'mdat' &&
        box.type !== 'wide'
      ) {
        throw new Mp4Error(NOT_VIDEO);
      }
    }
    if (box.end > reader.size) throw new Mp4Error(TRUNCATED);
    if (box.type === 'ftyp' && ftyp === undefined) ftyp = box;
    if (box.type === 'moov' && moovBox === undefined) moovBox = box;
    if (box.type === 'mdat' && firstMdat === undefined) firstMdat = box.start;
    at = box.end;
  }
  if (ftyp === undefined && moovBox === undefined) throw new Mp4Error(NOT_VIDEO);
  if (moovBox === undefined) {
    throw new Mp4Error(
      'The video has no index (a "moov" section), so it is either incomplete or not a finished MP4. Export it again.',
    );
  }
  if (moovBox.end - moovBox.start > MAX_MOOV_BYTES) throw new Mp4Error(NOT_VIDEO);

  let brand = '';
  if (ftyp !== undefined) {
    const head = await reader.read(ftyp.contentStart, 4);
    brand = fourcc(head, 0).trim();
  }

  const moov = await reader.read(moovBox.contentStart, moovBox.end - moovBox.contentStart);
  if (moov.length !== moovBox.end - moovBox.contentStart) throw new Mp4Error(TRUNCATED);
  const top = childBoxes(moov, 0, moov.length);
  if (find(top, 'cmov') !== undefined) {
    throw new Mp4Error(
      'The video index is compressed, which this app cannot read. Export it again.',
    );
  }
  const mvhd = find(top, 'mvhd');
  if (mvhd === undefined) throw new Mp4Error(NOT_VIDEO);
  const view = viewOf(moov);
  const mvhdVersion = moov[mvhd.contentStart] ?? 0;
  let movieTimescale: number;
  let movieDuration: number;
  if (mvhdVersion === 1) {
    movieTimescale = view.getUint32(mvhd.contentStart + 20);
    movieDuration = u64(view, mvhd.contentStart + 24);
  } else {
    movieTimescale = view.getUint32(mvhd.contentStart + 12);
    movieDuration = view.getUint32(mvhd.contentStart + 16);
  }

  const tracks: Track[] = [];
  for (const trak of top.filter((box) => box.type === 'trak')) {
    const track = readTrack(moov, trak);
    if (track !== undefined) tracks.push(track);
  }
  const video = tracks.find((track) => track.handler === 'vide' && track.width > 0);
  if (video === undefined) {
    throw new Mp4Error('That file has no video track. Upload a video file.');
  }
  if (video.sampleEntry === '' || video.sampleEntry === 'mp4s') {
    throw new Mp4Error('The video track is empty or not a picture track.');
  }

  let durationMs = movieTimescale > 0 ? (movieDuration / movieTimescale) * 1000 : Number.NaN;
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    durationMs = video.timescale > 0 ? (video.duration / video.timescale) * 1000 : Number.NaN;
  }
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Mp4Error(
      find(top, 'mvex') !== undefined
        ? 'This is a fragmented MP4 (made for streaming), which this app cannot read. Export a standard MP4.'
        : 'The video has no length. It may be damaged. Export it again.',
    );
  }

  const swap = video.rotation === 90 || video.rotation === 270;
  const width = Math.round(swap ? video.height : video.width);
  const height = Math.round(swap ? video.width : video.height);
  if (width < 1 || height < 1) throw new Mp4Error(NOT_VIDEO);

  return {
    durationMs: Math.round(durationMs),
    width,
    height,
    rotation: video.rotation,
    videoCodec: video.sampleEntry,
    hasAudio: tracks.some((track) => track.handler === 'soun'),
    audioCodec: tracks.find((track) => track.handler === 'soun')?.sampleEntry || null,
    frameRate:
      video.sampleRate === null || video.sampleRate < 1 || video.sampleRate > 1000
        ? null
        : Math.round(video.sampleRate * 100) / 100,
    fastStart: firstMdat === undefined || moovBox.start < firstMdat,
    brand,
  };
}

/** A reader over bytes already in memory. Used by tests and for small files. */
export function bufferReader(bytes: Uint8Array): RangeReader {
  return {
    size: bytes.length,
    read: (offset, length) => Promise.resolve(bytes.subarray(offset, offset + length)),
  };
}
