import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { InstagramAccountDto, MetaOverviewDto } from '@sp/contracts';
import { App } from './App.js';
import { accountsPageRoutes } from './test/helpers.js';
import {
  accountDto,
  brandDto,
  errorReply,
  mockApi,
  sessionDto,
  workspaceDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const PAGE = 'GET /organisations/o1/instagram';

function instagramAccount(overrides: Partial<InstagramAccountDto> = {}): InstagramAccountDto {
  return {
    id: 'ig1',
    username: 'alpha_ig',
    available: true,
    unavailableSince: null,
    assignment: null,
    ...overrides,
  };
}

function overview(overrides: Partial<MetaOverviewDto> = {}): MetaOverviewDto {
  return {
    organisationId: 'o1',
    connection: {
      id: 'c1',
      state: 'connected',
      expiresAt: '2027-02-12T12:00:00.000Z',
      refreshedAt: '2026-12-14T12:00:00.000Z',
      instagramDeletion: 'unknown',
    },
    accounts: [],
    facebook: { state: 'not_checked', message: null, checkedAt: null, pages: [] },
    workspaces: [
      {
        id: 'w1',
        name: 'Main workspace',
        brands: [
          { id: 'b1', name: 'Alpha' },
          { id: 'b2', name: 'Beta' },
        ],
      },
      { id: 'w2', name: 'Second workspace', brands: [{ id: 'b3', name: 'Gamma' }] },
    ],
    ...overrides,
  };
}

const assigned = instagramAccount({
  id: 'ig1',
  username: 'alpha_ig',
  assignment: {
    accountId: 'a1',
    workspaceId: 'w1',
    workspaceName: 'Main workspace',
    brandId: 'b1',
    brandName: 'Alpha',
    connectionStatus: 'connected',
  },
});

describe('the Instagram accounts page', () => {
  it.each([
    [
      'unknown',
      /Not tried yet\. The app will try, and if Instagram refuses you delete the post there\./,
    ],
    ['works', /Works\. The app deleted an Instagram post with this login\./],
    [
      'refused',
      /Refused\. Add instagram_manage_contents to the Meta login configuration, then reconnect\./,
    ],
  ] as const)('says whether the app can delete Instagram posts: %s', async (state, expected) => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto('owner') },
      [PAGE]: {
        status: 200,
        body: {
          overview: overview({
            connection: {
              id: 'c1',
              state: 'connected',
              expiresAt: '2027-02-12T12:00:00.000Z',
              refreshedAt: '2026-12-14T12:00:00.000Z',
              instagramDeletion: state,
            },
          }),
        },
      },
    });
    renderApp('/accounts/meta');
    expect(await screen.findByText('Deleting Instagram posts')).toBeVisible();
    expect(screen.getByText(expected)).toBeVisible();
  });

  it('is linked from the Accounts page for an organisation owner or admin, and not for a member', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto('admin') },
      'GET /workspaces': { status: 200, body: { workspaces: [workspaceDto()] } },
      'GET /accounts': { status: 200, body: { accounts: [] } },
    });
    const first = renderApp('/accounts');
    expect(await screen.findByRole('link', { name: 'Connect Meta' })).toHaveAttribute(
      'href',
      '/accounts/meta',
    );
    first.unmount();
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto('member') },
      'GET /workspaces': { status: 200, body: { workspaces: [workspaceDto()] } },
      'GET /accounts': { status: 200, body: { accounts: [] } },
    });
    renderApp('/accounts');
    await screen.findByRole('heading', { name: 'Accounts' });
    expect(screen.queryByRole('link', { name: 'Connect Meta' })).not.toBeInTheDocument();
  });

  it('tells a member the page is not for them, without asking the API', async () => {
    const { calls } = mockApi({
      'GET /auth/session': { status: 200, body: sessionDto('member') },
    });
    renderApp('/accounts/meta');
    expect(await screen.findByText(/Only an organisation owner or admin/)).toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('/organisations'))).toBe(false);
  });

  it('offers to connect when nothing is connected', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview({ connection: null }) } },
    });
    renderApp('/accounts/meta');
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect Meta' })).toHaveAttribute(
      'href',
      '/api/v1/oauth/meta/start?organisationId=o1',
    );
    expect(screen.getByText(/No accounts yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh accounts' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
  });

  it('shows a working login with its expiry, and every account Meta returned', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: {
        status: 200,
        body: {
          overview: overview({
            accounts: [
              assigned,
              instagramAccount({ id: 'ig2', username: 'beta_ig' }),
              instagramAccount({
                id: 'ig3',
                username: 'old_ig',
                available: false,
                unavailableSince: '2026-12-01T00:00:00.000Z',
              }),
            ],
          }),
        },
      },
    });
    renderApp('/accounts/meta');
    expect(await screen.findByText('Meta is connected.')).toBeInTheDocument();
    expect(screen.getByText('12 Feb 2027')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reconnect Meta' })).toBeInTheDocument();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0] as HTMLElement).getByText('@alpha_ig')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText(/Main workspace, Alpha/)).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('Not used')).toBeInTheDocument();
    expect(
      within(rows[2] as HTMLElement).getByText(/No longer available from Meta since 1 Dec 2026/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save assignment for @old_ig' })).toBeDisabled();
  });

  it('asks to reconnect when Meta no longer accepts the login', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: {
        status: 200,
        body: {
          overview: overview({
            connection: {
              id: 'c1',
              state: 'needs_attention',
              expiresAt: null,
              refreshedAt: null,
              instagramDeletion: 'unknown',
            },
            accounts: [
              {
                ...assigned,
                assignment: {
                  ...(assigned.assignment as NonNullable<InstagramAccountDto['assignment']>),
                  connectionStatus: 'needs_attention',
                },
              },
            ],
          }),
        },
      },
    });
    renderApp('/accounts/meta');
    expect(await screen.findByText(/no longer accepts this login/)).toBeInTheDocument();
    expect(screen.getAllByText('Reconnection needed')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Reconnect Meta' })).toHaveAttribute(
      'href',
      '/api/v1/oauth/meta/start?organisationId=o1',
    );
    expect(screen.queryByRole('button', { name: 'Refresh accounts' })).not.toBeInTheDocument();
  });

  it('explains a deleted login, and keeps the assignments visible', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: {
        status: 200,
        body: {
          overview: overview({
            connection: {
              id: 'c1',
              state: 'not_connected',
              expiresAt: null,
              refreshedAt: null,
              instagramDeletion: 'unknown',
            },
            accounts: [assigned],
          }),
        },
      },
    });
    renderApp('/accounts/meta');
    expect(await screen.findByText(/stored login was deleted/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect Meta' })).toBeInTheDocument();
    expect(screen.getByText(/Main workspace, Alpha/)).toBeInTheDocument();
  });

  it.each([
    ['denied', /cancelled/, 'alert'],
    ['not_configured', /Meta app secret is not configured/, 'alert'],
    ['state_invalid', /not valid or had expired/, 'alert'],
    ['exchange_failed', /did not complete the login/, 'alert'],
    ['no_accounts', /did not share any Instagram/, 'alert'],
    ['connected', /login is complete/, 'status'],
  ] as const)('shows a clear message for the result %s', async (result, text, role) => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview() } },
    });
    renderApp(`/accounts/meta?meta=${result}`);
    expect(await screen.findByText(text)).toHaveAttribute('role', role);
  });

  it('ignores a result word it does not know and can dismiss one it does', async () => {
    const user = userEvent.setup();
    const routes = {
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview() } },
    };
    mockApi(routes);
    const first = renderApp('/accounts/meta?meta=<script>');
    await screen.findByRole('heading', { name: 'Meta login' });
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
    first.unmount();
    renderApp('/accounts/meta?meta=denied');
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/cancelled/)).not.toBeInTheDocument();
  });

  it('shows a message on the workspace list when the login link was not valid', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /workspaces': { status: 200, body: { workspaces: [workspaceDto()] } },
    });
    renderApp('/ventures?meta=state_invalid');
    expect(await screen.findByText(/not valid or had expired/)).toBeInTheDocument();
  });

  it('shows the server message when the page cannot be loaded', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: errorReply(403, 'forbidden', 'Only an organisation owner or admin can do that.'),
    });
    renderApp('/accounts/meta');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Only an organisation owner/);
  });
});

