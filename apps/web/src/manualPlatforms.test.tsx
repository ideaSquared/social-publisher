import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { accountsPageRoutes } from './test/helpers.js';
import {
  accountDto,
  brandDto,
  calendarEntryDto,
  errorReply,
  listItem,
  mockApi,
  postDto,
  readyItemDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const FACEBOOK_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556611';
const TIKTOK_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556612';
const LINKEDIN_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556613';
const DISCORD_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556614';

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const session = { 'GET /auth/session': { status: 200, body: sessionDto() } };
const summary = {
  'GET /publishing/summary': {
    status: 200,
    body: { summary: { scheduled: 0, readyToPost: 0, publishing: 0, published: 0, failed: 0 } },
  },
};
const list = (items: readonly unknown[]) => ({
  'GET /ready-to-post': { status: 200, body: { items, count: items.length } },
});

const facebook = accountDto({
  id: FACEBOOK_ACCOUNT,
  brandId: ALPHA,
  platform: 'facebook',
  handle: 'Adopt Dont Shop',
  profileUrl: 'https://www.facebook.com/profile.php?id=61558200470900',
});
const tiktok = accountDto({
  id: TIKTOK_ACCOUNT,
  brandId: ALPHA,
  platform: 'tiktok',
  handle: 'wellybootgames',
});
const linkedin = accountDto({
  id: LINKEDIN_ACCOUNT,
  brandId: ALPHA,
  platform: 'linkedin',
  handle: 'wellybootgames',
});
const discord = accountDto({
  id: DISCORD_ACCOUNT,
  brandId: ALPHA,
  platform: 'discord',
  handle: 'Wellyboot Games',
});

function workspaceRoutes(accounts: readonly ReturnType<typeof accountDto>[]) {
  return {
    ...session,
    ...summary,
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts } },
    ...accountsPageRoutes(accounts, { brands: [brandDto({ id: ALPHA })] }),
  };
}

