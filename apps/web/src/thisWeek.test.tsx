import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attentionDto,
  attentionReply,
  calendarEntryDto,
  errorReply,
  mockApi,
} from './test/mockApi.js';
import { ADS, ISQ, TWO_VENTURES, currentAddress, renderApp } from './test/helpers.js';
import type { RecordedCall } from './test/mockApi.js';

// Monday 14 December 2026, midday in London.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

const routes = {
  ...TWO_VENTURES,
  'GET /calendar': { status: 200, body: { entries: [] } },
};

function failedItem(overrides: Record<string, unknown> = {}) {
  return {
    variantId: 'v1',
    postId: 'p1',
    workspaceId: ISQ,
    workspaceName: 'ideaSquared',
    brandName: 'ideaSquared',
    platform: 'x' as const,
    handle: 'ideasquaredhq',
    title: 'Studio notes',
    captionPreview: '',
    failureKind: 'rejected' as const,
    failureReason: 'X refused the post.',
    scheduledAt: '2026-12-13T10:00:00.000Z',
    ...overrides,
  };
}

/** A row's title, which is its count and its label in one bold line. */
function title(text: string) {
  return (_content: string, element: Element | null) =>
    element?.tagName === 'STRONG' && element.textContent === text;
}

function calendarRequests(calls: readonly RecordedCall[]): URLSearchParams[] {
  return calls
    .filter((call) => call.path.startsWith('/calendar?'))
    .map((call) => new URLSearchParams(call.path.split('?')[1]));
}

describe('the page', () => {
  it('has the heading, the week and the time zone said once', async () => {
    mockApi(routes);
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Inbox' })).toBeInTheDocument();
    expect(
      screen.getByText('Mon 14 Dec to Sun 20 Dec 2026. Times are in Europe/London.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inbox' })).toHaveAttribute('aria-current', 'page');
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['To approve', 'Needs you', 'Going out this week']);
    expect(
      screen.getByRole('heading', { level: 2, name: 'Going out this week' }),
    ).toBeInTheDocument();
  });

  it('asks the calendar for exactly the seven days', async () => {
    const { calls } = mockApi(routes);
    renderApp('/');
    await screen.findByRole('heading', { level: 2, name: 'Going out this week' });
    await waitFor(() => expect(calendarRequests(calls)).toHaveLength(1));
    const request = calendarRequests(calls)[0];
    expect(request?.get('from')).toBe('2026-12-14T00:00:00.000Z');
    expect(request?.get('to')).toBe('2026-12-21T00:00:00.000Z');
    expect(request?.has('workspaceId')).toBe(false);
  });
});

