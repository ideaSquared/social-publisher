import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  scheduleSettingsDto,
  mockApi,
  errorReply,
  workspaceDto,
  brandDto,
} from './test/mockApi.js';
import { SESSION, renderApp } from './test/helpers.js';

describe('the login page', () => {
  it('has the forced-navy root, whatever the theme, with the mark and one signal button', async () => {
    document.documentElement.setAttribute('data-theme', 'light');
    mockApi({ 'GET /auth/session': errorReply(401, 'unauthenticated', 'Sign in.') });
    renderApp('/login');
    const heading = await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    const root = heading.closest('main');
    expect(root).toHaveClass('login-page');
    expect(
      within(root as HTMLElement).getByRole('img', { name: 'ideaSquared' }),
    ).toBeInTheDocument();
    expect(root?.querySelectorAll('.primary')).toHaveLength(1);
  });
});

describe('the import keys page', () => {
  it('has no signal-coloured button of its own, even with a key just made', async () => {
    const user = userEvent.setup();
    mockApi({
      ...SESSION,
      'GET /organisations/o1/import-keys': { status: 200, body: { keys: [] } },
      'POST /organisations/o1/import-keys': {
        status: 201,
        body: {
          key: {
            id: 'k1',
            organisationId: 'o1',
            name: 'Laptop',
            prefix: 'sp_import_A',
            scope: 'build',
            createdAt: '2027-01-05T09:00:00.000Z',
            createdByName: null,
            lastUsedAt: null,
            revokedAt: null,
          },
          secret: 'sp_import_SECRET',
        },
      },
    });
    renderApp('/system/import-keys');
    await user.type(await screen.findByLabelText('Name'), 'Laptop');
    await user.click(screen.getByRole('radio', { name: /Build/ }));
    const main = screen.getByRole('main');
    expect(main.querySelector('.primary')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Make import key' }));
    await screen.findByText('Your new import key');
    expect(main.querySelector('.primary')).toBeNull();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });
});

describe('the schedule settings page', () => {
  it('keeps both tables in their own scrolling regions', async () => {
    mockApi({
      ...SESSION,
      'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
      'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto()] } },
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
      'GET /workspaces/w1/schedule-settings': {
        status: 200,
        body: { settings: scheduleSettingsDto({ week1Start: '2020-01-06' }) },
      },
    });
    renderApp('/ventures/w1/schedule');
    await screen.findByRole('form', { name: 'Schedule settings' });
    for (const table of screen.getAllByRole('table')) {
      expect(table.closest('.table-scroll')).toHaveAttribute('tabindex', '0');
    }
    expect(screen.getAllByRole('region').length).toBeGreaterThanOrEqual(2);
  });
});
