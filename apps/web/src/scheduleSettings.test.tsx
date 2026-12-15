import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SLOT_RULES } from '@sp/contracts';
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

// A Monday well in the past, so the preview always falls inside the plan.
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
    expect(screen.getByText(/Facebook and Instagram share one slot/)).toBeInTheDocument();
    expect(screen.getByText(/A fixed date is never moved/)).toBeInTheDocument();
    expect(
      screen.getByText(/Europe\/London, including when the clocks change/),
    ).toBeInTheDocument();
  });

  it('shows the saved settings and a preview of the next slots from the defaults', async () => {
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
    expect(within(form).getByLabelText('LinkedIn: first post of the day')).toHaveValue('08:00');
    expect(within(form).getByLabelText('LinkedIn: gap in minutes')).toHaveValue(180);
    expect(within(form).getByLabelText('TikTok: gap in minutes')).toHaveValue(120);
    const preview = screen.getByRole('table', { name: /The first 3 places in each platform/ });
    const cells = within(preview)
      .getAllByRole('cell')
      .map((cell) => cell.textContent);
    expect(cells).toContain('08:00, 11:00, 14:00');
    expect(cells).toContain('12:30, 15:30, 18:30');
    expect(cells).toContain('12:00, 15:00, 18:00');
    expect(cells).toContain('17:00, 19:00, 21:00');
    expect(within(preview).getAllByText('Facebook and Instagram')).toHaveLength(3);
  });

  it('updates the preview as a time is changed, before anything is saved', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/schedule-settings': {
        status: 200,
        body: { settings: scheduleSettingsDto({ week1Start: PAST_MONDAY }) },
      },
    });
    renderApp('/ventures/w1/schedule');
    const input = await screen.findByLabelText('LinkedIn: first post of the day');
    fireEvent.change(input, { target: { value: '09:30' } });
    const preview = screen.getByRole('table', { name: /The first 3 places/ });
    expect(
      within(preview)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toContain('09:30, 12:30, 15:30');
    void user;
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
    fireEvent.change(within(form).getByLabelText('X: gap in minutes'), { target: { value: '90' } });
    await user.click(within(form).getByRole('button', { name: 'Save schedule settings' }));
    expect(await screen.findByText('Schedule settings saved.')).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      week1Start: PAST_MONDAY,
      breakStart: '2020-02-03',
      breakWeeks: 2,
      slots: { ...DEFAULT_SLOT_RULES, x: { firstTime: '12:30', gapMinutes: 90 } },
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
});
