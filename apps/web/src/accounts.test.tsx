import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { accountListItemDto, mockApi, sessionDto } from './test/mockApi.js';
import { ADS, ISQ, TWO_VENTURES, currentAddress, renderApp } from './test/helpers.js';

const accounts = [
  accountListItemDto({
    id: 'a1',
    workspaceId: ISQ,
    workspaceName: 'ideaSquared',
    brandName: 'Founder notes',
    platform: 'instagram',
    handle: 'ideasquared',
    publishMode: 'automatic',
    connectionStatus: 'connected',
  }),
  accountListItemDto({
    id: 'a2',
    workspaceId: ADS,
    workspaceName: 'AdoptDontShop',
    brandName: 'AdoptDontShop',
    platform: 'linkedin',
    handle: 'Adopt Dont Shop',
    publishMode: 'manual',
    connectionStatus: 'not_connected',
  }),
  accountListItemDto({
    id: 'a3',
    workspaceId: ADS,
    workspaceName: 'AdoptDontShop',
    brandName: 'AdoptDontShop',
    platform: 'facebook',
    handle: 'Adopt Dont Shop',
    publishMode: 'automatic',
    connectionStatus: 'needs_attention',
  }),
];

function routes(list = accounts) {
  return { ...TWO_VENTURES, 'GET /accounts': { status: 200, body: { accounts: list } } };
}

describe('the Accounts page', () => {
  it('has links at the top and says where single accounts are managed for now', async () => {
    mockApi(routes());
    renderApp('/accounts');
    expect(await screen.findByRole('heading', { level: 1, name: 'Accounts' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect Instagram and Facebook' })).toHaveAttribute(
      'href',
      '/accounts/meta',
    );
    expect(screen.getByRole('link', { name: 'Add accounts from a list' })).toHaveAttribute(
      'href',
      '/accounts/add',
    );
    expect(
      screen.getByText(
        "Single accounts, profile addresses and Discord webhooks are managed on each venture's page for now.",
      ),
    ).toBeInTheDocument();
  });

  it('hides the connection link from someone who does not manage the organisation', async () => {
    mockApi({
      ...routes(),
      'GET /auth/session': { status: 200, body: sessionDto('member') },
    });
    renderApp('/accounts');
    await screen.findByRole('table');
    expect(
      screen.queryByRole('link', { name: 'Connect Instagram and Facebook' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add accounts from a list' })).toBeInTheDocument();
  });

  it('shows one row per account with venture, brand, platform, account, how it posts and status', async () => {
    mockApi(routes());
    renderApp('/accounts');
    const table = await screen.findByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toEqual(['Venture', 'Brand', 'Platform', 'Account', 'How it posts', 'Status', 'Manage']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(
      within(rows[0] as HTMLElement)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual([
      'Founder notes',
      'Instagram',
      '@ideasquared',
      'The app posts',
      'Connected',
      'Manage',
    ]);
    expect(rows[0]).toHaveTextContent('ideaSquared');
    expect(
      within(rows[1] as HTMLElement)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual([
      'AdoptDontShop',
      'LinkedIn',
      '@Adopt Dont Shop',
      'You post by hand',
      'Not connected',
      'Manage',
    ]);
    expect(rows[2]).toHaveTextContent('Reconnection needed');
  });

  it('links each row to its account on the venture page', async () => {
    mockApi(routes());
    renderApp('/accounts');
    const link = await screen.findByRole('link', { name: 'Manage Instagram @ideasquared' });
    expect(link).toHaveAttribute('href', `/ventures/${ISQ}#account-a1`);
    expect(screen.getByRole('link', { name: 'Manage Facebook Adopt Dont Shop' })).toHaveAttribute(
      'href',
      `/ventures/${ADS}#account-a3`,
    );
  });

  it('keeps the table in its own labelled region, so the page does not scroll sideways', async () => {
    mockApi(routes());
    renderApp('/accounts');
    const region = await screen.findByRole('region', { name: 'Accounts table' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(within(region).getByRole('table')).toBeInTheDocument();
  });

  it('shows only accounts that need reconnection when the address says so', async () => {
    mockApi(routes());
    renderApp('/accounts?status=needs_attention');
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(1);
    expect(screen.getByLabelText('Show')).toHaveValue('needs_attention');
    expect(within(table).getByText('Reconnection needed')).toBeInTheDocument();
  });

  it('keeps the status filter in the address', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/accounts');
    await screen.findByRole('table');
    expect(
      within(screen.getByLabelText('Show'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['All accounts', 'Reconnection needed']);
    await user.selectOptions(screen.getByLabelText('Show'), 'needs_attention');
    expect(currentAddress()).toBe('/accounts?status=needs_attention');
    expect(within(screen.getByRole('table')).getAllByRole('row').slice(1)).toHaveLength(1);
    await user.selectOptions(screen.getByLabelText('Show'), '');
    expect(currentAddress()).toBe('/accounts');
    expect(within(screen.getByRole('table')).getAllByRole('row').slice(1)).toHaveLength(3);
  });

  it('says which venture has no account needing reconnection, and offers all accounts', async () => {
    const user = userEvent.setup();
    mockApi(routes([accounts[0] as (typeof accounts)[number]]));
    renderApp(`/accounts?status=needs_attention&venture=${ISQ}`);
    expect(
      await screen.findByText('No accounts need reconnection in ideaSquared.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all accounts' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('asks the API for the chosen venture only', async () => {
    const { calls } = mockApi(routes());
    renderApp(`/accounts?venture=${ADS}`);
    await screen.findByRole('table');
    expect(
      calls.filter((call) => call.path.startsWith('/accounts')).map((call) => call.path),
    ).toEqual([`/accounts?workspaceId=${ADS}`]);
  });

  it('says when there are no accounts', async () => {
    mockApi(routes([]));
    renderApp('/accounts');
    expect(await screen.findByText('There are no accounts yet.')).toBeInTheDocument();
  });
});
