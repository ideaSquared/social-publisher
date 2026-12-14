import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { MetaPendingConnectionDto } from '@sp/contracts';
import { App } from './App.js';
import {
  accountDto,
  brandDto,
  errorReply,
  mockApi,
  sessionDto,
  workspaceDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const ALPHA_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556601';
const CONNECTION = '5a1d2c3e-1111-4222-8333-444455556609';

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function routes(options: {
  canManage?: boolean;
  accounts?: unknown[];
  pending?: MetaPendingConnectionDto[];
}) {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /workspaces/w1': {
      status: 200,
      body: { workspace: workspaceDto({ canManage: options.canManage ?? true }) },
    },
    'GET /workspaces/w1/brands': {
      status: 200,
      body: { brands: [brandDto({ id: ALPHA, name: 'Alpha' })] },
    },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: options.accounts ?? [] } },
    'GET /workspaces/w1/meta/pending': {
      status: 200,
      body: { connections: options.pending ?? [] },
    },
  };
}

const pendingConnection: MetaPendingConnectionDto = {
  id: CONNECTION,
  createdAt: '2026-12-14T12:00:00.000Z',
  expiresAt: '2027-02-12T12:00:00.000Z',
  accounts: [
    {
      instagramUserId: '101',
      username: 'alpha_ig',
      linkedAccountId: null,
      matchingAccountId: ALPHA_ACCOUNT,
    },
    { instagramUserId: '102', username: 'beta_ig', linkedAccountId: null, matchingAccountId: null },
  ],
};

describe('connecting Instagram', () => {
  it('offers a Connect Instagram link that starts the login for this workspace', async () => {
    mockApi(routes({}));
    renderApp('/workspaces/w1');
    const link = await screen.findByRole('link', { name: 'Connect Instagram' });
    expect(link).toHaveAttribute('href', '/api/v1/oauth/meta/start?workspaceId=w1');
  });

  it('does not offer it to someone who cannot manage the workspace', async () => {
    mockApi(routes({ canManage: false }));
    renderApp('/workspaces/w1');
    await screen.findByRole('heading', { name: 'Brands' });
    expect(screen.queryByRole('link', { name: 'Connect Instagram' })).not.toBeInTheDocument();
  });

  it.each([
    ['denied', /cancelled/, 'alert'],
    ['not_configured', /Meta app secret is not configured/, 'alert'],
    ['state_invalid', /not valid or had expired/, 'alert'],
    ['exchange_failed', /did not complete the login/, 'alert'],
    ['no_accounts', /did not share any Instagram/, 'alert'],
    ['connected', /login is complete/, 'status'],
  ] as const)('shows a clear message for the result %s', async (result, text, role) => {
    mockApi(routes({}));
    renderApp(`/workspaces/w1?meta=${result}`);
    expect(await screen.findByText(text)).toHaveAttribute('role', role);
  });

  it('ignores a result word it does not know and can dismiss one it does', async () => {
    const user = userEvent.setup();
    mockApi(routes({}));
    const first = renderApp('/workspaces/w1?meta=<script>');
    await screen.findByRole('heading', { name: 'Instagram connection' });
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
    first.unmount();
    renderApp('/workspaces/w1?meta=denied');
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/cancelled/)).not.toBeInTheDocument();
  });

  it('shows a message on the workspace list when the login link was not valid', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /workspaces': { status: 200, body: { workspaces: [workspaceDto()] } },
    });
    renderApp('/workspaces?meta=state_invalid');
    expect(await screen.findByText(/not valid or had expired/)).toBeInTheDocument();
  });
});

