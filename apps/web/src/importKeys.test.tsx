import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { ImportKeyDto } from '@sp/contracts';
import { App } from './App.js';
import { errorReply, mockApi, sessionDto } from './test/mockApi.js';

const SECRET = 'sp_import_EXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLE000';

function keyDto(overrides: Partial<ImportKeyDto> = {}): ImportKeyDto {
  return {
    id: 'k1',
    organisationId: 'o1',
    name: 'Generator on the laptop',
    prefix: 'sp_import_EXAM',
    scope: 'full',
    createdAt: '2027-01-05T09:00:00.000Z',
    createdByName: 'Sam Example',
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  };
}

function renderApp(path = '/system/import-keys') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const session = { 'GET /auth/session': { status: 200, body: sessionDto() } };

describe('the import keys page', () => {
  it('is linked from the System page', async () => {
    mockApi({
      ...session,
      'GET /health/ready': { status: 200, body: { status: 'ok', checks: {} } },
      'GET /publishing/summary': { status: 200, body: { summary: {} } },
    });
    renderApp('/system');
    const link = await screen.findByRole('link', { name: 'Import keys' });
    expect(link).toHaveAttribute('href', '/system/import-keys');
  });

  it('lists the keys with what identifies them, and never a whole key', async () => {
    mockApi({
      ...session,
      'GET /organisations/o1/import-keys': {
        status: 200,
        body: {
          keys: [
            keyDto({ lastUsedAt: '2027-02-01T10:00:00.000Z' }),
            keyDto({ id: 'k2', name: 'Old laptop', revokedAt: '2027-01-20T10:00:00.000Z' }),
          ],
        },
      },
    });
    renderApp();
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(within(rows[1] as HTMLElement).getByText('Generator on the laptop')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('sp_import_EXAM')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('1 Feb 2027')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('In use')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('Revoked 20 Jan 2027')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).queryByRole('button', { name: 'Revoke' })).toBeNull();
  });

  it('makes a key, shows it once, and then only its start', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      'GET /organisations/o1/import-keys': { status: 200, body: { keys: [] } },
      'POST /organisations/o1/import-keys': {
        status: 201,
        body: { key: keyDto({ name: 'Laptop' }), secret: SECRET },
      },
    });
    renderApp();
    expect(await screen.findByText('There are no import keys yet.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Name'), 'Laptop');
    await user.click(screen.getByRole('radio', { name: /Drafts only/ }));
    await user.click(screen.getByRole('button', { name: 'Make import key' }));

    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(screen.getByText(/the only time the whole key is shown/)).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      name: 'Laptop',
      scope: 'drafts',
    });
    expect(within(screen.getByRole('table')).getByText('Laptop')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'I have copied it' }));
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(within(screen.getByRole('table')).getByText('sp_import_EXAM')).toBeInTheDocument();
  });

  it('asks for a name before sending anything', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      'GET /organisations/o1/import-keys': { status: 200, body: { keys: [] } },
    });
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Make import key' }));
    expect(await screen.findByText('Enter a name.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('explains each scope in a line and makes the user choose one', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      'GET /organisations/o1/import-keys': { status: 200, body: { keys: [] } },
    });
    renderApp();
    const group = await screen.findByRole('group', { name: 'What the key may do' });
    const radios = within(group).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    for (const radio of radios) expect(radio).not.toBeChecked();
    expect(within(group).getByText(/cannot create posts/)).toBeInTheDocument();
    expect(within(group).getByText(/cannot write drafts/)).toBeInTheDocument();
    expect(within(group).getByText(/fully trust/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Name'), 'Laptop');
    await user.click(screen.getByRole('button', { name: 'Make import key' }));
    expect(await screen.findByText('Choose what the key may do.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('shows each key’s scope in the list', async () => {
    mockApi({
      ...session,
      'GET /organisations/o1/import-keys': {
        status: 200,
        body: {
          keys: [
            keyDto({ id: 'k1', name: 'One', scope: 'drafts' }),
            keyDto({ id: 'k2', name: 'Two', scope: 'build' }),
            keyDto({ id: 'k3', name: 'Three', scope: 'full' }),
          ],
        },
      },
    });
    renderApp();
    const table = await screen.findByRole('table');
    for (const [name, label] of [
      ['One', 'Drafts only'],
      ['Two', 'Build'],
      ['Three', 'Full'],
    ] as const) {
      const row = within(table).getByRole('row', { name: new RegExp(`^${name}\\b`) });
      expect(within(row).getByText(label)).toBeInTheDocument();
    }
  });

  it('shows the server’s reason when a key cannot be made', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      'GET /organisations/o1/import-keys': { status: 200, body: { keys: [] } },
      'POST /organisations/o1/import-keys': errorReply(
        409,
        'conflict',
        'There are already 20 keys.',
      ),
    });
    renderApp();
    await user.type(await screen.findByLabelText('Name'), 'Another');
    await user.click(screen.getByRole('radio', { name: /Build/ }));
    await user.click(screen.getByRole('button', { name: 'Make import key' }));
    expect(await screen.findByText('There are already 20 keys.')).toBeInTheDocument();
  });

  it('revokes a key after asking, and marks it revoked', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      'GET /organisations/o1/import-keys': { status: 200, body: { keys: [keyDto()] } },
      'POST /import-keys/k1/revoke': {
        status: 200,
        body: { key: keyDto({ revokedAt: '2027-03-01T10:00:00.000Z' }) },
      },
    });
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Revoke' }));
    const confirm = screen.getByRole('group', { name: 'Confirm revoking Generator on the laptop' });
    expect(within(confirm).getByText(/stops working at once/)).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Revoke key' }));
    expect(await screen.findByText('Revoked 1 Mar 2027')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/import-keys/k1/revoke')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
  });

  it('can be backed out of without revoking', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      'GET /organisations/o1/import-keys': { status: 200, body: { keys: [keyDto()] } },
    });
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Revoke' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('says so, without asking for keys, when the user is not an owner or admin', async () => {
    const { calls } = mockApi({ 'GET /auth/session': { status: 200, body: sessionDto('member') } });
    renderApp();
    expect(
      await screen.findByText('Only an organisation owner or admin can manage import keys.'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.some((call) => call.path.includes('import-keys'))).toBe(false),
    );
  });

  it('shows the error when the keys cannot be loaded', async () => {
    mockApi({
      ...session,
      'GET /organisations/o1/import-keys': errorReply(
        500,
        'internal_error',
        'Something went wrong.',
      ),
    });
    renderApp();
    expect(await screen.findByText('Something went wrong.')).toBeInTheDocument();
  });
});
