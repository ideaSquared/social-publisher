import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { LinkedinOverviewDto, LinkedinPageDto } from '@sp/contracts';
import { App } from './App.js';
import { accountsPageRoutes } from './test/helpers.js';
import {
  accountDto,
  attentionDto,
  brandDto,
  errorReply,
  mockApi,
  sessionDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const LI = '9a1d2c3e-1111-4222-8333-444455556677';
const PAGE = 'GET /organisations/o1/linkedin';

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const inDays = (days: number): string =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

const CONNECTION = {
  state: 'connected' as const,
  connectedAt: '2026-12-15T10:00:00.000Z',
  loginEndsAt: inDays(50),
  refreshable: false,
  message: null,
  pagesCheckedAt: '2026-12-15T10:00:00.000Z',
};

const CREATRGRID: LinkedinPageDto = {
  id: 'p1',
  name: 'CreatrGrid',
  vanityName: 'creatrgrid',
  kind: 'showcase',
  address: 'https://www.linkedin.com/showcase/creatrgrid/',
  role: 'ADMINISTRATOR',
  available: true,
  assignment: null,
};

function overview(overrides: Partial<LinkedinOverviewDto> = {}): LinkedinOverviewDto {
  return {
    configured: true,
    mock: false,
    canManage: true,
    connection: {
      state: 'connected',
      connectedAt: '2026-12-15T10:00:00.000Z',
      loginEndsAt: inDays(50),
      refreshable: false,
      message: null,
      pagesCheckedAt: '2026-12-15T10:00:00.000Z',
    },
    pages: [
      {
        id: 'p1',
        name: 'CreatrGrid',
        vanityName: 'creatrgrid',
        kind: 'showcase',
        address: 'https://www.linkedin.com/showcase/creatrgrid/',
        role: 'ADMINISTRATOR',
        available: true,
        assignment: null,
      },
    ],
    accounts: [
      {
        accountId: LI,
        handle: 'creatrgrid',
        workspaceName: 'Main workspace',
        brandName: 'Alpha',
        pageId: null,
      },
    ],
    ...overrides,
  };
}

describe('the LinkedIn connection page', () => {
  it('says plainly that nothing changes until LinkedIn is configured, and offers no button', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: {
        status: 200,
        body: { overview: overview({ configured: false, connection: null, pages: [] }) },
      },
    });
    renderApp('/accounts/linkedin');
    expect(await screen.findByText(/LINKEDIN_CLIENT_ID/)).toHaveTextContent(
      'LinkedIn posts appear under Ready to post as now.',
    );
    expect(screen.queryByRole('link', { name: 'Connect LinkedIn' })).not.toBeInTheDocument();
  });

  it('offers Connect LinkedIn, with the organisation’s start address', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview({ connection: null, pages: [] }) } },
    });
    renderApp('/accounts/linkedin');
    expect(await screen.findByRole('link', { name: 'Connect LinkedIn' })).toHaveAttribute(
      'href',
      '/api/v1/oauth/linkedin/start?organisationId=o1',
    );
    expect(
      screen.getByText('No pages yet. Connect LinkedIn to list the pages the login administers.'),
    ).toBeVisible();
  });

  it('links a page to an account and says so', async () => {
    const user = userEvent.setup();
    const linked = overview({
      pages: [
        {
          ...CREATRGRID,
          assignment: {
            accountId: LI,
            handle: 'creatrgrid',
            workspaceName: 'Main workspace',
            brandName: 'Alpha',
          },
        },
      ],
    });
    const { calls } = mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview() } },
      'PUT /organisations/o1/linkedin/pages/p1': { status: 200, body: { overview: linked } },
    });
    renderApp('/accounts/linkedin');
    const row = (await screen.findByText('CreatrGrid')).closest('tr') as HTMLElement;
    expect(within(row).getByText(/Showcase page, you are super admin/)).toBeVisible();
    await user.selectOptions(within(row).getByLabelText('LinkedIn account for CreatrGrid'), LI);
    await user.click(within(row).getByRole('button', { name: 'Save the link for CreatrGrid' }));
    expect(await within(row).findByText('CreatrGrid is linked.')).toBeVisible();
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ accountId: LI });
    expect(within(row).getByText(/@creatrgrid \(Main workspace, Alpha\)/)).toBeVisible();
  });

  it('shows LinkedIn’s refusal in its own words', async () => {
    const user = userEvent.setup();
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview() } },
      'PUT /organisations/o1/linkedin/pages/p1': errorReply(
        409,
        'conflict',
        'CreatrGrid is already linked to @other. Unlink it there first.',
      ),
    });
    renderApp('/accounts/linkedin');
    const row = (await screen.findByText('CreatrGrid')).closest('tr') as HTMLElement;
    await user.selectOptions(within(row).getByLabelText('LinkedIn account for CreatrGrid'), LI);
    await user.click(within(row).getByRole('button', { name: 'Save the link for CreatrGrid' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent(
      'CreatrGrid is already linked to @other. Unlink it there first.',
    );
  });

  it('warns a week before the login ends', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: {
        status: 200,
        body: {
          overview: overview({
            connection: { ...CONNECTION, loginEndsAt: inDays(3) },
          }),
        },
      },
    });
    renderApp('/accounts/linkedin');
    expect(await screen.findByText(/Press Reconnect LinkedIn before then/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Reconnect LinkedIn' })).toBeVisible();
  });

  it('shows the result of the login from the address, and nothing else', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      [PAGE]: { status: 200, body: { overview: overview() } },
    });
    renderApp('/accounts/linkedin?linkedin=no_pages');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'is not a super admin or content admin of any page',
    );
  });

  it('tells a member who does not manage the organisation who can', async () => {
    mockApi({ 'GET /auth/session': { status: 200, body: sessionDto('member') } });
    renderApp('/accounts/linkedin');
    expect(
      await screen.findByText(
        'Only an organisation owner or admin can connect LinkedIn and link its pages to accounts.',
      ),
    ).toBeVisible();
  });
});