describe('choosing accounts', () => {
  const existing = accountDto({ id: ALPHA_ACCOUNT, brandId: ALPHA, handle: 'alpha_ig' });

  it('suggests the account with the same handle and links the choices in one request', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes({ accounts: [existing], pending: [pendingConnection] }),
      'POST /workspaces/w1/meta/link': {
        status: 200,
        body: {
          accounts: [
            {
              ...existing,
              connectionStatus: 'connected',
              connectionExpiresAt: '2027-02-12T12:00:00.000Z',
            },
            accountDto({
              id: 'new',
              brandId: ALPHA,
              handle: 'beta_ig',
              connectionStatus: 'connected',
            }),
          ],
        },
      },
    });
    renderApp('/workspaces/w1?meta=connected');
    const form = await screen.findByRole('form', { name: 'Choose Instagram accounts' });
    const alphaSelect = within(form).getByLabelText('@alpha_ig');
    const betaSelect = within(form).getByLabelText('@beta_ig');
    expect(alphaSelect).toHaveValue(`account:${ALPHA_ACCOUNT}`);
    expect(betaSelect).toHaveValue('skip');

    await user.selectOptions(betaSelect, 'Add to Alpha');
    await user.click(within(form).getByRole('button', { name: 'Save accounts' }));

    await waitFor(() =>
      expect(
        screen.queryByRole('form', { name: 'Choose Instagram accounts' }),
      ).not.toBeInTheDocument(),
    );
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      connectionId: CONNECTION,
      links: [
        { instagramUserId: '101', accountId: ALPHA_ACCOUNT },
        { instagramUserId: '102', brandId: ALPHA },
      ],
    });
    expect(await screen.findByText('Instagram @beta_ig')).toBeInTheDocument();
    expect(screen.getAllByText('Connected').length).toBeGreaterThan(0);
  });

  it('asks for a choice when everything is skipped, without calling the API', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes({ accounts: [], pending: [pendingConnection] }));
    renderApp('/workspaces/w1');
    const form = await screen.findByRole('form', { name: 'Choose Instagram accounts' });
    await user.selectOptions(within(form).getByLabelText('@alpha_ig'), 'Skip this account');
    await user.click(within(form).getByRole('button', { name: 'Save accounts' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(/at least one account/);
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('shows the server message when linking fails and keeps the form', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes({ accounts: [existing], pending: [pendingConnection] }),
      'POST /workspaces/w1/meta/link': errorReply(
        409,
        'conflict',
        'That handle is already in use.',
      ),
    });
    renderApp('/workspaces/w1');
    const form = await screen.findByRole('form', { name: 'Choose Instagram accounts' });
    await user.click(within(form).getByRole('button', { name: 'Save accounts' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'That handle is already in use.',
    );
  });

  it('can cancel a completed login', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes({ pending: [pendingConnection] }),
      [`DELETE /workspaces/w1/meta/pending/${CONNECTION}`]: { status: 204 },
    });
    renderApp('/workspaces/w1');
    const form = await screen.findByRole('form', { name: 'Choose Instagram accounts' });
    await user.click(within(form).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('form', { name: 'Choose Instagram accounts' }),
      ).not.toBeInTheDocument(),
    );
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true);
  });
});

describe('connection status', () => {
  it('shows connected with its expiry date, and a connection that needs redoing', async () => {
    mockApi(
      routes({
        accounts: [
          accountDto({
            id: 'a1',
            brandId: ALPHA,
            handle: 'alpha_ig',
            connectionStatus: 'connected',
            connectionExpiresAt: '2027-02-12T12:00:00.000Z',
          }),
          accountDto({
            id: 'a2',
            brandId: ALPHA,
            handle: 'old_ig',
            connectionStatus: 'needs_attention',
            connectionExpiresAt: '2026-11-01T00:00:00.000Z',
          }),
          accountDto({ id: 'a3', brandId: ALPHA, handle: 'new_ig' }),
        ],
      }),
    );
    renderApp('/workspaces/w1');
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('Connection expires on 12 Feb 2027.')).toBeInTheDocument();
    expect(screen.getByText('Reconnect needed')).toBeInTheDocument();
    expect(
      screen.getByText(/no longer accepts this connection.*expiry date: 1 Nov 2026/),
    ).toBeInTheDocument();
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reconnect Instagram @old_ig' })).toHaveAttribute(
      'href',
      '/api/v1/oauth/meta/start?workspaceId=w1',
    );
    expect(screen.getAllByRole('button', { name: /^Disconnect/ })).toHaveLength(2);
  });

  it('asks for confirmation before disconnecting, then shows the account as not connected', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes({
        accounts: [
          accountDto({
            id: 'a1',
            brandId: ALPHA,
            handle: 'alpha_ig',
            connectionStatus: 'connected',
          }),
        ],
      }),
      'POST /accounts/a1/disconnect': {
        status: 200,
        body: { account: accountDto({ id: 'a1', brandId: ALPHA, handle: 'alpha_ig' }) },
      },
    });
    renderApp('/workspaces/w1');
    await user.click(await screen.findByRole('button', { name: 'Disconnect Instagram @alpha_ig' }));
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    const group = screen.getByRole('group', { name: 'Confirm disconnecting Instagram @alpha_ig' });
    await user.click(within(group).getByRole('button', { name: 'Confirm disconnect' }));
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/accounts/a1/disconnect')).toBe(true);
  });

  it('shows Instagram connection as configured on the system page, from a boolean only', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /health/ready': {
        status: 200,
        body: { checks: { database: 'ok', scheduler: 'ok' }, meta: { configured: false } },
      },
      'GET /publishing/summary': {
        status: 200,
        body: { summary: { scheduled: 0, publishing: 0, published: 0, failed: 0 } },
      },
    });
    renderApp('/system');
    expect(await screen.findByText('Not configured')).toBeInTheDocument();
    expect(screen.getByText('Instagram connection')).toBeInTheDocument();
  });
});
