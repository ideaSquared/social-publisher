import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type { PublishPostNowAccountDto } from '@sp/contracts';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { distinctAccountNames, joinNames, planPostNow, postNowQuestion } from './publishing.js';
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

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const IG = '9a1d2c3e-1111-4222-8333-444455556601';
const X = '9a1d2c3e-1111-4222-8333-444455556602';
const FUTURE_UTC = '2099-07-01T08:30:00.000Z';

const accounts = [
  accountDto({ id: IG, brandId: ALPHA, handle: 'alpha_ig' }),
  accountDto({ id: X, brandId: ALPHA, handle: 'alpha_x', platform: 'x' }),
];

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
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
    'GET /workspaces/w1/brands': {
      status: 200,
      body: { brands: [brandDto({ id: ALPHA, name: 'Alpha' })] },
    },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts } },
  };
}

const igDraft = variantDto({ id: 'v-ig', socialAccountId: IG, caption: 'Hello' });
const xDraft = variantDto({
  id: 'v-x',
  socialAccountId: X,
  platform: 'x',
  handle: 'alpha_x',
  caption: 'Hello X',
});
const withMedia = (variants = [igDraft, xDraft]) =>
  postDto({ brandId: ALPHA, media: [mediaDto()], variants });

const results: PublishPostNowAccountDto[] = [
  {
    variantId: 'v-ig',
    socialAccountId: IG,
    platform: 'instagram',
    handle: 'alpha_ig',
    outcome: 'publishing',
    reasons: [],
  },
  {
    variantId: 'v-x',
    socialAccountId: X,
    platform: 'x',
    handle: 'alpha_x',
    outcome: 'ready_to_post',
    reasons: [],
  },
];

/** The result banner of a save and post now. */
async function banner(): Promise<HTMLElement> {
  const title = await screen.findByText('Post saved and posted now.');
  return title.closest('.result-banner') as HTMLElement;
}