describe('assigning an account', () => {
  const unassigned = instagramAccount({ id: 'ig2', username: 'beta_ig' });

  function setup(extra: Record<string, unknown> = {}) {
    return mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview({ accounts: [assigned, unassigned] }) } },
      ...extra,
    } as Parameters<typeof mockApi>[0]);
  }

  it('lists the brands of the chosen workspace, and saves once both are chosen', async () => {
    const user = userEvent.setup();
    const saved = instagramAccount({
      id: 'ig2',
      username: 'beta_ig',
      assignment: {
        accountId: 'a2',
        workspaceId: 'w2',
        workspaceName: 'Second workspace',
        brandId: 'b3',
        brandName: 'Gamma',
        connectionStatus: 'connected',
      },
    });
    const { calls } = setup({
      'PUT /organisations/o1/instagram/accounts/ig2/assignment': {
        status: 200,
        body: { account: saved },
      },
    });
    renderApp('/accounts/meta');
    const save = await screen.findByRole('button', { name: 'Save assignment for @beta_ig' });
    const workspace = screen.getByLabelText('Venture for @beta_ig');
    const brand = screen.getByLabelText('Brand for @beta_ig');
    expect(brand).toBeDisabled();
    expect(save).toBeDisabled();

    await user.selectOptions(workspace, 'Second workspace');
    expect(brand).toBeEnabled();
    expect(
      within(brand)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Choose a brand', 'Gamma']);
    expect(save).toBeDisabled();
    await user.selectOptions(brand, 'Gamma');
    await user.click(save);

    expect(await screen.findByRole('status')).toHaveTextContent('@beta_ig saved.');
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      workspaceId: 'w2',
      brandId: 'b3',
    });
    expect(screen.getByText(/Second workspace, Gamma/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Do not use @beta_ig' })).toBeInTheDocument();
  });

  it('starts from the current assignment, and clears the brand when the workspace changes', async () => {
    const user = userEvent.setup();
    setup();
    renderApp('/accounts/meta');
    const workspace = await screen.findByLabelText('Venture for @alpha_ig');
    const brand = screen.getByLabelText('Brand for @alpha_ig');
    expect(workspace).toHaveValue('w1');
    expect(brand).toHaveValue('b1');
    // Nothing has changed, so there is nothing to save.
    expect(screen.getByRole('button', { name: 'Save assignment for @alpha_ig' })).toBeDisabled();
    await user.selectOptions(workspace, 'Second workspace');
    expect(brand).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Save assignment for @alpha_ig' })).toBeDisabled();
  });

  it('shows the server message when a move is refused, and leaves the row as it was', async () => {
    const user = userEvent.setup();
    setup({
      'PUT /organisations/o1/instagram/accounts/ig1/assignment': errorReply(
        409,
        'conflict',
        '@alpha_ig has 2 posts scheduled or publishing. Cancel them or wait until they have been published before you move this account.',
      ),
    });
    renderApp('/accounts/meta');
    await user.selectOptions(await screen.findByLabelText('Venture for @alpha_ig'), 'w2');
    await user.selectOptions(screen.getByLabelText('Brand for @alpha_ig'), 'Gamma');
    await user.click(screen.getByRole('button', { name: 'Save assignment for @alpha_ig' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/2 posts scheduled or publishing/);
    expect(screen.getByText(/Main workspace, Alpha/)).toBeInTheDocument();
  });

  it('stops using an account with "Do not use"', async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      'DELETE /organisations/o1/instagram/accounts/ig1/assignment': {
        status: 200,
        body: { account: instagramAccount({ id: 'ig1', username: 'alpha_ig' }) },
      },
    });
    renderApp('/accounts/meta');
    await user.click(await screen.findByRole('button', { name: 'Do not use @alpha_ig' }));
    expect(await screen.findByText('@alpha_ig is not used by any venture.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Do not use @alpha_ig' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Not used')).toHaveLength(2);
  });

  it('shows why "Do not use" was refused', async () => {
    const user = userEvent.setup();
    setup({
      'DELETE /organisations/o1/instagram/accounts/ig1/assignment': errorReply(
        409,
        'conflict',
        '@alpha_ig has 1 post scheduled or publishing.',
      ),
    });
    renderApp('/accounts/meta');
    await user.click(await screen.findByRole('button', { name: 'Do not use @alpha_ig' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('has 1 post scheduled');
    expect(screen.getByText(/Main workspace, Alpha/)).toBeInTheDocument();
  });
});

describe('refreshing and disconnecting', () => {
  it('refreshes the accounts and shows what Meta now returns', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview({ accounts: [assigned] }) } },
      'POST /organisations/o1/instagram/refresh': {
        status: 200,
        body: {
          overview: overview({
            accounts: [
              {
                ...assigned,
                available: false,
                unavailableSince: '2026-12-14T12:00:00.000Z',
                assignment: {
                  ...(assigned.assignment as NonNullable<InstagramAccountDto['assignment']>),
                  connectionStatus: 'needs_attention',
                },
              },
              instagramAccount({ id: 'ig9', username: 'new_ig' }),
            ],
          }),
        },
      },
    });
    renderApp('/accounts/meta');
    await user.click(await screen.findByRole('button', { name: 'Refresh accounts' }));
    expect(await screen.findByText('@new_ig')).toBeInTheDocument();
    expect(screen.getByText(/No longer available from Meta since 14 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByText('Reconnection needed')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/organisations/o1/instagram/refresh')).toBe(true);
  });

  it('shows why a refresh failed', async () => {
    const user = userEvent.setup();
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview({ accounts: [assigned] }) } },
      'POST /organisations/o1/instagram/refresh': errorReply(
        409,
        'conflict',
        'Meta no longer accepts the login. Reconnect Meta.',
      ),
    });
    renderApp('/accounts/meta');
    await user.click(await screen.findByRole('button', { name: 'Refresh accounts' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Reconnect Meta.');
    expect(screen.getByText('@alpha_ig')).toBeInTheDocument();
  });

  it('shows the login as needing to be made again after Meta refuses it', async () => {
    const user = userEvent.setup();
    let reads = 0;
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: () => {
        reads += 1;
        return {
          status: 200,
          body: {
            overview: overview({
              accounts: [assigned],
              ...(reads > 1
                ? {
                    connection: {
                      id: 'c1',
                      state: 'needs_attention',
                      expiresAt: '2027-02-12T12:00:00.000Z',
                      refreshedAt: '2026-12-14T12:00:00.000Z',
                      instagramDeletion: 'unknown',
                    },
                  }
                : {}),
            }),
          },
        };
      },
      'POST /organisations/o1/instagram/refresh': errorReply(
        409,
        'conflict',
        'Meta no longer accepts the login. Reconnect Meta.',
      ),
    });
    renderApp('/accounts/meta');
    await user.click(await screen.findByRole('button', { name: 'Refresh accounts' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Reconnect Meta.');
    expect(await screen.findByText(/Meta no longer accepts this login/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh accounts' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reconnect Meta' })).toBeInTheDocument();
  });

  it('asks for confirmation before disconnecting, and says what it does', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview({ accounts: [assigned] }) } },
      'DELETE /organisations/o1/instagram/connection': {
        status: 200,
        body: {
          overview: overview({
            connection: {
              id: 'c1',
              state: 'not_connected',
              expiresAt: null,
              refreshedAt: null,
              instagramDeletion: 'unknown',
            },
            accounts: [
              {
                ...assigned,
                assignment: {
                  ...(assigned.assignment as NonNullable<InstagramAccountDto['assignment']>),
                  connectionStatus: 'not_connected',
                },
              },
            ],
          }),
        },
      },
    });
    renderApp('/accounts/meta');
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    const group = screen.getByRole('group', { name: 'Confirm disconnecting Meta' });
    expect(group).toHaveTextContent(/stops publishing for all 1 assigned account/);
    await user.click(within(group).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Confirm disconnecting Meta' })).getByRole(
        'button',
        { name: 'Confirm disconnect' },
      ),
    );
    expect(await screen.findByText('Meta is not connected.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect Meta' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('group')).not.toBeInTheDocument());
  });
});