describe('Needs you', () => {
  it('shows nothing needing the person as a sentence', async () => {
    mockApi(routes);
    renderApp('/');
    expect(await screen.findByText('Nothing needs you.')).toBeInTheDocument();
  });

  it('names the venture when one is chosen and nothing needs the person in it', async () => {
    mockApi(routes);
    renderApp(`/?venture=${ADS}`);
    expect(await screen.findByText('Nothing needs you in AdoptDontShop.')).toBeInTheDocument();
  });

  it('shows each kind with its count, its detail and one link', async () => {
    mockApi({
      ...routes,
      'GET /attention': {
        status: 200,
        body: attentionDto({
          counts: {
            failed: 5,
            unknownResult: 2,
            accountsNeedingReconnection: 2,
            readyToPost: 8,
            awaitingApproval: 3,
            openTrends: 3,
          },
          failed: [
            failedItem({ variantId: 'v1', title: 'Studio notes' }),
            failedItem({
              variantId: 'v2',
              title: '',
              captionPreview: 'Caption start',
              platform: 'instagram',
              handle: 'ads',
              workspaceName: 'AdoptDontShop',
              failureReason: null,
            }),
            failedItem({ variantId: 'v3', title: 'Third' }),
            failedItem({ variantId: 'v4', title: 'Fourth' }),
          ],
          accountsNeedingReconnection: [
            {
              accountId: 'a1',
              workspaceId: ISQ,
              workspaceName: 'ideaSquared',
              brandName: 'ideaSquared',
              platform: 'instagram',
              handle: 'creatrgrid',
              connectionStatus: 'needs_attention',
            },
            {
              accountId: 'a2',
              workspaceId: ADS,
              workspaceName: 'AdoptDontShop',
              brandName: 'ads',
              platform: 'facebook',
              handle: 'Adopt Dont Shop',
              connectionStatus: 'needs_attention',
            },
          ],
          oldestReadyToPostAt: '2026-12-09T09:00:00.000Z',
        }),
      },
    });
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'Needs you' });
    await within(section).findByText(title('5 failed posts'));
    const titles = [...section.querySelectorAll('.needs-title strong')];
    expect(titles.map((item) => item.textContent)).toEqual([
      '5 failed posts',
      '2 posts with an unknown result',
      '2 accounts need reconnection',
      '8 ready to post',
      '3 trends to post',
    ]);
    // Failed: the first three are named, with the reason, then how many more.
    expect(within(section).getByRole('link', { name: 'Studio notes' })).toHaveAttribute(
      'href',
      '/posts/p1',
    );
    expect(
      within(section).getAllByText(/on X @ideasquaredhq \(ideaSquared\)\. X refused the post\./),
    ).toHaveLength(2);
    expect(within(section).getByText(/Caption start/)).toBeInTheDocument();
    expect(within(section).getByText(/No reason was given\./)).toBeInTheDocument();
    expect(within(section).queryByRole('link', { name: 'Fourth' })).not.toBeInTheDocument();
    expect(within(section).getByText('2 more are in the list.')).toBeInTheDocument();
    // Unknown result.
    expect(
      within(section).getByText(
        'The platform did not say whether these went out. Check each account before trying again.',
      ),
    ).toBeInTheDocument();
    // Reconnection names the accounts.
    expect(
      within(section).getByText(
        'Instagram @creatrgrid (ideaSquared), Facebook Adopt Dont Shop (AdoptDontShop).',
      ),
    ).toBeInTheDocument();
    // Ready to post: the oldest date and how overdue it is.
    expect(
      within(section).getByText('Oldest was due 9 Dec 2026 (5 days overdue).'),
    ).toBeInTheDocument();
    // One link each.
    const links = within(section)
      .getAllByRole('link')
      .filter((link) => link.classList.contains('needs-link'))
      .map((link) => [link.textContent, link.getAttribute('href')]);
    expect(links).toEqual([
      ['Show failed posts', '/posts?filter=failed'],
      ['Show posts with an unknown result', '/posts?filter=unknown_result'],
      ['Show these accounts', '/accounts?status=needs_attention'],
      ['Open Ready to post', '/ready-to-post'],
      ['Open Trends', '/trends'],
    ]);
  });

  it('words the counts of one correctly', async () => {
    mockApi({
      ...routes,
      'GET /attention': {
        status: 200,
        body: attentionDto({
          counts: {
            failed: 1,
            unknownResult: 1,
            accountsNeedingReconnection: 1,
            readyToPost: 1,
            awaitingApproval: 1,
            openTrends: 1,
          },
          failed: [failedItem()],
          accountsNeedingReconnection: [
            {
              accountId: 'a1',
              workspaceId: ISQ,
              workspaceName: 'ideaSquared',
              brandName: 'b',
              platform: 'instagram',
              handle: 'x',
              connectionStatus: 'needs_attention',
            },
          ],
          oldestReadyToPostAt: '2026-12-13T09:00:00.000Z',
        }),
      },
    });
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'Needs you' });
    await within(section).findByText(title('1 failed post'));
    expect(within(section).getByText(title('1 post with an unknown result'))).toBeInTheDocument();
    expect(within(section).getByText(title('1 account needs reconnection'))).toBeInTheDocument();
    expect(within(section).getByText(title('1 ready to post'))).toBeInTheDocument();
    expect(within(section).getByText(title('1 trend to post'))).toBeInTheDocument();
    expect(
      within(section).getByText('Oldest was due 13 Dec 2026 (1 day overdue).'),
    ).toBeInTheDocument();
  });

  it('does not say overdue for something due today, and hides rows whose count is 0', async () => {
    mockApi({
      ...routes,
      'GET /attention': {
        status: 200,
        body: attentionDto({
          counts: {
            failed: 0,
            unknownResult: 0,
            accountsNeedingReconnection: 0,
            readyToPost: 2,
            awaitingApproval: 0,
          },
          oldestReadyToPostAt: '2026-12-14T08:00:00.000Z',
        }),
      },
    });
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'Needs you' });
    await within(section).findByText(title('2 ready to post'));
    expect(within(section).getByText('Oldest was due 14 Dec 2026.')).toBeInTheDocument();
    expect(within(section).getAllByRole('listitem')).toHaveLength(1);
    expect(within(section).queryByText(/failed/)).not.toBeInTheDocument();
    expect(screen.queryByText('Nothing needs you.')).not.toBeInTheDocument();
  });

  it('marks failures with a word as well as colour, and lists problems first', async () => {
    mockApi({
      ...routes,
      'GET /attention': {
        status: 200,
        body: attentionDto({
          counts: {
            failed: 1,
            unknownResult: 1,
            accountsNeedingReconnection: 1,
            readyToPost: 1,
            awaitingApproval: 1,
            openTrends: 1,
          },
          failed: [failedItem()],
        }),
      },
    });
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'Needs you' });
    await within(section).findByText(title('1 failed post'));
    const markers = [...section.querySelectorAll('.needs-row')].map(
      (item) => item.querySelector('.status-chip')?.textContent ?? null,
    );
    expect(markers).toEqual(['Failed', 'Unknown result', 'Reconnect', null, null]);
  });

  it('shows what needs the venture chosen, and asks the API for it', async () => {
    const { calls } = mockApi({
      ...routes,
      'GET /attention': (call) =>
        call.path.includes(ADS)
          ? attentionReply({ readyToPost: 3 })
          : attentionReply({ readyToPost: 9 }),
    });
    renderApp(`/?venture=${ADS}`);
    await screen.findByText(title('3 ready to post'));
    expect(calls.some((call) => call.path === `/attention?workspaceId=${ADS}`)).toBe(true);
    expect(calls.some((call) => call.path === '/attention')).toBe(false);
  });

  it('shows an error for Needs you and still shows the week', async () => {
    mockApi({
      ...routes,
      'GET /attention': errorReply(500, 'internal_error', 'Attention is not available.'),
      'GET /calendar': {
        status: 200,
        body: {
          entries: [
            calendarEntryDto({ postId: 'p1', title: 'Still here', at: '2026-12-15T09:00:00.000Z' }),
          ],
        },
      },
    });
    renderApp('/');
    expect(await screen.findByText('Attention is not available.')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Still here' })).toBeInTheDocument();
  });
});

