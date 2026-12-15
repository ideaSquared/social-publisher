import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type {
  BulkAccountRow,
  BulkAccountsResponse,
  BulkRowResultDto,
  BulkTargetDto,
} from '@sp/contracts';
import { App } from './App.js';
import { mockApi, sessionDto, workspaceDto } from './test/mockApi.js';

const PAWS = '7c1d2c3e-1111-4222-8333-444455556601';
const TAILS = '7c1d2c3e-1111-4222-8333-444455556602';

const targets: BulkTargetDto[] = [
  { workspaceId: 'w1', workspaceName: 'Creator Tools', brands: [{ id: 'b1', name: 'Gridly' }] },
  {
    workspaceId: 'w2',
    workspaceName: 'Pet Apps',
    brands: [
      { id: PAWS, name: 'Paws' },
      { id: TAILS, name: 'Tails' },
    ],
  },
];

const PASTE = [
  'Brand\tPlatform\tHandle\tProfile URL\tAccount status',
  'Gridly\tTikTok\tgridly\thttps://www.tiktok.com/@gridly\tCreated',
  'Pet Apps\tTikTok\tpetapps\t\tCreated',
].join('\n');

function result(row: BulkAccountRow, index: number, choices: Record<string, string>) {
  const base: BulkRowResultDto = {
    index,
    line: row.line,
    outcome: 'will_add',
    message: '',
    platform: 'tiktok',
    account: `TikTok @${row.handle}`,
    brandValue: row.brand,
    brandKey: row.brand.toLowerCase().replace(/[^a-z0-9]/g, ''),
    workspaceName: null,
    brandName: null,
    candidateBrandIds: [],
  };
  if (row.brand === 'Gridly') {
    return {
      ...base,
      message: 'Will be added to Creator Tools, brand Gridly.',
      workspaceName: 'Creator Tools',
    };
  }
  const chosen = choices['petapps'];
  if (chosen === undefined) {
    return {
      ...base,
      outcome: 'needs_brand' as const,
      message: 'Pet Apps matches more than one brand. Choose one.',
      candidateBrandIds: [PAWS, TAILS],
    };
  }
  return { ...base, message: 'Will be added to Pet Apps.', workspaceName: 'Pet Apps' };
}

function setup(options: { refuseConfirm?: boolean } = {}) {
  return mockApi({
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /workspaces': { status: 200, body: { workspaces: [workspaceDto()] } },
    'POST /accounts/bulk': (call) => {
      const body = call.body as {
        dryRun: boolean;
        rows: BulkAccountRow[];
        brandChoices: Record<string, string>;
      };
      const rows = body.rows.map((row, index) => result(row, index, body.brandChoices));
      const willAdd = rows.filter((row) => row.outcome === 'will_add').length;
      const needsBrand = rows.length - willAdd;
      const preview = {
        rows,
        counts: {
          willAdd,
          exists: 0,
          notCreated: 0,
          instagram: 0,
          needsBrand,
          problems: 0,
        },
        targets,
      };
      const response: BulkAccountsResponse =
        body.dryRun || options.refuseConfirm === true
          ? {
              preview,
              added: null,
              refused: body.dryRun
                ? null
                : 'Some rows can no longer be added. Nothing was created.',
            }
          : {
              preview,
              added: {
                total: 2,
                byWorkspace: [
                  { workspaceId: 'w1', workspaceName: 'Creator Tools', count: 1 },
                  { workspaceId: 'w2', workspaceName: 'Pet Apps', count: 1 },
                ],
              },
              refused: null,
            };
      return { status: 200, body: response };
    },
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/accounts/add']}>
      <App />
    </MemoryRouter>,
  );
}

async function paste(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByLabelText('Rows'));
  await user.paste(PASTE);
  await user.click(screen.getByRole('button', { name: 'Check the list' }));
}

describe('Add accounts from a list', () => {
  it('explains the columns and shows an example', async () => {
    setup();
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Add accounts from a list' })).toBeTruthy();
    expect(
      screen.getByText(/Brand, Platform, Handle, Profile URL and Account status/),
    ).toBeTruthy();
    expect(screen.getByText(/Example Brand/)).toBeTruthy();
  });

  it('checks the list, asks for a brand once, and only then creates', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderPage();
    await paste(user);

    expect(await screen.findByText('1 will be added')).toBeTruthy();
    expect(screen.getByText('1 need a brand')).toBeTruthy();
    expect(calls.filter((call) => call.path === '/accounts/bulk')).toHaveLength(1);
    expect(calls[calls.length - 1]?.body).toMatchObject({ dryRun: true });
    const add = screen.getByRole('button', { name: 'Add 1 account' });
    expect((add as HTMLButtonElement).disabled).toBe(true);

    await user.selectOptions(screen.getByLabelText('Brand for “Pet Apps”'), TAILS);
    expect(await screen.findByText('2 will be added')).toBeTruthy();
    expect(
      calls.every((call) => (call.body as { dryRun?: boolean } | undefined)?.dryRun !== false),
    ).toBe(true);
    expect(calls[calls.length - 1]?.body).toMatchObject({
      dryRun: true,
      brandChoices: { petapps: TAILS },
    });

    await user.click(screen.getByRole('button', { name: 'Add 2 accounts' }));
    expect(await screen.findByRole('heading', { name: '2 accounts added' })).toBeTruthy();
    const creates = calls.filter(
      (call) => (call.body as { dryRun?: boolean } | undefined)?.dryRun === false,
    );
    expect(creates).toHaveLength(1);
    expect(creates[0]?.body).toMatchObject({ expectedIndexes: [0, 1] });
    const link = screen.getByRole('link', { name: 'Pet Apps' });
    expect(link.getAttribute('href')).toBe('/accounts?venture=w2');
  });

  it('shows the preview again with the reason when the server refuses', async () => {
    const user = userEvent.setup();
    setup({ refuseConfirm: true });
    renderPage();
    await user.click(await screen.findByLabelText('Rows'));
    await user.paste('Gridly\tTikTok\tgridly');
    await user.click(screen.getByRole('button', { name: 'Check the list' }));
    await user.click(await screen.findByRole('button', { name: 'Add 1 account' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/Nothing was created/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add 1 account' })).toBeTruthy();
  });

  it('sends nothing when there are no rows', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderPage();
    await user.click(await screen.findByLabelText('Rows'));
    await user.paste('Brand\tPlatform\tHandle');
    await user.click(screen.getByRole('button', { name: 'Check the list' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(calls.some((call) => call.path === '/accounts/bulk')).toBe(false);
  });
});

describe('Links to the page', () => {
  it('is linked from the Ventures page', async () => {
    setup();
    render(
      <MemoryRouter initialEntries={['/ventures']}>
        <App />
      </MemoryRouter>,
    );
    const link = await screen.findByRole('link', { name: 'Add accounts from a list' });
    expect(link.getAttribute('href')).toBe('/accounts/add');
  });
});
