import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import type * as ToJpegModule from './media/toJpeg.js';
import {
  accountDto,
  brandDto,
  errorReply,
  listItem,
  mediaDto,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';
import { setSharedTime, sharedCaption } from './test/composer.js';
import { accountsPageRoutes } from './test/helpers.js';

vi.mock('./media/toJpeg.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ToJpegModule>()),
  toJpeg: vi.fn(),
}));

import { toJpeg } from './media/toJpeg.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const BETA = '7c1d2c3e-1111-4222-8333-444455556602';
const ALPHA_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556601';
const BETA_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556602';

const alpha = brandDto({ id: ALPHA, name: 'Alpha' });
const beta = brandDto({ id: BETA, name: 'Beta', slug: 'beta' });
const alphaAccount = accountDto({ id: ALPHA_ACCOUNT, brandId: ALPHA, handle: 'alpha_ig' });
const betaAccount = accountDto({
  id: BETA_ACCOUNT,
  brandId: BETA,
  brandName: 'Beta',
  handle: 'beta_ig',
});

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function workspaceRoutes(canManage = true) {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto({ canManage }) } },
    'GET /workspaces/w1/brands': { status: 200, body: { brands: [alpha, beta] } },
    'GET /workspaces/w1/accounts': {
      status: 200,
      body: { accounts: [alphaAccount, betaAccount] },
    },
  };
}

function savedPost(overrides: Parameters<typeof postDto>[0] = {}) {
  return postDto({ brandId: ALPHA, ...overrides });
}

/** Opens the composer. With two brands none is chosen, so this chooses Alpha, as a person would. */
async function renderNewPostForAlpha() {
  renderApp('/posts/new');
  fireEvent.change(await screen.findByLabelText('Brand'), { target: { value: ALPHA } });
}

/** A valid future time in London (the test clock is real, so use a far-off year). */
const FUTURE_LOCAL = '2099-07-01T09:30';
const FUTURE_UTC = '2099-07-01T08:30:00.000Z';

beforeEach(() => {
  vi.mocked(toJpeg).mockReset();
});

describe('social accounts', () => {
  it('adds an account and shows it under its brand', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      ...accountsPageRoutes([]),
      'POST /brands/b1/accounts': {
        status: 201,
        body: {
          account: accountDto({
            id: 'new',
            brandId: 'b1',
            handle: 'wellyboot',
            displayName: 'Wellyboot Games',
          }),
        },
      },
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    await screen.findByLabelText('Brand');
    await user.type(within(form).getByLabelText('Handle'), '@wellyboot');
    await user.type(within(form).getByLabelText('Display name (optional)'), 'Wellyboot Games');
    await user.click(within(form).getByRole('button', { name: 'Add account' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Account Instagram @wellyboot added.',
    );
    const row = screen.getByRole('row', { name: /@wellyboot/ });
    expect(within(row).getByText('Not connected')).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      platform: 'instagram',
      handle: 'wellyboot',
      displayName: 'Wellyboot Games',
    });
    expect(within(form).getByLabelText('Handle')).toHaveValue('');
  });

  it('shows a conflict against the handle field', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      ...accountsPageRoutes([]),
      'POST /brands/b1/accounts': errorReply(409, 'conflict', 'Taken.'),
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    await screen.findByLabelText('Brand');
    await user.type(within(form).getByLabelText('Handle'), 'taken');
    await user.click(within(form).getByRole('button', { name: 'Add account' }));
    expect(await within(form).findByText(/already been added/)).toBeInTheDocument();
    expect(within(form).getByLabelText('Handle')).toHaveValue('taken');
  });

  it('deletes an account after confirmation', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      ...accountsPageRoutes([alphaAccount]),
      [`DELETE /accounts/${ALPHA_ACCOUNT}`]: { status: 204 },
    });
    renderApp(`/accounts?account=${ALPHA_ACCOUNT}`);
    await user.click(await screen.findByRole('button', { name: 'Delete account' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Account Instagram @alpha_ig deleted.',
    );
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(1);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('hides account controls without canManage', async () => {
    mockApi({
      ...workspaceRoutes(false),
      ...accountsPageRoutes([alphaAccount], { canManage: false }),
    });
    renderApp(`/accounts?account=${ALPHA_ACCOUNT}`);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Instagram @alpha_ig' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add an account' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete account' })).not.toBeInTheDocument();
  });
});

