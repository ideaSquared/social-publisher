import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { DEFAULT_POSTING_TIMES } from '@sp/contracts';
import { App } from './App.js';
import {
  brandDto,
  errorReply,
  mockApi,
  scheduleSettingsDto,
  sessionDto,
  workspaceDto,
} from './test/mockApi.js';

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
    'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto()] } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
  };
}

// A Monday well in the past, so the next days always fall inside the plan.
const PAST_MONDAY = '2020-01-06';

describe('the schedule tab', () => {
  it('is linked from the venture page only for people who manage the venture', async () => {
    mockApi({ ...workspaceRoutes(false) });
    const first = renderApp('/ventures/w1');
    await screen.findByRole('heading', { level: 1, name: 'Main workspace' });
    expect(screen.queryByRole('link', { name: 'Schedule settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Workspace' })).not.toBeInTheDocument();
    first.unmount();
    mockApi({ ...workspaceRoutes(true) });
    renderApp('/ventures/w1');
    expect(await screen.findByRole('link', { name: 'Schedule settings' })).toHaveAttribute(
      'href',
      '/ventures/w1/schedule',
    );
  });

  it('says so, without asking for the settings, when the user cannot manage', async () => {
    const { calls } = mockApi({ ...workspaceRoutes(false) });
    renderApp('/ventures/w1/schedule');
    expect(
      await screen.findByText(/You do not have permission to see or change this venture/),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.path.includes('schedule-settings'))).toBe(false);
  });

  it('explains how times are worked out, in plain words', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/schedule-settings': {
        status: 200,
        body: { settings: scheduleSettingsDto({ week1Start: PAST_MONDAY }) },
      },
    });
    renderApp('/ventures/w1/schedule');
    expect(await screen.findByText('How times are worked out')).toBeInTheDocument();
    expect(screen.getByText(/Facebook and Instagram share one set of windows/)).toBeInTheDocument();
    expect(screen.getByText(/A fixed date is never moved/)).toBeInTheDocument();
    expect(
      screen.getByText(/Europe\/London, including when the clocks change/),
    ).toBeInTheDocument();
  });

  it('shows the saved settings: the windows and limits of each platform', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/schedule-settings': {
        status: 200,
        body: { settings: scheduleSettingsDto({ week1Start: PAST_MONDAY }) },
      },
    });
    renderApp('/ventures/w1/schedule');
    const form = await screen.findByRole('form', { name: 'Schedule settings' });
    expect(within(form).getByLabelText('Week 1 starts on')).toHaveValue(PAST_MONDAY);
    const linkedin = within(form).getByRole('group', { name: 'LinkedIn' });
    expect(
      within(linkedin).getAllByRole('button', { name: /^Remove window \d for LinkedIn$/ }),
    ).toHaveLength(DEFAULT_POSTING_TIMES.linkedin.windows.length);
    expect(within(linkedin).getByLabelText('Most posts a day on one account')).toHaveValue(2);
    expect(
      within(linkedin).getByLabelText('Shortest gap between two posts on one account, in minutes'),
    ).toHaveValue(240);
    const first = within(linkedin).getByRole('group', { name: 'LinkedIn, window 1' });
    expect(within(first).getByLabelText('From')).toHaveValue('14:00');
    expect(within(first).getByLabelText('To')).toHaveValue('17:00');
    expect(within(first).getByLabelText('Preference')).toHaveValue('3');
    expect(within(first).getByLabelText('Tuesday')).toBeChecked();
    expect(within(first).getByLabelText('Monday')).not.toBeChecked();
    expect(within(form).getByRole('group', { name: 'Facebook and Instagram' })).toBeInTheDocument();
  });

  it('says where the times came from', async () => {
    const sources = {
      defaults: /These are the defaults from published studies\./,
      previous_settings: /made from your earlier first time and gap/,
      saved: /These are the times you saved\./,
    } as const;
    for (const [timesSource, text] of Object.entries(sources)) {
      mockApi({
        ...workspaceRoutes(),
        'GET /workspaces/w1/schedule-settings': {
          status: 200,
          body: {
            settings: scheduleSettingsDto({
              week1Start: PAST_MONDAY,
              timesSource: timesSource as keyof typeof sources,
            }),
          },
        },
      });
      const view = renderApp('/ventures/w1/schedule');
      expect(await screen.findByText(text)).toBeInTheDocument();
      view.unmount();
    }
  });

  it('shows which week and weekday of the plan the next days are', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/schedule-settings': {
        status: 200,
        body: { settings: scheduleSettingsDto({ week1Start: PAST_MONDAY }) },
      },
    });
    renderApp('/ventures/w1/schedule');
    const table = await screen.findByRole('table', { name: /Which week and weekday of the plan/ });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getAllByText(/^Week \d+ · /)).toHaveLength(3);
  });

  it('saves what was entered', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/schedule-settings': {
        status: 200,
        body: { settings: scheduleSettingsDto({ week1Start: PAST_MONDAY }) },
      },
      'PUT /workspaces/w1/schedule-settings': (call) => ({
        status: 200,
        body: { settings: { ...(call.body as object), workspaceId: 'w1', saved: true } },
      }),
    });
    renderApp('/ventures/w1/schedule');
    const form = await screen.findByRole('form', { name: 'Schedule settings' });
    fireEvent.change(within(form).getByLabelText('Break starts on (optional)'), {
      target: { value: '2020-02-03' },
    });
    await user.type(within(form).getByLabelText('Break length in weeks (optional)'), '2');
    const x = within(form).getByRole('group', { name: 'X' });
    fireEvent.change(
      within(x).getByLabelText('Shortest gap between two posts on one account, in minutes'),
      {
        target: { value: '90' },
      },
    );
    await user.click(within(form).getByRole('button', { name: 'Save schedule settings' }));
    expect(
      await screen.findByText(
        "Saved. No post's time was changed. Times that were already calculated, typed by hand, approved or scheduled stay as they are.",
      ),
    ).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      week1Start: PAST_MONDAY,
      breakStart: '2020-02-03',
      breakWeeks: 2,
      times: { ...DEFAULT_POSTING_TIMES, x: { ...DEFAULT_POSTING_TIMES.x, minGapMinutes: 90 } },
    });
  });

  it('refuses a week 1 that is not a Monday, without sending anything', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/schedule-settings': {
        status: 200,
        body: { settings: scheduleSettingsDto({ week1Start: PAST_MONDAY }) },
      },
    });
    renderApp('/ventures/w1/schedule');
    const form = await screen.findByRole('form', { name: 'Schedule settings' });
    fireEvent.change(within(form).getByLabelText('Week 1 starts on'), {
      target: { value: '2020-01-07' },
    });
    expect(screen.getByText('Fix the settings above to see a preview.')).toBeInTheDocument();
    expect(screen.queryByText(/^Saved\./)).not.toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Save schedule settings' }));
    expect(await within(form).findByText('This date must be a Monday.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('asks for week 1 when none has been saved, and shows a server refusal', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/schedule-settings': {
        status: 200,
        body: { settings: scheduleSettingsDto({ week1Start: null, saved: false }) },
      },
      'PUT /workspaces/w1/schedule-settings': errorReply(500, 'internal_error', 'Not now.'),
    });
    renderApp('/ventures/w1/schedule');
    const form = await screen.findByRole('form', { name: 'Schedule settings' });
    expect(within(form).getByLabelText('Week 1 starts on')).toHaveValue('');
    await user.click(within(form).getByRole('button', { name: 'Save schedule settings' }));
    expect(await within(form).findByText('Enter the Monday week 1 starts on.')).toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText('Week 1 starts on'), {
      target: { value: PAST_MONDAY },
    });
    await user.click(within(form).getByRole('button', { name: 'Save schedule settings' }));
    expect(await within(form).findByText('Not now.')).toBeInTheDocument();
  });

  it('shows a window problem at its field and sends nothing', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/schedule-settings': {
        status: 200,
        body: { settings: scheduleSettingsDto({ week1Start: PAST_MONDAY }) },
      },
    });
    renderApp('/ventures/w1/schedule');
    const form = await screen.findByRole('form', { name: 'Schedule settings' });
    const window1 = within(form).getByRole('group', { name: 'LinkedIn, window 1' });
    fireEvent.change(within(window1).getByLabelText('To'), { target: { value: '13:00' } });
    await user.click(within(form).getByRole('button', { name: 'Save schedule settings' }));
    expect(
      await within(window1).findByText('The end time must be after the start time.'),
    ).toBeInTheDocument();
    expect(within(window1).getByLabelText('To')).toHaveAttribute('aria-invalid', 'true');
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });
});
