import { describe, expect, it } from 'vitest';
import {
  VIDEO_MAX_BYTES,
  VIDEO_MAX_PARTS,
  VIDEO_PART_BYTES,
  startVideoUploadRequestSchema,
  videoFileProblem,
  videoPartCount,
  videoPartLength,
} from './video.js';

describe('video parts', () => {
  it('counts parts and gives every part but the last the full size', () => {
    expect(videoPartCount(1)).toBe(1);
    expect(videoPartCount(VIDEO_PART_BYTES)).toBe(1);
    expect(videoPartCount(VIDEO_PART_BYTES + 1)).toBe(2);
    expect(videoPartLength(VIDEO_PART_BYTES * 2 + 5, 1)).toBe(VIDEO_PART_BYTES);
    expect(videoPartLength(VIDEO_PART_BYTES * 2 + 5, 2)).toBe(VIDEO_PART_BYTES);
    expect(videoPartLength(VIDEO_PART_BYTES * 2 + 5, 3)).toBe(5);
    expect(videoPartLength(VIDEO_PART_BYTES, 1)).toBe(VIDEO_PART_BYTES);
  });

  it('parts add up to the file and the largest file fits the part limit', () => {
    const size = 27_394_715;
    let sum = 0;
    for (let n = 1; n <= videoPartCount(size); n += 1) sum += videoPartLength(size, n);
    expect(sum).toBe(size);
    expect(videoPartCount(VIDEO_MAX_BYTES)).toBe(VIDEO_MAX_PARTS);
  });
});

describe('start request and file checks', () => {
  it('lower-cases the checksum and refuses a bad one', () => {
    const base = { filename: 'a.mp4', fileSize: 10, mimeType: 'video/mp4' };
    const ok = startVideoUploadRequestSchema.parse({ ...base, sha256: 'A'.repeat(64) });
    expect(ok.sha256).toBe('a'.repeat(64));
    expect(startVideoUploadRequestSchema.safeParse({ ...base, sha256: 'zz' }).success).toBe(false);
    expect(
      startVideoUploadRequestSchema.safeParse({ ...base, fileSize: VIDEO_MAX_BYTES + 1 }).success,
    ).toBe(false);
    expect(
      startVideoUploadRequestSchema.safeParse({ ...base, mimeType: 'video/webm' }).success,
    ).toBe(false);
  });

  it('describes the problem with a file', () => {
    expect(videoFileProblem({ size: 10, type: 'video/mp4' })).toBeNull();
    expect(videoFileProblem({ size: 0, type: 'video/mp4' })).toBe('That file is empty.');
    expect(videoFileProblem({ size: 10, type: 'image/png' })).toContain('Choose an MP4');
  });
});
