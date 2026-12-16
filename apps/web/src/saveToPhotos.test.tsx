import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoDownloads } from './components/VideoDownloads.js';

/** "Save video to Photos": the share sheet is the only way an iPhone web page reaches Photos. */

const video = {
  url: '/media/clip.mp4',
  filename: 'clip.mp4',
  mimeType: 'video/mp4',
  cover: null,
};

function stubShare(share: (data: ShareData) => Promise<void>) {
  vi.stubGlobal('navigator', {
    ...navigator,
    canShare: (data: ShareData) => (data.files?.length ?? 0) > 0,
    share: vi.fn(share),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, blob: async () => new Blob(['video'], { type: 'video/mp4' }) })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Save video to Photos', () => {
  it('is not shown where files cannot be shared, and the download stays', () => {
    render(<VideoDownloads video={video} />);
    expect(screen.queryByRole('button', { name: 'Save video to Photos' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download video' })).toHaveAttribute(
      'download',
      'clip.mp4',
    );
  });

  it('opens the share sheet with the video as an mp4 file', async () => {
    const user = userEvent.setup();
    stubShare(async () => undefined);
    render(<VideoDownloads video={video} />);
    await user.click(screen.getByRole('button', { name: 'Save video to Photos' }));
    await waitFor(() => expect(navigator.share).toHaveBeenCalledTimes(1));
    const shared = vi.mocked(navigator.share).mock.calls[0]?.[0]?.files?.[0];
    expect(shared?.name).toBe('clip.mp4');
    expect(shared?.type).toBe('video/mp4');
    expect(fetch).toHaveBeenCalledWith('/media/clip.mp4');
  });

  it('asks for a second tap when the browser stopped counting the first, and shares without fetching again', async () => {
    const user = userEvent.setup();
    let calls = 0;
    stubShare(async () => {
      calls += 1;
      if (calls === 1) throw new DOMException('No user activation', 'NotAllowedError');
    });
    render(<VideoDownloads video={video} />);
    await user.click(screen.getByRole('button', { name: 'Save video to Photos' }));
    await user.click(await screen.findByRole('button', { name: 'Tap again to save' }));
    await waitFor(() => expect(navigator.share).toHaveBeenCalledTimes(2));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'Save video to Photos' })).toBeEnabled();
  });

  it('says so when the video cannot be fetched', async () => {
    const user = userEvent.setup();
    stubShare(async () => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 500 })),
    );
    render(<VideoDownloads video={video} />);
    await user.click(screen.getByRole('button', { name: 'Save video to Photos' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not open Save to Photos. Use the download instead.',
    );
    expect(navigator.share).not.toHaveBeenCalled();
  });
});
