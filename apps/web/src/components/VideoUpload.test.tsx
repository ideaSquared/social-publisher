import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { MediaAssetDto } from '@sp/contracts';
import { fingerprintOf } from '../media/videoUploader.js';
import {
  WORKSPACE,
  apiError,
  fakeApi,
  fakeFile,
  memoryStore,
  uploadDto,
  videoDto,
} from '../test/fakeVideoApi.js';
import { VideoUpload, formatDuration, formatMegabytes } from './VideoUpload.js';

const info = { durationMs: 30_000, width: 1080, height: 1920 };

function setup(
  options: {
    api?: ReturnType<typeof fakeApi>;
    store?: ReturnType<typeof memoryStore>;
    onChange?: (value: unknown) => void;
    initial?: ReturnType<typeof videoDto> | null;
    readInfo?: () => Promise<typeof info | null>;
    uploadCover?: () => Promise<MediaAssetDto>;
  } = {},
) {
  const api = options.api ?? fakeApi();
  const store = options.store ?? memoryStore();
  const user = userEvent.setup({ applyAccept: false });
  const view = render(
    <VideoUpload
      workspaceId={WORKSPACE}
      api={api}
      store={store}
      readInfo={options.readInfo ?? (() => Promise.resolve(info))}
      wait={() => Promise.resolve()}
      {...(options.onChange === undefined ? {} : { onChange: options.onChange })}
      {...(options.initial === undefined ? {} : { initial: options.initial })}
      {...(options.uploadCover === undefined ? {} : { uploadCover: options.uploadCover })}
    />,
  );
  return { api, store, user, view };
}

const chooseVideo = (user: ReturnType<typeof userEvent.setup>, file = fakeFile()) =>
  user.upload(screen.getByLabelText('Video'), file);