describe('Going out this week', () => {
  it('lists every day, says when a day is empty and offers New post', async () => {
    mockApi({
      ...routes,
      'GET /calendar': {
        status: 200,
        body: {
          entries: [
            calendarEntryDto({
              postId: 'p1',
              title: 'Wednesday post',
              at: '2026-12-16T09:30:00.000Z',
            }),
          ],
        },
      },
    });
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'Going out this week' });
    await within(section).findByRole('link', { name: 'Wednesday post' });
    expect(
      within(section)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([
      'Today, Mon 14 Dec',
      'Tue 15 Dec',
      'Wed 16 Dec',
      'Thu 17 Dec',
      'Fri 18 Dec',
      'Sat 19 Dec',
      'Sun 20 Dec',
    ]);
    expect(within(section).getAllByText(/Nothing scheduled\./)).toHaveLength(6);
    const newPost = within(section).getAllByRole('link', { name: 'New post' });
    expect(newPost).toHaveLength(6);
    expect(newPost[0]).toHaveAttribute('href', '/posts/new');
  });

  it('shows one row per post with its time, title link, venture, platforms and one status', async () => {
    const entries = [
      calendarEntryDto({
        variantId: 'v1',
        postId: 'p1',
        workspaceId: ISQ,
        workspaceName: 'ideaSquared',
        title: 'Studio notes',
        platform: 'instagram',
        status: 'scheduled',
        at: '2026-12-16T09:00:00.000Z',
      }),
      calendarEntryDto({
        variantId: 'v2',
        postId: 'p1',
        workspaceId: ISQ,
        workspaceName: 'ideaSquared',
        title: 'Studio notes',
        platform: 'linkedin',
        status: 'scheduled',
        at: '2026-12-16T09:00:00.000Z',
      }),
      calendarEntryDto({
        variantId: 'v3',
        postId: 'p1',
        workspaceId: ISQ,
        workspaceName: 'ideaSquared',
        title: 'Studio notes',
        platform: 'x',
        status: 'failed',
        at: '2026-12-16T10:30:00.000Z',
      }),
      calendarEntryDto({
        variantId: 'v4',
        postId: 'p1',
        workspaceId: ISQ,
        workspaceName: 'ideaSquared',
        title: 'Studio notes',
        platform: 'facebook',
        status: 'scheduled',
        at: '2026-12-16T09:00:00.000Z',
      }),
      calendarEntryDto({
        variantId: 'v5',
        postId: 'p2',
        workspaceId: ADS,
        workspaceName: 'AdoptDontShop',
        title: 'Rescue',
        platform: 'instagram',
        status: 'scheduled',
        at: '2026-12-15T10:00:00.000Z',
      }),
    ];
    mockApi({ ...routes, 'GET /calendar': { status: 200, body: { entries } } });
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'Going out this week' });
    await within(section).findByRole('link', { name: 'Studio notes' });
    const rows = within(section)
      .getAllByRole('listitem')
      .filter((item) => item.classList.contains('week-row'));
    expect(rows).toHaveLength(2);
    const studio = rows.find((row) => within(row).queryByRole('link', { name: 'Studio notes' }));
    expect(studio).toBeDefined();
    const row = within(studio as HTMLElement);
    expect(row.getByRole('link', { name: 'Studio notes' })).toHaveAttribute('href', '/posts/p1');
    expect(row.getByText('09:00')).toBeInTheDocument();
    expect(row.getByText(/ideaSquared · Other accounts at 10:30/)).toBeInTheDocument();
    expect(row.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Instagram',
      'LinkedIn',
      'Facebook',
      'X',
    ]);
    expect(studio).toHaveTextContent('Failed, 1 of 4 accounts');
    expect(studio?.querySelector('.status-chip')).toHaveTextContent('Failed');
    const rescue = rows.find((item) => within(item).queryByRole('link', { name: 'Rescue' }));
    expect(rescue).toHaveTextContent('10:00');
    expect(rescue).toHaveTextContent('Scheduled');
    expect(rescue).not.toHaveTextContent('of 1');
  });

  it('shows one status when every account has the same', async () => {
    mockApi({
      ...routes,
      'GET /calendar': {
        status: 200,
        body: {
          entries: [
            calendarEntryDto({
              variantId: 'v1',
              postId: 'p1',
              platform: 'instagram',
              status: 'scheduled',
              at: '2026-12-16T09:00:00.000Z',
            }),
            calendarEntryDto({
              variantId: 'v2',
              postId: 'p1',
              platform: 'x',
              status: 'scheduled',
              at: '2026-12-16T09:00:00.000Z',
            }),
          ],
        },
      },
    });
    renderApp('/');
    const link = await screen.findByRole('link', { name: 'Launch post' });
    const row = link.closest('li') as HTMLElement;
    expect(row).toHaveTextContent('Scheduled');
    expect(row).not.toHaveTextContent('accounts');
  });

  it('marks a post that waits for approval as not scheduled yet', async () => {
    mockApi({
      ...routes,
      'GET /calendar': {
        status: 200,
        body: {
          entries: [
            calendarEntryDto({
              postId: 'p1',
              title: 'Held post',
              status: 'draft',
              approvalState: 'awaiting_approval',
              at: '2026-12-17T08:00:00.000Z',
            }),
          ],
        },
      },
    });
    renderApp('/');
    const row = (await screen.findByRole('link', { name: 'Held post' })).closest(
      'li',
    ) as HTMLElement;
    expect(row).toHaveTextContent('Needs approval, not scheduled yet');
  });

  it('hides the venture name when a venture is chosen and uses its time zone', async () => {
    const { calls } = mockApi({
      ...routes,
      'GET /calendar': {
        status: 200,
        body: {
          entries: [
            calendarEntryDto({
              postId: 'p1',
              workspaceId: ADS,
              workspaceName: 'AdoptDontShop',
              title: 'Evening',
              at: '2026-12-16T02:30:00.000Z',
            }),
          ],
        },
      },
    });
    renderApp(`/?venture=${ADS}`);
    expect(
      await screen.findByText('Mon 14 Dec to Sun 20 Dec 2026. Times are in America/New_York.'),
    ).toBeInTheDocument();
    const row = (await screen.findByRole('link', { name: 'Evening' })).closest('li') as HTMLElement;
    // 02:30 UTC is 21:30 on the 15th in New York.
    expect(row).toHaveTextContent('21:30');
    expect(row).not.toHaveTextContent('AdoptDontShop');
    expect(calendarRequests(calls)[0]?.get('workspaceId')).toBe(ADS);
    expect(calendarRequests(calls)[0]?.get('from')).toBe('2026-12-14T05:00:00.000Z');
  });

  it('shows an error here and keeps Needs you', async () => {
    mockApi({
      ...routes,
      'GET /attention': attentionReply({ readyToPost: 1 }),
      'GET /calendar': errorReply(500, 'internal_error', 'The calendar is not available.'),
    });
    renderApp('/');
    expect(await screen.findByText('The calendar is not available.')).toBeInTheDocument();
    expect(await screen.findByText(title('1 ready to post'))).toBeInTheDocument();
  });
});

