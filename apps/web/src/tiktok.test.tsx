import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { TiktokAccountDto, TiktokCreatorInfoDto, VideoAssetDto } from '@sp/contracts';
import { App } from './App.js';
import { videoDto } from './test/fakeVideoApi.js';
import { accountsPageRoutes } from './test/helpers.js';
import {
  accountDto,
  brandDto,
  errorReply,
  mockApi,
  postDto,
  sessionDto,
  workspaceDto,
} from './test/mockApi.js';

// The upload itself is tested with the component: here a button says "this video was stored".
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
const TT = '9a1d2c3e-1111-4222-8333-444455556615';
const VIDEO_ID = '5b1d2c3e-1111-4222-8333-44445555cccc';

const connectedDto: TiktokAccountDto = {
  state: 'connected',
  username: 'creatrgrid',
  nickname: 'Creatr Grid',
  message: null,
  privateOnly: true,
};
const unlinked = accountDto({ id: TT, brandId: ALPHA, platform: 'tiktok', handle: 'creatrgrid' });
const linked = accountDto({
  id: TT,
  brandId: ALPHA,
  platform: 'tiktok',
  handle: 'creatrgrid',
  publishMode: 'automatic',
  connectionStatus: 'connected',
  tiktok: connectedDto,
});

const sandboxCreator: TiktokCreatorInfoDto = {
  nickname: 'Creatr Grid',
  username: 'creatrgrid',
  privacyOptions: ['SELF_ONLY'],
  commentDisabled: false,
  duetDisabled: true,
  stitchDisabled: true,
  maxVideoDurationSec: 180,
  privateOnly: true,
};

function accountRoutes(account: typeof unlinked, status = { configured: true, mock: false }) {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /publishing/summary': {
      status: 200,
      body: { summary: { scheduled: 0, readyToPost: 0, publishing: 0, published: 0, failed: 0 } },
    },
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto({ canManage: true }) } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [account] } },
    'GET /tiktok': { status: 200, body: status },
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

