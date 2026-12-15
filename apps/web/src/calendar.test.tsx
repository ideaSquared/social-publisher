import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import type { RecordedCall } from './test/mockApi.js';
import { setViewportWidth } from './test/viewport.js';
import {
  brandDto,
  calendarEntryDto,
  errorReply,
  mockApi,
  sessionDto,
  workspaceDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const BETA = '7c1d2c3e-1111-4222-8333-444455556602';
const W1 = '3e1d2c3e-1111-4222-8333-444455556601';
const W2 = '3e1d2c3e-1111-4222-8333-444455556602';

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{`${location.pathname}${location.search}`}</p>;
}

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <LocationProbe />
    </MemoryRouter>,
  );
}

function search(): URLSearchParams {
  return new URLSearchParams(screen.getByTestId('location').textContent.split('?')[1] ?? '');
}

function calendarRequests(calls: readonly RecordedCall[]): URLSearchParams[] {
  return calls
    .filter((call) => call.method === 'GET' && call.path.startsWith('/calendar?'))
    .map((call) => new URLSearchParams(call.path.split('?')[1]));
}

function lastRequest(calls: readonly RecordedCall[]): URLSearchParams {
  const requests = calendarRequests(calls);
  const last = requests[requests.length - 1];
  if (last === undefined) throw new Error('No calendar request was made.');
  return last;
}

const session = { 'GET /auth/session': { status: 200, body: sessionDto() } };
const workspaceList = {
  'GET /workspaces': {
    status: 200,
    body: {
      workspaces: [
        workspaceDto({ id: W1, name: 'Main workspace' }),
        workspaceDto({ id: W2, name: 'Second workspace', slug: 'second' }),
      ],
    },
  },
};

function orgRoutes(entries: readonly unknown[] = []) {
  return {
    ...session,
    ...workspaceList,
    [`GET /workspaces/${W2}/brands`]: {
      status: 200,
      body: { brands: [brandDto({ id: BETA, workspaceId: W2, name: 'Beta', slug: 'beta' })] },
    },
    'GET /calendar': { status: 200, body: { entries } },
  };
}

function workspaceRoutes(entries: readonly unknown[] = [], workspace = workspaceDto({ id: W1 })) {
  return {
    ...session,
    [`GET /workspaces/${W1}`]: { status: 200, body: { workspace } },
    [`GET /workspaces/${W1}/brands`]: {
      status: 200,
      body: {
        brands: [
          brandDto({ id: ALPHA, workspaceId: W1, name: 'Alpha' }),
          brandDto({ id: BETA, workspaceId: W1, name: 'Beta', slug: 'beta' }),
        ],
      },
    },
    [`GET /workspaces/${W1}/accounts`]: { status: 200, body: { accounts: [] } },
    'GET /calendar': { status: 200, body: { entries } },
  };
}

