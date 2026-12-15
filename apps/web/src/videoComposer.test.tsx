import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { VideoAssetDto } from '@sp/contracts';
import { App } from './App.js';
import { videoDto } from './test/fakeVideoApi.js';
import {
  accountDto,
  brandDto,
  mediaDto,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

// The upload itself is tested with the component. Here only what the composer does with a stored
// video matters, so the component is replaced by buttons that say "this video was stored".
const choose = vi.hoisted(() => ({ video: undefined as VideoAssetDto | undefined }));
vi.mock('./components/VideoUpload.js', () => ({
  VideoUpload: ({
    initial,
    onChange,
    onBusyChange,
  }: {
    readonly initial?: VideoAssetDto | null;
    readonly onChange?: (video: VideoAssetDto | null) => void;
    readonly onBusyChange?: (busy: boolean) => void;
  }) => (
    <div>
      <p>
        {initial === null || initial === undefined
          ? 'No video stored.'
          : `Stored: ${initial.filename}`}
      </p>
      <button type="button" onClick={() => onChange?.(choose.video ?? null)}>
        Pretend the upload finished
      </button>
      <button type="button" onClick={() => onBusyChange?.(true)}>
        Pretend the upload started
      </button>
      <button type="button" onClick={() => onChange?.(null)}>
        Pretend the video was removed
      </button>
    </div>
  ),
  VIDEO_ACCEPT: 'video/mp4',
}));

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const IG = '9a1d2c3e-1111-4222-8333-444455556601';
const X = '9a1d2c3e-1111-4222-8333-444455556602';
const COVER = '5b1d2c3e-1111-4222-8333-44445555aaaa';
const VIDEO_ID = '5b1d2c3e-1111-4222-8333-44445555bbbb';

const stored = (extra: Partial<VideoAssetDto> = {}): VideoAssetDto =>
  videoDto({
    id: VIDEO_ID,
    filename: 'launch.mp4',
    durationMs: 32_000,
    cover: { id: COVER, url: '/media/cover.jpg', width: 1080, height: 1920 },
    ...extra,
  });

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function routes() {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto({ canManage: true }) } },
    'GET /workspaces/w1/brands': {
      status: 200,
      body: { brands: [brandDto({ id: ALPHA, name: 'Alpha' })] },
    },
    'GET /workspaces/w1/accounts': {
      status: 200,
      body: {
        accounts: [
          accountDto({ id: IG, brandId: ALPHA, handle: 'alpha_ig' }),
          accountDto({ id: X, brandId: ALPHA, platform: 'x', handle: 'alpha_x' }),
        ],
      },
    },
    'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
  };
}

const withVideo = (extra: Parameters<typeof postDto>[0] = {}) =>
  postDto({ id: 'p1', brandId: ALPHA, video: stored(), effectiveFormat: 'video', ...extra });