describe('posts list', () => {
  it('shows the scheduled time in the workspace time zone', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts': {
        status: 200,
        body: {
          posts: [
            savedPost({
              id: 'p1',
              title: 'Summer sale',
              media: [mediaDto()],
              variants: [
                variantDto({
                  status: 'scheduled',
                  scheduledAt: '2027-07-01T09:30:00.000Z',
                }),
              ],
            }),
            savedPost({ id: 'p2', title: '', variants: [variantDto({ id: 'v2' })] }),
          ].map(listItem),
        },
      },
    });
    renderApp('/posts');
    expect(await screen.findByRole('link', { name: 'Summer sale' })).toHaveAttribute(
      'href',
      '/posts/p1',
    );
    expect(
      screen.getByText('@alpha_ig (Instagram), Scheduled, 1 Jul 2027, 10:30 (Europe/London)'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Untitled post' })).toBeInTheDocument();
    expect(screen.getByText('@alpha_ig (Instagram), Draft')).toBeInTheDocument();
    expect(screen.getByAltText('Image for Summer sale')).toHaveAttribute('src', '/media/photo.jpg');
    expect(screen.getAllByText('Venture: Main workspace · Brand: Alpha')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Posts' })).toHaveAttribute('aria-current', 'page');
  });

  it('shows "No accounts yet" for a post with no variants', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts': {
        status: 200,
        body: { posts: [savedPost({ id: 'p3', title: 'Loose idea', variants: [] })].map(listItem) },
      },
    });
    renderApp('/posts');
    expect(await screen.findByRole('link', { name: 'Loose idea' })).toBeInTheDocument();
    expect(screen.getByText('No accounts yet')).toBeInTheDocument();
  });

  it('replaces a thumbnail that fails to load with an explanation', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts': {
        status: 200,
        body: { posts: [savedPost({ title: 'Pic', media: [mediaDto()] })].map(listItem) },
      },
    });
    renderApp('/posts');
    fireEvent.error(await screen.findByAltText('Image for Pic'));
    expect(screen.queryByAltText('Image for Pic')).not.toBeInTheDocument();
    expect(screen.getByText('The image was uploaded but cannot be shown.')).toBeInTheDocument();
    expect(screen.getByText(/docs\/DEPLOY\.md, section 5/)).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    mockApi({
      ...workspaceRoutes(false),
      'GET /posts': { status: 200, body: { posts: [] } },
    });
    renderApp('/posts');
    expect(await screen.findByText('There are no posts yet.')).toBeInTheDocument();
  });
});

