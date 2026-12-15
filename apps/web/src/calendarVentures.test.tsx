import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fallbackVentureColour } from '@sp/contracts';
import { fitMonthCells } from './components/Calendar.js';
import type { RecordedCall } from './test/mockApi.js';
import { brandDto, calendarEntryDto, mockApi, workspaceDto } from './test/mockApi.js';
import { ADS, ISQ, SESSION, currentAddress, renderApp } from './test/helpers.js';

const CG = '3e1d2c3e-1111-4222-8333-444455556603';

const ventures = [
  workspaceDto({ id: ISQ, name: 'ideaSquared', slug: 'ideasquared', colour: '#e8911a' }),
  workspaceDto({ id: ADS, name: 'AdoptDontShop', slug: 'adoptdontshop', colour: '#dc1a45' }),
  // No colour stored: drawn with a palette colour.
  workspaceDto({ id: CG, name: 'CreatrGrid', slug: 'creatrgrid', colour: null }),
];

const entries = [
  calendarEntryDto({
    variantId: 'v1',
    postId: 'p1',
    title: 'Orange post',
    workspaceId: ISQ,
    workspaceName: 'ideaSquared',
    at: '2026-12-15T09:00:00.000Z',
  }),
  calendarEntryDto({
    variantId: 'v2',
    postId: 'p2',
    title: 'Red post',
    workspaceId: ADS,
    workspaceName: 'AdoptDontShop',
    at: '2026-12-15T10:00:00.000Z',
  }),
  calendarEntryDto({
    variantId: 'v3',
    postId: 'p3',
    title: 'Grid post',
    workspaceId: CG,
    workspaceName: 'CreatrGrid',
    at: '2026-12-16T10:00:00.000Z',
  }),
];

function routes() {
  const brands = (workspaceId: string) => ({
    status: 200,
    body: { brands: [brandDto({ workspaceId })] },
  });
  return {
    ...SESSION,
    'GET /workspaces': { status: 200, body: { workspaces: ventures } },
    [`GET /workspaces/${ISQ}/brands`]: brands(ISQ),
    [`GET /workspaces/${ADS}/brands`]: brands(ADS),
    [`GET /workspaces/${CG}/brands`]: brands(CG),
    // The API narrows to one venture when asked; the browser narrows to several.
    'GET /calendar': (call: RecordedCall) => {
      const workspaceId = new URLSearchParams(call.path.split('?')[1]).get('workspaceId');
      return {
        status: 200,
        body: {
          entries: entries.filter(
            (entry) => workspaceId === null || entry.workspaceId === workspaceId,
          ),
        },
      };
    },
  };
}

function calendarRequests(calls: readonly RecordedCall[]): URLSearchParams[] {
  return calls
    .filter((call) => call.method === 'GET' && call.path.startsWith('/calendar?'))
    .map((call) => new URLSearchParams(call.path.split('?')[1]));
}

function lastRequest(calls: readonly RecordedCall[]): URLSearchParams {
  const last = calendarRequests(calls).at(-1);
  if (last === undefined) throw new Error('No calendar request was made.');
  return last;
}

function search(): URLSearchParams {
  return new URLSearchParams(currentAddress().split('?')[1] ?? '');
}

function chips() {
  return within(screen.getByRole('group', { name: 'Ventures' }));
}

function chip(name: string): HTMLElement {
  return chips().getByRole('button', { name });
}

