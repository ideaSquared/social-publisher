import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { FAILURE_KINDS } from '@sp/contracts';
import type { VariantDto } from '@sp/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { failureExplanation, isAwaitingResult, isDirty } from './publishing.js';
import type { FormSnapshot } from './publishing.js';
import {
  accountDto,
  brandDto,
  errorReply,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const ALPHA_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556601';
const FUTURE_UTC = '2099-07-01T08:30:00.000Z';
const PAST_UTC = '2020-01-01T09:00:00.000Z';

const alpha = brandDto({ id: ALPHA, name: 'Alpha' });
const alphaAccount = accountDto({ id: ALPHA_ACCOUNT, brandId: ALPHA, handle: 'alpha_ig' });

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
    'GET /workspaces/w1/brands': { status: 200, body: { brands: [alpha] } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [alphaAccount] } },
  };
}

function variant(overrides: Partial<VariantDto> = {}): VariantDto {
  return variantDto({ id: 'v1', socialAccountId: ALPHA_ACCOUNT, ...overrides });
}

function post(overrides: Partial<VariantDto> = {}) {
  return postDto({ brandId: ALPHA, variants: [variant(overrides)] });
}

function postReply(overrides: Partial<VariantDto> = {}) {
  return { status: 200, body: { post: post(overrides) } };
}

/** The value shown next to "Status" in the publishing block. */
function currentStatus(): string | null | undefined {
  return screen.getByText('Status').nextElementSibling?.textContent;
}

async function statusIs(expected: string) {
  await waitFor(() => expect(currentStatus()).toBe(expected));
}

const scheduledLater: Partial<VariantDto> = { status: 'scheduled', scheduledAt: FUTURE_UTC };

afterEach(() => {
  vi.useRealTimers();
});

describe('failureExplanation', () => {
  it('has a summary and a next step for every kind', () => {
    for (const kind of FAILURE_KINDS) {
      const { summary, nextStep } = failureExplanation(kind);
      expect(summary).not.toBe('');
      expect(nextStep).not.toBe('');
    }
  });

  it('says that the post was not published for every kind except uncertain', () => {
    for (const kind of FAILURE_KINDS) {
      const { summary } = failureExplanation(kind);
      if (kind === 'uncertain') expect(summary).toMatch(/may have been published/);
      else expect(summary).toMatch(/was not published/);
    }
  });

  it('explains each kind', () => {
    expect(failureExplanation('rejected').nextStep).toMatch(/Fix the problem/);
    expect(failureExplanation('not_connected').summary).toMatch(/not connected/);
    expect(failureExplanation('gave_up').summary).toMatch(/temporary errors/);
    expect(failureExplanation('gave_up').nextStep).toMatch(/later/);
    expect(failureExplanation('missed').summary).toMatch(/not running/);
    expect(failureExplanation('missed').nextStep).toMatch(/new time, or publish now/);
  });

  it('tells the user to check the account before trying again when it is uncertain', () => {
    const { summary, nextStep } = failureExplanation('uncertain');
    expect(summary).toMatch(/may have been published/);
    expect(nextStep).toMatch(/Check the account/);
    expect(nextStep).toMatch(/appear twice/);
  });
});

describe('isAwaitingResult', () => {
  const now = new Date('2026-12-14T12:00:00.000Z');

  it('is true while publishing', () => {
    expect(isAwaitingResult({ status: 'publishing', scheduledAt: null }, now)).toBe(true);
  });

  it('is true when scheduled for now or earlier', () => {
    const at = (scheduledAt: string) => isAwaitingResult({ status: 'scheduled', scheduledAt }, now);
    expect(at('2026-12-14T11:59:59.000Z')).toBe(true);
    expect(at('2026-12-14T12:00:00.000Z')).toBe(true);
    expect(at('2026-12-14T12:00:01.000Z')).toBe(false);
  });

  it('is false for every other state', () => {
    for (const status of ['draft', 'published', 'failed', 'cancelled'] as const) {
      expect(isAwaitingResult({ status, scheduledAt: PAST_UTC }, now)).toBe(false);
    }
    expect(isAwaitingResult({ status: 'scheduled', scheduledAt: null }, now)).toBe(false);
  });
});

