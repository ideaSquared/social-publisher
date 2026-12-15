import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import type * as ToJpegModule from './media/toJpeg.js';
import { setSharedTime, sharedCaption } from './test/composer.js';
import {
  accountDto,
  brandDto,
  errorReply,
  mediaDto,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

vi.mock('./media/toJpeg.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ToJpegModule>()),
  toJpeg: vi.fn(),
}));

import { toJpeg } from './media/toJpeg.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const IG = '9a1d2c3e-1111-4222-8333-444455556601';
const X1 = '9a1d2c3e-1111-4222-8333-444455556602';
const X2 = '9a1d2c3e-1111-4222-8333-444455556603';
const FUTURE = '2099-07-01T09:30';
const FUTURE_UTC = '2099-07-01T08:30:00.000Z';
const OTHER_UTC = '2099-07-02T09:00:00.000Z';

const accounts = [
  accountDto({ id: IG, brandId: ALPHA, handle: 'alpha_ig' }),
  accountDto({ id: X1, brandId: ALPHA, platform: 'x', handle: 'alpha_x' }),
  accountDto({ id: X2, brandId: ALPHA, platform: 'x', handle: 'alpha_x2' }),
];

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const routes = () => ({
  'GET /auth/session': { status: 200, body: sessionDto() },
  'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
  'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto({ id: ALPHA })] } },
  'GET /workspaces/w1/accounts': { status: 200, body: { accounts } },
  'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
});

const tick = async (user: ReturnType<typeof userEvent.setup>, ...handles: string[]) => {
  for (const handle of handles) {
    await user.click(await screen.findByRole('checkbox', { name: new RegExp(`@${handle}\\b`) }));
  }
};

describe('the main button says what will happen', () => {
  it('goes from draft, to scheduled, to a mix, to held for approval', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/posts/new');
    expect(await screen.findByRole('button', { name: 'Save draft' })).toBeVisible();
    await tick(user, 'alpha_ig', 'alpha_x');
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeVisible();

    setSharedTime(FUTURE);
    expect(screen.getByRole('button', { name: 'Schedule for 2 accounts' })).toBeVisible();

    // One account gets no time of its own: a mix.
    await user.click(screen.getAllByRole('button', { name: 'Use its own time' })[0] as HTMLElement);
    fireEvent.change(screen.getByLabelText(/^Date and time for this account/), {
      target: { value: '' },
    });
    expect(screen.getByRole('button', { name: 'Save' })).toBeVisible();
    expect(screen.getByText('1 account scheduled, 1 saved as a draft.')).toBeVisible();

    await user.click(screen.getByText('Details'));
    await user.click(screen.getByLabelText('Needs approval before it is scheduled'));
    expect(screen.getByRole('button', { name: 'Save for approval' })).toBeVisible();
    expect(screen.getByText('Nothing is scheduled until the post is approved.')).toBeVisible();
  });

  it('explains Save and post now in one sentence', async () => {
    mockApi(routes());
    renderApp('/posts/new');
    expect(
      await screen.findByText(/Save and post now saves the post, then posts to every account/),
    ).toBeVisible();
  });
});