function pressed(): string[] {
  return chips()
    .getAllByRole('button')
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.textContent);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('venture chips on the calendar', () => {
  it('lists All ventures and each venture with its colour, all ventures shown at first', async () => {
    mockApi(routes());
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('link', { name: /Orange post/ });
    expect(
      chips()
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['All ventures', 'ideaSquared', 'AdoptDontShop', 'CreatrGrid']);
    expect(pressed()).toEqual(['All ventures']);
    for (const name of ['ideaSquared', 'AdoptDontShop', 'CreatrGrid']) {
      expect(chip(name)).toHaveAttribute('aria-pressed', 'false');
    }
    const swatch = (name: string) => chip(name).querySelector('.venture-swatch');
    expect(swatch('ideaSquared')).toHaveStyle({ '--venture': '#e8911a' });
    expect(swatch('AdoptDontShop')).toHaveStyle({ '--venture': '#dc1a45' });
    expect(swatch('CreatrGrid')).toHaveStyle({ '--venture': fallbackVentureColour(CG) });
    expect(swatch('ideaSquared')).toHaveAttribute('aria-hidden', 'true');
  });

  it('shows one venture, keeps it in the address and chooses it in the top bar', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes());
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('link', { name: /Orange post/ });
    await user.click(chip('AdoptDontShop'));
    await waitFor(() => expect(lastRequest(calls).get('workspaceId')).toBe(ADS));
    expect(search().get('ventures')).toBe(ADS);
    expect(search().get('date')).toBe('2026-12-14');
    expect(screen.getByLabelText('Venture')).toHaveValue(ADS);
    expect(pressed()).toEqual(['AdoptDontShop']);
    expect(await screen.findByRole('link', { name: /Red post/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Orange post/ })).not.toBeInTheDocument();
  });

  it('shows several ventures at once, chosen in the browser from every venture', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes());
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('link', { name: /Orange post/ });
    await user.click(chip('ideaSquared'));
    await user.click(chip('CreatrGrid'));
    await waitFor(() => expect(search().get('ventures')).toBe(`${ISQ},${CG}`));
    expect(pressed()).toEqual(['ideaSquared', 'CreatrGrid']);
    // Several ventures: "All ventures" in the top bar, and every venture asked for.
    expect(screen.getByLabelText('Venture')).toHaveValue('');
    await waitFor(() => expect(lastRequest(calls).has('workspaceId')).toBe(false));
    expect(await screen.findByRole('link', { name: /Grid post/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Orange post/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Red post/ })).not.toBeInTheDocument();
    // Taking one away leaves one venture, which the top bar then shows.
    await user.click(chip('CreatrGrid'));
    await waitFor(() => expect(search().get('ventures')).toBe(ISQ));
    expect(screen.getByLabelText('Venture')).toHaveValue(ISQ);
    // Taking the last away shows them all again.
    await user.click(chip('ideaSquared'));
    await waitFor(() => expect(search().has('ventures')).toBe(false));
    expect(pressed()).toEqual(['All ventures']);
    expect(screen.getByLabelText('Venture')).toHaveValue('');
  });

  it('treats choosing every venture as All ventures, and All ventures clears the choice', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp(`/calendar?date=2026-12-14&ventures=${ISQ},${ADS}`);
    await screen.findByRole('link', { name: /Red post/ });
    expect(pressed()).toEqual(['ideaSquared', 'AdoptDontShop']);
    await user.click(chip('CreatrGrid'));
    await waitFor(() => expect(search().has('ventures')).toBe(false));
    expect(pressed()).toEqual(['All ventures']);
    await user.click(chip('AdoptDontShop'));
    await waitFor(() => expect(search().get('ventures')).toBe(ADS));
    await user.click(chip('All ventures'));
    await waitFor(() => expect(search().has('ventures')).toBe(false));
    expect(screen.getByLabelText('Venture')).toHaveValue('');
  });

  it('reads the choice from the address and sets the top bar to match', async () => {
    mockApi(routes());
    renderApp(`/calendar?date=2026-12-14&ventures=${CG}`);
    await screen.findByRole('link', { name: /Grid post/ });
    expect(pressed()).toEqual(['CreatrGrid']);
    await waitFor(() => expect(screen.getByLabelText('Venture')).toHaveValue(CG));
  });

  it('ignores ids in the address that are not ventures the user can see', async () => {
    mockApi(routes());
    renderApp('/calendar?date=2026-12-14&ventures=nope,also-nope');
    await screen.findByRole('link', { name: /Orange post/ });
    expect(pressed()).toEqual(['All ventures']);
    await waitFor(() => expect(search().has('ventures')).toBe(false));
    expect(search().get('date')).toBe('2026-12-14');
  });

  it('starts from the top bar: a venture chosen there is the one chip pressed', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('link', { name: /Orange post/ });
    await user.selectOptions(screen.getByLabelText('Venture'), ADS);
    await waitFor(() => expect(pressed()).toEqual(['AdoptDontShop']));
    // The top bar's choice needs no parameter of its own.
    expect(search().has('ventures')).toBe(false);
  });

  it('lets the top bar replace a choice of several ventures', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp(`/calendar?date=2026-12-14&ventures=${ISQ},${ADS}`);
    await screen.findByRole('link', { name: /Red post/ });
    await user.selectOptions(screen.getByLabelText('Venture'), CG);
    await waitFor(() => expect(search().has('ventures')).toBe(false));
    expect(pressed()).toEqual(['CreatrGrid']);
    expect(screen.getByLabelText('Venture')).toHaveValue(CG);
    expect(await screen.findByRole('link', { name: /Grid post/ })).toBeInTheDocument();
  });

  it('works from the keyboard: Tab to a chip, then Space or Enter', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('link', { name: /Orange post/ });
    chip('All ventures').focus();
    await user.tab();
    expect(chip('ideaSquared')).toHaveFocus();
    await user.keyboard(' ');
    await waitFor(() => expect(search().get('ventures')).toBe(ISQ));
    expect(chip('ideaSquared')).toHaveFocus();
    await user.tab();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(search().get('ventures')).toBe(`${ISQ},${ADS}`));
  });
});

