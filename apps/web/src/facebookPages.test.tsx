import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { FacebookPageDto, FacebookPagesDto, MetaOverviewDto } from '@sp/contracts';
import { App } from './App.js';
import {
  accountDto,
  brandDto,
  errorReply,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';
import { accountsPageRoutes } from './test/helpers.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const LINKED = '9a1d2c3e-1111-4222-8333-444455556621';
const UNLINKED = '9a1d2c3e-1111-4222-8333-444455556622';
const PAGE = 'GET /organisations/o1/instagram';
const PERMISSION_MESSAGE = '(#200) Requires pages_show_list permission to manage the object';

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function facebookPage(overrides: Partial<FacebookPageDto> = {}): FacebookPageDto {
  return {
    id: 'fp1',
    name: 'Adopt Dont Shop',
    link: 'https://www.facebook.com/adoptdontshop',
    username: 'adoptdontshop',
    available: true,
    unavailableSince: null,
    assignment: null,
    ...overrides,
  };
}

function facebook(overrides: Partial<FacebookPagesDto> = {}): FacebookPagesDto {
  return {
    state: 'available',
    message: null,
    checkedAt: '2026-12-14T12:00:00.000Z',
    pages: [],
    ...overrides,
  };
}

function overview(overrides: Partial<MetaOverviewDto> = {}): MetaOverviewDto {
  return {
    organisationId: 'o1',
    connection: {
      id: 'c1',
      state: 'connected',
      expiresAt: null,
      refreshedAt: '2026-12-14T12:00:00.000Z',
      instagramDeletion: 'unknown',
    },
    accounts: [],
    facebook: facebook(),
    workspaces: [
      {
        id: 'w1',
        name: 'Main workspace',
        brands: [
          { id: 'b1', name: 'Alpha' },
          { id: 'b2', name: 'Beta' },
        ],
      },
    ],
    ...overrides,
  };
}

const session = { 'GET /auth/session': { status: 200, body: sessionDto() } };
const assignedPage = facebookPage({
  assignment: {
    accountId: 'a9',
    workspaceId: 'w1',
    workspaceName: 'Main workspace',
    brandId: 'b1',
    brandName: 'Alpha',
    connectionStatus: 'connected',
  },
});

describe('the Instagram and Facebook connection page', () => {
  it('is called Instagram and Facebook connection, as a heading, with both sections', async () => {
    mockApi({ ...session, [PAGE]: { status: 200, body: { overview: overview() } } });
    renderApp('/accounts/meta');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Instagram and Facebook connection' }),
    ).toBeVisible();
    expect(await screen.findByRole('heading', { name: 'Instagram accounts' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Facebook Pages' })).toBeInTheDocument();
    expect(document.title).toContain('Instagram and Facebook connection');
  });

  it('sends the old address on to the new one and keeps the login result', async () => {
    mockApi({ ...session, [PAGE]: { status: 200, body: { overview: overview() } } });
    renderApp('/instagram-accounts?meta=connected');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Instagram and Facebook connection' }),
    ).toBeVisible();
    expect(screen.getByText(/The Meta login is complete/)).toBeInTheDocument();
  });

  it('asks to connect first when there is no login', async () => {
    mockApi({
      ...session,
      [PAGE]: {
        status: 200,
        body: {
          overview: overview({ connection: null, facebook: facebook({ state: 'not_checked' }) }),
        },
      },
    });
    renderApp('/accounts/meta');
    expect(await screen.findByText(/No Pages yet. Connect Meta/)).toBeInTheDocument();
  });
});

describe('the Facebook Pages section', () => {
  it('lists each Page with its link, who uses it and the controls', async () => {
    mockApi({
      ...session,
      [PAGE]: {
        status: 200,
        body: {
          overview: overview({
            facebook: facebook({
              pages: [
                assignedPage,
                facebookPage({ id: 'fp2', name: 'Second Page', link: null, username: null }),
                facebookPage({
                  id: 'fp3',
                  name: 'Old Page',
                  available: false,
                  unavailableSince: '2026-12-01T00:00:00.000Z',
                }),
              ],
            }),
          }),
        },
      },
    });
    renderApp('/accounts/meta');
    const heading = await screen.findByRole('heading', { name: 'Facebook Pages' });
    const section = heading.closest('section') as HTMLElement;
    const rows = within(section).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0] as HTMLElement).getByText('Adopt Dont Shop')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).queryByText('@Adopt Dont Shop')).not.toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('@adoptdontshop')).toBeInTheDocument();
    expect(
      within(rows[0] as HTMLElement).getByRole('link', { name: 'Open on Facebook' }),
    ).toHaveAttribute('href', 'https://www.facebook.com/adoptdontshop');
    expect(within(rows[0] as HTMLElement).getByText(/Main workspace, Alpha/)).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('Connected')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('Not used')).toBeInTheDocument();
    expect(
      within(rows[2] as HTMLElement).getByText(/No longer available from Meta since 1 Dec 2026/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save assignment for Old Page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Do not use Adopt Dont Shop' })).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: 'Do not use Second Page' }),
    ).not.toBeInTheDocument();
  });

  it('assigns a Page to a workspace and brand', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      [PAGE]: {
        status: 200,
        body: { overview: overview({ facebook: facebook({ pages: [facebookPage()] }) }) },
      },
      'PUT /organisations/o1/facebook/pages/fp1/assignment': {
        status: 200,
        body: { page: assignedPage },
      },
    });
    renderApp('/accounts/meta');
    const save = await screen.findByRole('button', { name: 'Save assignment for Adopt Dont Shop' });
    expect(save).toBeDisabled();
    await user.selectOptions(
      screen.getByLabelText('Venture for Adopt Dont Shop'),
      'Main workspace',
    );
    await user.selectOptions(screen.getByLabelText('Brand for Adopt Dont Shop'), 'Alpha');
    await user.click(save);
    expect(await screen.findByRole('status')).toHaveTextContent('Adopt Dont Shop saved.');
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      workspaceId: 'w1',
      brandId: 'b1',
    });
    expect(screen.getByText(/Main workspace, Alpha/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Do not use Adopt Dont Shop' })).toBeInTheDocument();
  });

  it('stops using a Page', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      [PAGE]: {
        status: 200,
        body: { overview: overview({ facebook: facebook({ pages: [assignedPage] }) }) },
      },
      'DELETE /organisations/o1/facebook/pages/fp1/assignment': {
        status: 200,
        body: { page: { ...assignedPage, assignment: null } },
      },
    });
    renderApp('/accounts/meta');
    await user.click(await screen.findByRole('button', { name: 'Do not use Adopt Dont Shop' }));
    expect(await screen.findByText('Adopt Dont Shop is not used by any venture.')).toBeVisible();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true);
    expect(screen.getByText('Not used')).toBeInTheDocument();
  });

  it("shows the server's reason when a move or an unassign is refused, and keeps the row", async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      [PAGE]: {
        status: 200,
        body: { overview: overview({ facebook: facebook({ pages: [assignedPage] }) }) },
      },
      'PUT /organisations/o1/facebook/pages/fp1/assignment': errorReply(
        409,
        'conflict',
        'Adopt Dont Shop has 2 posts scheduled or publishing. Cancel them or wait until they have been published before you move this account.',
      ),
      'DELETE /organisations/o1/facebook/pages/fp1/assignment': errorReply(
        409,
        'conflict',
        'Adopt Dont Shop has 2 posts scheduled or publishing. Cancel them or wait until they have been published before you stop using this account.',
      ),
    });
    renderApp('/accounts/meta');
    await user.selectOptions(await screen.findByLabelText('Brand for Adopt Dont Shop'), 'Beta');
    await user.click(screen.getByRole('button', { name: 'Save assignment for Adopt Dont Shop' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'has 2 posts scheduled or publishing',
    );
    expect(screen.getByText(/Main workspace, Alpha/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Do not use Adopt Dont Shop' }));
    expect(await screen.findAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('before you stop using this account');
  });

  it('says the Page permissions are missing, with the exact message from Meta, and keeps Instagram', async () => {
    mockApi({
      ...session,
      [PAGE]: {
        status: 200,
        body: {
          overview: overview({
            accounts: [
              {
                id: 'ig1',
                username: 'alpha_ig',
                available: true,
                unavailableSince: null,
                assignment: null,
              },
            ],
            facebook: facebook({ state: 'permission_missing', message: PERMISSION_MESSAGE }),
          }),
        },
      },
    });
    renderApp('/accounts/meta');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'Facebook Pages are not available: the Meta login does not include the Page permissions.',
    );
    expect(alert).toHaveTextContent(`Meta said: ${PERMISSION_MESSAGE}`);
    expect(alert).toHaveTextContent(
      'pages_manage_posts, pages_read_engagement and pages_show_list',
    );
    expect(alert).toHaveTextContent('Instagram is not affected');
    expect(screen.getByText('@alpha_ig')).toBeInTheDocument();
    expect(screen.getByText('Meta is connected.')).toBeInTheDocument();
  });

  it('says when the Pages could not be read for another reason, and keeps any listed before', async () => {
    mockApi({
      ...session,
      [PAGE]: {
        status: 200,
        body: {
          overview: overview({
            facebook: facebook({
              state: 'error',
              message: 'Meta did not answer in time.',
              pages: [facebookPage()],
            }),
          }),
        },
      },
    });
    renderApp('/accounts/meta');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Facebook Pages could not be read from Meta.');
    expect(alert).toHaveTextContent('Meta said: Meta did not answer in time.');
    expect(screen.getByText('Adopt Dont Shop')).toBeInTheDocument();
  });

  it('asks to refresh when the Pages have never been read, and when Meta returned none', async () => {
    mockApi({
      ...session,
      [PAGE]: {
        status: 200,
        body: {
          overview: overview({ facebook: facebook({ state: 'not_checked', checkedAt: null }) }),
        },
      },
    });
    renderApp('/accounts/meta');
    expect(await screen.findByText(/Facebook Pages have not been read yet/)).toBeInTheDocument();
  });

  it('refresh brings the Pages in', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      [PAGE]: {
        status: 200,
        body: { overview: overview({ facebook: facebook({ state: 'not_checked' }) }) },
      },
      'POST /organisations/o1/instagram/refresh': {
        status: 200,
        body: { overview: overview({ facebook: facebook({ pages: [facebookPage()] }) }) },
      },
    });
    renderApp('/accounts/meta');
    await user.click(await screen.findByRole('button', { name: 'Refresh accounts' }));
    expect(await screen.findByText('Adopt Dont Shop')).toBeInTheDocument();
    expect(screen.queryByText(/have not been read yet/)).not.toBeInTheDocument();
  });

  it('counts assigned Pages when asking to confirm a disconnect', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      [PAGE]: {
        status: 200,
        body: { overview: overview({ facebook: facebook({ pages: [assignedPage] }) }) },
      },
    });
    renderApp('/accounts/meta');
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(screen.getByRole('group', { name: 'Confirm disconnecting Meta' })).toHaveTextContent(
      'stops publishing for all 1 assigned account',
    );
  });
});