describe('one caption and one time, with overrides', () => {
  it('copies the shared caption and time into every account, and an override replaces them for one', async () => {
    const user = userEvent.setup();
    const created = postDto({ id: 'p9', variants: [] });
    const { calls } = mockApi({
      ...routes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p9': { status: 200, body: { post: created } },
    });
    renderApp('/posts/new');
    await tick(user, 'alpha_ig', 'alpha_x', 'alpha_x2');
    await user.type(sharedCaption(), 'For everyone');
    setSharedTime(FUTURE);

    const second = screen.getByRole('group', { name: /X @alpha_x: own caption and time/ });
    await user.click(within(second).getByRole('button', { name: 'Use its own caption' }));
    const own = within(second).getByLabelText('Caption for X (this account only)');
    // It starts from the shared caption.
    expect(own).toHaveValue('For everyone');
    await user.clear(own);
    await user.type(own, 'Only here');
    // The accounts list says so too.
    expect(screen.getByRole('checkbox', { name: /@alpha_x\b.*Own caption/ })).toBeVisible();

    await user.click(within(second).getByRole('button', { name: 'Use its own time' }));
    fireEvent.change(within(second).getByLabelText(/^Date and time for this account/), {
      target: { value: '2099-07-02T10:00' },
    });
    expect(
      screen.getByRole('checkbox', { name: /@alpha_x\b.*Own caption, Own time/ }),
    ).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Schedule for 3 accounts' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      brandId: ALPHA,
      title: '',
      mediaAssetIds: [],
      variants: [
        { socialAccountId: IG, caption: 'For everyone', scheduledAt: FUTURE_UTC },
        { socialAccountId: X1, caption: 'Only here', scheduledAt: OTHER_UTC },
        { socialAccountId: X2, caption: 'For everyone', scheduledAt: FUTURE_UTC },
      ],
    });
  });

  it('drops an override with the buttons that name the shared value', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/posts/new');
    await tick(user, 'alpha_x');
    await user.type(sharedCaption(), 'Shared');
    const group = screen.getByRole('group', { name: /X @alpha_x: own caption and time/ });
    await user.click(within(group).getByRole('button', { name: 'Use its own caption' }));
    await user.click(within(group).getByRole('button', { name: 'Use its own time' }));
    await user.click(within(group).getByRole('button', { name: 'Use the shared caption' }));
    await user.click(within(group).getByRole('button', { name: 'Use the shared time' }));
    expect(within(group).queryByLabelText('Caption for X (this account only)')).toBeNull();
    expect(screen.getByRole('checkbox', { name: /@alpha_x\b/ })).not.toHaveTextContent(/Own/);
  });

  it('sends the same captions and times a three-account post was loaded with', async () => {
    const user = userEvent.setup();
    const post = postDto({
      id: 'p1',
      variants: [
        variantDto({
          id: 'v1',
          socialAccountId: IG,
          status: 'scheduled',
          caption: 'Same',
          scheduledAt: FUTURE_UTC,
        }),
        variantDto({
          id: 'v2',
          socialAccountId: X1,
          platform: 'x',
          handle: 'alpha_x',
          status: 'scheduled',
          caption: 'Same',
          scheduledAt: FUTURE_UTC,
        }),
        variantDto({
          id: 'v3',
          socialAccountId: X2,
          platform: 'x',
          handle: 'alpha_x2',
          status: 'scheduled',
          caption: 'Different',
          scheduledAt: OTHER_UTC,
        }),
      ],
    });
    const { calls } = mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post } },
      'PUT /posts/p1': { status: 200, body: { post } },
    });
    renderApp('/posts/p1');
    // The shared values are what most accounts have, and the third account is an override.
    expect(await screen.findByLabelText('Caption (all accounts)')).toHaveValue('Same');
    expect(screen.getByLabelText('Date and time')).toHaveValue(FUTURE);
    expect(
      screen.getByRole('checkbox', { name: /@alpha_x2\b.*Own caption, Own time/ }),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Schedule for 3 accounts' }));
    await screen.findByText('Post saved.');
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      brandId: ALPHA,
      title: '',
      mediaAssetIds: [],
      variants: [
        { socialAccountId: IG, caption: 'Same', scheduledAt: FUTURE_UTC },
        { socialAccountId: X1, caption: 'Same', scheduledAt: FUTURE_UTC },
        { socialAccountId: X2, caption: 'Different', scheduledAt: OTHER_UTC },
      ],
    });
  });

  it('opens the section for one account when its caption is over the limit', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/posts/new');
    await tick(user, 'alpha_x');
    fireEvent.change(sharedCaption(), { target: { value: 'a'.repeat(281) } });
    const summary = screen.getByText(/Change the caption or time for one account/);
    expect(summary).toHaveTextContent('X @alpha_x: caption over the limit');
    expect(summary.closest('details')).toHaveAttribute('open');
  });
});

describe('a refused save', () => {
  it('lists every problem at the top and each link moves focus to its field', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes());
    renderApp('/posts/new');
    await tick(user, 'alpha_x');
    setSharedTime('2020-01-01T09:00');
    await user.click(screen.getByRole('button', { name: 'Schedule for 1 account' }));
    const summary = (await screen.findByText(/1 problem stops this post being saved/)).closest(
      '.error-summary',
    ) as HTMLElement;
    await waitFor(() => expect(summary).toHaveFocus());
    await user.click(
      within(summary).getByRole('link', {
        name: /Time \(X @alpha_x\): Choose a time in the future/,
      }),
    );
    expect(screen.getByLabelText('Date and time')).toHaveFocus();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('shows what the server refused against the account, and in the summary', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes(),
      'POST /workspaces/w1/posts': errorReply(422, 'cannot_schedule', 'Cannot schedule.', [
        { path: 'variants.0', message: 'The caption is 389 characters. X allows 280.' },
      ]),
    });
    renderApp('/posts/new');
    await tick(user, 'alpha_x');
    await user.type(sharedCaption(), 'Hello');
    setSharedTime(FUTURE);
    await user.click(screen.getByRole('button', { name: 'Schedule for 1 account' }));
    const group = await screen.findByRole('group', { name: /X @alpha_x: own caption and time/ });
    expect(within(group).getByRole('alert')).toHaveTextContent('X allows 280.');
    const link = screen.getByRole('link', { name: /X @alpha_x: The caption is 389 characters/ });
    await user.click(link);
    expect(group).toHaveFocus();
    expect(group.closest('details')).toHaveAttribute('open');
  });
});