describe('adding accounts on platforms posted by hand', () => {
  it('lists every platform, marking those posted by hand', async () => {
    mockApi(workspaceRoutes([]));
    renderApp('/accounts');
    await userEvent.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    const options = within(within(form).getByLabelText('Platform'))
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(options).toEqual([
      'Instagram',
      'X (posted by hand)',
      'Facebook (posted by hand unless linked)',
      'LinkedIn (posted by hand unless linked to a page)',
      'TikTok (posted by hand unless connected)',
      'YouTube (posted by hand unless connected)',
      'Discord (posted by hand unless a webhook is set)',
    ]);
  });

  it('adds a Facebook Page by its name, with spaces, and a profile address', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes([]),
      [`POST /brands/${ALPHA}/accounts`]: { status: 201, body: { account: facebook } },
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    await within(form).findByLabelText('Brand');
    await user.selectOptions(within(form).getByLabelText('Platform'), 'facebook');
    expect(within(form).getByLabelText('Page name')).toBeInTheDocument();
    expect(within(form).queryByLabelText('Handle')).not.toBeInTheDocument();
    await user.type(within(form).getByLabelText('Page name'), '  Adopt Dont Shop ');
    await user.type(
      within(form).getByLabelText('Profile address (optional)'),
      'https://www.facebook.com/profile.php?id=61558200470900',
    );
    await user.click(within(form).getByRole('button', { name: 'Add account' }));
    expect(await screen.findByText(/^Account Facebook Adopt Dont Shop added/)).toBeInTheDocument();
    expect(screen.queryByText(/@Adopt/)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Account Facebook Adopt Dont Shop added.');
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      platform: 'facebook',
      handle: 'Adopt Dont Shop',
      profileUrl: 'https://www.facebook.com/profile.php?id=61558200470900',
    });
  });

  it('refuses a profile address on another site before sending', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(workspaceRoutes([]));
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    await within(form).findByLabelText('Brand');
    await user.selectOptions(within(form).getByLabelText('Platform'), 'youtube');
    await user.type(within(form).getByLabelText('Handle'), '@WellybootGames');
    await user.type(
      within(form).getByLabelText('Profile address (optional)'),
      'https://www.facebook.com/a',
    );
    await user.click(within(form).getByRole('button', { name: 'Add account' }));
    expect(
      await within(form).findByText(
        'Enter an https address on youtube.com or youtu.be, or leave this empty.',
      ),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('tells a TikTok handle from a Facebook name when the name is not valid', async () => {
    const user = userEvent.setup();
    mockApi(workspaceRoutes([]));
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    await within(form).findByLabelText('Brand');
    await user.selectOptions(within(form).getByLabelText('Platform'), 'tiktok');
    await user.type(within(form).getByLabelText('Handle'), 'has space');
    await user.click(within(form).getByRole('button', { name: 'Add account' }));
    expect(await within(form).findByText(/not a valid TikTok handle/)).toBeInTheDocument();
  });

  it('shows names without an @ for Facebook and Discord, and with one for handles', async () => {
    const user = userEvent.setup();
    mockApi(workspaceRoutes([facebook, discord, tiktok]));
    renderApp('/accounts');
    expect(
      await screen.findByRole('button', { name: 'Manage Facebook Adopt Dont Shop' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Manage Discord Wellyboot Games' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Manage TikTok @wellybootgames' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Manage Facebook Adopt Dont Shop' }));
    expect(
      screen.getByRole('heading', { level: 2, name: 'Facebook Adopt Dont Shop' }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('dialog', { name: 'Facebook Adopt Dont Shop' })).getByText(
        'Posted by hand',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: (name) => name.startsWith(facebook.profileUrl ?? '-') && name.endsWith('new tab)'),
      }),
    ).toHaveAttribute('target', '_blank');
  });

  it('saves and clears a profile address on an existing account', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes([tiktok]),
      [`PATCH /accounts/${TIKTOK_ACCOUNT}`]: (call: { body: unknown }) => ({
        status: 200,
        body: {
          account: {
            ...tiktok,
            profileUrl: (call.body as { profileUrl: string }).profileUrl || null,
          },
        },
      }),
    });
    renderApp(`/accounts?account=${TIKTOK_ACCOUNT}`);
    await user.click(
      await screen.findByRole('button', {
        name: 'Edit profile address for TikTok @wellybootgames',
      }),
    );
    let field = await screen.findByRole('textbox', {
      name: 'Profile address for TikTok @wellybootgames',
    });
    await user.type(field, 'https://www.youtube.com/@a');
    await user.click(screen.getByRole('button', { name: 'Save profile address' }));
    expect(await screen.findByText(/Enter an https address on tiktok\.com/)).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);

    await user.clear(field);
    await user.type(field, 'https://www.tiktok.com/@wellybootgames');
    await user.click(screen.getByRole('button', { name: 'Save profile address' }));
    expect(await screen.findByText('Profile address saved.')).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
      profileUrl: 'https://www.tiktok.com/@wellybootgames',
    });
    await waitFor(() =>
      expect(
        screen.getByRole('link', {
          name: (name) => name.startsWith('https://www.tiktok.com/@wellybootgames'),
        }),
      ).toBeVisible(),
    );
    // The form closes and focus goes back to Edit.
    const edit = screen.getByRole('button', {
      name: 'Edit profile address for TikTok @wellybootgames',
    });
    expect(edit).toHaveFocus();

    // Clearing the field removes the address.
    await user.click(edit);
    field = screen.getByRole('textbox', { name: 'Profile address for TikTok @wellybootgames' });
    await user.clear(field);
    await user.click(screen.getByRole('button', { name: 'Save profile address' }));
    expect(
      await within(screen.getByRole('dialog', { name: 'TikTok @wellybootgames' })).findByText(
        'None',
      ),
    ).toBeInTheDocument();
  });
});