describe('isDirty', () => {
  const saved: FormSnapshot = {
    brandId: 'b',
    title: 't',
    mediaId: null,
    variants: [
      { accountId: 'a', caption: 'one', schedule: '' },
      { accountId: 'b', caption: 'two', schedule: '2099-01-01T10:00' },
    ],
  };

  it('is false for the same content in any order', () => {
    expect(isDirty(saved, saved)).toBe(false);
    expect(isDirty({ ...saved, variants: [...saved.variants].reverse() }, saved)).toBe(false);
  });

  it('is true when anything the server stores differs', () => {
    expect(isDirty({ ...saved, title: 'x' }, saved)).toBe(true);
    expect(isDirty({ ...saved, brandId: 'x' }, saved)).toBe(true);
    expect(isDirty({ ...saved, mediaId: 'm' }, saved)).toBe(true);
    expect(isDirty({ ...saved, variants: saved.variants.slice(1) }, saved)).toBe(true);
    const changed = [{ accountId: 'a', caption: 'one!', schedule: '' }, ...saved.variants.slice(1)];
    expect(isDirty({ ...saved, variants: changed }, saved)).toBe(true);
    const rescheduled = [
      { accountId: 'a', caption: 'one', schedule: '2099-01-01T10:00' },
      ...saved.variants.slice(1),
    ];
    expect(isDirty({ ...saved, variants: rescheduled }, saved)).toBe(true);
  });
});