describe('LinkedIn on the Accounts page', () => {
  const unlinked = accountDto({
    id: LI,
    brandId: ALPHA,
    platform: 'linkedin',
    handle: 'creatrgrid',
  });

  it('offers Connect LinkedIn at the top and in the row of an account that is not linked', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      ...accountsPageRoutes([unlinked], { brands: [brandDto({ id: ALPHA })] }),
    });
    renderApp(`/accounts?account=${LI}`);
    const group = await screen.findByRole('group', { name: 'Connections' });
    expect(within(group).getByRole('link', { name: 'Connect LinkedIn' })).toHaveAttribute(
      'href',
      '/accounts/linkedin',
    );
    const row = (
      await screen.findByRole('button', { name: 'Manage LinkedIn @creatrgrid' })
    ).closest('tr');
    expect(within(row as HTMLElement).getByText('Not linked to a LinkedIn page')).toBeVisible();
    expect(
      within(row as HTMLElement).getByRole('link', {
        name: 'Connect LinkedIn for LinkedIn @creatrgrid',
      }),
    ).toHaveAttribute('href', '/accounts/linkedin');
    const panel = await screen.findByRole('dialog', { name: 'LinkedIn @creatrgrid' });
    expect(within(panel).getByText('Not linked to a LinkedIn page.')).toBeVisible();
    expect(
      within(panel).getByRole('link', { name: 'Connect LinkedIn for LinkedIn @creatrgrid' }),
    ).toHaveClass('secondary');
  });

  it('warns on This week a week before the LinkedIn login ends', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /attention': {
        status: 200,
        body: attentionDto({ linkedinLoginEndsAt: inDays(4) }),
      },
      'GET /calendar': { status: 200, body: { entries: [] } },
    });
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'Needs you' });
    expect(await within(section).findByText('LinkedIn login ends soon')).toBeVisible();
    expect(within(section).getByRole('link', { name: 'Reconnect LinkedIn' })).toHaveAttribute(
      'href',
      '/accounts/linkedin',
    );
  });
});