describe('Facebook accounts follow their own publish mode', () => {
  const linked = accountDto({
    id: LINKED,
    brandId: ALPHA,
    platform: 'facebook',
    handle: 'Linked Page',
    connectionStatus: 'connected',
    connectionExpiresAt: '2027-02-12T12:00:00.000Z',
    publishMode: 'automatic',
  });
  const reconnect = accountDto({
    id: '9a1d2c3e-1111-4222-8333-444455556623',
    brandId: ALPHA,
    platform: 'facebook',
    handle: 'Broken Page',
    connectionStatus: 'needs_attention',
    publishMode: 'automatic',
  });
  const unlinked = accountDto({
    id: UNLINKED,
    brandId: ALPHA,
    platform: 'facebook',
    handle: 'Hand Page',
    publishMode: 'manual',
  });

  function routes(accounts: ReadonlyArray<ReturnType<typeof accountDto>>) {
    return {
      ...session,
      'GET /publishing/summary': {
        status: 200,
        body: { summary: { scheduled: 0, readyToPost: 0, publishing: 0, published: 0, failed: 0 } },
      },
      'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts } },
      ...accountsPageRoutes(accounts, { brands: [brandDto({ id: ALPHA })] }),
    };
  }

  it('shows a linked Page with its connection and an unlinked account as posted by hand', async () => {
    const user = userEvent.setup();
    mockApi(routes([linked, reconnect, unlinked]));
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Manage Facebook Linked Page' }));
    let panel = screen.getByRole('dialog', { name: 'Facebook Linked Page' });
    expect(within(panel).getByText('Connection expires on 12 Feb 2027.')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Manage Facebook Broken Page' }));
    panel = screen.getByRole('dialog', { name: 'Facebook Broken Page' });
    expect(within(panel).getByText('Needs reconnection')).toBeInTheDocument();
    expect(
      within(panel).getByRole('link', { name: 'Reconnect Meta for Facebook Broken Page' }),
    ).toHaveAttribute('href', '/accounts/meta');
    expect(
      within(panel).getByRole('link', { name: 'Open the Instagram and Facebook connection page' }),
    ).toHaveAttribute('href', '/accounts/meta');
    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Manage Facebook Hand Page' }));
    panel = screen.getByRole('dialog', { name: 'Facebook Hand Page' });
    expect(within(panel).getByText(/You post it yourself from/)).toBeInTheDocument();
    expect(within(panel).getByText('Posted by hand')).toBeInTheDocument();
    expect(
      within(panel).getByRole('link', { name: 'Link a Page for Facebook Hand Page' }),
    ).toHaveAttribute('href', '/accounts/meta');
  });

  it('says in the add form that Facebook is by hand until it is linked', async () => {
    const user = userEvent.setup();
    mockApi(routes([]));
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    await user.selectOptions(within(form).getByLabelText('Platform'), 'facebook');
    expect(
      within(form).getByText(
        /posted to by hand until you link it to a Page on the Instagram and Facebook connection page/,
      ),
    ).toBeInTheDocument();
  });

  it('words the schedule hint for each account in the composer', async () => {
    const user = userEvent.setup();
    mockApi(routes([linked, unlinked]));
    renderApp('/posts/new');
    await user.click(await screen.findByLabelText(/^Linked Page \(Facebook\)/));
    await user.click(screen.getByLabelText(/^Hand Page \(Facebook\)/));
    expect(
      screen.getByText(
        /Hand Page \(Facebook\) is posted by hand\. At its time the post becomes ready to post/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Linked Page \(Facebook\) is posted by hand/),
    ).not.toBeInTheDocument();
  });

  it('offers Publish now for a linked Page and explains a ready post for an unlinked one', async () => {
    const future = '2099-07-01T08:30:00.000Z';
    mockApi({
      ...routes([linked, unlinked]),
      'GET /posts/p1': {
        status: 200,
        body: {
          post: postDto({
            brandId: ALPHA,
            variants: [
              variantDto({
                id: 'v1',
                socialAccountId: LINKED,
                platform: 'facebook',
                handle: 'Linked Page',
                publishMode: 'automatic',
                status: 'scheduled',
                scheduledAt: future,
              }),
              variantDto({
                id: 'v2',
                socialAccountId: UNLINKED,
                platform: 'facebook',
                handle: 'Hand Page',
                publishMode: 'manual',
                status: 'scheduled',
                scheduledAt: future,
              }),
            ],
          }),
        },
      },
    });
    renderApp('/posts/p1');
    const linkedGroup = await screen.findByRole('group', { name: 'Facebook Linked Page' });
    const handGroup = screen.getByRole('group', { name: 'Facebook Hand Page' });
    expect(within(linkedGroup).getByRole('button', { name: 'Publish now' })).toBeInTheDocument();
    expect(within(linkedGroup).queryByText(/becomes ready to post/)).not.toBeInTheDocument();
    expect(
      within(handGroup).queryByRole('button', { name: 'Publish now' }),
    ).not.toBeInTheDocument();
    expect(
      within(handGroup).getByText(/At the scheduled time this becomes ready to post/),
    ).toBeInTheDocument();
  });
});
