import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { handledOutsideLabel, handledOutsideSentence } from './format.js';
import { groupEntriesByPost } from './thisWeek.js';
import {
  accountDto,
  attentionReply,
  brandDto,
  calendarEntryDto,
  mockApi,
  postDto,
  postListItemDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';
import { ISQ, TWO_VENTURES, currentAddress, renderApp } from './test/helpers.js';

/**
 * Accounts the import API recorded as already posted, or scheduled, on the platform itself.
 * "Now" is Monday 14 December 2026, 12:00 UTC.
 */
const PAST = '2026-11-30T12:00:00.000Z';
const FUTURE = '2026-12-21T09:30:00.000Z';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the words', () => {
  it('says posted by hand once the time has come, and scheduled outside the app before', () => {
    const now = new Date('2026-12-14T12:00:00.000Z');
    expect(handledOutsideLabel(PAST, now)).toBe('Posted by hand (from the sheet)');
    expect(handledOutsideLabel(FUTURE, now)).toBe('Scheduled outside the app');
    expect(handledOutsideSentence(PAST, 'Europe/London', now)).toBe(
      'Posted by hand (from the sheet)',
    );
    expect(handledOutsideSentence(FUTURE, 'Europe/London', now)).toBe(
      'Scheduled outside the app for Mon 21 Dec 2026, 09:30',
    );
  });
});

describe('grouping the calendar', () => {
  it('keeps the accounts handled outside in a row of their own', () => {
    const rows = groupEntriesByPost([
      calendarEntryDto({
        variantId: 'v1',
        postId: 'p1',
        status: 'published',
        at: PAST,
        handledOutside: true,
        approvalState: 'awaiting_approval',
      }),
      calendarEntryDto({
        variantId: 'v2',
        postId: 'p1',
        platform: 'x',
        status: 'draft',
        at: FUTURE,
        approvalState: 'awaiting_approval',
      }),
    ]);
    expect(rows.map((row) => [row.outside, row.awaitingApproval, row.at])).toEqual([
      [true, false, PAST],
      [false, true, FUTURE],
    ]);
  });
});

describe('the calendar', () => {
  it('labels a handled account and does not call it published or waiting for approval', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /workspaces': { status: 200, body: { workspaces: [workspaceDto({ id: ISQ })] } },
      'GET /attention': attentionReply({}),
      'GET /calendar': {
        status: 200,
        body: {
          entries: [
            calendarEntryDto({
              variantId: 'v1',
              postId: 'p1',
              title: 'Old post',
              status: 'published',
              at: '2026-12-14T09:00:00.000Z',
              handledOutside: true,
            }),
            calendarEntryDto({
              variantId: 'v2',
              postId: 'p2',
              title: 'Booked on LinkedIn',
              platform: 'linkedin',
              status: 'published',
              at: '2026-12-16T09:00:00.000Z',
              handledOutside: true,
            }),
          ],
        },
      },
    });
    renderApp('/calendar?view=week&date=2026-12-14');
    const past = await screen.findByRole('link', { name: /Old post/ });
    expect(past).toHaveClass('post-box-outside');
    expect(within(past).getByText('Posted by hand (from the sheet)')).toBeInTheDocument();
    const later = screen.getByRole('link', { name: /Booked on LinkedIn/ });
    expect(within(later).getByText('Scheduled outside the app')).toBeInTheDocument();
    expect(screen.queryByText('Published')).not.toBeInTheDocument();
    expect(document.querySelector('.approval-awaiting_approval')).toBeNull();
  });
});