describe('moving between weeks', () => {
  it('moves a week at a time, keeps the week in the address and goes back to this week', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes);
    renderApp('/');
    await screen.findByText('Mon 14 Dec to Sun 20 Dec 2026. Times are in Europe/London.');
    await user.click(screen.getByRole('button', { name: 'Next week' }));
    expect(currentAddress()).toBe('/?week=2026-12-21');
    expect(
      await screen.findByText('Mon 21 Dec to Sun 27 Dec 2026. Times are in Europe/London.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Going out in the week of Mon 21 Dec' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Today,/)).not.toBeInTheDocument();
    await waitFor(() =>
      expect(calendarRequests(calls).at(-1)?.get('from')).toBe('2026-12-21T00:00:00.000Z'),
    );

    await user.click(screen.getByRole('button', { name: 'Previous week' }));
    await user.click(screen.getByRole('button', { name: 'Previous week' }));
    expect(currentAddress()).toBe('/?week=2026-12-07');
    await screen.findByText('Mon 7 Dec to Sun 13 Dec 2026. Times are in Europe/London.');

    await user.click(screen.getByRole('button', { name: 'This week' }));
    expect(currentAddress()).toBe('/');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Going out this week' }),
    ).toBeInTheDocument();
  });

  it('opens the week in the address, whichever day of it is given', async () => {
    mockApi(routes);
    renderApp('/?week=2027-01-01');
    expect(
      await screen.findByText('Mon 28 Dec 2026 to Sun 3 Jan 2027. Times are in Europe/London.'),
    ).toBeInTheDocument();
  });

  it('ignores a week that is not a date', async () => {
    mockApi(routes);
    renderApp('/?week=soon');
    expect(
      await screen.findByText('Mon 14 Dec to Sun 20 Dec 2026. Times are in Europe/London.'),
    ).toBeInTheDocument();
  });

  it('leaves Needs you alone when the week changes', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ ...routes, 'GET /attention': attentionReply({ readyToPost: 2 }) });
    renderApp('/');
    await screen.findByText(title('2 ready to post'));
    const before = calls.filter((call) => call.path.startsWith('/attention')).length;
    await user.click(screen.getByRole('button', { name: 'Next week' }));
    await act(async () => undefined);
    expect(calls.filter((call) => call.path.startsWith('/attention')).length).toBe(before);
    expect(screen.getByText(title('2 ready to post'))).toBeInTheDocument();
  });
});

