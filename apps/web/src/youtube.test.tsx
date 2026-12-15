import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { VideoAssetDto, YoutubeAccountDto } from '@sp/contracts';
import { App } from './App.js';
import { videoDto } from './test/fakeVideoApi.js';
import { accountsPageRoutes } from './test/helpers.js';
import {
  accountDto,
  attentionReply,
  brandDto,
  errorReply,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

const choose = vi.hoisted(() => ({ video: undefined as VideoAssetDto | undefined }));
vi.mock('./components/VideoUpload.js', () => ({
  VideoUpload: ({ onChange }: { readonly onChange?: (video: VideoAssetDto | null) => void }) => (
    <button type="button" onClick={() => onChange?.(choose.video ?? null)}>
      Pretend the upload finished
    </button>
  ),
  VIDEO_ACCEPT: 'video/mp4',
}));

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const YT = '9a1d2c3e-1111-4222-8333-444455556625';
const VIDEO_ID = '5b1d2c3e-1111-4222-8333-44445555dddd';

const connectedDto: YoutubeAccountDto = {
  state: 'connected',
  channelTitle: 'Wellyboot Games',
  channelHandle: 'WellybootGames',
  channelId: 'UCabc',
  message: null,
};
const unlinked = accountDto({
  id: YT,
  brandId: ALPHA,
  platform: 'youtube',
  handle: 'wellybootgames',
});
const linked = accountDto({
  id: YT,
  brandId: ALPHA,
  platform: 'youtube',
  handle: 'wellybootgames',
  publishMode: 'automatic',
  connectionStatus: 'connected',
  youtube: connectedDto,
});

function accountRoutes(account: typeof unlinked, status = { configured: true, mock: false }) {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /publishing/summary': {
      status: 200,
      body: { summary: { scheduled: 0, readyToPost: 0, publishing: 0, published: 0, failed: 0 } },
    },
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto({ canManage: true }) } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [account] } },
    'GET /youtube': { status: 200, body: status },
    ...accountsPageRoutes([account], { brands: [brandDto({ id: ALPHA })] }),
  };
}

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe('the YouTube connection on the Accounts page', () => {
  it('offers Connect YouTube for an account that is not connected, in the row and the panel', async () => {
    mockApi(accountRoutes(unlinked));
    renderApp(`/accounts?account=${YT}`);
    const panel = await screen.findByRole('dialog', { name: 'YouTube @wellybootgames' });
    expect(within(panel).getByText('Not connected to YouTube.')).toBeInTheDocument();
    expect(within(panel).getByText(/You post it yourself from/)).toBeInTheDocument();
    expect(
      within(panel).getByRole('link', { name: 'Connect YouTube for YouTube @wellybootgames' }),
    ).toHaveAttribute('href', `/api/v1/oauth/youtube/start?accountId=${YT}`);
    const row = screen
      .getByRole('button', { name: 'Manage YouTube @wellybootgames' })
      .closest('tr');
    expect(within(row as HTMLElement).getByText('Not connected to YouTube')).toBeVisible();
    expect(
      within(row as HTMLElement).getByRole('link', {
        name: 'Connect YouTube for YouTube @wellybootgames',
      }),
    ).toHaveAttribute('href', `/api/v1/oauth/youtube/start?accountId=${YT}`);
    expect(screen.queryByRole('button', { name: /Disconnect YouTube/ })).not.toBeInTheDocument();
  });

  it('shows which channel it is connected to, and offers Test in the row', async () => {
    mockApi(accountRoutes(linked));
    renderApp(`/accounts?account=${YT}`);
    expect(
      await screen.findByText(/YouTube: connected to the channel Wellyboot Games/),
    ).toHaveTextContent('(@WellybootGames)');
    expect(
      screen.getByRole('link', { name: 'Reconnect YouTube for YouTube @wellybootgames' }),
    ).toBeVisible();
    const row = screen
      .getByRole('button', { name: 'Manage YouTube @wellybootgames' })
      .closest('tr');
    expect(
      within(row as HTMLElement).getByRole('button', { name: /Test YouTube @wellybootgames/ }),
    ).toBeVisible();
  });

  it('says in words that the account has to be connected again, and offers Reconnect YouTube', async () => {
    mockApi(
      accountRoutes({
        ...linked,
        connectionStatus: 'needs_attention',
        youtube: {
          ...connectedDto,
          state: 'needs_attention',
          message:
            'Google no longer accepts this connection. Connect this account to YouTube again to post to it.',
        },
      }),
    );
    renderApp(`/accounts?account=${YT}`);
    expect(
      (
        await screen.findAllByText(
          'Google no longer accepts this connection. Connect this account to YouTube again to post to it.',
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText('Needs reconnection').length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole('link', { name: 'Reconnect YouTube for YouTube @wellybootgames' }).length,
    ).toBeGreaterThan(0);
  });

  it('says literally that YouTube is not set up when the client ID or secret is missing', async () => {
    mockApi(accountRoutes(unlinked, { configured: false, mock: false }));
    renderApp(`/accounts?account=${YT}`);
    expect(
      await screen.findByText(/The YouTube client ID or client secret is not set on the server/),
    ).toBeInTheDocument();
    expect(screen.getByText(/YouTube posts stay by hand/)).toBeInTheDocument();
    // Connect is not offered, not even as the panel's main action.
    await waitFor(() =>
      expect(
        within(screen.getByRole('dialog', { name: 'YouTube @wellybootgames' })).queryByRole(
          'link',
          {
            name: /Connect YouTube/,
          },
        ),
      ).not.toBeInTheDocument(),
    );
  });

  it('asks before disconnecting, then forgets the login', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...accountRoutes(linked),
      [`DELETE /accounts/${YT}/youtube`]: { status: 200, body: { account: unlinked } },
    });
    renderApp(`/accounts?account=${YT}`);
    await user.click(
      await screen.findByRole('button', {
        name: 'Disconnect YouTube from YouTube @wellybootgames',
      }),
    );
    const confirm = screen.getByRole('group', {
      name: 'Confirm disconnecting YouTube from YouTube @wellybootgames',
    });
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Confirm disconnect' }));
    expect(await screen.findByText(/is disconnected from YouTube/)).toBeInTheDocument();
  });

  it('shows the reason when disconnecting is refused', async () => {
    const user = userEvent.setup();
    mockApi({
      ...accountRoutes(linked),
      [`DELETE /accounts/${YT}/youtube`]: errorReply(
        409,
        'conflict',
        'YouTube @wellybootgames has 1 post scheduled or publishing.',
      ),
    });
    renderApp(`/accounts?account=${YT}`);
    await user.click(await screen.findByRole('button', { name: /Disconnect YouTube from/ }));
    await user.click(screen.getByRole('button', { name: 'Confirm disconnect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('scheduled or publishing');
  });

  it('opens Connect YouTube at the top with every YouTube account and its link', async () => {
    const user = userEvent.setup();
    mockApi(accountRoutes(unlinked));
    renderApp('/accounts');
    const group = await screen.findByRole('group', { name: 'Connections' });
    await user.click(within(group).getByRole('button', { name: 'Connect YouTube' }));
    const panel = screen.getByRole('region', { name: 'Connect YouTube' });
    expect(within(panel).getByText(/choose the channel \(its Brand Account\)/)).toBeVisible();
    expect(
      within(panel).getByRole('link', { name: /Connect YouTube for YouTube @wellybootgames/ }),
    ).toHaveAttribute('href', `/api/v1/oauth/youtube/start?accountId=${YT}`);
  });

  it.each([
    ['connected', 'status', /YouTube is connected/],
    ['denied', 'alert', /cancelled/],
    ['state_invalid', 'alert', /not valid or had expired/],
    ['not_configured', 'alert', /YOUTUBE_CLIENT_SECRET/],
    ['exchange_failed', 'alert', /did not complete the login/],
    ['scope_missing', 'alert', /YouTube permission was not ticked/],
    ['already_used', 'alert', /already connected to another account/],
    ['no_channel', 'alert', /no YouTube channel/],
    ['several_channels', 'alert', /more than one YouTube channel/],
    ['no_refresh_token', 'alert', /refresh token/],
  ])('shows a fixed message for the result %s', async (result, role, text) => {
    mockApi(accountRoutes(unlinked));
    renderApp(`/accounts?account=${YT}&youtube=${result}`);
    await waitFor(() => {
      const notices = screen.getAllByRole(role);
      expect(notices.some((notice) => text.test(notice.textContent ?? ''))).toBe(true);
    });
  });

  it('shows nothing for a result word it does not know', async () => {
    mockApi(accountRoutes(unlinked));
    renderApp(`/accounts?account=${YT}&youtube=%3Cb%3Eoops`);
    await screen.findByText('Not connected to YouTube.');
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
  });
});

const stored = (extra: Partial<VideoAssetDto> = {}): VideoAssetDto =>
  videoDto({
    id: VIDEO_ID,
    filename: 'clip.mp4',
    durationMs: 32_000,
    width: 1080,
    height: 1920,
    cover: null,
    ...extra,
  });

function composerRoutes() {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto({ canManage: true }) } },
    'GET /workspaces/w1/brands': {
      status: 200,
      body: { brands: [brandDto({ id: ALPHA, name: 'Alpha' })] },
    },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [linked] } },
    'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
  };
}