describe('selecting accounts', () => {
  it('has Select all, Select none and a count', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/posts/new');
    expect(await screen.findByText('0 of 3 selected')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByText('3 of 3 selected')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Select none' }));
    expect(screen.getByText('0 of 3 selected')).toBeVisible();
  });
});

describe('the image step', () => {
  it('shows a thumbnail with Replace and Remove, and keeps the checking tools in a closed disclosure', async () => {
    const user = userEvent.setup();
    vi.mocked(toJpeg).mockResolvedValue({
      blob: new Blob(['x'], { type: 'image/jpeg' }),
      width: 1080,
      height: 1350,
    });
    mockApi({
      ...routes(),
      'POST /workspaces/w1/media': { status: 201, body: { media: mediaDto() } },
    });
    renderApp('/posts/new');
    expect(await screen.findByText(/Choose JPEG, PNG, WebP or GIF files/)).toBeVisible();
    await user.upload(
      screen.getByLabelText('Add images'),
      new File(['x'], 'a.png', { type: 'image/png' }),
    );
    expect(await screen.findByAltText('Preview of photo.png')).toBeVisible();
    expect(screen.getByText('1080 x 1350 pixels')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Replace image 1' })).toBeVisible();
    expect(screen.queryByText(/Choose JPEG, PNG, WebP or GIF files/)).toBeNull();
    const tools = screen.getByText('Image address and public access').closest('details');
    expect(tools).not.toHaveAttribute('open');
    expect(
      within(tools as HTMLElement).getByRole('button', { name: 'Check public access' }),
    ).toBeInTheDocument();
    expect(
      within(tools as HTMLElement).getByRole('button', { name: 'Copy address' }),
    ).toBeInTheDocument();
  });
});

describe('after saving', () => {
  it('goes to the post page of a new post and shows the result there, with focus on it', async () => {
    const user = userEvent.setup();
    const created = postDto({
      id: 'p9',
      title: 'Fresh',
      variants: [
        variantDto({ id: 'v1', socialAccountId: IG, status: 'scheduled', scheduledAt: FUTURE_UTC }),
      ],
    });
    mockApi({
      ...routes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p9': { status: 200, body: { post: created } },
    });
    renderApp('/posts/new');
    await tick(user, 'alpha_ig');
    setSharedTime(FUTURE);
    await user.click(screen.getByRole('button', { name: 'Schedule for 1 account' }));
    const banner = (await screen.findByText('Post saved.')).closest('.result-banner');
    expect(banner).toHaveAttribute('role', 'status');
    await waitFor(() => expect(banner).toHaveFocus());
    expect(
      within(banner as HTMLElement).getByText(/^Scheduled for .* on 1 account\.$/),
    ).toBeVisible();
    expect(screen.getByRole('heading', { level: 1, name: 'Fresh' })).toBeVisible();
    // Dismissing moves focus to the page heading.
    await user.click(within(banner as HTMLElement).getByRole('button', { name: 'Dismiss' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Fresh' })).toHaveFocus();
  });

  it('stays on the page after saving an existing post and moves focus to the banner', async () => {
    const user = userEvent.setup();
    const post = postDto({ id: 'p1', variants: [] });
    mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post } },
      'PUT /posts/p1': { status: 200, body: { post } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }));
    const banner = (await screen.findByText('Post saved.')).closest('.result-banner');
    await waitFor(() => expect(banner).toHaveFocus());
  });
});