describe('post composer', () => {
  it('shows only the selected brand’s accounts', async () => {
    const user = userEvent.setup();
    mockApi(workspaceRoutes());
    renderApp('/posts/new');
    await user.selectOptions(await screen.findByLabelText('Brand'), 'Alpha');
    expect(await screen.findByLabelText(/@alpha_ig/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/@beta_ig/)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Brand'), 'Beta');
    expect(screen.getByLabelText(/@beta_ig/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/@alpha_ig/)).not.toBeInTheDocument();
  });

  it('links to the venture page when the brand has no accounts', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
    });
    await renderNewPostForAlpha();
    expect(await screen.findByText(/This brand has no social accounts/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'page of Main workspace' })).toHaveAttribute(
      'href',
      '/ventures/w1',
    );
  });

  it('shows one caption for every ticked account and counts it against each platform', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/accounts': {
        status: 200,
        body: {
          accounts: [
            alphaAccount,
            accountDto({
              id: 'x1',
              brandId: ALPHA,
              platform: 'x',
              handle: 'alpha_x',
            }),
          ],
        },
      },
    });
    await renderNewPostForAlpha();
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    await user.click(screen.getByLabelText(/@alpha_x/));

    // One caption field, not one for each account.
    expect(screen.getAllByLabelText(/^Caption/)).toHaveLength(1);
    await user.type(sharedCaption(), 'Hello #one #two');
    expect(sharedCaption()).toHaveAccessibleDescription(/Instagram 15 of 2,200, 2 of 30 hashtags/);
    expect(sharedCaption()).toHaveAccessibleDescription(/X 15 of 280/);
    expect(screen.getByText(/Instagram posts need an image/)).toBeInTheDocument();
    expect(screen.getByText('2 of 2 selected')).toBeInTheDocument();

    await user.click(screen.getByLabelText(/@alpha_ig/));
    expect(screen.getByText('1 of 2 selected')).toBeInTheDocument();
  });

  it('says which platform a caption is too long for, and what to do', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/accounts': {
        status: 200,
        body: {
          accounts: [
            alphaAccount,
            accountDto({ id: 'x1', brandId: ALPHA, platform: 'x', handle: 'alpha_x' }),
          ],
        },
      },
    });
    await renderNewPostForAlpha();
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    await user.click(screen.getByLabelText(/@alpha_x/));
    fireEvent.change(sharedCaption(), { target: { value: 'a'.repeat(389) } });
    expect(screen.getByText(/X 389 of 280, over the limit\./)).toBeInTheDocument();
    expect(screen.getByText(/Instagram 389 of 2,200, 0 of 30 hashtags\./)).toBeInTheDocument();
    // Said once under the caption and once at the account, where it can be fixed.
    expect(
      screen.getAllByText(
        'X allows 280 characters. This caption is 389. Shorten the caption, or give X its own caption below.',
      ).length,
    ).toBeGreaterThan(0);
    // The section for one account opens by itself and points to the account.
    expect(screen.getByText(/X @alpha_x: caption over the limit/)).toBeInTheDocument();
    const group = screen.getByRole('group', { name: /X @alpha_x/ });
    await user.click(within(group).getByRole('button', { name: 'Use its own caption' }));
    const own = within(group).getByLabelText('Caption for X (this account only)');
    expect(own).toHaveValue('a'.repeat(389));
    await user.clear(own);
    await user.type(own, 'Short');
    expect(within(group).getByText('X 5 of 280')).toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'Use the shared caption' }));
    expect(within(group).getByRole('button', { name: 'Use its own caption' })).toHaveFocus();
  });

  it('selects all and none of a brand’s accounts', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/accounts': {
        status: 200,
        body: {
          accounts: [
            alphaAccount,
            accountDto({ id: 'x1', brandId: ALPHA, platform: 'x', handle: 'alpha_x' }),
          ],
        },
      },
    });
    await renderNewPostForAlpha();
    await user.click(await screen.findByRole('button', { name: 'Select all' }));
    expect(screen.getByText('2 of 2 selected')).toBeInTheDocument();
    expect(screen.getByLabelText(/@alpha_x/)).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Select none' }));
    expect(screen.getByText('0 of 2 selected')).toBeInTheDocument();
  });

  it('says what happens when no account is ticked, and saves a post with no variants', async () => {
    const user = userEvent.setup();
    const created = savedPost({ id: 'p8', title: 'Idea', variants: [] });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p8': { status: 200, body: { post: created } },
    });
    await renderNewPostForAlpha();
    const sentence =
      'No accounts selected. This will be saved as a draft that is not going anywhere yet.';
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    await user.click(screen.getByLabelText(/@alpha_ig/));
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
    await user.click(screen.getByLabelText(/@alpha_ig/));
    expect(screen.getByText(sentence)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Internal title (optional)'), 'Idea');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Post saved.')).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      brandId: ALPHA,
      title: 'Idea',
      mediaAssetIds: [],
      variants: [],
    });
  });

  it('saves a post with no variants even when the brand has no accounts', async () => {
    const user = userEvent.setup();
    const created = savedPost({ id: 'p7', variants: [] });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p7': { status: 200, body: { post: created } },
    });
    await renderNewPostForAlpha();
    expect(await screen.findByText(/This brand has no social accounts/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Post saved.')).toBeInTheDocument();
    expect(screen.queryByText('Select at least one account.')).not.toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({ variants: [] });
  });

  it('saves a draft with scheduledAt null, then opens the saved post', async () => {
    const user = userEvent.setup();
    const created = savedPost({
      id: 'p9',
      title: 'Draft one',
      variants: [variantDto({ socialAccountId: ALPHA_ACCOUNT, caption: 'Hello', status: 'draft' })],
    });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p9': { status: 200, body: { post: created } },
    });
    await renderNewPostForAlpha();
    await user.type(await screen.findByLabelText('Internal title (optional)'), 'Draft one');
    await user.click(screen.getByLabelText(/@alpha_ig/));
    await user.type(sharedCaption(), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));

    expect(await screen.findByText('Post saved.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Draft one', level: 1 })).toBeInTheDocument();
    expect(screen.getByLabelText('Internal title (optional)')).toHaveValue('Draft one');
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      brandId: ALPHA,
      title: 'Draft one',
      mediaAssetIds: [],
      variants: [{ socialAccountId: ALPHA_ACCOUNT, caption: 'Hello', scheduledAt: null }],
    });
  });

  it('converts a London summer time to UTC when scheduling', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'PUT /posts/p1': {
        status: 200,
        body: {
          post: savedPost({
            variants: [
              variantDto({
                socialAccountId: ALPHA_ACCOUNT,
                status: 'scheduled',
                scheduledAt: FUTURE_UTC,
              }),
            ],
          }),
        },
      },
      'GET /posts/p1': { status: 200, body: { post: savedPost({ variants: [] }) } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    setSharedTime(FUTURE_LOCAL);
    await user.click(screen.getByRole('button', { name: 'Schedule for 1 account' }));

    await screen.findByText('Post saved.');
    const body = calls.find((call) => call.method === 'PUT')?.body as {
      variants: Array<{ scheduledAt: string | null }>;
    };
    expect(body.variants[0]?.scheduledAt).toBe(FUTURE_UTC);
    // The saved time is shown again in the workspace zone.
    expect(screen.getByLabelText('Date and time')).toHaveValue(FUTURE_LOCAL);
  });

  it('rejects a time in the past on the field without calling the API', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: savedPost({ variants: [] }) } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    setSharedTime('2020-01-01T09:00');
    const schedule = screen.getByLabelText('Date and time');
    await user.click(screen.getByRole('button', { name: 'Schedule for 1 account' }));

    expect(await screen.findByText('Choose a time in the future.')).toBeInTheDocument();
    expect(schedule).toHaveAttribute('aria-invalid', 'true');
    expect(schedule).toHaveAccessibleDescription(/Choose a time in the future/);
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('shows a time that does not exist when the clocks go forward', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: savedPost({ variants: [] }) } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    setSharedTime('2099-03-29T01:30');
    await user.click(screen.getByRole('button', { name: 'Schedule for 1 account' }));
    expect((await screen.findAllByText(/clocks go forward/)).length).toBeGreaterThan(0);
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('shows a cannot_schedule reason inside the variant fieldset and keeps the caption', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: savedPost({ variants: [] }) } },
      'PUT /posts/p1': errorReply(422, 'cannot_schedule', 'Cannot schedule.', [
        { path: 'variants.0', message: 'Instagram posts need an image.' },
        { path: 'variants.0', message: 'The caption has 31 hashtags.' },
      ]),
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    await user.type(sharedCaption(), 'My caption');
    setSharedTime(FUTURE_LOCAL);
    await user.click(screen.getByRole('button', { name: 'Schedule for 1 account' }));
    const group = screen.getByRole('group', { name: /Instagram @alpha_ig/ });

    const alerts = await within(group).findAllByRole('alert');
    expect(
      alerts.some((alert) => /The caption has 31 hashtags\./.test(alert.textContent ?? '')),
    ).toBe(true);
    expect(
      alerts.some((alert) => /Instagram posts need an image\./.test(alert.textContent ?? '')),
    ).toBe(true);
    expect(sharedCaption()).toHaveValue('My caption');
    expect(screen.queryByText('Post saved.')).not.toBeInTheDocument();
  });

  it('puts server field errors on the caption and unmatched ones in the form summary', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: savedPost({ variants: [] }) } },
      'PUT /posts/p1': errorReply(400, 'validation_failed', 'Check the form.', [
        { path: 'variants.0.caption', message: 'Caption is too long.' },
        { path: 'mystery', message: 'Something else.' },
      ]),
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    const caption = await screen.findByLabelText('Caption (all accounts)');
    await waitFor(() => expect(caption).toHaveAccessibleDescription(/Caption is too long/));
    expect(screen.getByText('Something else.')).toBeInTheDocument();
  });

  it('converts, uploads and previews an image', async () => {
    const user = userEvent.setup();
    const blob = new Blob(['jpeg-bytes'], { type: 'image/jpeg' });
    vi.mocked(toJpeg).mockResolvedValue({ blob, width: 1080, height: 1350 });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'POST /workspaces/w1/media': {
        status: 201,
        body: { media: mediaDto({ filename: 'my photo.png' }) },
      },
    });
    await renderNewPostForAlpha();
    const input = await screen.findByLabelText('Add images');
    const file = new File(['png-bytes'], 'my photo.png', { type: 'image/png' });
    await user.upload(input, file);

    expect(await screen.findByAltText('Preview of my photo.png')).toHaveAttribute(
      'src',
      '/media/photo.jpg',
    );
    expect(screen.getByText('1080 x 1350 pixels')).toBeInTheDocument();
    expect(toJpeg).toHaveBeenCalledWith(file);
    const upload = calls.find((call) => call.path === '/workspaces/w1/media');
    expect(upload?.method).toBe('POST');
    expect(upload?.headers['Content-Type']).toBe('image/jpeg');
    expect(upload?.headers['X-Filename']).toBe('my%20photo.png');
    expect(upload?.blob).toBe(blob);

    await user.click(screen.getByRole('button', { name: 'Remove image 1' }));
    expect(screen.queryByAltText('Preview of my photo.png')).not.toBeInTheDocument();
    expect(input).toHaveFocus();
  });

  it('shows a readable message when the upload is too large and keeps the form', async () => {
    const user = userEvent.setup();
    vi.mocked(toJpeg).mockResolvedValue({
      blob: new Blob(['x'], { type: 'image/jpeg' }),
      width: 10,
      height: 10,
    });
    mockApi({
      ...workspaceRoutes(),
      'POST /workspaces/w1/media': errorReply(413, 'payload_too_large', 'Too big.'),
    });
    await renderNewPostForAlpha();
    await user.type(await screen.findByLabelText('Internal title (optional)'), 'Keep me');
    await user.upload(
      screen.getByLabelText('Add images'),
      new File(['x'], 'a.png', { type: 'image/png' }),
    );
    expect(await screen.findByText(/image is too large/)).toBeInTheDocument();
    expect(screen.getByLabelText('Internal title (optional)')).toHaveValue('Keep me');
  });

  it('shows the converter’s message when an image cannot be converted', async () => {
    const user = userEvent.setup();
    const { ImageConversionError } =
      await vi.importActual<typeof ToJpegModule>('./media/toJpeg.js');
    vi.mocked(toJpeg).mockRejectedValue(new ImageConversionError('This file could not be read.'));
    mockApi(workspaceRoutes());
    await renderNewPostForAlpha();
    await user.upload(
      await screen.findByLabelText('Add images'),
      new File(['x'], 'a.png', { type: 'image/png' }),
    );
    expect(await screen.findByText('This file could not be read.')).toBeInTheDocument();
  });

  describe('upload failures', () => {
    async function tryUpload(reply: Parameters<typeof mockApi>[0][string]) {
      const user = userEvent.setup();
      vi.mocked(toJpeg).mockResolvedValue({
        blob: new Blob(['x'], { type: 'image/jpeg' }),
        width: 10,
        height: 10,
      });
      mockApi({ ...workspaceRoutes(), 'POST /workspaces/w1/media': reply });
      await renderNewPostForAlpha();
      await user.upload(
        await screen.findByLabelText('Add images'),
        new File(['x'], 'a.png', { type: 'image/png' }),
      );
      const alert = await screen.findByRole('alert');
      // The progress message is gone. The file stays in the list as a failed row, which can be
      // tried again or removed, and nothing was attached to the post.
      expect(screen.queryByText(/^Uploading image/)).not.toBeInTheDocument();
      expect(screen.queryByText(/^Preparing image/)).not.toBeInTheDocument();
      expect(screen.queryByAltText(/^Preview of/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Try image 1 again' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Remove image 1' })).toBeEnabled();
      expect(screen.getByLabelText('Add images')).toBeEnabled();
      return alert;
    }

    it('announces a conversion failure', async () => {
      const user = userEvent.setup();
      const { ImageConversionError } =
        await vi.importActual<typeof ToJpegModule>('./media/toJpeg.js');
      vi.mocked(toJpeg).mockRejectedValue(new ImageConversionError('This file could not be read.'));
      mockApi(workspaceRoutes());
      await renderNewPostForAlpha();
      await user.upload(
        await screen.findByLabelText('Add images'),
        new File(['x'], 'a.png', { type: 'image/png' }),
      );
      expect(await screen.findByRole('alert')).toHaveTextContent('This file could not be read.');
      expect(screen.queryByText(/^Preparing image/)).not.toBeInTheDocument();
    });

    it('announces a conversion failure that is not an ImageConversionError', async () => {
      const user = userEvent.setup();
      vi.mocked(toJpeg).mockRejectedValue(new Error('canvas broke'));
      mockApi(workspaceRoutes());
      await renderNewPostForAlpha();
      await user.upload(
        await screen.findByLabelText('Add images'),
        new File(['x'], 'a.png', { type: 'image/png' }),
      );
      expect(await screen.findByRole('alert')).toHaveTextContent('The image could not be added.');
    });

    it('announces 413', async () => {
      expect(await tryUpload(errorReply(413, 'payload_too_large', 'Too big.'))).toHaveTextContent(
        'The server says this image is too large.',
      );
    });

    it('announces 415', async () => {
      expect(await tryUpload(errorReply(415, 'unsupported_media', 'No.'))).toHaveTextContent(
        'The server does not accept this type of image.',
      );
    });

    it('announces 403', async () => {
      expect(await tryUpload(errorReply(403, 'forbidden', 'No.'))).toHaveTextContent(
        'You do not have permission to upload images to this venture.',
      );
    });

    it('announces 404', async () => {
      expect(await tryUpload(errorReply(404, 'not_found', 'Gone.'))).toHaveTextContent(
        'The venture was not found, so the image could not be uploaded.',
      );
    });

    it('announces a network failure', async () => {
      const alert = await tryUpload(() => {
        throw new TypeError('Failed to fetch');
      });
      expect(alert).toHaveTextContent('The upload could not reach the server.');
    });

    it('says the sign-in may have expired when the answer is a web page', async () => {
      const alert = await tryUpload({
        status: 200,
        text: '<html>Sign in to Cloudflare Access</html>',
        headers: { 'content-type': 'text/html' },
      });
      expect(alert).toHaveTextContent(
        'The upload did not reach the app. Your Cloudflare Access sign-in may have expired. Reload the page and try again.',
      );
    });

    it('says the sign-in may have expired when an error answer is a web page', async () => {
      const alert = await tryUpload({ status: 403, text: '<html>Access denied</html>' });
      expect(alert).toHaveTextContent('The upload did not reach the app.');
    });

    it('shows the server message for any other error', async () => {
      expect(await tryUpload(errorReply(500, 'internal_error', 'It broke.'))).toHaveTextContent(
        'It broke.',
      );
    });

    it('clears the message and shows the image when the file is tried again', async () => {
      const user = userEvent.setup();
      vi.mocked(toJpeg).mockResolvedValue({
        blob: new Blob(['x'], { type: 'image/jpeg' }),
        width: 10,
        height: 10,
      });
      let attempts = 0;
      mockApi({
        ...workspaceRoutes(),
        'POST /workspaces/w1/media': () => {
          attempts += 1;
          return attempts === 1
            ? errorReply(413, 'payload_too_large', 'Too big.')
            : { status: 201, body: { media: mediaDto() } };
        },
      });
      await renderNewPostForAlpha();
      const input = await screen.findByLabelText('Add images');
      await user.upload(input, new File(['x'], 'a.png', { type: 'image/png' }));
      await screen.findByRole('alert');
      await user.click(screen.getByRole('button', { name: 'Try image 1 again' }));
      expect(await screen.findByAltText('Preview of photo.png')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('the uploaded image', () => {
    const withImage = () =>
      savedPost({ title: 'Pic', media: [mediaDto({ url: '/media/w1/pic.jpg' })], variants: [] });
    const address = () => `${window.location.origin}/media/w1/pic.jpg`;

    function openPost(extra: Parameters<typeof mockApi>[0] = {}) {
      return mockApi({
        ...workspaceRoutes(),
        'GET /posts/p1': { status: 200, body: { post: withImage() } },
        ...extra,
      });
    }

    it('replaces an image that fails to load with an announced explanation, keeping the controls', async () => {
      openPost();
      renderApp('/posts/p1');
      fireEvent.error(await screen.findByAltText('Preview of photo.png'));
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('The image was uploaded but cannot be shown.');
      expect(alert).toHaveTextContent(
        'The app could not load it from its public address. If the app is behind Cloudflare Access, the path /media/* needs a Bypass rule. See docs/DEPLOY.md, section 5.',
      );
      expect(screen.queryByAltText('Preview of photo.png')).not.toBeInTheDocument();
      expect(screen.getByText('1080 x 1350 pixels')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove image 1' })).toBeInTheDocument();
    });

    it('still saves the post with its image after the image failed to load', async () => {
      const user = userEvent.setup();
      const { calls } = openPost({
        'PUT /posts/p1': { status: 200, body: { post: withImage() } },
      });
      renderApp('/posts/p1');
      fireEvent.error(await screen.findByAltText('Preview of photo.png'));
      await user.click(screen.getByRole('button', { name: 'Save draft' }));
      await screen.findByText('Post saved.');
      expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({
        mediaAssetIds: [mediaDto().id],
      });
    });

    it('shows the full public address as text', async () => {
      openPost();
      renderApp('/posts/p1');
      expect(await screen.findByText(address())).toBeInTheDocument();
    });

    it('checks the address without cookies and says Public', async () => {
      const user = userEvent.setup();
      const { fetchMock } = openPost({
        [`GET ${address()}`]: { status: 200, text: 'x', headers: { 'content-type': 'image/jpeg' } },
      });
      renderApp('/posts/p1');
      await user.click(await screen.findByRole('button', { name: 'Check public access' }));
      expect(
        await screen.findByText(
          'Public. The address answers without signing in, so a platform can fetch the image.',
        ),
      ).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledWith(address(), {
        credentials: 'omit',
        redirect: 'manual',
        cache: 'no-store',
      });
    });

    it('says Not public when the address redirects', async () => {
      const user = userEvent.setup();
      openPost({
        [`GET ${address()}`]: {
          status: 302,
          headers: { location: 'https://x.cloudflareaccess.com' },
        },
      });
      renderApp('/posts/p1');
      await user.click(await screen.findByRole('button', { name: 'Check public access' }));
      const result = await screen.findByText(/^Not public\./);
      expect(result).toHaveTextContent('Bypass rule for /media/*');
      expect(result.closest('[aria-live="polite"]')).not.toBeNull();
    });

    it('says when the check could not run', async () => {
      const user = userEvent.setup();
      openPost({
        [`GET ${address()}`]: () => {
          throw new TypeError('Failed to fetch');
        },
      });
      renderApp('/posts/p1');
      await user.click(await screen.findByRole('button', { name: 'Check public access' }));
      expect(await screen.findByText('Could not check. The request failed.')).toBeInTheDocument();
    });

    it('copies the address and says so', async () => {
      const user = userEvent.setup();
      openPost();
      renderApp('/posts/p1');
      await user.click(await screen.findByRole('button', { name: 'Copy address' }));
      expect(await screen.findByText('Copied')).toBeInTheDocument();
      expect(await navigator.clipboard.readText()).toBe(address());
    });

    it('says when the address could not be copied', async () => {
      const user = userEvent.setup();
      openPost();
      renderApp('/posts/p1');
      const button = await screen.findByRole('button', { name: 'Copy address' });
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      });
      await user.click(button);
      expect(await screen.findByText('Could not copy')).toBeInTheDocument();
    });
  });

  it('shows a published variant read-only and sends it back unchanged', async () => {
    const user = userEvent.setup();
    const published = variantDto({
      id: 'v1',
      socialAccountId: ALPHA_ACCOUNT,
      status: 'published',
      caption: 'Already live #hello',
      scheduledAt: '2027-07-01T09:30:00Z',
      publishedAt: '2027-07-01T09:30:05.000Z',
    });
    const post = savedPost({ title: 'Live', variants: [published] });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post } },
      'PUT /posts/p1': { status: 200, body: { post } },
    });
    renderApp('/posts/p1');
    const group = await screen.findByRole('group', { name: 'Instagram @alpha_ig' });
    expect(within(group).getByText('Already live #hello')).toBeInTheDocument();
    expect(within(group).getByText('Published')).toBeInTheDocument();
    expect(within(group).getAllByText('Thu 1 Jul 2027, 10:30')).toHaveLength(2);
    expect(screen.queryByLabelText(/^Caption/)).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /@alpha_ig/ })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /@alpha_ig/ })).toBeChecked();
    // A published post can be deleted too, after the question says what will happen.
    expect(screen.getByRole('button', { name: 'Delete post' })).toBeVisible();

    await user.type(screen.getByLabelText('Internal title (optional)'), ' now');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Post saved.');
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      brandId: ALPHA,
      title: 'Live now',
      mediaAssetIds: [],
      variants: [
        {
          socialAccountId: ALPHA_ACCOUNT,
          caption: 'Already live #hello',
          scheduledAt: '2027-07-01T09:30:00Z',
        },
      ],
    });
  });

  it('deletes a post after confirmation and returns to the list', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: savedPost({ variants: [] }) } },
      'DELETE /posts/p1': { status: 204 },
      'GET /posts': { status: 200, body: { posts: [] } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete post' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText('There are no posts yet.')).toBeInTheDocument();
  });

  it('does not offer the composer without canManage', async () => {
    mockApi(workspaceRoutes(false));
    renderApp('/posts/new');
    expect(await screen.findByText(/do not have permission/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save draft' })).not.toBeInTheDocument();
  });
});