describe('the media section of the composer', () => {
  it('offers images or a video, starting with images, and shows only the chosen one', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/posts/new');
    const group = await screen.findByRole('group', { name: 'Images or video' });
    const images = within(group).getByRole('radio', { name: 'Images' });
    const videoRadio = within(group).getByRole('radio', { name: 'Video' });
    expect(images).toBeChecked();
    expect(within(group).getByLabelText('Add images')).toBeInTheDocument();
    expect(within(group).queryByText('No video stored.')).not.toBeInTheDocument();

    // With nothing in the images, the change is made at once, with no question.
    await user.click(videoRadio);
    expect(videoRadio).toBeChecked();
    expect(within(group).getByText('No video stored.')).toBeInTheDocument();
    expect(within(group).queryByLabelText('Add images')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /Confirm changing/ })).not.toBeInTheDocument();

    await user.click(within(group).getByRole('radio', { name: 'Images' }));
    expect(within(group).getByLabelText('Add images')).toBeInTheDocument();
  });

  it('asks before replacing the images with a video, and keeps them when the answer is no', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes(),
      'GET /posts/p1': {
        status: 200,
        body: {
          post: postDto({
            id: 'p1',
            brandId: ALPHA,
            media: [
              mediaDto(),
              mediaDto({ id: '5b1d2c3e-1111-4222-8333-444455556667', url: '/media/b.jpg' }),
            ],
            variants: [],
          }),
        },
      },
    });
    renderApp('/posts/p1');
    const group = await screen.findByRole('group', { name: 'Images or video' });
    expect(within(group).getByRole('radio', { name: 'Images' })).toBeChecked();
    await user.click(within(group).getByRole('radio', { name: 'Video' }));

    const confirm = await screen.findByRole('group', { name: 'Confirm changing to video' });
    expect(within(confirm).getByText(/removes the 2 images from this post/)).toBeInTheDocument();
    // The safe answer has the focus, and the choice has not changed yet.
    expect(within(confirm).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(within(group).getByRole('radio', { name: 'Images' })).toBeChecked();
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('group', { name: 'Confirm changing to video' }),
    ).not.toBeInTheDocument();
    expect(within(group).getByRole('radio', { name: 'Images' })).toBeChecked();
    expect(within(group).getAllByRole('listitem').length).toBeGreaterThan(0);
    expect(within(group).getByRole('radio', { name: 'Images' })).toHaveFocus();

    await user.click(within(group).getByRole('radio', { name: 'Video' }));
    await user.click(
      within(await screen.findByRole('group', { name: 'Confirm changing to video' })).getByRole(
        'button',
        { name: 'Remove the images' },
      ),
    );
    expect(within(group).getByRole('radio', { name: 'Video' })).toBeChecked();
    expect(within(group).getByText('No video stored.')).toBeInTheDocument();
    expect(within(group).queryByLabelText('Add images')).not.toBeInTheDocument();
    expect(within(group).getByRole('radio', { name: 'Video' })).toHaveFocus();
  });

  it('asks before replacing a stored video with images, and sends no video when it was removed', async () => {
    const user = userEvent.setup();
    const post = withVideo({ variants: [] });
    const { calls } = mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post } },
      'PUT /posts/p1': {
        status: 200,
        body: { post: { ...post, video: null, effectiveFormat: 'text' } },
      },
    });
    renderApp('/posts/p1');
    const group = await screen.findByRole('group', { name: 'Images or video' });
    expect(within(group).getByRole('radio', { name: 'Video' })).toBeChecked();
    expect(within(group).getByText('Stored: launch.mp4')).toBeInTheDocument();
    await user.click(within(group).getByRole('radio', { name: 'Images' }));
    const confirm = await screen.findByRole('group', { name: 'Confirm changing to images' });
    expect(within(confirm).getByText(/removes the video from this post/)).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Remove the video' }));
    expect(within(group).getByLabelText('Add images')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Post saved.');
    const body = calls.find((call) => call.method === 'PUT')?.body as Record<string, unknown>;
    expect(body['mediaAssetIds']).toEqual([]);
    expect(body).not.toHaveProperty('videoAssetId');
  });

  it('saves the video and its cover, and no images', async () => {
    const user = userEvent.setup();
    choose.video = stored();
    const created = withVideo({ variants: [] });
    const { calls } = mockApi({
      ...routes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p1': { status: 200, body: { post: created } },
    });
    renderApp('/posts/new');
    const group = await screen.findByRole('group', { name: 'Images or video' });
    await user.click(within(group).getByRole('radio', { name: 'Video' }));
    await user.click(within(group).getByRole('button', { name: 'Pretend the upload finished' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Post saved.');
    const body = calls.find((call) => call.method === 'POST')?.body as Record<string, unknown>;
    expect(body['videoAssetId']).toBe(VIDEO_ID);
    expect(body['coverMediaAssetId']).toBe(COVER);
    expect(body).not.toHaveProperty('mediaAssetIds');
  });

  it('sends no cover when the video has none', async () => {
    const user = userEvent.setup();
    choose.video = stored({ cover: null });
    const created = withVideo({ variants: [] });
    const { calls } = mockApi({
      ...routes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p1': { status: 200, body: { post: created } },
    });
    renderApp('/posts/new');
    const group = await screen.findByRole('group', { name: 'Images or video' });
    await user.click(within(group).getByRole('radio', { name: 'Video' }));
    await user.click(within(group).getByRole('button', { name: 'Pretend the upload finished' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Post saved.');
    const body = calls.find((call) => call.method === 'POST')?.body as Record<string, unknown>;
    expect(body['coverMediaAssetId']).toBeNull();
  });

  it('cannot be saved while a video is still being sent', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/posts/new');
    const group = await screen.findByRole('group', { name: 'Images or video' });
    await user.click(within(group).getByRole('radio', { name: 'Video' }));
    await user.click(within(group).getByRole('button', { name: 'Pretend the upload started' }));
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
  });

  it('says which accounts post the video and which are by hand', async () => {
    const user = userEvent.setup();
    choose.video = stored();
    mockApi(routes());
    renderApp('/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    await user.click(screen.getByLabelText(/@alpha_x/));
    const group = screen.getByRole('group', { name: 'Images or video' });
    await user.click(within(group).getByRole('radio', { name: 'Video' }));
    await user.click(within(group).getByRole('button', { name: 'Pretend the upload finished' }));
    expect(
      within(group).getByText(/The app posts the video to @alpha_ig \(Instagram\) as a reel/),
    ).toBeInTheDocument();
    expect(within(group).getByText(/Posted by hand to @alpha_x \(X\)/)).toBeInTheDocument();
    // The Instagram account is not asked for an image any more.
    expect(screen.queryByText(/Instagram posts need an image/)).not.toBeInTheDocument();
  });

  it('shows what is wrong with the video for each account, with the fix, and a note that is not a problem', async () => {
    const user = userEvent.setup();
    choose.video = stored({ fastStart: false, width: 1080, height: 1080, fileSize: 3000 });
    mockApi(routes());
    renderApp('/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    const group = screen.getByRole('group', { name: 'Images or video' });
    await user.click(within(group).getByRole('radio', { name: 'Video' }));
    await user.click(within(group).getByRole('button', { name: 'Pretend the upload finished' }));
    const problems = within(group).getByText(/These accounts cannot be scheduled with this video/);
    const box = problems.closest('div');
    expect(box).not.toBeNull();
    expect(within(box as HTMLElement).getByText(/@alpha_ig \(Instagram\)/)).toBeInTheDocument();
    expect(within(box as HTMLElement).getByText(/-movflags \+faststart/)).toBeInTheDocument();
    // A shape Instagram only recommends against is a note, listed apart.
    const notes = within(group).getByRole('list', { name: 'Notes on this video' });
    expect(within(notes).getByText(/Instagram recommends 9:16/)).toBeInTheDocument();
    expect(within(box as HTMLElement).queryByText(/recommends 9:16/)).not.toBeInTheDocument();
  });

  it('says nothing about problems for a video that meets the rules', async () => {
    const user = userEvent.setup();
    choose.video = stored();
    mockApi(routes());
    renderApp('/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    const group = screen.getByRole('group', { name: 'Images or video' });
    await user.click(within(group).getByRole('radio', { name: 'Video' }));
    await user.click(within(group).getByRole('button', { name: 'Pretend the upload finished' }));
    expect(
      within(group).queryByText(/cannot be scheduled with this video/),
    ).not.toBeInTheDocument();
  });
});

describe('the post page for a post with a video', () => {
  it('offers the video and the cover to download when an account is posted by hand', async () => {
    const post = withVideo({
      variants: [
        variantDto({ id: 'v1', socialAccountId: IG, publishMode: 'automatic' }),
        variantDto({
          id: 'v2',
          socialAccountId: X,
          platform: 'x',
          handle: 'alpha_x',
          publishMode: 'manual',
        }),
      ],
    });
    mockApi({ ...routes(), 'GET /posts/p1': { status: 200, body: { post } } });
    renderApp('/posts/p1');
    const download = await screen.findByRole('link', { name: 'Download video' });
    expect(download).toHaveAttribute('href', '/media/ws/clip.mp4');
    expect(download).toHaveAttribute('download', 'launch.mp4');
    expect(screen.getByRole('link', { name: 'Download cover image' })).toHaveAttribute(
      'href',
      '/media/cover.jpg',
    );
  });

  it('offers no download when the app posts to every account', async () => {
    const post = withVideo({
      variants: [variantDto({ id: 'v1', socialAccountId: IG, publishMode: 'automatic' })],
    });
    mockApi({ ...routes(), 'GET /posts/p1': { status: 200, body: { post } } });
    renderApp('/posts/p1');
    await screen.findByRole('group', { name: 'Images or video' });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Download video' })).toBeNull());
  });
});
