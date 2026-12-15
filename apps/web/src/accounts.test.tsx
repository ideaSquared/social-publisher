import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { accountDto, accountListItemDto, brandDto, mockApi, sessionDto } from './test/mockApi.js';
import {
  ADS,
  ISQ,
  SESSION,
  TWO_VENTURES,
  accountsPageRoutes,
  currentAddress,
  renderApp,
} from './test/helpers.js';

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
  it('has three actions at the top and no longer says accounts are managed on venture pages', async () => {
    mockApi(routes());
    renderApp('/accounts');
    expect(await screen.findByRole('heading', { level: 1, name: 'Accounts' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect Meta' })).toHaveAttribute(
      'href',
      '/accounts/meta',
    );
    expect(screen.getByRole('link', { name: 'Add accounts from a list' })).toHaveAttribute(
      'href',
      '/accounts/add',
    );
    expect(screen.getByRole('button', { name: 'Add an account' })).toBeInTheDocument();
    expect(screen.queryByText(/managed on each venture/)).not.toBeInTheDocument();
  });

  it('has a Connect TikTok button that lists each TikTok account with its own connect link', async () => {
    mockApi(
      routes([
        ...accounts,
        accountListItemDto({
          id: 't1',
          workspaceId: ISQ,
          workspaceName: 'ideaSquared',
          brandName: 'Founder notes',
          platform: 'tiktok',
          handle: 'ideasquared',
          publishMode: 'manual',
          connectionStatus: 'not_connected',
        }),
      ]),
    );
    renderApp('/accounts');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Connect TikTok' }));
    const section = screen.getByRole('region', { name: 'Connect TikTok' });
    expect(within(section).getByText(/not connected\./)).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: /Connect TikTok for/ })).toHaveAttribute(
      'href',
      expect.stringContaining('/oauth/tiktok/start?accountId=t1'),
    );
  });

  it('says to add a TikTok account first when there is none', async () => {
    mockApi(routes());
    renderApp('/accounts');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Connect TikTok' }));
    const section = screen.getByRole('region', { name: 'Connect TikTok' });
    expect(within(section).getByText(/No TikTok account has been added/)).toBeInTheDocument();
  });

  it('hides the connection link from someone who does not manage the organisation', async () => {
    mockApi({
      ...routes(),
      'GET /auth/session': { status: 200, body: sessionDto('member') },
    });
    renderApp('/accounts');
    await screen.findByRole('table');
    expect(screen.queryByRole('link', { name: 'Connect Meta' })).not.toBeInTheDocument();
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
    ).toEqual([
      'Venture',
      'Brand',
      'Platform',
      'Account',
      'How it posts',
      'Status',
      'Last tested',
      'Manage',
    ]);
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
      'Not tested yet.',
      'Test Manage',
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
      'Posted by hand',
      'The app does not post here, so there is nothing to test.',
      'Manage',
    ]);
    expect(rows[2]).toHaveTextContent('Reconnection needed');
  });

  it('opens an account under its row with Manage, and Close returns focus to the button', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/accounts');
    const button = await screen.findByRole('button', { name: 'Manage Instagram @ideasquared' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    expect(currentAddress()).toBe('/accounts?account=a1');
    const panel = await screen.findByRole('region', { name: 'Instagram @ideasquared' });
    expect(panel).toHaveFocus();
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    expect(currentAddress()).toBe('/accounts');
    expect(button).toHaveFocus();
  });

  it('closes the panel with Escape', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/accounts?account=a3');
    await screen.findByRole('region', { name: 'Facebook Adopt Dont Shop' });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Facebook Adopt Dont Shop' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Manage Facebook Adopt Dont Shop' })).toHaveFocus();
  });

  it('shows an account from another venture, and says which venture it is in', async () => {
    const { calls } = mockApi({
      ...routes(),
      'GET /accounts': (call: { path: string }) => ({
        status: 200,
        body: {
          accounts: call.path.includes('workspaceId=') ? [accounts[0]] : accounts,
        },
      }),
    });
    renderApp(`/accounts?account=a3&venture=${ISQ}`);
    expect(
      await screen.findByRole('region', { name: 'Facebook Adopt Dont Shop' }),
    ).toHaveTextContent('This account is in AdoptDontShop, not in ideaSquared');
    expect(calls.some((call) => call.path === `/accounts?workspaceId=${ISQ}`)).toBe(true);
  });

  it('shows an account the status filter would hide', async () => {
    mockApi(routes());
    renderApp('/accounts?status=needs_attention&account=a1');
    expect(
      await screen.findByRole('region', { name: 'Instagram @ideasquared' }),
    ).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getAllByRole('row').slice(1)).toHaveLength(1);
  });

  it('says when the account in the address does not exist', async () => {
    mockApi(routes());
    renderApp('/accounts?account=nope');
    expect(
      await screen.findByText('This account does not exist, or you do not have access to it.'),
    ).toBeInTheDocument();
  });

  it('sends an old venture address with #account- to the account on this page', async () => {
    mockApi(routes());
    renderApp(`/ventures/${ISQ}#account-a1`);
    expect(
      await screen.findByRole('region', { name: 'Instagram @ideasquared' }),
    ).toBeInTheDocument();
    expect(currentAddress()).toBe('/accounts?account=a1');
  });

  it('labels each cell with its column, for the stacked layout on narrow screens', async () => {
    mockApi(routes());
    renderApp('/accounts');
    const row = (
      await within(await screen.findByRole('table')).findAllByRole('row')
    )[1] as HTMLElement;
    expect(
      Array.from(row.querySelectorAll('[data-label]')).map((cell) =>
        cell.getAttribute('data-label'),
      ),
    ).toEqual(['Venture', 'Brand', 'Platform', 'Account', 'How it posts', 'Status', 'Last tested']);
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

describe('adding one account on the Accounts page', () => {
  const two = [
    brandDto({ id: 'b1', name: 'Alpha' }),
    brandDto({ id: 'b2', name: 'Beta', slug: 'beta' }),
  ];
  const base = {
    ...accountsPageRoutes([], { brands: two }),
  };

  it('does not choose a brand when the venture has several, and asks for one', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ ...SESSION, ...base });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    const brand = await within(form).findByLabelText('Brand');
    expect(brand).toHaveValue('');
    await user.type(within(form).getByLabelText('Handle'), 'alpha');
    await user.click(within(form).getByRole('button', { name: 'Add account' }));
    expect(await within(form).findByText('Choose a brand.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('adds to the chosen brand and puts the account in the table', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...SESSION,
      ...base,
      'POST /brands/b2/accounts': {
        status: 201,
        body: {
          account: accountDto({ id: 'n1', brandId: 'b2', brandName: 'Beta', handle: 'beta_ig' }),
        },
      },
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    await user.selectOptions(await within(form).findByLabelText('Brand'), 'b2');
    await user.type(within(form).getByLabelText('Handle'), '@beta_ig');
    await user.click(within(form).getByRole('button', { name: 'Add account' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Account Instagram @beta_ig added.',
    );
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      platform: 'instagram',
      handle: 'beta_ig',
    });
    expect(screen.getByRole('button', { name: 'Manage Instagram @beta_ig' })).toBeInTheDocument();
  });

  it('starts with the chosen venture', async () => {
    const user = userEvent.setup();
    mockApi({
      ...TWO_VENTURES,
      'GET /accounts': { status: 200, body: { accounts: [] } },
      [`GET /workspaces/${ADS}/brands`]: { status: 200, body: { brands: [] } },
    });
    renderApp(`/accounts?venture=${ADS}`);
    await user.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    expect(within(form).getByLabelText('Venture')).toHaveValue(ADS);
    expect(await screen.findByText(/AdoptDontShop has no brands yet/)).toBeInTheDocument();
  });
});