describe('venture colours on the calendar', () => {
  it('marks each post with its venture colour and names the venture', async () => {
    mockApi(routes());
    renderApp('/calendar?date=2026-12-14');
    const orange = await screen.findByRole('link', { name: /Orange post/ });
    expect(orange).toHaveStyle({ '--venture': '#e8911a' });
    expect(orange).toHaveAccessibleName(/^09:00 Orange post,\s*ideaSquared,/);
    const red = screen.getByRole('link', { name: /Red post/ });
    expect(red).toHaveStyle({ '--venture': '#dc1a45' });
    expect(red).toHaveAccessibleName(/Red post,\s*AdoptDontShop,/);
    const grid = screen.getByRole('link', { name: /Grid post/ });
    expect(grid).toHaveStyle({ '--venture': fallbackVentureColour(CG) });
    // The month grid writes the venture's letters in the box; they are not read twice.
    const letters = within(red).getByText('ADS');
    expect(letters).toHaveAttribute('aria-hidden', 'true');
  });

  it('writes the venture name in the box in the week view', async () => {
    mockApi(routes());
    renderApp('/calendar?view=week&date=2026-12-14');
    const red = await screen.findByRole('link', { name: /Red post/ });
    expect(within(red).getByText('AdoptDontShop')).toHaveClass('post-box-venture');
    expect(red).toHaveStyle({ '--venture': '#dc1a45' });
  });

  it('shows the chosen venture’s colour beside the top bar switcher', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/calendar?date=2026-12-14');
    await screen.findByRole('link', { name: /Orange post/ });
    const switcher = screen.getByLabelText('Venture').parentElement as HTMLElement;
    expect(switcher.querySelector('.venture-swatch')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Venture'), ADS);
    await waitFor(() =>
      expect(switcher.querySelector('.venture-swatch')).toHaveStyle({ '--venture': '#dc1a45' }),
    );
  });
});

describe('fitting posts in the month grid', () => {
  it('shares the height between the weeks and fits whole one-line posts', () => {
    // 600px for five weeks at 16px a rem: rows of 119px. 119 - 30 for the day = 89px; each
    // post takes 24px and a 2px gap: 3 fit, or 2 above "N more".
    expect(fitMonthCells(600, 5, 16)).toEqual({ rowHeight: 119, all: 3, withMore: 2 });
    // A tall window fits more.
    expect(fitMonthCells(900, 5, 16)).toEqual({ rowHeight: 179, all: 5, withMore: 4 });
    // However short, one post shows; nothing measured, nothing fitted.
    expect(fitMonthCells(200, 6, 16)).toEqual({ rowHeight: 32, all: 1, withMore: 1 });
    expect(fitMonthCells(0, 5, 16)).toBeUndefined();
  });
});
