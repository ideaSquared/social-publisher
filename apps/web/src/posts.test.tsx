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
      'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto()] } },
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
    });
    renderApp('/workspaces/w1');
    const form = await screen.findByRole('form', { name: 'Add social account to Alpha' });
    expect(screen.getByText(/not connected yet/)).toBeInTheDocument();
    await user.type(within(form).getByLabelText('Handle'), '@wellyboot');
    await user.type(within(form).getByLabelText('Display name (optional)'), 'Wellyboot Games');
    await user.click(within(form).getByRole('button', { name: 'Add account' }));

    expect(await screen.findByText('Instagram @wellyboot')).toBeInTheDocument();
    expect(screen.getByText('Wellyboot Games')).toBeInTheDocument();
    expect(screen.getByText('Status: Not connected')).toBeInTheDocument();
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
      'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto()] } },
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
      'POST /brands/b1/accounts': errorReply(409, 'conflict', 'Taken.'),
    });
    renderApp('/workspaces/w1');
    const form = await screen.findByRole('form', { name: 'Add social account to Alpha' });
    await user.type(within(form).getByLabelText('Handle'), 'taken');
    await user.click(within(form).getByRole('button', { name: 'Add account' }));
    expect(await within(form).findByText(/already been added/)).toBeInTheDocument();
    expect(within(form).getByLabelText('Handle')).toHaveValue('taken');
  });

  it('deletes an account after confirmation', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      [`DELETE /accounts/${ALPHA_ACCOUNT}`]: { status: 204 },
    });
    renderApp('/workspaces/w1');
    await user.click(await screen.findByRole('button', { name: 'Delete Instagram @alpha_ig' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(screen.queryByText('Instagram @alpha_ig')).not.toBeInTheDocument());
  });

  it('hides account controls without canManage', async () => {
    mockApi(workspaceRoutes(false));
    renderApp('/workspaces/w1');
    expect(await screen.findByText('Instagram @alpha_ig')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add account' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();
  });
});