describe('the TikTok connection on the Accounts page', () => {
  it('offers Connect TikTok for an account that is not connected, and says it is posted by hand', async () => {
    mockApi(accountRoutes(unlinked));
    renderApp(`/accounts?account=${TT}`);
    const panel = await screen.findByRole('dialog', { name: 'TikTok @creatrgrid' });
    // Status says it is posted by hand, why, and where the posts go.
    expect(within(panel).getByText('Posted by hand')).toBeInTheDocument();
    // Said once, under Status: not repeated under Connection.
    expect(within(panel).getAllByText(/not connected/i)).toHaveLength(1);
    expect(within(panel).getByText('Not connected to TikTok.')).toBeInTheDocument();
    expect(within(panel).getByText(/You post it yourself from/)).toBeInTheDocument();
    const connect = within(panel).getByRole('link', {
      name: 'Connect TikTok for TikTok @creatrgrid',
    });
    expect(connect).toHaveAttribute('href', `/api/v1/oauth/tiktok/start?accountId=${TT}`);
    // The row offers the same step, and says why in its status.
    const row = screen.getByRole('button', { name: 'Manage TikTok @creatrgrid' }).closest('tr');
    expect(within(row as HTMLElement).getByText('Not connected to TikTok')).toBeVisible();
    expect(
      within(row as HTMLElement).getByRole('link', {
        name: 'Connect TikTok for TikTok @creatrgrid',
      }),
    ).toHaveAttribute('href', `/api/v1/oauth/tiktok/start?accountId=${TT}`);
    expect(screen.queryByRole('button', { name: /Disconnect TikTok/ })).not.toBeInTheDocument();
    // TikTok has no test: it needs a video and cannot be deleted from.
    expect(screen.queryByRole('button', { name: /Test TikTok/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test this account' })).not.toBeInTheDocument();
  });

  it('shows who it is connected as, and says that posts are private in the sandbox', async () => {
    mockApi(accountRoutes(linked));
    renderApp(`/accounts?account=${TT}`);
    expect(await screen.findByText(/TikTok: connected as @creatrgrid/)).toHaveTextContent(
      '(Creatr Grid)',
    );
    expect(screen.getByText(/Sandbox: posts are private\./)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Reconnect TikTok for TikTok @creatrgrid' }),
    ).toBeVisible();
    // The token's expiry is not shown while it works.
    expect(screen.queryByText(/expires on/i)).not.toBeInTheDocument();
  });

  it('does not say the posts are private when TikTok offers more than Only me', async () => {
    mockApi(accountRoutes({ ...linked, tiktok: { ...connectedDto, privateOnly: false } }));
    renderApp(`/accounts?account=${TT}`);
    await screen.findByText(/TikTok: connected as @creatrgrid/);
    expect(screen.queryByText(/Sandbox: posts are private/)).not.toBeInTheDocument();
  });

  it('says in words that the account has to be connected again, and offers Reconnect', async () => {
    mockApi(
      accountRoutes({
        ...linked,
        connectionStatus: 'needs_attention',
        tiktok: {
          ...connectedDto,
          state: 'needs_attention',
          message:
            'TikTok no longer accepts this connection. Connect this account to TikTok again to post to it.',
        },
      }),
    );
    renderApp(`/accounts?account=${TT}`);
    const panel = await screen.findByRole('dialog', { name: 'TikTok @creatrgrid' });
    expect(
      await within(panel).findByText(
        'TikTok no longer accepts this connection. Connect this account to TikTok again to post to it.',
      ),
    ).toBeInTheDocument();
    // Reconnect is the panel's one main action, under Status.
    const reconnect = within(panel).getAllByRole('link', {
      name: 'Reconnect TikTok for TikTok @creatrgrid',
    });
    expect(reconnect).toHaveLength(1);
    expect(reconnect[0]).toHaveClass('secondary');
  });

  it('says literally that TikTok is not set up when the client secret is missing, and offers no Connect', async () => {
    mockApi(accountRoutes(unlinked, { configured: false, mock: false }));
    renderApp(`/accounts?account=${TT}`);
    expect(
      await screen.findByText(
        /The TikTok client secret is not set on the server \(TIKTOK_CLIENT_SECRET\)/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/TikTok posts stay by hand/)).toBeInTheDocument();
    // Connect is not offered, not even as the panel's main action.
    await waitFor(() =>
      expect(
        within(screen.getByRole('dialog', { name: 'TikTok @creatrgrid' })).queryByRole('link', {
          name: /Connect TikTok/,
        }),
      ).not.toBeInTheDocument(),
    );
  });

  it('says that a stand-in TikTok is in use', async () => {
    mockApi(accountRoutes(linked, { configured: true, mock: true }));
    renderApp(`/accounts?account=${TT}`);
    expect(await screen.findByText(/This is a stand-in TikTok/)).toBeInTheDocument();
  });

  it('asks before disconnecting, then forgets the login', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...accountRoutes(linked),
      [`DELETE /accounts/${TT}/tiktok`]: { status: 200, body: { account: unlinked } },
    });
    renderApp(`/accounts?account=${TT}`);
    await user.click(
      await screen.findByRole('button', { name: 'Disconnect TikTok from TikTok @creatrgrid' }),
    );
    const confirm = screen.getByRole('group', {
      name: 'Confirm disconnecting TikTok from TikTok @creatrgrid',
    });
    expect(within(confirm).getByText(/Its posts will be posted by hand/)).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Confirm disconnect' }));
    expect(await screen.findByText(/is disconnected from TikTok/)).toBeInTheDocument();
    expect(
      within(screen.getByRole('dialog', { name: 'TikTok @creatrgrid' })).getByRole('link', {
        name: /Connect TikTok for/,
      }),
    ).toBeVisible();
  });

  it('shows the reason when disconnecting is refused', async () => {
    const user = userEvent.setup();
    mockApi({
      ...accountRoutes(linked),
      [`DELETE /accounts/${TT}/tiktok`]: errorReply(
        409,
        'conflict',
        'TikTok @creatrgrid has 1 post scheduled or publishing.',
      ),
    });
    renderApp(`/accounts?account=${TT}`);
    await user.click(await screen.findByRole('button', { name: /Disconnect TikTok from/ }));
    await user.click(screen.getByRole('button', { name: 'Confirm disconnect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('scheduled or publishing');
  });

  it.each([
    ['connected', 'status', /TikTok is connected/],
    ['denied', 'alert', /cancelled/],
    ['state_invalid', 'alert', /not valid or had expired/],
    ['not_configured', 'alert', /TIKTOK_CLIENT_SECRET/],
    ['exchange_failed', 'alert', /did not complete the login/],
    ['scope_missing', 'alert', /video\.publish/],
    ['already_used', 'alert', /already connected to another account/],
  ])('shows a fixed message for the result %s', async (result, role, text) => {
    mockApi(accountRoutes(unlinked));
    renderApp(`/accounts?account=${TT}&tiktok=${result}`);
    await waitFor(() => {
      const notices = screen.getAllByRole(role);
      expect(notices.some((notice) => text.test(notice.textContent ?? ''))).toBe(true);
    });
  });

  it('shows nothing for a result word it does not know', async () => {
    mockApi(accountRoutes(unlinked));
    renderApp(`/accounts?account=${TT}&tiktok=%3Cb%3Eoops`);
    await screen.findByText('Not connected to TikTok.');
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
  });
});

const stored = (extra: Partial<VideoAssetDto> = {}): VideoAssetDto =>
  videoDto({ id: VIDEO_ID, filename: 'clip.mp4', durationMs: 32_000, cover: null, ...extra });

function composerRoutes(creator: TiktokCreatorInfoDto | 'error' = sandboxCreator) {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto({ canManage: true }) } },
    'GET /workspaces/w1/brands': {
      status: 200,
      body: { brands: [brandDto({ id: ALPHA, name: 'Alpha' })] },
    },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [linked] } },
    'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
    [`GET /accounts/${TT}/tiktok/creator-info`]:
      creator === 'error'
        ? errorReply(409, 'conflict', 'TikTok no longer accepts this connection.')
        : { status: 200, body: { creator } },
  };
}