describe('recommended times in the composer', () => {
  it('offers a time without replacing a typed one, and uses it only when asked', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
      'GET /posts/p1': {
        status: 200,
        body: { post: savedPost({ campaignId: 'c1', variants: [] }) },
      },
      'POST /workspaces/w1/recommended-times': {
        status: 200,
        body: {
          accounts: [
            {
              socialAccountId: ALPHA_ACCOUNT,
              platform: 'instagram',
              slots: [
                {
                  at: '2099-03-03T12:00:00.000Z',
                  reason: 'Tuesday 3 March 12:00: recommended window for Facebook and Instagram',
                  inWindow: true,
                  warnings: [],
                },
              ],
              noFit: null,
            },
          ],
          period: { startDate: '2099-03-01', endDate: '2099-03-21' },
        },
      },
    });
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    setSharedTime(FUTURE_LOCAL);
    const field = screen.getByLabelText('Date and time');
    expect(
      await screen.findByText('Recommended: Tue 3 Mar 2099, 12:00 (Europe/London)'),
    ).toBeInTheDocument();
    // The recommendation arrived and the typed time is still there.
    expect(field).toHaveValue(FUTURE_LOCAL);
    await user.click(screen.getByRole('button', { name: 'Use this time' }));
    expect(screen.getByLabelText('Date and time')).toHaveValue('2099-03-03T12:00');
  });
});