describe('a post with a video', () => {
  it('shows the video marker in its row, and no marker for a post without one', async () => {
    mockApi({
      ...routes,
      'GET /calendar': {
        status: 200,
        body: {
          entries: [
            calendarEntryDto({
              variantId: 'v10',
              postId: 'p10',
              title: 'A reel',
              workspaceId: ISQ,
              platform: 'instagram',
              at: '2026-12-15T09:00:00.000Z',
              hasVideo: true,
              format: 'video',
              imageUrl: '/media/ws/cover.jpg',
            }),
            calendarEntryDto({
              variantId: 'v11',
              postId: 'p11',
              title: 'A plain post',
              workspaceId: ISQ,
              platform: 'x',
              at: '2026-12-15T10:00:00.000Z',
            }),
          ],
        },
      },
    });
    renderApp('/');
    const going = (await screen.findByRole('heading', { level: 2, name: 'Going out this week' }))
      .parentElement;
    expect(going).not.toBeNull();
    const reel = (await within(going as HTMLElement).findByText('A reel')).closest('li');
    expect(within(reel as HTMLElement).getByText('Video')).toBeInTheDocument();
    const plain = within(going as HTMLElement)
      .getByText('A plain post')
      .closest('li');
    expect(within(plain as HTMLElement).queryByText('Video')).not.toBeInTheDocument();
  });
});