describe('the workspace page', () => {
  function workspaceRoutes(options: {
    role?: 'owner' | 'admin' | 'member';
    canManage?: boolean;
    accounts?: unknown[];
  }) {
    return {
      'GET /auth/session': { status: 200, body: sessionDto(options.role ?? 'owner') },
      'GET /workspaces/w1': {
        status: 200,
        body: { workspace: workspaceDto({ canManage: options.canManage ?? true }) },
      },
      'GET /workspaces/w1/brands': {
        status: 200,
        body: { brands: [brandDto({ id: ALPHA, name: 'Alpha' })] },
      },
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts: options.accounts ?? [] } },
    };
  }

  it('has no connect button or account picker on the venture page', async () => {
    mockApi({ ...workspaceRoutes({}), ...accountsPageRoutes([]) });
    renderApp('/ventures/w1');
    await screen.findByRole('heading', { name: 'Brands' });
    expect(screen.queryByRole('link', { name: 'Connect Meta' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('form', { name: 'Choose Instagram accounts' }),
    ).not.toBeInTheDocument();
  });

  it('shows connected with its expiry date, and a connection that needs redoing', async () => {
    const user = userEvent.setup();
    const list = [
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
    ];
    mockApi({ ...workspaceRoutes({ accounts: list }), ...accountsPageRoutes(list) });
    renderApp('/accounts');
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Manage Instagram @alpha_ig' }));
    const first = screen.getByRole('dialog', { name: 'Instagram @alpha_ig' });
    expect(within(first).getByText('Connection expires on 12 Feb 2027.')).toBeInTheDocument();
    await user.click(within(first).getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Manage Instagram @old_ig' }));
    const panel = screen.getByRole('dialog', { name: 'Instagram @old_ig' });
    expect(within(panel).getByText('Meta login expired.')).toBeInTheDocument();
    expect(within(panel).getByText('The login expired on 1 Nov 2026.')).toBeInTheDocument();
    // Connecting and disconnecting are done on the Instagram and Facebook page only.
    expect(screen.queryByRole('button', { name: /^Disconnect/ })).not.toBeInTheDocument();
    // The one step, a link to that page, is the panel's main action, as on the row.
    const reconnect = within(panel).getAllByRole('link', { name: /^Reconnect Meta/ });
    expect(reconnect).toHaveLength(1);
    expect(reconnect[0]).toHaveAttribute('href', '/accounts/meta');
    expect(reconnect[0]).toHaveClass('secondary');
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