describe('publish now', () => {
  it('needs a second step and sends an empty body when confirmed', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply(scheduledLater),
      'POST /variants/v1/publish-now': {
        status: 202,
        body: { post: post({ status: 'scheduled', scheduledAt: PAST_UTC }) },
      },
    });
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Publish now' }));

    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    expect(
      screen.getByText('Publish to @alpha_ig now? This cannot be undone from this app.'),
    ).toBeInTheDocument();
    const confirm = screen.getByRole('group', { name: 'Confirm publishing to @alpha_ig' });
    expect(within(confirm).getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await user.click(within(confirm).getByRole('button', { name: 'Confirm publish' }));
    expect(await screen.findByText('Publishing started.')).toBeInTheDocument();
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toBe('/variants/v1/publish-now');
    expect(posts[0]?.body).toEqual({});
    expect(screen.getByText('Checking for the result')).toBeInTheDocument();
  });

  it('sends nothing when Cancel is chosen in the confirm step', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({ status: 'draft' }),
    });
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Publish now' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(calls.filter((call) => call.method !== 'GET')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Confirm publish' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish now' })).toHaveFocus();
  });

  it('shows the reason and explanation for a rejected variant and labels the control Try again', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({
        status: 'failed',
        scheduledAt: PAST_UTC,
        failureReason: 'Instagram refused the image.',
        failureKind: 'rejected',
      }),
      'POST /variants/v1/publish-now': { status: 202, body: { post: post() } },
    });
    renderApp('/workspaces/w1/posts/p1');
    expect(await screen.findByRole('heading', { name: 'Publishing failed' })).toBeInTheDocument();
    expect(screen.getByText('Instagram refused the image.')).toBeInTheDocument();
    expect(screen.getByText(failureExplanation('rejected').summary)).toBeInTheDocument();
    expect(screen.getByText(failureExplanation('rejected').nextStep)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish now' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByRole('checkbox', { name: /I have checked/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm publish' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({});
  });

  it('shows only the reason when a failure has no kind', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({ status: 'failed', failureReason: 'Old failure.' }),
    });
    renderApp('/workspaces/w1/posts/p1');
    expect(await screen.findByText('Old failure.')).toBeInTheDocument();
    expect(screen.queryByText(/It was not published/)).not.toBeInTheDocument();
  });

  it('needs the checkbox before publishing an uncertain variant, then sends confirmNotPublished', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({
        status: 'failed',
        failureReason: 'The connection was lost.',
        failureKind: 'uncertain',
      }),
      'POST /variants/v1/publish-now': { status: 202, body: { post: post() } },
    });
    renderApp('/workspaces/w1/posts/p1');
    expect(await screen.findByText(/It may have been published/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    const confirm = screen.getByRole('button', { name: 'Confirm publish' });
    const checkbox = screen.getByRole('checkbox', {
      name: 'I have checked the account and this post is not there',
    });
    expect(checkbox).toBeRequired();
    expect(confirm).toBeDisabled();
    await user.click(checkbox);
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      confirmNotPublished: true,
    });
  });

  it('does not offer Publish now with unsaved changes', async () => {
    const user = userEvent.setup();
    mockApi({ ...workspaceRoutes(), 'GET /posts/p1': postReply(scheduledLater) });
    renderApp('/workspaces/w1/posts/p1');
    expect(await screen.findByRole('button', { name: 'Publish now' })).toBeInTheDocument();
    expect(screen.queryByText('Save your changes before publishing.')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Caption'), 'x');
    expect(screen.getByText('Save your changes before publishing.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel scheduled post' })).not.toBeInTheDocument();

    await user.clear(screen.getByLabelText('Caption'));
    expect(screen.getByRole('button', { name: 'Publish now' })).toBeInTheDocument();
  });

  it('lists each reason when the server says the post cannot be scheduled', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({ status: 'draft' }),
      'POST /variants/v1/publish-now': errorReply(422, 'cannot_schedule', 'Cannot schedule.', [
        { path: 'variant', message: 'Instagram posts need an image.' },
        { path: 'variant', message: 'The caption is too long.' },
      ]),
    });
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Publish now' }));
    await user.click(screen.getByRole('button', { name: 'Confirm publish' }));

    const block = screen.getByRole('group', { name: 'Publishing' });
    const alert = await within(block).findByRole('alert');
    const items = within(alert).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Instagram posts need an image.',
      'The caption is too long.',
    ]);
    expect(
      within(block).queryByRole('button', { name: 'Confirm publish' }),
    ).not.toBeInTheDocument();
  });

  it('shows the server message for a conflict', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({ status: 'draft' }),
      'POST /variants/v1/publish-now': errorReply(
        409,
        'conflict',
        'This post is publishing right now.',
      ),
    });
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Publish now' }));
    await user.click(screen.getByRole('button', { name: 'Confirm publish' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This post is publishing right now.');
  });

  it('shows the server message when confirmation is required', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({ status: 'draft' }),
      'POST /variants/v1/publish-now': errorReply(
        409,
        'confirmation_required',
        'Check the account first.',
      ),
    });
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Publish now' }));
    await user.click(screen.getByRole('button', { name: 'Confirm publish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Check the account first.');
  });
});

describe('cancel scheduled post', () => {
  it('posts to the cancel endpoint and shows the new status', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply(scheduledLater),
      'POST /variants/v1/cancel': {
        status: 200,
        body: { post: post({ status: 'cancelled' }) },
      },
    });
    renderApp('/workspaces/w1/posts/p1');
    await statusIs('Scheduled');
    await user.click(screen.getByRole('button', { name: 'Cancel scheduled post' }));

    await statusIs('Cancelled');
    expect(screen.getByText('Scheduled post cancelled.')).toBeInTheDocument();
    const sent = calls.find((call) => call.method === 'POST');
    expect(sent?.path).toBe('/variants/v1/cancel');
    expect(screen.queryByRole('button', { name: 'Cancel scheduled post' })).not.toBeInTheDocument();
  });

  it('shows the server message when the post is no longer scheduled', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply(scheduledLater),
      'POST /variants/v1/cancel': errorReply(409, 'conflict', 'It is no longer scheduled.'),
    });
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Cancel scheduled post' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('It is no longer scheduled.');
  });
});

