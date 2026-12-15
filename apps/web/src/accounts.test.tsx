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
    await screen.findAllByRole('table');
    expect(screen.queryByRole('link', { name: 'Connect Meta' })).not.toBeInTheDocument();
    // Nor does the row of the account that needs reconnection offer to reconnect.
    expect(screen.queryByRole('link', { name: /^Reconnect Meta/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add accounts from a list' })).toBeInTheDocument();
  });

  it('shows one table per venture, each under a heading with its counts', async () => {
    mockApi(routes());
    renderApp('/accounts');
    const tables = await screen.findAllByRole('table');
    expect(tables).toHaveLength(2);
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
    ).toEqual(['ideaSquared — 1 account', 'AdoptDontShop — 2 accounts, 1 needs you']);
    const ads = screen.getByRole('table', { name: /^AdoptDontShop/ });
    expect(
      within(ads)
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toEqual(['Account', 'How it posts', 'Status', 'Last tested', 'Actions']);
  });

  it('shows platform, account, how it posts, status, last tested and actions in each row', async () => {
    mockApi(routes());
    renderApp('/accounts');
    const ads = await screen.findByRole('table', { name: /^AdoptDontShop/ });
    const rows = within(ads).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    // The account that needs reconnection is first, then the platform order.
    expect(rows[0]).toHaveTextContent('Facebook');
    expect(rows[0]).toHaveTextContent('Adopt Dont Shop');
    expect(rows[0]).toHaveTextContent('The app posts');
    expect(rows[0]).toHaveTextContent('Needs reconnection');
    expect(rows[0]).toHaveTextContent('Meta no longer accepts the login');
    expect(rows[0]).toHaveTextContent('Not tested');
    expect(
      within(rows[0] as HTMLElement).getByRole('link', {
        name: 'Reconnect Meta for Facebook Adopt Dont Shop',
      }),
    ).toHaveAttribute('href', '/accounts/meta');
    expect(rows[1]).toHaveTextContent('LinkedIn');
    expect(rows[1]).toHaveTextContent('You post by hand');
    expect(rows[1]).toHaveTextContent('Posted by hand');
    expect(rows[1]).toHaveTextContent('Nothing to test');
    expect(within(rows[1] as HTMLElement).getAllByRole('button')).toHaveLength(1);
    const isq = screen.getByRole('table', { name: /^ideaSquared/ });
    const row = within(isq).getAllByRole('row')[1] as HTMLElement;
    expect(row).toHaveTextContent('Connected');
    expect(
      within(row)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Test', 'Manage']);
  });

  it('shows the brand only for a venture with more than one brand', async () => {
    mockApi(
      routes([
        ...accounts,
        accountListItemDto({
          id: 'a4',
          workspaceId: ADS,
          workspaceName: 'AdoptDontShop',
          brandId: 'brand-rescues',
          brandName: 'AdoptDontShop Rescues',
          platform: 'instagram',
          handle: 'rescues',
        }),
      ]),
    );
    renderApp('/accounts');
    const ads = await screen.findByRole('table', { name: /^AdoptDontShop/ });
    expect(within(ads).getAllByText(/^Brand: /)).toHaveLength(3);
    expect(within(ads).getByText('Brand: AdoptDontShop Rescues')).toBeInTheDocument();
    expect(
      within(screen.getByRole('table', { name: /^ideaSquared/ })).queryByText(/^Brand: /),
    ).toBeNull();
  });

  it('links the account to its profile when one is known', async () => {
    mockApi(
      routes([
        accountListItemDto({
          ...(accounts[0] as (typeof accounts)[number]),
          profileUrl: 'https://www.instagram.com/ideasquared',
        }),
      ]),
    );
    renderApp('/accounts');
    const link = await screen.findByRole('link', { name: /@ideasquared/ });
    expect(link).toHaveAttribute('href', 'https://www.instagram.com/ideasquared');
    expect(link).toHaveAttribute('target', '_blank');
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
      await within((await screen.findAllByRole('table'))[0] as HTMLElement).findAllByRole('row')
    )[1] as HTMLElement;
    expect(
      Array.from(row.querySelectorAll('[data-label]')).map((cell) =>
        cell.getAttribute('data-label'),
      ),
    ).toEqual(['How it posts', 'Last tested']);
  });

  it('keeps the table roles in the markup, so the stacked layout is still a table', async () => {
    mockApi(routes());
    renderApp('/accounts');
    const table = (await screen.findAllByRole('table'))[0] as HTMLElement;
    expect(table).toHaveAttribute('role', 'table');
    expect(table.querySelectorAll('thead[role="rowgroup"], tbody[role="rowgroup"]')).toHaveLength(
      2,
    );
    expect(table.querySelectorAll('tr:not([role="row"])')).toHaveLength(0);
    expect(table.querySelectorAll('th[scope="row"][role="rowheader"]').length).toBeGreaterThan(0);
    // Nothing is in a box that scrolls sideways.
    expect(screen.queryByRole('region', { name: 'Accounts table' })).toBeNull();
    expect(table.closest('.table-scroll')).toBeNull();
  });

  it('shows only accounts that need reconnection when the address says so', async () => {
    mockApi(routes());
    renderApp('/accounts?status=needs_attention');
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(1);
    expect(within(table).getByText('Needs reconnection')).toBeInTheDocument();
    expect(
      screen.getByText('Showing only accounts that need reconnection, from the link you followed.'),
    ).toBeInTheDocument();
  });

  it('keeps the state filter in the address', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/accounts');
    await screen.findAllByRole('table');
    const filters = screen.getByRole('group', { name: 'Show' });
    expect(
      within(filters)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['All (3)', 'Needs you (1)', 'The app posts (2)', 'By hand (1)']);
    expect(within(filters).getByRole('button', { name: 'All (3)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(within(filters).getByRole('button', { name: 'Needs you (1)' }));
    expect(currentAddress()).toBe('/accounts?state=needs_you');
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(within(screen.getByRole('table')).getAllByRole('row').slice(1)).toHaveLength(1);
    expect(within(filters).getByRole('button', { name: 'Needs you (1)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(within(filters).getByRole('button', { name: 'By hand (1)' }));
    expect(currentAddress()).toBe('/accounts?state=hand');
    expect(screen.getByRole('table', { name: /^AdoptDontShop/ })).toHaveTextContent('LinkedIn');
    await user.click(within(filters).getByRole('button', { name: 'The app posts (2)' }));
    expect(currentAddress()).toBe('/accounts?state=app');
    expect(screen.getAllByRole('table')).toHaveLength(2);
    await user.click(within(filters).getByRole('button', { name: 'All (3)' }));
    expect(currentAddress()).toBe('/accounts');
  });

  it('opens with the state and platform in the address already chosen', async () => {
    mockApi(routes());
    renderApp('/accounts?state=app&platform=instagram');
    const table = await screen.findByRole('table');
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(1);
    expect(table).toHaveTextContent('@ideasquared');
    expect(screen.getByLabelText('Platform')).toHaveValue('instagram');
    expect(screen.getByText(/Showing 1\./)).toBeInTheDocument();
  });

  it('filters by platform, offering the platforms in the list in the fixed order', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/accounts');
    await screen.findAllByRole('table');
    expect(
      within(screen.getByLabelText('Platform'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['All platforms', 'Instagram', 'Facebook', 'LinkedIn']);
    await user.selectOptions(screen.getByLabelText('Platform'), 'facebook');
    expect(currentAddress()).toBe('/accounts?platform=facebook');
    expect(within(screen.getByRole('table')).getAllByRole('row').slice(1)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Show all accounts' }));
    expect(currentAddress()).toBe('/accounts');
    expect(screen.getAllByRole('table')).toHaveLength(2);
  });

  it('says when the filters leave nothing, and clears them', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/accounts?state=needs_you&platform=instagram');
    expect(await screen.findByText('No accounts match these filters.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all accounts' }));
    expect(currentAddress()).toBe('/accounts');
    expect(await screen.findAllByRole('table')).toHaveLength(2);
  });

  it('gives the summary: how many the app posts to, by hand, and that need the person', async () => {
    mockApi(routes());
    renderApp('/accounts');
    expect(
      await screen.findByText('3 accounts: 2 the app posts to, 1 posted by hand. 1 needs you.'),
    ).toBeInTheDocument();
  });

  it('says that none need the person when none do', async () => {
    mockApi(routes([accounts[0] as (typeof accounts)[number]]));
    renderApp('/accounts');
    expect(
      await screen.findByText('1 account: 1 the app posts to, 0 posted by hand. None need you.'),
    ).toBeInTheDocument();
  });

  it('puts accounts that need the person first in their venture, then the platform order', async () => {
    const mk = (id: string, platform: 'instagram' | 'facebook' | 'tiktok' | 'x' | 'discord') =>
      accountListItemDto({
        id,
        workspaceId: ADS,
        workspaceName: 'AdoptDontShop',
        brandName: 'AdoptDontShop',
        platform,
        handle: `h-${id}`,
        publishMode: platform === 'x' || platform === 'tiktok' ? 'manual' : 'automatic',
        connectionStatus: platform === 'discord' ? 'needs_attention' : 'connected',
      });
    mockApi(
      routes([
        mk('d', 'discord'),
        mk('x', 'x'),
        mk('t', 'tiktok'),
        mk('f', 'facebook'),
        mk('i', 'instagram'),
      ]),
    );
    renderApp('/accounts');
    const table = await screen.findByRole('table');
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((cell) => cell.querySelector('.account-platform')?.textContent),
    ).toEqual(['Discord', 'Instagram', 'Facebook', 'TikTok', 'X']);
  });

  it('says in words that a row needs the person, not by colour alone', async () => {
    mockApi(routes());
    renderApp('/accounts');
    const row = (
      await screen.findByRole('button', { name: 'Manage Facebook Adopt Dont Shop' })
    ).closest('tr') as HTMLElement;
    expect(row).toHaveClass('needs-you');
    expect(within(row).getByText('Needs reconnection')).toBeVisible();
    expect(within(row).getByText('Meta no longer accepts the login')).toBeVisible();
  });

  it('shows a single venture without a venture column, and its counts in the heading', async () => {
    mockApi(routes([accounts[1], accounts[2]] as (typeof accounts)[number][]));
    renderApp(`/accounts?venture=${ADS}`);
    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('columnheader', { name: 'Venture' })).toBeNull();
    expect(
      screen.getByRole('heading', { level: 2, name: 'AdoptDontShop — 2 accounts, 1 needs you' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('table')).toHaveLength(1);
  });

  it('puts the add and list buttons together, and the connections in their own labelled group', async () => {
    mockApi(routes());
    renderApp('/accounts');
    await screen.findAllByRole('table');
    const group = screen.getByRole('group', { name: 'Connections' });
    expect(
      within(group)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Connect Meta', 'Connect LinkedIn']);
    expect(
      within(group)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Connect TikTok', 'Connect YouTube', 'Test all connected accounts']);
    expect(within(group).queryByRole('button', { name: 'Add an account' })).toBeNull();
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
    await screen.findAllByRole('table');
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