function setNow(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

beforeEach(() => {
  setNow('2026-12-14T12:00:00.000Z');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('calendar requests', () => {
  it('requests the whole month grid for December 2026 on the organisation page', async () => {
    const { calls } = mockApi(orgRoutes());
    renderApp('/calendar?date=2026-12-14');
    expect(
      await screen.findByRole('heading', { name: 'December 2026 (Europe/London)' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(calendarRequests(calls)).toHaveLength(1));
    const request = lastRequest(calls);
    expect(request.get('from')).toBe('2026-11-30T00:00:00.000Z');
    expect(request.get('to')).toBe('2027-01-04T00:00:00.000Z');
    expect(request.has('workspaceId')).toBe(false);
    // The title is set in an effect, which can run just after the heading appears.
    await waitFor(() => expect(document.title).toBe('Calendar - Social Publisher'));
  });

  it('starts a July month at 23:00 UTC the day before, because of summer time', async () => {
    const { calls } = mockApi(orgRoutes());
    renderApp('/calendar?date=2027-07-10');
    await waitFor(() => expect(calendarRequests(calls)).toHaveLength(1));
    // The grid starts on Monday 28 June 2027, which is 00:00 BST.
    expect(lastRequest(calls).get('from')).toBe('2027-06-27T23:00:00.000Z');
    // It ends on Sunday 1 August, so the range stops at 00:00 BST on 2 August.
    expect(lastRequest(calls).get('to')).toBe('2027-08-01T23:00:00.000Z');
  });

  it('requests exactly seven days starting on Monday in the week view', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(orgRoutes());
    renderApp('/calendar?date=2026-12-16');
    await waitFor(() => expect(calendarRequests(calls)).toHaveLength(1));
    await user.click(screen.getByRole('link', { name: 'Week' }));
    await waitFor(() => expect(calendarRequests(calls)).toHaveLength(2));
    const request = lastRequest(calls);
    expect(request.get('from')).toBe('2026-12-14T00:00:00.000Z');
    expect(request.get('to')).toBe('2026-12-21T00:00:00.000Z');
    expect(search().get('view')).toBe('week');
    expect(search().get('date')).toBe('2026-12-16');
    expect(screen.getByRole('link', { name: 'Week' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('link', { name: 'Month' })).not.toHaveAttribute('aria-current');
  });

  it('adds workspaceId when a venture is chosen in the top bar and keeps the other parameters', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(orgRoutes());
    renderApp('/calendar?view=week&date=2026-12-16');
    await screen.findByRole('option', { name: 'Second workspace' });
    expect(screen.getByRole('option', { name: 'All ventures' })).toBeInTheDocument();
    // The calendar has no filter of its own for the venture: the top bar chooses it.
    expect(screen.queryByLabelText('Workspace')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Venture'), W2);
    await waitFor(() => expect(lastRequest(calls).get('workspaceId')).toBe(W2));
    expect(search().get('view')).toBe('week');
    expect(search().get('date')).toBe('2026-12-16');
    await user.selectOptions(screen.getByLabelText('Venture'), '');
    await waitFor(() => expect(lastRequest(calls).has('workspaceId')).toBe(false));
  });

  it('ignores a venture parameter that is not one of the ventures', async () => {
    const { calls } = mockApi(orgRoutes());
    renderApp('/calendar?venture=nope');
    await waitFor(() => expect(calendarRequests(calls)).toHaveLength(1));
    expect(lastRequest(calls).has('workspaceId')).toBe(false);
    expect(screen.getByLabelText('Venture')).toHaveValue('');
    await waitFor(() => expect(search().has('venture')).toBe(false));
  });
});

describe('dates and time zones', () => {
  it('places an entry on the London date, not the UTC date, and shows London time', async () => {
    mockApi(orgRoutes([calendarEntryDto({ at: '2027-07-01T23:30:00.000Z', title: 'Late post' })]));
    renderApp('/calendar?date=2027-07-10');
    const link = await screen.findByRole('link', { name: /Late post/ });
    const cell = link.closest('td');
    expect(cell).not.toBeNull();
    expect(within(cell as HTMLElement).getByText('Friday 2 July 2027')).toBeInTheDocument();
    expect(within(link).getByText('00:30')).toBeInTheDocument();
  });

  it('uses the date in London for today, even when UTC is still the day before', async () => {
    setNow('2027-07-01T23:30:00.000Z');
    mockApi(orgRoutes());
    renderApp('/calendar');
    expect(
      await screen.findByRole('heading', { name: 'July 2027 (Europe/London)' }),
    ).toBeInTheDocument();
    const marks = document.querySelectorAll('.today-mark');
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveTextContent('Today');
    expect(marks[0]?.closest('td')).toHaveTextContent('Friday 2 July 2027');
  });

  it('falls back to today when the date is not a real date', async () => {
    const { calls } = mockApi(orgRoutes());
    renderApp('/calendar?date=2026-02-30');
    expect(
      await screen.findByRole('heading', { name: 'December 2026 (Europe/London)' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(calendarRequests(calls)).toHaveLength(1));
    expect(lastRequest(calls).get('from')).toBe('2026-11-30T00:00:00.000Z');
  });

  it('falls back to today when the date is not a date at all', async () => {
    mockApi(orgRoutes());
    renderApp('/calendar?date=banana&view=week');
    expect(
      await screen.findByRole('heading', { name: '14 to 20 December 2026 (Europe/London)' }),
    ).toBeInTheDocument();
  });

  it('uses the time zone of the workspace on the workspace calendar', async () => {
    const { calls } = mockApi(
      workspaceRoutes(
        [calendarEntryDto({ workspaceId: W1, at: '2026-12-14T03:15:00.000Z' })],
        workspaceDto({ id: W1, timezone: 'America/New_York' }),
      ),
    );
    renderApp(`/workspaces/${W1}/calendar?date=2026-12-14`);
    expect(
      await screen.findByRole('heading', { name: 'December 2026 (America/New_York)' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(calendarRequests(calls)).toHaveLength(1));
    const request = lastRequest(calls);
    expect(request.get('from')).toBe('2026-11-30T05:00:00.000Z');
    expect(request.get('to')).toBe('2027-01-04T05:00:00.000Z');
    expect(request.get('workspaceId')).toBe(W1);
    // 03:15 UTC is 22:15 on the 13th in New York.
    const link = await screen.findByRole('link', { name: /Launch post/ });
    expect(within(link).getByText('22:15')).toBeInTheDocument();
    expect(link.closest('td')).toHaveTextContent('Sunday 13 December 2026');
  });
});

describe('moving around', () => {
  it('moves by month, and Next from 31 January lands in February', async () => {
    const user = userEvent.setup();
    setNow('2027-03-15T12:00:00.000Z');
    mockApi(orgRoutes());
    renderApp('/calendar?date=2027-01-31');
    await screen.findByRole('heading', { name: 'January 2027 (Europe/London)' });

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(
      await screen.findByRole('heading', { name: 'February 2027 (Europe/London)' }),
    ).toBeInTheDocument();
    expect(search().get('date')).toBe('2027-02-01');

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(
      await screen.findByRole('heading', { name: 'January 2027 (Europe/London)' }),
    ).toBeInTheDocument();
    expect(search().get('date')).toBe('2027-01-01');

    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(
      await screen.findByRole('heading', { name: 'March 2027 (Europe/London)' }),
    ).toBeInTheDocument();
    expect(search().get('date')).toBe('2027-03-15');
  });

  it('moves by week and words a week that spans two months or two years', async () => {
    const user = userEvent.setup();
    mockApi(orgRoutes());
    renderApp('/calendar?view=week&date=2026-12-14');
    await screen.findByRole('heading', { name: '14 to 20 December 2026 (Europe/London)' });

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(search().get('date')).toBe('2026-12-21');
    await screen.findByRole('heading', { name: '21 to 27 December 2026 (Europe/London)' });

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('heading', {
      name: '28 December 2026 to 3 January 2027 (Europe/London)',
    });

    for (let count = 0; count < 4; count += 1) {
      await user.click(screen.getByRole('button', { name: 'Previous' }));
    }
    await screen.findByRole('heading', {
      name: '30 November to 6 December 2026 (Europe/London)',
    });
    expect(search().get('date')).toBe('2026-11-30');

    await user.click(screen.getByRole('button', { name: 'Today' }));
    await screen.findByRole('heading', { name: '14 to 20 December 2026 (Europe/London)' });
    expect(search().get('date')).toBe('2026-12-14');
  });

  it('keeps showing the grid, with a loading status, while the next period loads', async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    let count = 0;
    mockApi({
      ...session,
      ...workspaceList,
      'GET /calendar': async () => {
        count += 1;
        if (count > 1) await new Promise<void>((resolve) => (release = resolve));
        return { status: 200, body: { entries: [] } };
      },
    });
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('table');
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Loading');
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'January 2027 (Europe/London)' })).toBeVisible();

    release?.();
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });

  it('shows the error and no grid when the calendar cannot be loaded', async () => {
    mockApi({
      ...session,
      ...workspaceList,
      'GET /calendar': errorReply(500, 'internal_error', 'The calendar broke.'),
    });
    renderApp('/calendar');
    expect(await screen.findByRole('alert')).toHaveTextContent('Error: The calendar broke.');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();
  });
});

describe('month view', () => {
  it('has a table with weekday headers, Monday first, and one cell per date', async () => {
    mockApi(orgRoutes());
    renderApp('/calendar?date=2026-12-14');
    const table = await screen.findByRole('table', { name: 'December 2026 (Europe/London)' });
    const headers = within(table).getAllByRole('columnheader');
    expect(headers).toHaveLength(7);
    expect(within(headers[0] as HTMLElement).getByText('Monday')).toBeInTheDocument();
    expect(within(headers[6] as HTMLElement).getByText('Sunday')).toBeInTheDocument();
    expect(within(table).getAllByRole('cell')).toHaveLength(35);
    expect(
      within(table).getByRole('cell', { name: /Monday 30 November 2026/ }),
    ).toBeInTheDocument();
  });

  it('shows the first four entries of a busy day and a link to that week for the rest', async () => {
    const entries = Array.from({ length: 6 }, (_, index) =>
      calendarEntryDto({
        variantId: `v${index}`,
        postId: `p${index}`,
        title: `Post ${index}`,
        at: `2026-12-15T0${index}:00:00.000Z`,
      }),
    );
    mockApi(orgRoutes(entries));
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('link', { name: /Post 0/ });
    const cell = screen.getByRole('cell', { name: /Tuesday 15 December 2026/ });
    expect(within(cell).getAllByRole('link', { name: /Post/ })).toHaveLength(4);
    const more = within(cell).getByRole('link', { name: /^2 more/ });
    const href = new URL(more.getAttribute('href') ?? '', 'http://localhost');
    expect(href.pathname).toBe('/calendar');
    expect(href.searchParams.get('view')).toBe('week');
    expect(href.searchParams.get('date')).toBe('2026-12-15');
  });

  it('shows no more-link for exactly four entries', async () => {
    const entries = Array.from({ length: 4 }, (_, index) =>
      calendarEntryDto({
        variantId: `v${index}`,
        postId: `p${index}`,
        title: `Post ${index}`,
        at: `2026-12-15T0${index}:00:00.000Z`,
      }),
    );
    mockApi(orgRoutes(entries));
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('link', { name: /Post 3/ });
    expect(screen.queryByRole('link', { name: /more/ })).not.toBeInTheDocument();
  });

  it('links a post to its page and names it with time, title, venture, platforms and status', async () => {
    mockApi(
      orgRoutes([
        calendarEntryDto({
          variantId: 'a',
          workspaceId: W2,
          postId: 'p9',
          title: 'Spring sale',
          status: 'failed',
          workspaceName: 'Second workspace',
          at: '2026-12-15T09:30:00.000Z',
        }),
        calendarEntryDto({
          variantId: 'b',
          workspaceId: W2,
          postId: 'p9',
          platform: 'x',
          status: 'scheduled',
          at: '2026-12-15T10:00:00.000Z',
        }),
      ]),
    );
    renderApp('/calendar?date=2026-12-14');
    const link = await screen.findByRole('link', { name: /Spring sale/ });
    expect(link).toHaveAttribute('href', '/posts/p9');
    expect(link).toHaveAccessibleName(
      /^09:30 Spring sale,\s*Second workspace,\s*Instagram,\s*X,\s*Failed,\s*1 of 2 accounts$/,
    );
    // Two accounts of one post are one box.
    expect(screen.getAllByRole('link', { name: /Spring sale/ })).toHaveLength(1);
  });

  it('puts a post whose accounts fall on two days in both days, with each day’s own time', async () => {
    mockApi(
      orgRoutes([
        calendarEntryDto({ variantId: 'a', postId: 'p9', at: '2026-12-15T09:00:00.000Z' }),
        calendarEntryDto({
          variantId: 'b',
          postId: 'p9',
          platform: 'x',
          at: '2026-12-16T11:00:00.000Z',
        }),
      ]),
    );
    renderApp('/calendar?date=2026-12-14');
    await screen.findAllByRole('link', { name: /Launch post/ });
    const tuesday = screen.getByRole('cell', { name: /Tuesday 15 December 2026/ });
    const wednesday = screen.getByRole('cell', { name: /Wednesday 16 December 2026/ });
    expect(within(tuesday).getByRole('link')).toHaveTextContent('09:00');
    expect(within(wednesday).getByRole('link')).toHaveTextContent('11:00');
  });

  it('names a post by its caption, or as an untitled post when it has neither', async () => {
    mockApi(
      orgRoutes([
        calendarEntryDto({
          variantId: 'a',
          postId: 'pa',
          title: '',
          captionPreview: 'Caption starts here',
          at: '2026-12-15T09:00:00.000Z',
        }),
        calendarEntryDto({
          variantId: 'b',
          postId: 'pb',
          title: '',
          captionPreview: '',
          at: '2026-12-15T10:00:00.000Z',
        }),
      ]),
    );
    renderApp('/calendar?date=2026-12-14');
    expect(await screen.findByRole('link', { name: /Caption starts here/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Untitled post/ })).toBeInTheDocument();
  });

  it('writes the venture name only when several ventures are shown, but always names it', async () => {
    mockApi(
      workspaceRoutes([calendarEntryDto({ workspaceId: W1, workspaceName: 'Main workspace' })]),
    );
    renderApp(`/workspaces/${W1}/calendar?date=2026-12-14`);
    const link = await screen.findByRole('link', { name: /Launch post/ });
    expect(link).toHaveTextContent('Scheduled');
    // One venture: its name is for screen readers only, so colour is never the only cue.
    expect(link).toHaveAccessibleName(/Launch post,\s*Main workspace,/);
    expect(within(link).getByText('Main workspace')).toHaveClass('visually-hidden');
  });

  it('shows the venture name in the box when all ventures are shown', async () => {
    mockApi(orgRoutes([calendarEntryDto({ workspaceName: 'Main workspace' })]));
    renderApp('/calendar?date=2026-12-14');
    expect(await screen.findByRole('link', { name: /Launch post/ })).toHaveTextContent(
      'Main workspace',
    );
  });
});

describe('week view', () => {
  it('lists seven days and says when a day is empty', async () => {
    mockApi(
      orgRoutes([calendarEntryDto({ title: 'With picture', at: '2026-12-16T09:30:00.000Z' })]),
    );
    renderApp('/calendar?view=week&date=2026-12-14');
    await screen.findByRole('link', { name: /With picture/ });
    const wednesday = screen.getByRole('region', { name: /Wednesday 16 December 2026/ });
    expect(within(wednesday).getByRole('link', { name: /With picture/ })).toBeInTheDocument();
    expect(screen.getAllByRole('region')).toHaveLength(7);
    expect(screen.getAllByText('Nothing scheduled.')).toHaveLength(6);
    expect(screen.getByRole('heading', { name: /Monday 14 December 2026/ })).toHaveTextContent(
      'Today',
    );
  });
});

describe('calendar on a phone', () => {
  it('shows a list of days with posts, and today, instead of the month grid', async () => {
    setViewportWidth(390);
    mockApi(
      orgRoutes([
        calendarEntryDto({ title: 'Later post', at: '2026-12-22T09:30:00.000Z' }),
        calendarEntryDto({
          variantId: 'b',
          postId: 'p2',
          title: 'Tuesday post',
          at: '2026-12-15T09:00:00.000Z',
        }),
      ]),
    );
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('link', { name: /Later post/ });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const days = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
    expect(days).toEqual([
      'Monday 14 December 2026Today',
      'Tuesday 15 December 2026',
      'Tuesday 22 December 2026',
    ]);
    expect(screen.getByText('Nothing scheduled.')).toBeInTheDocument();
  });

  it('shows the week as seven days, and the month grid again on a wide screen', async () => {
    setViewportWidth(390);
    mockApi(orgRoutes([]));
    renderApp('/calendar?view=week&date=2026-12-14');
    await screen.findByRole('heading', { name: /Monday 14 December 2026/ });
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(7);
  });

  it('draws the grid, not the list, when the window widens', async () => {
    setViewportWidth(390);
    mockApi(orgRoutes([]));
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('heading', { name: /Monday 14 December 2026/ });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    act(() => setViewportWidth(1280));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });
});

describe('calendar of one venture', () => {
  it('has no venture tabs: the venture is chosen in the top bar', async () => {
    mockApi(workspaceRoutes());
    renderApp(`/calendar?venture=${W1}`);
    await screen.findByRole('table');
    expect(screen.queryByRole('navigation', { name: 'Workspace' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Venture')).toHaveValue(W1);
    // With only one venture to see there is nothing to choose, so there are no venture chips.
    expect(screen.queryByRole('group', { name: 'Ventures' })).not.toBeInTheDocument();
  });

  it('filters by brand, and leaves New post to the top bar', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(workspaceRoutes());
    renderApp(`/workspaces/${W1}/calendar?date=2026-12-14`);
    // The old address goes to the venture's calendar.
    await waitFor(() => expect(document.title).toBe('Calendar - Social Publisher'));
    await user.selectOptions(await screen.findByLabelText('Brand'), BETA);
    await waitFor(() => expect(lastRequest(calls).get('brandId')).toBe(BETA));
    expect(lastRequest(calls).get('workspaceId')).toBe(W1);
    expect(search().get('brand')).toBe(BETA);
    expect(screen.getByRole('option', { name: 'All brands' })).toBeInTheDocument();
    const main = screen.getByRole('main');
    expect(within(main).queryByRole('link', { name: 'New post' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New post' })).toHaveAttribute('href', '/posts/new');
  });
});

describe('main navigation', () => {
  it('lists the ten sections, This week first, and marks the current one', async () => {
    mockApi(orgRoutes());
    renderApp('/calendar');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual([
      'This week',
      'Calendar',
      'Posts',
      'Drafts',
      'Needs approval',
      'Ready to post',
      'Trends',
      'Campaigns',
      'Accounts',
      'Ventures',
    ]);
    expect(within(nav).getByRole('link', { name: 'Calendar' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});