describe('without permission', () => {
  it('shows no publishing controls because the whole composer is replaced', async () => {
    mockApi(workspaceRoutes(false));
    renderApp('/workspaces/w1/posts/p1');
    expect(await screen.findByText(/do not have permission to change posts/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel scheduled post' })).not.toBeInTheDocument();
  });
});

describe('published and waiting states', () => {
  it('shows the platform post ID and times for a published variant', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({
        status: 'published',
        scheduledAt: '2027-01-15T09:30:00.000Z',
        publishedAt: '2027-01-15T09:30:05.000Z',
        externalPostId: 'ig-123',
      }),
    });
    renderApp('/workspaces/w1/posts/p1');
    await statusIs('Published');
    expect(screen.getByText('Platform post ID: ig-123')).toBeInTheDocument();
    expect(screen.getByText('Published at').nextElementSibling).toHaveTextContent(
      '15 Jan 2027, 09:30 (Europe/London)',
    );
    expect(screen.queryByRole('button', { name: 'Publish now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel scheduled post' })).not.toBeInTheDocument();
  });

  it('shows the last error for a scheduled variant that is waiting to retry', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({ ...scheduledLater, failureReason: 'Rate limited.' }),
    });
    renderApp('/workspaces/w1/posts/p1');
    expect(
      await screen.findByText('Waiting to try again. Last error: Rate limited.'),
    ).toBeInTheDocument();
  });

  it('shows no publishing block for a new post', async () => {
    mockApi(workspaceRoutes());
    renderApp('/workspaces/w1/posts/new');
    await screen.findByRole('form', { name: 'New post' });
    expect(screen.queryByRole('group', { name: 'Publishing' })).not.toBeInTheDocument();
  });
});

describe('checking for the result', () => {
  function countPolls(calls: readonly { method: string; path: string }[]): number {
    return calls.filter((call) => call.method === 'GET' && call.path === '/posts/p1').length - 1;
  }

  it('polls after publish now until the post is published, then stops', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    let reads = 0;
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': () => {
        reads += 1;
        if (reads === 1) return postReply(scheduledLater);
        if (reads === 2) return postReply({ status: 'publishing', scheduledAt: PAST_UTC });
        return postReply({
          status: 'published',
          scheduledAt: PAST_UTC,
          publishedAt: '2026-12-14T12:00:07.000Z',
          externalPostId: 'ig-999',
        });
      },
      'POST /variants/v1/publish-now': {
        status: 202,
        body: { post: post({ status: 'scheduled', scheduledAt: PAST_UTC }) },
      },
    });
    renderApp('/workspaces/w1/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Publish now' }));
    await user.click(screen.getByRole('button', { name: 'Confirm publish' }));
    expect(await screen.findByText('Checking for the result')).toBeInTheDocument();
    expect(countPolls(calls)).toBe(0);

    await act(() => vi.advanceTimersByTimeAsync(3000));
    await statusIs('Publishing');
    expect(countPolls(calls)).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(3000));
    await statusIs('Published');
    expect(screen.getByText('Platform post ID: ig-999')).toBeInTheDocument();
    expect(screen.queryByText('Checking for the result')).not.toBeInTheDocument();
    expect(countPolls(calls)).toBe(2);

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(countPolls(calls)).toBe(2);
  });

  it('polls when the page loads with a variant that is due, and keeps what the user typed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    let reads = 0;
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': () => {
        reads += 1;
        if (reads === 1) return postReply({ status: 'scheduled', scheduledAt: PAST_UTC });
        return postReply({
          status: 'scheduled',
          scheduledAt: PAST_UTC,
          caption: 'Caption from the server',
          failureReason: 'Rate limited.',
        });
      },
    });
    renderApp('/workspaces/w1/posts/p1');
    const caption = await screen.findByLabelText('Caption');
    expect(screen.getByText('Checking for the result')).toBeInTheDocument();
    await user.type(caption, 'Typing now');

    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(
      await screen.findByText('Waiting to try again. Last error: Rate limited.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Caption')).toHaveValue('Typing now');
    expect(screen.getByText('Save your changes before publishing.')).toBeInTheDocument();
  });

  it('gives up after 60 seconds and says so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({ status: 'scheduled', scheduledAt: PAST_UTC }),
    });
    renderApp('/workspaces/w1/posts/p1');
    expect(await screen.findByText('Checking for the result')).toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(
      await screen.findByText('Still waiting. Reload the page to check again.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Checking for the result')).not.toBeInTheDocument();
    const polls = countPolls(calls);
    expect(polls).toBe(20);

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(countPolls(calls)).toBe(polls);
  });

  it('stops when the page is closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply({ status: 'scheduled', scheduledAt: PAST_UTC }),
    });
    const view = renderApp('/workspaces/w1/posts/p1');
    expect(await screen.findByText('Checking for the result')).toBeInTheDocument();
    view.unmount();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(countPolls(calls)).toBe(0);
  });

  it('does not poll for a variant scheduled in the future', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': postReply(scheduledLater),
    });
    renderApp('/workspaces/w1/posts/p1');
    await statusIs('Scheduled');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(countPolls(calls)).toBe(0);
    expect(screen.queryByText('Checking for the result')).not.toBeInTheDocument();
  });
});