describe('posts list', () => {
  it('shows the scheduled time in the workspace time zone', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/posts': {
        status: 200,
        body: {
          posts: [
            savedPost({
              id: 'p1',
              title: 'Summer sale',
              media: mediaDto(),
              variants: [
                variantDto({
                  status: 'scheduled',
                  scheduledAt: '2027-07-01T09:30:00.000Z',
                }),
              ],
            }),
            savedPost({ id: 'p2', title: '', variants: [variantDto({ id: 'v2' })] }),
          ],
        },
      },
    });
    renderApp('/workspaces/w1/posts');
    expect(await screen.findByRole('link', { name: 'Summer sale' })).toHaveAttribute(
      'href',
      '/workspaces/w1/posts/p1',
    );
    expect(
      screen.getByText('@alpha_ig (Instagram), Scheduled, 1 Jul 2027, 10:30 (Europe/London)'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Untitled post' })).toBeInTheDocument();
    expect(screen.getByText('@alpha_ig (Instagram), Draft')).toBeInTheDocument();
    expect(screen.getByAltText('Image for Summer sale')).toHaveAttribute('src', '/media/photo.jpg');
    expect(screen.getByRole('link', { name: 'New post' })).toHaveAttribute(
      'href',
      '/workspaces/w1/posts/new',
    );
    expect(screen.getByRole('link', { name: 'Posts' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current');
  });

  it('shows an empty state and hides New post without canManage', async () => {
    mockApi({
      ...workspaceRoutes(false),
      'GET /workspaces/w1/posts': { status: 200, body: { posts: [] } },
    });
    renderApp('/workspaces/w1/posts');
    expect(await screen.findByText('This workspace has no posts yet.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'New post' })).not.toBeInTheDocument();
  });
});

describe('post composer', () => {
  it('shows only the selected brand’s accounts', async () => {
    const user = userEvent.setup();
    mockApi(workspaceRoutes());
    renderApp('/workspaces/w1/posts/new');
    expect(await screen.findByLabelText(/@alpha_ig/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/@beta_ig/)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Brand'), 'Beta');
    expect(screen.getByLabelText(/@beta_ig/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/@alpha_ig/)).not.toBeInTheDocument();
  });

  it('links to the Overview page when the brand has no accounts', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
    });
    renderApp('/workspaces/w1/posts/new');
    expect(await screen.findByText(/This brand has no social accounts/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Overview page' })).toHaveAttribute(
      'href',
      '/workspaces/w1',
    );
  });

  it('reveals a caption fieldset for a ticked account and updates the counter', async () => {
    const user = userEvent.setup();
    mockApi(workspaceRoutes());
    renderApp('/workspaces/w1/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_ig/));

    const group = screen.getByRole('group', { name: 'Instagram @alpha_ig' });
    expect(within(group).getByText('0 of 2,200 characters, 0 of 30 hashtags')).toBeInTheDocument();
    await user.type(within(group).getByLabelText('Caption'), 'Hello #one #two');
    expect(within(group).getByText('15 of 2,200 characters, 2 of 30 hashtags')).toBeInTheDocument();
    expect(within(group).getByLabelText('Caption')).toHaveAccessibleDescription(/15 of 2,200/);
    expect(
      within(group).getByLabelText('Schedule for (Europe/London time)'),
    ).toHaveAccessibleDescription(/Leave empty to keep this as a draft/);
    expect(within(group).getByText(/Instagram posts need an image/)).toBeInTheDocument();

    await user.click(screen.getByLabelText(/@alpha_ig/));
    expect(screen.queryByRole('group', { name: 'Instagram @alpha_ig' })).not.toBeInTheDocument();
  });

  it('says when a caption is over the limit', async () => {
    mockApi(workspaceRoutes());
    renderApp('/workspaces/w1/posts/new');
    fireEvent.click(await screen.findByLabelText(/@alpha_ig/));
    const group = screen.getByRole('group', { name: 'Instagram @alpha_ig' });
    fireEvent.change(within(group).getByLabelText('Caption'), {
      target: { value: 'a'.repeat(2201) },
    });
    expect(
      within(group).getByText(/2,201 of 2,200 characters \(over the limit\)/),
    ).toBeInTheDocument();
  });

  it('requires at least one account without calling the API', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(workspaceRoutes());
    renderApp('/workspaces/w1/posts/new');
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Select at least one account.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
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
    renderApp('/workspaces/w1/posts/new');
    await user.type(await screen.findByLabelText('Internal title (optional)'), 'Draft one');
    await user.click(screen.getByLabelText(/@alpha_ig/));
    await user.type(screen.getByLabelText('Caption'), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Post saved.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Edit post' })).toBeInTheDocument();
    expect(screen.getByLabelText('Internal title (optional)')).toHaveValue('Draft one');
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      brandId: ALPHA,
      title: 'Draft one',
      mediaAssetId: null,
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
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    fireEvent.change(screen.getByLabelText('Schedule for (Europe/London time)'), {
      target: { value: FUTURE_LOCAL },
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByText('Post saved.');
    const body = calls.find((call) => call.method === 'PUT')?.body as {
      variants: Array<{ scheduledAt: string | null }>;
    };
    expect(body.variants[0]?.scheduledAt).toBe(FUTURE_UTC);
    // The saved time is shown again in the workspace zone.
    expect(screen.getByLabelText('Schedule for (Europe/London time)')).toHaveValue(FUTURE_LOCAL);
  });

  it('rejects a time in the past on the field without calling the API', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: savedPost({ variants: [] }) } },
    });
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    const schedule = screen.getByLabelText('Schedule for (Europe/London time)');
    fireEvent.change(schedule, { target: { value: '2020-01-01T09:00' } });
    await user.click(screen.getByRole('button', { name: 'Save' }));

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
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    fireEvent.change(screen.getByLabelText('Schedule for (Europe/London time)'), {
      target: { value: '2099-03-29T01:30' },
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/clocks go forward/)).toBeInTheDocument();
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
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    const group = screen.getByRole('group', { name: 'Instagram @alpha_ig' });
    await user.type(within(group).getByLabelText('Caption'), 'My caption');
    fireEvent.change(within(group).getByLabelText(/Schedule for/), {
      target: { value: FUTURE_LOCAL },
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const alerts = await within(group).findAllByRole('alert');
    expect(
      alerts.some((alert) => /The caption has 31 hashtags\./.test(alert.textContent ?? '')),
    ).toBe(true);
    expect(
      alerts.some((alert) => /Instagram posts need an image\./.test(alert.textContent ?? '')),
    ).toBe(true);
    expect(within(group).getByLabelText('Caption')).toHaveValue('My caption');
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
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const caption = await screen.findByLabelText('Caption');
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
    renderApp('/workspaces/w1/posts/new');
    const input = await screen.findByLabelText('Image');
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

    await user.click(screen.getByRole('button', { name: 'Remove image' }));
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
    renderApp('/workspaces/w1/posts/new');
    await user.type(await screen.findByLabelText('Internal title (optional)'), 'Keep me');
    await user.upload(
      screen.getByLabelText('Image'),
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
    renderApp('/workspaces/w1/posts/new');
    await user.upload(
      await screen.findByLabelText('Image'),
      new File(['x'], 'a.png', { type: 'image/png' }),
    );
    expect(await screen.findByText('This file could not be read.')).toBeInTheDocument();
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
    renderApp('/workspaces/w1/posts/p1');
    const group = await screen.findByRole('group', { name: 'Instagram @alpha_ig' });
    expect(within(group).getByText('Already live #hello')).toBeInTheDocument();
    expect(within(group).getByText('Published')).toBeInTheDocument();
    expect(within(group).getAllByText('1 Jul 2027, 10:30 (Europe/London)')).toHaveLength(2);
    expect(within(group).queryByLabelText('Caption')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/@alpha_ig/)).toBeDisabled();
    expect(screen.getByLabelText(/@alpha_ig/)).toBeChecked();
    expect(screen.queryByRole('button', { name: 'Delete post' })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Internal title (optional)'), ' now');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Post saved.');
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      brandId: ALPHA,
      title: 'Live now',
      mediaAssetId: null,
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
      'GET /workspaces/w1/posts': { status: 200, body: { posts: [] } },
    });
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete post' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText('This workspace has no posts yet.')).toBeInTheDocument();
  });

  it('does not offer the composer without canManage', async () => {
    mockApi(workspaceRoutes(false));
    renderApp('/workspaces/w1/posts/new');
    expect(await screen.findByText(/do not have permission/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });
});