describe('the post page', () => {
  const scheduledVariant = (
    id: string,
    account: string,
    handle: string,
    platform: 'x' | 'instagram',
  ) =>
    variantDto({
      id,
      socialAccountId: account,
      platform,
      handle,
      status: 'scheduled',
      scheduledAt: FUTURE_UTC,
      caption: 'Hi',
    });
  const scheduledPost = postDto({
    id: 'p1',
    title: 'Studio notes',
    variants: [
      scheduledVariant('v1', IG, 'alpha_ig', 'instagram'),
      scheduledVariant('v2', X1, 'alpha_x', 'x'),
      scheduledVariant('v3', X2, 'alpha_x2', 'x'),
    ],
  });

  it('puts the state first: title, one sentence, the time zone once, one row for each account', async () => {
    mockApi({ ...routes(), 'GET /posts/p1': { status: 200, body: { post: scheduledPost } } });
    renderApp('/posts/p1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Studio notes' })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const status = screen
      .getByRole('heading', { level: 2, name: 'Status' })
      .closest('section') as HTMLElement;
    expect(
      within(status).getByText('Scheduled for Wed 1 Jul 2099, 09:30 on 3 accounts.'),
    ).toBeVisible();
    expect(within(status).getByText('All times are Europe/London time.')).toBeVisible();
    expect(within(status).getAllByRole('button', { name: 'Cancel scheduled post' })).toHaveLength(
      3,
    );
    // The form follows under "Edit" and the delete section is last.
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings.indexOf('Status')).toBeLessThan(headings.indexOf('Edit'));
    expect(headings.indexOf('Edit')).toBeLessThan(headings.indexOf('Delete'));
  });

  it('cancels every scheduled account one after another and reports each', async () => {
    const user = userEvent.setup();
    const cancelled = (id: string) => ({
      status: 200,
      body: {
        post: {
          ...scheduledPost,
          variants: scheduledPost.variants.map((variant) =>
            variant.id === id ? { ...variant, status: 'cancelled', scheduledAt: null } : variant,
          ),
        },
      },
    });
    const { calls } = mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post: scheduledPost } },
      'POST /variants/v1/cancel': cancelled('v1'),
      'POST /variants/v2/cancel': errorReply(409, 'conflict', 'Already being published.'),
      'POST /variants/v3/cancel': cancelled('v3'),
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Cancel all scheduled' }));
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel 3 scheduled posts' }));
    const banner = (await screen.findByText('Cancelled 2 of 3 scheduled posts.')).closest(
      '.result-banner',
    ) as HTMLElement;
    expect(banner).toHaveAttribute('role', 'alert');
    expect(
      within(banner).getByRole('row', {
        name: /@alpha_x\b.*Not cancelled\. Already being published\./,
      }),
    ).toBeVisible();
    expect(within(banner).getAllByRole('row', { name: /Scheduled post cancelled\./ })).toHaveLength(
      2,
    );
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
      '/variants/v1/cancel',
      '/variants/v2/cancel',
      '/variants/v3/cancel',
    ]);
  });

  it('offers Cancel all scheduled only with two or more scheduled accounts', async () => {
    const one = postDto({
      id: 'p1',
      variants: [scheduledPost.variants[0] as (typeof scheduledPost.variants)[number]],
    });
    mockApi({ ...routes(), 'GET /posts/p1': { status: 200, body: { post: one } } });
    renderApp('/posts/p1');
    await screen.findByRole('button', { name: 'Cancel scheduled post' });
    expect(screen.queryByRole('button', { name: 'Cancel all scheduled' })).toBeNull();
  });

  it('shows a result banner after an account action, and says what failed', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post: scheduledPost } },
      'POST /variants/v1/cancel': errorReply(409, 'conflict', 'Already being published.'),
    });
    renderApp('/posts/p1');
    const row = await screen.findByRole('group', { name: 'Instagram @alpha_ig' });
    await user.click(within(row).getByRole('button', { name: 'Cancel scheduled post' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Already being published.');
    await waitFor(() => expect(alert).toHaveFocus());
  });

  it('shows only "The whole post" for a post with nothing published', async () => {
    mockApi({ ...routes(), 'GET /posts/p1': { status: 200, body: { post: scheduledPost } } });
    renderApp('/posts/p1');
    const section = (await screen.findByRole('heading', { level: 2, name: 'Delete' })).closest(
      'section',
    ) as HTMLElement;
    expect(
      within(section)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['The whole post']);
    expect(within(section).queryByRole('button', { name: 'Delete from accounts…' })).toBeNull();
  });

  it('shows the three levels for two published accounts, each saying what it removes and keeps', async () => {
    const published = (id: string, account: string, handle: string) =>
      variantDto({
        id,
        socialAccountId: account,
        platform: 'x',
        handle,
        publishMode: 'manual',
        status: 'published',
        publishedAt: FUTURE_UTC,
        scheduledAt: FUTURE_UTC,
        externalPostId: `post_${id}`,
        removal: 'by_hand',
      });
    const post = postDto({
      id: 'p1',
      variants: [published('v1', X1, 'alpha_x'), published('v2', X2, 'alpha_x2')],
    });
    mockApi({ ...routes(), 'GET /posts/p1': { status: 200, body: { post } } });
    renderApp('/posts/p1');
    const section = (await screen.findByRole('heading', { level: 2, name: 'Delete' })).closest(
      'section',
    ) as HTMLElement;
    expect(
      within(section)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['From one account', 'From chosen accounts', 'The whole post']);
    expect(
      within(section).getAllByText(/you delete it on X yourself, then mark it as deleted here/),
    ).toHaveLength(2);
    expect(within(section).getByRole('button', { name: 'Delete from accounts…' })).toBeVisible();
    expect(within(section).getByRole('button', { name: 'Delete post' })).toBeVisible();
  });
});