describe('VideoUpload', () => {
  it('asks for a video, and says what suits', () => {
    setup();
    expect(screen.getByLabelText('Video')).toHaveAttribute('type', 'file');
    expect(screen.getByText(/Choose an MP4 video/)).toBeInTheDocument();
  });

  it('uploads a chosen video, then shows it with a player, its details and a way to replace it', async () => {
    const onChange = vi.fn();
    const { user } = setup({ onChange });
    await chooseVideo(user);
    const player = await screen.findByLabelText('Preview of clip.mp4');
    expect(player.tagName).toBe('VIDEO');
    expect(player).toHaveAttribute('src', '/media/ws/clip.mp4');
    expect(player).toHaveAttribute('controls');
    expect(screen.getByText(/clip\.mp4: 0:30, 1080 by 1920, 0\.0 MB/)).toBeInTheDocument();
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'media-1' }));
    expect(screen.getByRole('button', { name: 'Replace video' })).toBeInTheDocument();
  });

  it('shows the browser warnings and the server warnings without blocking', async () => {
    const api = fakeApi();
    api.complete.mockResolvedValue(
      videoDto({
        warnings: ['The index of this file is at the end, and Instagram needs it at the start.'],
      }),
    );
    const { user } = setup({
      api,
      readInfo: () => Promise.resolve({ durationMs: 120_000, width: 1920, height: 1080 }),
    });
    await chooseVideo(user);
    await screen.findByLabelText('Preview of clip.mp4');
    const lists = screen.getAllByRole('list', { name: 'Things to know about this video' });
    const text = lists.map((list) => list.textContent).join(' ');
    expect(text).toContain('longer than 90 seconds');
    expect(text).toContain('wider than it is tall');
    expect(text).toContain('index of this file is at the end');
  });

  it('refuses a file that is not a video before sending anything', async () => {
    const { api, user } = setup();
    await chooseVideo(user, fakeFile(100, 'photo.png', 'image/png'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose an MP4 video. QuickTime (.mov) also works.',
    );
    expect(api.start).not.toHaveBeenCalled();
  });

  it('still uploads when the browser cannot read the video, and says so', async () => {
    const { api, user } = setup({ readInfo: () => Promise.resolve(null) });
    await chooseVideo(user);
    await screen.findByLabelText('Preview of clip.mp4');
    expect(api.start).toHaveBeenCalled();
    expect(screen.getByText(/This browser cannot read the video/)).toBeInTheDocument();
  });

  it('shows progress with a labelled progress bar and the part count', async () => {
    const api = fakeApi();
    let release: () => void = () => undefined;
    api.putPart.mockImplementation(
      (
        _w: string,
        _u: string,
        part: number,
        _b: Blob,
        options: { onProgress?: (n: number) => void },
      ) => {
        options.onProgress?.(500);
        if (part === 2) {
          return new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return Promise.resolve();
      },
    );
    const { user } = setup({ api });
    await chooseVideo(user);
    const bar = await screen.findByRole('progressbar', { name: 'Upload progress for clip.mp4' });
    await waitFor(() => expect(bar).toHaveAttribute('value', '1500'));
    expect(bar).toHaveAttribute('max', '2500');
    expect(
      screen.getByText(/Uploading: 60% \(0\.0 MB of 0\.0 MB, part 2 of 3\)\./),
    ).toBeInTheDocument();
    await act(async () => release());
    await screen.findByLabelText('Preview of clip.mp4');
  });

  it('pauses, then resumes by sending only the parts not yet sent', async () => {
    const api = fakeApi();
    const sent: number[] = [];
    let hold = true;
    api.putPart.mockImplementation(
      (_w: string, _u: string, part: number, _b: Blob, options: { signal?: AbortSignal }) => {
        if (part === 2 && hold) {
          // Hold part 2 until the upload is paused.
          return new Promise<void>((_resolve, reject) => {
            options.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          });
        }
        sent.push(part);
        return Promise.resolve();
      },
    );
    const { user, store } = setup({ api });
    await chooseVideo(user);
    await user.click(await screen.findByRole('button', { name: 'Pause' }));
    expect(await screen.findByText(/Paused at/)).toBeInTheDocument();
    expect(store.entries.size).toBe(1);
    hold = false;
    // The server now has part 1.
    api.status.mockResolvedValue(uploadDto(2500, [1]));
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    await screen.findByLabelText('Preview of clip.mp4');
    expect(sent).toEqual([1, 2, 3]);
    expect(api.start).toHaveBeenCalledTimes(1);
  });

  it('tries a failed part again by itself, and offers "Try again" when it keeps failing', async () => {
    const api = fakeApi();
    let failing = true;
    api.putPart.mockImplementation((_w: string, _u: string, part: number) =>
      part === 2 && failing
        ? Promise.reject(apiError(0, 'Could not reach the server.'))
        : Promise.resolve(),
    );
    const { user } = setup({ api });
    await chooseVideo(user);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Part 2 could not be sent after several tries.');
    expect(alert).toHaveTextContent('Check your connection.');
    expect(api.putPart.mock.calls.filter((call) => call[2] === 2)).toHaveLength(3);
    failing = false;
    api.status.mockResolvedValue(uploadDto(2500, [1]));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByLabelText('Preview of clip.mp4');
  });

  it('shows what the server said about a file it refuses, and offers no retry', async () => {
    const api = fakeApi();
    api.complete.mockRejectedValue(apiError(415, 'That file is not an MP4 or MOV video.'));
    const { user } = setup({ api });
    await chooseVideo(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That file is not an MP4 or MOV video.',
    );
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose another file' })).toBeInTheDocument();
  });

  it('cancels: stops, throws away the upload on the server and forgets it', async () => {
    const api = fakeApi();
    api.putPart.mockImplementation(
      (_w: string, _u: string, _p: number, _b: Blob, options: { signal?: AbortSignal }) =>
        new Promise<void>((_resolve, reject) => {
          options.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );
    const { user, store } = setup({ api });
    await chooseVideo(user);
    await user.click(await screen.findByRole('button', { name: 'Cancel upload' }));
    await waitFor(() => expect(api.cancel).toHaveBeenCalledWith(WORKSPACE, 'upload-1'));
    expect(store.entries.size).toBe(0);
    expect(await screen.findByLabelText('Video')).toBeEnabled();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('carries on after a reload: reminds, then sends only what the server lacks', async () => {
    const file = fakeFile();
    const store = memoryStore({ [fingerprintOf(WORKSPACE, file)]: 'upload-1' });
    const api = fakeApi();
    api.status.mockResolvedValue(uploadDto(2500, [1, 2]));
    const { user } = setup({ api, store });
    expect(screen.getByRole('status')).toHaveTextContent(
      'An upload of clip.mp4 was interrupted. Choose the same file again to carry on from where it stopped.',
    );
    await chooseVideo(user, file);
    await screen.findByLabelText('Preview of clip.mp4');
    expect(api.start).not.toHaveBeenCalled();
    expect(api.putPart.mock.calls.map((call) => call[2])).toEqual([3]);
  });

  it('shows a video that is already stored, and removes it', async () => {
    const onChange = vi.fn();
    const { user } = setup({ initial: videoDto(), onChange });
    expect(screen.getByLabelText('Preview of clip.mp4')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove video' }));
    expect(onChange).toHaveBeenCalledWith(null);
    expect(screen.queryByLabelText('Preview of clip.mp4')).toBeNull();
  });

  describe('cover image', () => {
    const coverImage: MediaAssetDto = {
      id: 'cover-1',
      workspaceId: WORKSPACE,
      filename: 'cover.jpg',
      url: '/media/ws/cover-1.jpg',
      fileSize: 10,
      width: 1080,
      height: 1920,
    };

    it('uses the image upload and sets the cover, then shows it as the poster', async () => {
      const uploadCover = vi.fn(() => Promise.resolve(coverImage));
      const onChange = vi.fn();
      const { api, user } = setup({ initial: videoDto(), uploadCover, onChange });
      expect(screen.getByText('No cover image. The first frame is used.')).toBeInTheDocument();
      await user.upload(
        screen.getByLabelText('Choose a cover image'),
        new File([new Uint8Array(4)], 'cover.png', { type: 'image/png' }),
      );
      await screen.findByAltText('Cover of the video');
      expect(uploadCover).toHaveBeenCalledWith(WORKSPACE, expect.any(File));
      expect(api.setCover).toHaveBeenCalledWith(WORKSPACE, 'media-1', 'cover-1');
      expect(screen.getByLabelText('Preview of clip.mp4')).toHaveAttribute(
        'poster',
        '/media/ws/cover-1.jpg',
      );
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ cover: expect.objectContaining({ id: 'cover-1' }) }),
      );
      await user.click(screen.getByRole('button', { name: 'Remove cover image' }));
      await waitFor(() => expect(screen.queryByAltText('Cover of the video')).toBeNull());
      expect(api.setCover).toHaveBeenLastCalledWith(WORKSPACE, 'media-1', null);
    });

    it('says when the cover could not be set', async () => {
      const api = fakeApi();
      api.setCover.mockRejectedValue(apiError(422, 'The cover must be an image, not a video.'));
      const { user } = setup({
        api,
        initial: videoDto(),
        uploadCover: () => Promise.resolve(coverImage),
      });
      await user.upload(
        screen.getByLabelText('Choose a cover image'),
        new File([new Uint8Array(4)], 'cover.png', { type: 'image/png' }),
      );
      const alert = await screen.findByRole('alert');
      expect(within(alert).getByText(/The cover must be an image/)).toBeInTheDocument();
    });

    it('says when the image could not be prepared', async () => {
      const { user } = setup({
        initial: videoDto(),
        uploadCover: () => Promise.reject(new Error('This file could not be read as an image.')),
      });
      await user.upload(
        screen.getByLabelText('Choose a cover image'),
        new File([new Uint8Array(4)], 'cover.png', { type: 'image/png' }),
      );
      expect(await screen.findByRole('alert')).toHaveTextContent('could not be read as an image');
    });
  });
});

describe('formatting', () => {
  it('writes sizes and times as people read them', () => {
    expect(formatMegabytes(1024 * 1024 * 2.5)).toBe('2.5 MB');
    expect(formatDuration(83_000)).toBe('1:23');
    expect(formatDuration(5_000)).toBe('0:05');
  });
});