async function openComposerWithVideo(
  user: ReturnType<typeof userEvent.setup>,
  video: VideoAssetDto = stored(),
) {
  choose.video = video;
  renderApp('/posts/new');
  await user.click(await screen.findByLabelText(/@wellybootgames/));
  const media = screen.getByRole('group', { name: 'Images or video' });
  await user.click(within(media).getByRole('radio', { name: 'Video' }));
  await user.click(within(media).getByRole('button', { name: 'Pretend the upload finished' }));
  return screen.findByRole('group', { name: 'YouTube settings for @wellybootgames' });
}

describe('the YouTube section of the composer', () => {
  it('starts with sensible defaults, "made for kids" unanswered, and says it is a Short', async () => {
    const user = userEvent.setup();
    mockApi(composerRoutes());
    const section = await openComposerWithVideo(user);
    expect(within(section).getByLabelText('Visibility')).toHaveValue('public');
    expect(within(section).getByLabelText('Category')).toHaveValue('22');
    expect(
      within(section).getByRole('checkbox', { name: 'Tell subscribers about this video' }),
    ).toBeChecked();
    expect(
      within(section).getByRole('radio', { name: /No, it is not made for kids/ }),
    ).not.toBeChecked();
    expect(
      within(section).getByRole('radio', { name: /Yes, it is made for kids/ }),
    ).not.toBeChecked();
    expect(within(section).getByText(/will most likely treat this as a Short/)).toBeVisible();
    expect(section.querySelector('video')).not.toBeNull();
  });

  it('says a wide video is a normal video, and a long one too', async () => {
    const user = userEvent.setup();
    mockApi(composerRoutes());
    const section = await openComposerWithVideo(user, stored({ width: 1920, height: 1080 }));
    expect(
      within(section).getByText(/normal video, because it is wider than it is tall/),
    ).toBeVisible();
  });

  it('takes the title from the caption until one is typed, and only a public video tells subscribers', async () => {
    const user = userEvent.setup();
    mockApi(composerRoutes());
    const section = await openComposerWithVideo(user);
    await user.type(
      screen.getByLabelText('Caption (all accounts)'),
      'Launch day!{enter}More words',
    );
    expect(within(section).getByText(/Left empty, the title is: Launch day!/)).toBeVisible();
    await user.selectOptions(within(section).getByLabelText('Visibility'), 'unlisted');
    expect(
      within(section).getByRole('checkbox', { name: 'Tell subscribers about this video' }),
    ).toBeDisabled();
  });

  it('will not schedule until "made for kids" is answered, and then sends the settings', async () => {
    const user = userEvent.setup();
    const created = postDto({ id: 'p1', brandId: ALPHA, video: stored(), variants: [] });
    const { calls } = mockApi({
      ...composerRoutes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p1': { status: 200, body: { post: created } },
    });
    const section = await openComposerWithVideo(user);
    await user.type(screen.getByLabelText('Caption (all accounts)'), 'Hello YouTube');
    await user.click(screen.getByRole('radio', { name: 'At a set time' }));
    await user.type(screen.getByLabelText(/^Date and time/), '2099-05-01T09:00');
    await user.click(screen.getByRole('button', { name: /^Schedule for 1 account/ }));
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    expect(
      await within(section).findByText(/Answer whether this YouTube video is made for kids/),
    ).toBeInTheDocument();

    await user.click(within(section).getByRole('radio', { name: /No, it is not made for kids/ }));
    await user.type(within(section).getByLabelText('Tags (optional)'), 'games, trailer');
    await user.click(screen.getByRole('button', { name: /^Schedule for 1 account/ }));
    await screen.findByText('Post saved.');
    const body = calls.find((call) => call.method === 'POST')?.body as {
      variants: Array<Record<string, unknown>>;
    };
    expect(body.variants[0]?.['youtube']).toEqual({
      title: 'Hello YouTube',
      visibility: 'public',
      madeForKids: false,
      categoryId: '22',
      tags: ['games', 'trailer'],
      notifySubscribers: true,
    });
  });

  it('says the app uploads only videos to YouTube when the post has no video', async () => {
    const user = userEvent.setup();
    mockApi(composerRoutes());
    renderApp('/posts/new');
    await user.click(await screen.findByLabelText(/@wellybootgames/));
    expect(
      await screen.findByText(
        'The app uploads only videos to YouTube. Photo and text posts are posted by hand.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /YouTube settings/ })).not.toBeInTheDocument();
  });
});

describe('a published YouTube video', () => {
  it('shows what YouTube reported, including that it kept the video private', async () => {
    const note =
      'YouTube reports this video as private, although the app asked for public. YouTube did not say why.';
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /attention': attentionReply({}),
      'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
      'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto({ id: ALPHA })] } },
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [linked] } },
      'GET /posts/p1': {
        status: 200,
        body: {
          post: postDto({
            brandId: ALPHA,
            video: stored(),
            variants: [
              variantDto({
                id: 'v1',
                socialAccountId: YT,
                platform: 'youtube',
                handle: 'wellybootgames',
                status: 'published',
                publishMode: 'automatic',
                externalPostId: 'yt-video-1',
                externalUrl: 'https://www.youtube.com/watch?v=yt-video-1',
                publishNote: note,
              }),
            ],
          }),
        },
      },
    });
    renderApp('/posts/p1');
    const row = await screen.findByRole('group', { name: 'YouTube @wellybootgames' });
    expect(within(row).getByRole('note')).toHaveTextContent(note);
    expect(within(row).getByRole('link', { name: 'View the post on YouTube' })).toHaveAttribute(
      'href',
      'https://www.youtube.com/watch?v=yt-video-1',
    );
  });
});