describe('Save and post now', () => {
  it('asks first, then saves and posts in one request, and shows the result', async () => {
    const user = userEvent.setup();
    const saved = withMedia();
    const after = withMedia([
      { ...igDraft, status: 'scheduled', scheduledAt: new Date().toISOString() },
      { ...xDraft, status: 'ready_to_post', scheduledAt: new Date().toISOString() },
    ]);
    const { calls } = mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post: saved } },
      'PUT /posts/p1': { status: 200, body: { post: saved } },
      'POST /posts/p1/publish-now': { status: 200, body: { post: after, results } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Save and post now' }));

    const group = screen.getByRole('group', { name: 'Confirm save and post now' });
    expect(group).toHaveTextContent(
      'Save this post, then post now to @alpha_ig and make @alpha_x ready to post by hand? This cannot be undone from this app.',
    );
    expect(calls.some((call) => call.method === 'PUT' || call.path.includes('publish-now'))).toBe(
      false,
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await user.click(within(group).getByRole('button', { name: 'Save and post now' }));
    const result = await banner();
    expect(within(result).getByRole('row', { name: /@alpha_ig.*Publishing now/ })).toBeVisible();
    expect(
      within(result).getByRole('row', { name: /@alpha_x.*Ready to post by hand/ }),
    ).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Confirm save and post now' })).toBeNull();
    // The result banner takes focus, so the person is told what happened.
    await waitFor(() => expect(result).toHaveFocus());

    const order = calls
      .filter((call) => call.method !== 'GET')
      .map((call) => call.method + call.path);
    expect(order).toEqual(['PUT/posts/p1', 'POST/posts/p1/publish-now']);
    expect(calls.find((call) => call.path.endsWith('publish-now'))?.body).toEqual({
      uncertainAccountIds: [],
    });
    expect(await screen.findAllByText('Ready to post')).not.toHaveLength(0);
  });

  it('returns focus to the button and posts nothing when cancelled', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post: withMedia() } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Save and post now' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Save and post now' })).toHaveFocus();
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('posts nothing when saving fails, and shows the save error', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post: withMedia() } },
      'PUT /posts/p1': errorReply(422, 'cannot_schedule', 'Cannot schedule.', [
        { path: 'variants.0', message: 'The caption has 31 hashtags.' },
      ]),
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Save and post now' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Confirm save and post now' })).getByRole('button', {
        name: 'Save and post now',
      }),
    );
    expect((await screen.findAllByText(/The caption has 31 hashtags/)).length).toBeGreaterThan(0);
    expect(calls.some((call) => call.path.endsWith('/publish-now'))).toBe(false);
    expect(screen.queryByText('Post saved and posted now.')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Confirm save and post now' })).toBeNull();
  });

  it('says when a time already entered will be replaced, and lists what is skipped', async () => {
    const user = userEvent.setup();
    const scheduled = { ...igDraft, status: 'scheduled' as const, scheduledAt: FUTURE_UTC };
    const uncertain = {
      ...xDraft,
      status: 'failed' as const,
      failureKind: 'uncertain' as const,
      failureReason: 'Lost.',
    };
    mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post: withMedia([scheduled, uncertain]) } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Save and post now' }));
    const group = screen.getByRole('group', { name: 'Confirm save and post now' });
    expect(group).toHaveTextContent('Save this post, then post now to @alpha_ig?');
    expect(group).toHaveTextContent('The time entered for @alpha_ig will be replaced by now.');
    expect(group).toHaveTextContent(/@alpha_x: The last attempt may have been published/);
  });

  it('sends the accounts that were uncertain before saving', async () => {
    const user = userEvent.setup();
    const uncertain = {
      ...xDraft,
      status: 'failed' as const,
      failureKind: 'uncertain' as const,
      failureReason: 'Lost.',
    };
    const { calls } = mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post: withMedia([igDraft, uncertain]) } },
      'PUT /posts/p1': { status: 200, body: { post: withMedia([igDraft, xDraft]) } },
      'POST /posts/p1/publish-now': {
        status: 200,
        body: {
          post: withMedia(),
          results: [
            results[0],
            {
              ...results[1],
              outcome: 'skipped',
              reasons: ['The last attempt may have been published.'],
            },
          ],
        },
      },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Save and post now' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Confirm save and post now' })).getByRole('button', {
        name: 'Save and post now',
      }),
    );
    const result = await banner();
    expect(
      within(result).getByRole('row', {
        name: /@alpha_x.*Not posted\. The last attempt may have been published\./,
      }),
    ).toBeVisible();
    expect(calls.find((call) => call.path.endsWith('publish-now'))?.body).toEqual({
      uncertainAccountIds: [X],
    });
  });

  it('explains when nothing can be posted, without asking', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes(),
      'GET /posts/p1': {
        status: 200,
        body: { post: postDto({ brandId: ALPHA, variants: [igDraft] }) },
      },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Save and post now' }));
    expect(await screen.findByText(/Nothing can be posted now/)).toBeInTheDocument();
    expect(screen.getAllByText(/Instagram posts need an image/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('group', { name: 'Confirm save and post now' })).toBeNull();
  });

  it('keeps the saved post and reports an error when posting fails after saving', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes(),
      'GET /posts/p1': { status: 200, body: { post: withMedia() } },
      'PUT /posts/p1': { status: 200, body: { post: withMedia() } },
      'POST /posts/p1/publish-now': errorReply(500, 'internal_error', 'Something went wrong.'),
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Save and post now' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Confirm save and post now' })).getByRole('button', {
        name: 'Save and post now',
      }),
    );
    expect(await screen.findByText(/The post was saved, but posting failed/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing was posted/)).toBeInTheDocument();
  });

  it('creates a new post, posts to it, and shows the result on the post page', async () => {
    const user = userEvent.setup();
    const created = withMedia();
    const { calls } = mockApi({
      ...routes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p1': { status: 200, body: { post: created } },
      'POST /posts/p1/publish-now': { status: 200, body: { post: created, results } },
    });
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    renderApp('/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_x/));
    await user.type(screen.getByLabelText('Caption (all accounts)'), 'Hello X');
    await user.click(screen.getByRole('button', { name: 'Save and post now' }));
    expect(screen.getByRole('group', { name: 'Confirm save and post now' })).toHaveTextContent(
      'Save this post, then make @alpha_x ready to post by hand?',
    );
    await user.click(
      within(screen.getByRole('group', { name: 'Confirm save and post now' })).getByRole('button', {
        name: 'Save and post now',
      }),
    );
    const result = await banner();
    expect(
      within(result).getByRole('row', { name: /@alpha_x.*Ready to post by hand/ }),
    ).toBeVisible();
    await waitFor(() => expect(result).toHaveFocus());
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
      '/workspaces/w1/posts',
      '/posts/p1/publish-now',
    ]);
  });
});

describe('post now helpers', () => {
  it('joins names in plain English', () => {
    expect(joinNames(['@a'])).toBe('@a');
    expect(joinNames(['@a', '@b'])).toBe('@a and @b');
    expect(joinNames(['@a', '@b', 'Adopt Dont Shop'])).toBe('@a, @b and Adopt Dont Shop');
  });

  it('adds the platform to names that would otherwise read the same', () => {
    const names = distinctAccountNames([
      { accountId: '1', platform: 'tiktok', handle: 'creatrgrid' },
      { accountId: '2', platform: 'linkedin', handle: 'creatrgrid' },
      { accountId: '3', platform: 'facebook', handle: 'Adopt Dont Shop' },
    ]);
    expect(names.get('1')).toBe('@creatrgrid (TikTok)');
    expect(names.get('2')).toBe('@creatrgrid (LinkedIn)');
    expect(names.get('3')).toBe('Adopt Dont Shop');
  });

  it('words the question for each mix of accounts', () => {
    const candidate = (handle: string, platform: 'x' | 'instagram') => ({
      accountId: handle,
      platform,
      handle,
      publishMode: platform === 'x' ? ('manual' as const) : ('automatic' as const),
      caption: 'Hi',
      schedule: '',
      locked: false,
    });
    const plan = planPostNow(
      [candidate('a', 'instagram'), candidate('b', 'instagram'), candidate('c', 'x')],
      [],
      [mediaDto()],
      new Date(),
    );
    expect(postNowQuestion(plan)).toBe(
      'Save this post, then post now to @a and @b and make @c ready to post by hand? This cannot be undone from this app.',
    );
  });
});