describe('Ready to post for platforms posted by hand', () => {
  const item = (overrides: Parameters<typeof readyItemDto>[0]) =>
    readyItemDto({ caption: 'Hello there', image: null, ...overrides });
  /** Picks the account's post in the sheet and gives the panel it opens in. */
  const openFor = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    const sheet = await screen.findByRole('list', { name: 'Posts waiting to be posted' });
    await user.click(within(sheet).getByRole('button', { name: new RegExp(name) }));
    return within(screen.getByRole('region', { name: 'Launch post' }));
  };

  it('names the platform of each post and opens the right place', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...summary,
      ...list([
        item({
          variantId: 'v1',
          platform: 'facebook',
          handle: 'Adopt Dont Shop',
          profileUrl: 'https://www.facebook.com/profile.php?id=61558200470900',
        }),
        item({ variantId: 'v2', platform: 'linkedin', handle: 'wellybootgames' }),
        item({ variantId: 'v3', platform: 'discord', handle: 'Wellyboot Games' }),
        item({ variantId: 'v4', platform: 'x', handle: 'wellybootgames', caption: 'A & B' }),
      ]),
    });
    renderApp('/ready-to-post');
    const facebookLink = (await openFor(user, 'Facebook Adopt Dont Shop')).getByRole('link', {
      name: 'Open Facebook',
    });
    expect(facebookLink).toHaveAttribute(
      'href',
      'https://www.facebook.com/profile.php?id=61558200470900',
    );
    expect(facebookLink).toHaveAttribute('target', '_blank');
    expect(facebookLink).toHaveAttribute('rel', 'noreferrer noopener');

    expect(
      (await openFor(user, 'LinkedIn @wellybootgames')).getByRole('link', {
        name: 'Open LinkedIn',
      }),
    ).toHaveAttribute('href', 'https://www.linkedin.com/feed/');
    expect(
      (await openFor(user, 'Discord Wellyboot Games')).getByRole('link', { name: 'Open Discord' }),
    ).toHaveAttribute('href', 'https://discord.com/channels/@me');
    expect(
      (await openFor(user, 'X @wellybootgames')).getByRole('link', { name: 'Open X' }),
    ).toHaveAttribute('href', 'https://x.com/intent/post?text=A%20%26%20B');
    expect(screen.queryByText('Discord @Wellyboot Games')).not.toBeInTheDocument();
  });

  it('says a TikTok or YouTube post without a video needs one, and nowhere else', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...summary,
      ...list([
        item({ variantId: 'v1', platform: 'tiktok', handle: 'creatrgrid' }),
        item({ variantId: 'v2', platform: 'youtube', handle: 'wellybootgames' }),
        item({ variantId: 'v3', platform: 'facebook', handle: 'Page' }),
      ]),
    });
    renderApp('/ready-to-post');
    expect(
      (await openFor(user, 'TikTok @creatrgrid')).getByText(
        'This post has no video. TikTok needs one: add a video to the post first.',
      ),
    ).toBeInTheDocument();
    expect(
      (await openFor(user, 'YouTube @wellybootgames')).getByText(
        'This post has no video. YouTube needs one: add a video to the post first.',
      ),
    ).toBeInTheDocument();
    const page = await openFor(user, 'Facebook Page');
    expect(page.queryByText(/This post has no video\./)).not.toBeInTheDocument();
  });

  it('filters by platform, and counts the characters against the platform limit', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...summary,
      ...list([
        item({ variantId: 'v1', platform: 'tiktok', handle: 'a1' }),
        item({ variantId: 'v2', platform: 'tiktok', handle: 'a2' }),
        item({ variantId: 'v3', platform: 'linkedin', handle: 'abc' }),
      ]),
    });
    renderApp('/ready-to-post');
    const filter = within(await screen.findByRole('group', { name: 'Platform' }));
    expect(filter.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'All (3)',
      'LinkedIn (1)',
      'TikTok (2)',
    ]);
    const sheet = screen.getByRole('list', { name: 'Posts waiting to be posted' });
    expect(sheet.children).toHaveLength(3);
    await user.click(filter.getByRole('button', { name: 'TikTok (2)' }));
    expect(sheet.children).toHaveLength(2);
    expect(screen.getByText(/^11 of 2,200 characters/)).toBeInTheDocument();
    await user.click(filter.getByRole('button', { name: 'LinkedIn (1)' }));
    expect(screen.getByText(/^11 of 3,000 characters/)).toBeInTheDocument();
  });

  it('checks the post address against the platform and names the allowed sites', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary,
      ...list([item({ variantId: 'v1', platform: 'youtube', handle: 'wellybootgames' })]),
      'POST /variants/v1/mark-posted': { status: 200, body: { post: postDto() } },
    });
    renderApp('/ready-to-post');
    const field = await screen.findByLabelText('Post address (optional)');
    expect(field).toHaveAccessibleDescription(
      'The address of the post on YouTube, if you want to keep it.',
    );
    await user.type(field, 'https://x.com/a/status/1');
    await user.click(screen.getByRole('button', { name: 'Mark as posted' }));
    expect(
      await screen.findByText(
        'Enter an https address on youtube.com or youtu.be, or leave this empty.',
      ),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await user.clear(field);
    await user.type(field, 'https://youtu.be/abc');
    await user.click(screen.getByRole('button', { name: 'Mark as posted' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/variants/v1/mark-posted')?.body).toEqual({
        postUrl: 'https://youtu.be/abc',
      }),
    );
  });

  it('shows the server reason when the server refuses the post address', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...summary,
      ...list([item({ variantId: 'v1', platform: 'discord', handle: 'Wellyboot Games' })]),
      'POST /variants/v1/mark-posted': errorReply(
        400,
        'validation_failed',
        'Some fields are not valid.',
        [
          {
            path: 'postUrl',
            message: 'Enter an https address on discord.gg or discord.com, or leave this empty.',
          },
        ],
      ),
    });
    renderApp('/ready-to-post');
    await user.type(
      await screen.findByLabelText('Post address (optional)'),
      'https://discord.com/x',
    );
    await user.click(screen.getByRole('button', { name: 'Mark as posted' }));
    expect(await screen.findByText(/discord\.gg or discord\.com/)).toBeInTheDocument();
  });
});

