import { describe, expect, it } from 'vitest';
import { VIDEO_MAX_BYTES } from '@sp/contracts';
import { checkVideoFile, readVideoFileInfo, videoMimeTypeOf } from './videoFile.js';

const file = (size: number, name = 'a.mp4', type = 'video/mp4') => ({ size, name, type });
const none = null;
const info = (durationMs: number, width = 1080, height = 1920) => ({ durationMs, width, height });

describe('checkVideoFile', () => {
  it('accepts a normal reel without comment', () => {
    expect(checkVideoFile(file(5_000_000), info(30_000))).toEqual({ problem: null, notes: [] });
  });

  it('refuses other types, empty files and large files, in plain words', () => {
    expect(checkVideoFile(file(100, 'a.webm', 'video/webm'), none).problem).toBe(
      'Choose an MP4 video. QuickTime (.mov) also works.',
    );
    expect(checkVideoFile(file(100, 'a.png', 'image/png'), null).problem).toContain(
      'Choose an MP4',
    );
    expect(checkVideoFile(file(0), null).problem).toBe('That file is empty.');
    expect(checkVideoFile(file(VIDEO_MAX_BYTES + 1), null).problem).toBe(
      'That video is larger than 500 MB. Export a smaller file.',
    );
  });

  it('works out the type from the name when the browser gives none', () => {
    expect(checkVideoFile(file(100, 'a.MOV', ''), null).problem).toBeNull();
    expect(checkVideoFile(file(100, 'a.mp4', ''), null).problem).toBeNull();
    expect(checkVideoFile(file(100, 'a.txt', ''), null).problem).not.toBeNull();
    expect(videoMimeTypeOf({ name: 'a.mov', type: '' })).toBe('video/quicktime');
  });

  it('notes length and shape without refusing', () => {
    expect(checkVideoFile(file(100), info(2000)).notes.join(' ')).toContain(
      'shorter than 3 seconds',
    );
    expect(checkVideoFile(file(100), info(120_000)).notes.join(' ')).toContain(
      'longer than 90 seconds',
    );
    expect(checkVideoFile(file(100), info(30_000, 1920, 1080)).notes.join(' ')).toContain(
      'wider than it is tall',
    );
    expect(checkVideoFile(file(100), info(30_000, 360, 640)).notes.join(' ')).toContain(
      'smaller than 540 by 960',
    );
    expect(checkVideoFile(file(100), null).notes.join(' ')).toContain('cannot read the video');
  });
});

describe('readVideoFileInfo', () => {
  it('gives up with null when the browser cannot read the file', async () => {
    const original = URL.createObjectURL;
    URL.createObjectURL = () => 'blob:test';
    URL.revokeObjectURL = () => undefined;
    try {
      expect(await readVideoFileInfo(new File([new Uint8Array(4)], 'a.mp4'), 20)).toBeNull();
    } finally {
      URL.createObjectURL = original;
    }
  });
});