describe('the Posts page', () => {
  const history = postListItemDto({
    id: 'p-old',
    title: 'Spark video',
    workspaceId: ISQ,
    variants: [
      variantDto({
        id: 'v-old',
        status: 'published',
        publishedAt: PAST,
        handledOutside: true,
        publishMode: 'manual',
      }),
    ],
  });

  it('labels a handled account, and asks for past posts only when the box is ticked', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...TWO_VENTURES,
      'GET /posts': (call) =>
        call.path.includes('includePast=true')
          ? { status: 200, body: { posts: [history], hiddenPast: 0 } }
          : { status: 200, body: { posts: [], hiddenPast: 212 } },
    });
    renderApp('/posts');
    expect(
      await screen.findByText(
        '212 past posts are hidden: they were posted by hand outside the app, before today.',
        { exact: false },
      ),
    ).toBeInTheDocument();
    // Hiding history is not the same as having no posts.
    expect(screen.queryByText('There are no posts yet.')).not.toBeInTheDocument();
    const box = screen.getByRole('checkbox', { name: 'Show past posts' });
    expect(box).not.toBeChecked();

    await user.click(box);
    const link = await screen.findByRole('link', { name: 'Spark video' });
    expect(currentAddress()).toBe('/posts?past=1');
    const item = link.closest('li') as HTMLElement;
    expect(within(item).getByText('Posted by hand (from the sheet)')).toBeInTheDocument();
    expect(within(item).queryByText('Published')).not.toBeInTheDocument();
    expect(calls.filter((call) => call.path.startsWith('/posts')).map((call) => call.path)).toEqual(
      ['/posts', '/posts?includePast=true'],
    );
  });

  it('keeps past posts shown when the other filters are cleared', async () => {
    const user = userEvent.setup();
    mockApi({
      ...TWO_VENTURES,
      'GET /posts': { status: 200, body: { posts: [history], hiddenPast: 0 } },
    });
    renderApp('/posts?past=1&q=nothing');
    await screen.findByText('No posts match these filters.');
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('link', { name: 'Spark video' })).toBeInTheDocument();
    expect(currentAddress()).toBe('/posts?past=1');
  });
});

describe('the post page', () => {
  const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
  const IG = '9a1d2c3e-1111-4222-8333-444455556601';
  const workspaceRoutes = {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /attention': attentionReply({}),
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
    'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto({ id: ALPHA })] } },
    'GET /workspaces/w1/accounts': {
      status: 200,
      body: { accounts: [accountDto({ id: IG, brandId: ALPHA, platform: 'instagram' })] },
    },
  };
  const variant = (overrides: Parameters<typeof variantDto>[0]) =>
    variantDto({
      id: 'v1',
      socialAccountId: IG,
      platform: 'instagram',
      handle: 'alpha_ig',
      status: 'published',
      handledOutside: true,
      publishMode: 'manual',
      ...overrides,
    });

  it('says it was posted by hand outside the app, and Undo hands it back to the app', async () => {
    const user = userEvent.setup();
    const back = postDto({
      brandId: ALPHA,
      approvalState: 'awaiting_approval',
      variants: [variant({ status: 'draft', handledOutside: false, publishMode: 'automatic' })],
    });
    mockApi({
      ...workspaceRoutes,
      'GET /posts/p1': {
        status: 200,
        body: { post: postDto({ brandId: ALPHA, variants: [variant({ publishedAt: PAST })] }) },
      },
      'POST /variants/v1/undo-posted': { status: 200, body: { post: back } },
    });
    render(
      <MemoryRouter initialEntries={['/posts/p1']}>
        <App />
      </MemoryRouter>,
    );
    const row = await screen.findByRole('group', { name: 'Instagram @alpha_ig' });
    expect(row.querySelector('.status-chip')).toHaveTextContent('Posted by hand (from the sheet)');
    expect(within(row).getByText('Handled outside the app')).toBeInTheDocument();
    expect(within(row).getByText('Posted by hand at')).toBeInTheDocument();
    expect(
      within(row).getByText(/the app will not post it and it does not need approval/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish now' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Undo: let the app handle this account' }));
    await waitFor(() =>
      expect(screen.queryByText('Posted by hand (from the sheet)')).not.toBeInTheDocument(),
    );
  });

  it('says scheduled outside the app for the date when the time is ahead', async () => {
    mockApi({
      ...workspaceRoutes,
      'GET /posts/p1': {
        status: 200,
        body: { post: postDto({ brandId: ALPHA, variants: [variant({ publishedAt: FUTURE })] }) },
      },
    });
    render(
      <MemoryRouter initialEntries={['/posts/p1']}>
        <App />
      </MemoryRouter>,
    );
    const row = await screen.findByRole('group', { name: 'Instagram @alpha_ig' });
    expect(row.querySelector('.status-chip')).toHaveTextContent('Scheduled outside the app');
    expect(within(row).getByText('Scheduled outside the app for')).toBeInTheDocument();
    expect(within(row).getByText(/Mon 21 Dec 2026, 09:30/)).toBeInTheDocument();
  });
});