describe('telling same-named accounts apart', () => {
  const routes = workspaceRoutes([tiktok, linkedin, facebook]);

  it('shows the platform for each account in the composer, and counts against its limit', async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp('/posts/new');
    expect(await screen.findByLabelText(/^@wellybootgames \(TikTok\)/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^@wellybootgames \(LinkedIn\)/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Adopt Dont Shop \(Facebook\)/)).toBeInTheDocument();
    await user.click(screen.getByLabelText(/^@wellybootgames \(LinkedIn\)/));
    const caption = screen.getByLabelText('Caption (all accounts)');
    expect(caption).toHaveAccessibleDescription(/LinkedIn 0 of 3,000/);
    await user.type(caption, 'Hello');
    expect(caption).toHaveAccessibleDescription(/LinkedIn 5 of 3,000/);
    await user.click(screen.getByLabelText(/^Adopt Dont Shop \(Facebook\)/));
    expect(caption).toHaveAccessibleDescription(/Facebook 5 of 63,206/);
    expect(caption).not.toHaveAccessibleDescription(/hashtags/);
  });

  it('names the platform in full on a calendar box', async () => {
    mockApi({
      ...routes,
      'GET /workspaces': { status: 200, body: { workspaces: [workspaceDto()] } },
      'GET /calendar': {
        status: 200,
        body: {
          entries: [
            calendarEntryDto({
              platform: 'discord',
              handle: 'Wellyboot Games',
              status: 'ready_to_post',
              at: new Date().toISOString(),
            }),
          ],
        },
      },
    });
    renderApp('/calendar');
    const link = await screen.findByRole('link', { name: /Launch post/ });
    expect(link).toHaveAccessibleName(/Discord/);
    expect(link).toHaveAccessibleName(/Ready to post/);
  });

  it('shows the platform in the posts list', async () => {
    mockApi({
      ...routes,
      'GET /posts': {
        status: 200,
        body: {
          posts: [
            postDto({
              brandId: ALPHA,
              variants: [
                variantDto({
                  id: 'v1',
                  socialAccountId: TIKTOK_ACCOUNT,
                  platform: 'tiktok',
                  handle: 'wellybootgames',
                }),
                variantDto({
                  id: 'v2',
                  socialAccountId: FACEBOOK_ACCOUNT,
                  platform: 'facebook',
                  handle: 'Adopt Dont Shop',
                }),
              ],
            }),
          ].map(listItem),
        },
      },
    });
    renderApp('/posts');
    expect(await screen.findByText('@wellybootgames (TikTok)')).toBeInTheDocument();
    expect(screen.getByText('Adopt Dont Shop (Facebook)')).toBeInTheDocument();
  });
});