describe('system page publishing summary', () => {
  function systemRoutes(summary: unknown) {
    return {
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /health/ready': {
        status: 200,
        body: { checks: { database: 'ok', scheduler: 'ok' } },
      },
      'GET /publishing/summary': summary as { status: number; body?: unknown },
    };
  }

  it('shows the five counts and no extra sentence when nothing failed', async () => {
    mockApi(
      systemRoutes({
        status: 200,
        body: {
          summary: { scheduled: 3, readyToPost: 2, publishing: 1, published: 12, failed: 0 },
        },
      }),
    );
    renderApp('/system');
    const section = (await screen.findByRole('heading', { name: 'Publishing' })).closest('section');
    expect(section).not.toBeNull();
    const scope = within(section as HTMLElement);
    await waitFor(() => expect(scope.getByText('Scheduled')).toBeInTheDocument());
    const counts = scope
      .getAllByRole('term')
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    expect(counts).toEqual([
      ['Scheduled', '3'],
      ['Ready to post by hand', '2'],
      ['Publishing now', '1'],
      ['Published', '12'],
      ['Failed', '0'],
    ]);
    expect(scope.queryByText(/see what failed and why/)).not.toBeInTheDocument();
  });

  it('adds the sentence when something failed', async () => {
    mockApi(
      systemRoutes({
        status: 200,
        body: { summary: { scheduled: 0, publishing: 0, published: 0, failed: 2 } },
      }),
    );
    renderApp('/system');
    expect(
      await screen.findByText("Open a workspace's Posts page to see what failed and why."),
    ).toBeInTheDocument();
  });

  it('shows an error when the summary cannot be loaded', async () => {
    mockApi(systemRoutes(errorReply(500, 'internal_error', 'The summary is unavailable.')));
    renderApp('/system');
    expect(await screen.findByText('The summary is unavailable.')).toBeInTheDocument();
  });
});

describe('posts list', () => {
  it('shows why a variant failed and that a scheduled one is waiting to retry', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/posts': {
        status: 200,
        body: {
          posts: [
            postDto({
              id: 'p1',
              brandId: ALPHA,
              title: 'Failing post',
              variants: [
                variant({ status: 'failed', failureReason: 'Instagram refused the image.' }),
              ],
            }),
            postDto({
              id: 'p2',
              brandId: ALPHA,
              title: 'Retrying post',
              variants: [
                variant({
                  id: 'v2',
                  ...scheduledLater,
                  failureReason: 'Rate limited.',
                }),
              ],
            }),
            postDto({
              id: 'p3',
              brandId: ALPHA,
              title: 'Fine post',
              variants: [variant({ id: 'v3', ...scheduledLater })],
            }),
          ],
        },
      },
    });
    renderApp('/workspaces/w1/posts');
    expect(await screen.findByText('Instagram refused the image.')).toBeInTheDocument();
    expect(screen.getAllByText('Waiting to try again')).toHaveLength(1);
    expect(screen.queryByText('Rate limited.')).not.toBeInTheDocument();
  });
});