async function openComposerWithVideo(user: ReturnType<typeof userEvent.setup>) {
  choose.video = stored();
  renderApp('/posts/new');
  await user.click(await screen.findByLabelText(/@creatrgrid/));
  const media = screen.getByRole('group', { name: 'Images or video' });
  await user.click(within(media).getByRole('radio', { name: 'Video' }));
  await user.click(within(media).getByRole('button', { name: 'Pretend the upload finished' }));
  return screen.findByRole('group', { name: 'TikTok settings for @creatrgrid' });
}

describe('the TikTok section of the composer', () => {
  it('shows the account’s name from TikTok, and nothing chosen to begin with', async () => {
    const user = userEvent.setup();
    mockApi(composerRoutes());
    const section = await openComposerWithVideo(user);
    expect(await within(section).findByText('Creatr Grid')).toBeInTheDocument();
    expect(within(section).getByText(/Sandbox: posts are private\./)).toBeInTheDocument();
    // Privacy has no default.
    const privacy = within(section).getByLabelText('Who can view this video');
    expect(privacy).toHaveValue('');
    expect(
      within(section).getByRole('option', { name: 'Choose who can view this video' }),
    ).toBeDisabled();
    expect(within(section).getByRole('option', { name: 'Only me' })).toBeInTheDocument();
    expect(within(section).queryByRole('option', { name: 'Everyone' })).not.toBeInTheDocument();
    // No interaction is on, and the ones the account has off are greyed out and say why.
    expect(within(section).getByRole('checkbox', { name: 'Comment' })).not.toBeChecked();
    expect(within(section).getByRole('checkbox', { name: 'Comment' })).toBeEnabled();
    for (const name of ['Duet', 'Stitch']) {
      expect(within(section).getByRole('checkbox', { name })).toBeDisabled();
      expect(within(section).getByRole('checkbox', { name })).not.toBeChecked();
    }
    expect(
      within(section).getByText('Duet is switched off on this TikTok account.'),
    ).toBeInTheDocument();
    // Commercial content is off, the consent is not given, and there is a preview.
    expect(
      within(section).getByRole('checkbox', { name: 'Disclose commercial content' }),
    ).not.toBeChecked();
    expect(
      within(section).getByRole('checkbox', { name: /By posting, you agree to TikTok/ }),
    ).not.toBeChecked();
    expect(section.querySelector('video')).not.toBeNull();
    expect(
      within(section).getByText(/may take a few minutes to process the video/),
    ).toBeInTheDocument();
  });

  it('says so, and offers nothing to choose, when TikTok cannot be asked', async () => {
    const user = userEvent.setup();
    mockApi(composerRoutes('error'));
    const section = await openComposerWithVideo(user);
    expect(await within(section).findByRole('alert')).toHaveTextContent(
      'TikTok no longer accepts this connection.',
    );
    expect(within(section).queryByLabelText('Who can view this video')).not.toBeInTheDocument();
  });

  it('follows the commercial content rules: two boxes, a label, the right consent line, no private branded content', async () => {
    const user = userEvent.setup();
    mockApi(
      composerRoutes({
        ...sandboxCreator,
        privacyOptions: ['SELF_ONLY', 'PUBLIC_TO_EVERYONE'],
        privateOnly: false,
      }),
    );
    const section = await openComposerWithVideo(user);
    await within(section).findByText('Creatr Grid');
    await user.click(
      within(section).getByRole('checkbox', { name: 'Disclose commercial content' }),
    );
    expect(within(section).getByRole('alert')).toHaveTextContent(
      'You need to indicate if your content promotes yourself, a third party, or both.',
    );
    // "Only me" is chosen, so Branded content is greyed out with the reason.
    await user.selectOptions(
      within(section).getByLabelText('Who can view this video'),
      'SELF_ONLY',
    );
    expect(within(section).getByRole('checkbox', { name: 'Branded content' })).toBeDisabled();
    expect(
      within(section).getAllByText(/Branded content visibility cannot be set to private\./).length,
    ).toBeGreaterThan(0);
    await user.click(within(section).getByRole('checkbox', { name: 'Your brand' }));
    expect(within(section).getByText(/labelled .Promotional content./)).toBeInTheDocument();
    expect(
      within(section)
        .getByText(/Music Usage Confirmation/)
        .closest('label'),
    ).not.toHaveTextContent('Branded Content Policy');
    // With another visibility, Branded content can be chosen, and the line names its policy.
    await user.selectOptions(
      within(section).getByLabelText('Who can view this video'),
      'PUBLIC_TO_EVERYONE',
    );
    await user.click(within(section).getByRole('checkbox', { name: 'Branded content' }));
    expect(within(section).getByText(/labelled .Paid partnership./)).toBeInTheDocument();
    const consent = within(section).getByRole('checkbox', {
      name: /By posting, you agree to TikTok/,
    });
    expect(consent.closest('label')).toHaveTextContent(
      'By posting, you agree to TikTok’s Branded Content Policy and Music Usage Confirmation',
    );
    expect(within(section).getByRole('link', { name: 'Branded Content Policy' })).toHaveAttribute(
      'href',
      expect.stringContaining('tiktok.com'),
    );
    // And "Only me" is no longer offered once Branded content is ticked.
    expect(
      within(section).getByRole('option', { name: /Only me \(not available/ }),
    ).toBeInTheDocument();
  });

  it('will not schedule until the choices are made, and then sends them with the post', async () => {
    const user = userEvent.setup();
    const created = postDto({ id: 'p1', brandId: ALPHA, video: stored(), variants: [] });
    const { calls } = mockApi({
      ...composerRoutes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p1': { status: 200, body: { post: created } },
    });
    const section = await openComposerWithVideo(user);
    await within(section).findByText('Creatr Grid');
    await user.type(screen.getByLabelText('Caption (all accounts)'), 'Hello TikTok');
    await user.click(screen.getByRole('radio', { name: 'At a set time' }));
    await user.type(screen.getByLabelText(/^Date and time/), '2099-05-01T09:00');
    await user.click(screen.getByRole('button', { name: /^Schedule for 1 account/ }));
    // Nothing was sent: TikTok's choices are missing.
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    expect(
      await within(section).findByText(/Choose who can view this TikTok post/),
    ).toBeInTheDocument();

    await user.selectOptions(
      within(section).getByLabelText('Who can view this video'),
      'SELF_ONLY',
    );
    await user.click(within(section).getByRole('checkbox', { name: 'Comment' }));
    await user.click(
      within(section).getByRole('checkbox', { name: /By posting, you agree to TikTok/ }),
    );
    await user.click(screen.getByRole('button', { name: /^Schedule for 1 account/ }));
    await screen.findByText('Post saved.');
    const body = calls.find((call) => call.method === 'POST')?.body as {
      variants: Array<Record<string, unknown>>;
    };
    expect(body.variants[0]?.['tiktok']).toEqual({
      privacyLevel: 'SELF_ONLY',
      allowComment: true,
      allowDuet: false,
      allowStitch: false,
      commercial: { enabled: false, yourBrand: false, brandedContent: false },
      consentGiven: true,
    });
  });

  it('refuses a video that is longer than the account may post', async () => {
    const user = userEvent.setup();
    mockApi(composerRoutes({ ...sandboxCreator, maxVideoDurationSec: 20 }));
    const section = await openComposerWithVideo(user);
    expect(
      await within(section).findByText(/This TikTok account can post videos up to 20 seconds/),
    ).toBeInTheDocument();
  });

  it('says the app posts only videos to TikTok when the post has no video', async () => {
    const user = userEvent.setup();
    mockApi(composerRoutes());
    renderApp('/posts/new');
    await user.click(await screen.findByLabelText(/@creatrgrid/));
    expect(
      await screen.findByText(
        'The app posts only videos to TikTok. Photo and text posts are posted by hand.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /TikTok settings/ })).not.toBeInTheDocument();
  });
});
