import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client.js';
import { PartFailedError, fingerprintOf, uploadVideo } from './videoUploader.js';
import type { UploadProgress } from './videoUploader.js';
import {
  PART,
  WORKSPACE,
  apiError,
  fakeApi,
  fakeFile,
  memoryStore,
  uploadDto,
  videoDto,
} from '../test/fakeVideoApi.js';

const noWait = () => Promise.resolve();

function run(
  api: ReturnType<typeof fakeApi>,
  options: {
    file?: File;
    store?: ReturnType<typeof memoryStore>;
    signal?: AbortSignal;
    attempts?: number;
    wait?: (ms: number) => Promise<void>;
    onProgress?: (progress: UploadProgress) => void;
    onNote?: (note: string) => void;
  } = {},
) {
  const file = options.file ?? fakeFile();
  return uploadVideo({
    file,
    workspaceId: WORKSPACE,
    api,
    store: options.store ?? memoryStore(),
    signal: options.signal ?? new AbortController().signal,
    onProgress: options.onProgress ?? (() => undefined),
    ...(options.onNote === undefined ? {} : { onNote: options.onNote }),
    ...(options.attempts === undefined ? {} : { attempts: options.attempts }),
    wait: options.wait ?? noWait,
  });
}

describe('uploadVideo', () => {
  it('declares the file, sends every part in order with the server part size, and completes', async () => {
    const api = fakeApi();
    const store = memoryStore();
    const progress: UploadProgress[] = [];
    const media = await run(api, { store, onProgress: (p) => progress.push(p) });
    expect(media.id).toBe('media-1');
    expect(api.start).toHaveBeenCalledWith(
      WORKSPACE,
      { filename: 'clip.mp4', fileSize: 2500, mimeType: 'video/mp4' },
      expect.anything(),
    );
    const sent = api.putPart.mock.calls.map((call) => [call[2], (call[3] as Blob).size]);
    expect(sent).toEqual([
      [1, 1000],
      [2, 1000],
      [3, 500],
    ]);
    expect(api.complete).toHaveBeenCalledTimes(1);
    expect(progress.at(-1)).toMatchObject({
      sentBytes: 2500,
      totalBytes: 2500,
      partsDone: 3,
      totalParts: 3,
    });
    // Progress never goes backwards.
    for (let i = 1; i < progress.length; i += 1) {
      expect(progress[i]?.sentBytes).toBeGreaterThanOrEqual(progress[i - 1]?.sentBytes ?? 0);
    }
    // Finished: nothing to resume.
    expect(store.entries.size).toBe(0);
  });

  it('remembers the upload while it runs, so a reload can carry on', async () => {
    const api = fakeApi();
    const store = memoryStore();
    let during: string | undefined;
    api.putPart.mockImplementation(() => {
      during = store.get(fingerprintOf(WORKSPACE, fakeFile()));
      return Promise.resolve();
    });
    await run(api, { store });
    expect(during).toBe('upload-1');
  });

  it('carries on from an earlier upload, sending only the parts the server lacks', async () => {
    const api = fakeApi();
    api.status.mockResolvedValue(uploadDto(2500, [1, 3]));
    const store = memoryStore({ [fingerprintOf(WORKSPACE, fakeFile())]: 'upload-1' });
    const notes: string[] = [];
    await run(api, { store, onNote: (note) => notes.push(note) });
    expect(api.start).not.toHaveBeenCalled();
    expect(api.putPart.mock.calls.map((call) => call[2])).toEqual([2]);
    expect(notes[0]).toContain('2 of 3 parts are already stored');
  });

  it('starts again when the server has forgotten the upload', async () => {
    const api = fakeApi();
    api.status.mockRejectedValue(apiError(404));
    const store = memoryStore({ [fingerprintOf(WORKSPACE, fakeFile())]: 'stale-id' });
    await run(api, { store });
    expect(api.start).toHaveBeenCalledTimes(1);
    expect(api.putPart).toHaveBeenCalledTimes(3);
  });

  it('does not take over an upload of a file of another size', async () => {
    const api = fakeApi();
    api.status.mockResolvedValue(uploadDto(9999, [1]));
    const store = memoryStore({ [fingerprintOf(WORKSPACE, fakeFile())]: 'upload-1' });
    await run(api, { store });
    expect(api.start).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the server already has the same video', async () => {
    const api = fakeApi();
    api.start.mockResolvedValue({ media: videoDto() });
    const notes: string[] = [];
    const media = await run(api, { onNote: (note) => notes.push(note) });
    expect(media.id).toBe('media-1');
    expect(api.putPart).not.toHaveBeenCalled();
    expect(notes[0]).toContain('uploaded before');
  });

  it('tries a failed part again, waiting longer each time', async () => {
    const api = fakeApi();
    api.putPart
      .mockRejectedValueOnce(apiError(0, 'Could not reach the server.'))
      .mockRejectedValueOnce(apiError(503, 'Try again.'))
      .mockResolvedValue(undefined);
    const wait = vi.fn(noWait);
    await run(api, { wait });
    expect(wait.mock.calls.map((call) => (call as unknown[])[0])).toEqual([1000, 2000]);
    // Part 1 three times, then parts 2 and 3.
    expect(api.putPart.mock.calls.map((call) => call[2])).toEqual([1, 1, 1, 2, 3]);
  });

  it('gives up on a part after three tries and keeps what was sent', async () => {
    const api = fakeApi();
    api.putPart.mockImplementation((_w: string, _u: string, part: number) =>
      part === 2 ? Promise.reject(apiError(0)) : Promise.resolve(),
    );
    const store = memoryStore();
    const error = await run(api, { store }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PartFailedError);
    expect((error as PartFailedError).partNumber).toBe(2);
    expect(api.putPart.mock.calls.filter((call) => call[2] === 2)).toHaveLength(3);
    expect(api.complete).not.toHaveBeenCalled();
    expect(store.entries.size).toBe(1);
  });

  it('does not retry a refusal', async () => {
    const api = fakeApi();
    api.putPart.mockRejectedValue(apiError(400, 'Part 1 must be exactly 1000 bytes.'));
    const error = await run(api).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(api.putPart).toHaveBeenCalledTimes(1);
  });

  it('stops at once when aborted, and leaves the upload to be resumed', async () => {
    const api = fakeApi();
    const controller = new AbortController();
    api.putPart.mockImplementation((_w: string, _u: string, part: number) => {
      if (part === 2) controller.abort();
      return Promise.resolve();
    });
    const store = memoryStore();
    const error = await run(api, { store, signal: controller.signal }).catch((c: unknown) => c);
    expect((error as DOMException).name).toBe('AbortError');
    expect(api.putPart.mock.calls.map((call) => call[2])).toEqual([1, 2]);
    expect(store.entries.size).toBe(1);
  });

  it('forgets the upload when the server refuses the finished file', async () => {
    const api = fakeApi();
    api.complete.mockRejectedValue(apiError(415, 'That file is not an MP4 or MOV video.'));
    const store = memoryStore();
    await expect(run(api, { store })).rejects.toThrow('not an MP4 or MOV');
    expect(store.entries.size).toBe(0);
  });

  it('keeps the upload when finishing fails for a reason that may pass', async () => {
    const api = fakeApi();
    api.complete.mockRejectedValue(apiError(503));
    const store = memoryStore();
    await expect(run(api, { store })).rejects.toBeInstanceOf(ApiError);
    expect(store.entries.size).toBe(1);
  });

  it('skips straight to finishing when every part is stored', async () => {
    const api = fakeApi();
    api.status.mockResolvedValue(uploadDto(2500, [1, 2, 3]));
    const store = memoryStore({ [fingerprintOf(WORKSPACE, fakeFile())]: 'upload-1' });
    await run(api, { store });
    expect(api.putPart).not.toHaveBeenCalled();
    expect(api.complete).toHaveBeenCalledTimes(1);
  });

  it('sends a .mov as QuickTime', async () => {
    const api = fakeApi();
    await run(api, { file: fakeFile(2500, 'clip.mov', '') });
    expect(api.start.mock.calls[0]?.[1]).toMatchObject({ mimeType: 'video/quicktime' });
    void PART;
  });
});
