import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { POSTIZ_NO_TEST_MESSAGE, POSTIZ_NOT_CONFIGURED_MESSAGE } from '@sp/contracts';
import type { PostizChannelDto, SocialAccountDto } from '@sp/contracts';
import { App } from './App.js';
import { describeAccount } from './accountsView.js';
import { channelLabel } from './components/PostizControls.js';
import { accountsPageRoutes } from './test/helpers.js';
import {
  accountDto,
  accountListItemDto,
  brandDto,
  errorReply,
  mockApi,
  sessionDto,
  workspaceDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const TT = '9a1d2c3e-1111-4222-8333-444455556615';

const channels: PostizChannelDto[] = [
  { id: 'pz-1', name: 'Creatr Grid', profile: 'creatrgrid', picture: null, disabled: false },
  { id: 'pz-2', name: 'Wellyboot', profile: null, picture: null, disabled: true },
];

const unlinked = accountDto({ id: TT, brandId: ALPHA, platform: 'tiktok', handle: 'creatrgrid' });
const linked: SocialAccountDto = {
  ...unlinked,
  publishMode: 'automatic',
  connectionStatus: 'connected',
  postiz: { integrationId: 'pz-1', channelName: 'Creatr Grid' },
};

function accountRoutes(
  account: SocialAccountDto,
  status = { configured: true, mock: false },
  extra: Record<string, unknown> = {},
) {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /publishing/summary': {
      status: 200,
      body: { summary: { scheduled: 0, readyToPost: 0, publishing: 0, published: 0, failed: 0 } },
    },
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto({ canManage: true }) } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [account] } },
    'GET /tiktok': { status: 200, body: { configured: true, mock: false } },
    'GET /postiz': { status: 200, body: status },
    'GET /postiz/channels': { status: 200, body: { channels } },
    ...accountsPageRoutes([account], { brands: [brandDto({ id: ALPHA })] }),
    ...extra,
  };
}

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe('the Postiz link on the Accounts page', () => {
  it('names each channel plainly', () => {
    expect(channelLabel(channels[0] as PostizChannelDto)).toBe('Creatr Grid (@creatrgrid)');
    expect(channelLabel(channels[1] as PostizChannelDto)).toBe('Wellyboot, switched off in Postiz');
  });

  it('links a TikTok account to a Postiz channel', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      accountRoutes(unlinked, undefined, {
        [`PUT /accounts/${TT}/postiz`]: { status: 200, body: { account: linked } },
      }),
    );
    renderApp(`/accounts?account=${TT}`);
    const panel = await screen.findByRole('dialog', { name: 'TikTok @creatrgrid' });
    expect(
      await within(panel).findByRole('heading', { name: 'Publish through Postiz' }),
    ).toBeInTheDocument();
    const select = await within(panel).findByLabelText('Publish through Postiz');
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'Do not use Postiz',
      'Creatr Grid (@creatrgrid)',
      'Wellyboot, switched off in Postiz',
    ]);
    const save = within(panel).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    await user.selectOptions(select, 'pz-1');
    await user.click(save);
    expect(
      await within(panel).findByText(
        'TikTok @creatrgrid now posts through the Postiz channel Creatr Grid.',
      ),
    ).toBeInTheDocument();
    expect(calls.find((call) => call.path === `/accounts/${TT}/postiz`)?.body).toEqual({
      integrationId: 'pz-1',
    });
    expect(
      within(panel).getByText(/Postiz: linked to the channel Creatr Grid\./),
    ).toBeInTheDocument();
  });

  it('unlinks by choosing Do not use Postiz, and shows a refusal in words', async () => {
    const user = userEvent.setup();
    mockApi(
      accountRoutes(linked, undefined, {
        [`DELETE /accounts/${TT}/postiz`]: errorReply(
          409,
          'conflict',
          'This account has posts scheduled or publishing.',
        ),
      }),
    );
    renderApp(`/accounts?account=${TT}`);
    const panel = await screen.findByRole('dialog', { name: 'TikTok @creatrgrid' });
    const select = await within(panel).findByLabelText('Publish through Postiz');
    expect(select).toHaveValue('pz-1');
    await user.selectOptions(select, '');
    await user.click(within(panel).getByRole('button', { name: 'Save' }));
    expect(
      await within(panel).findByText('This account has posts scheduled or publishing.'),
    ).toBeInTheDocument();
  });

  it('is not shown at all while Postiz is not set up and the account is not linked', async () => {
    mockApi(accountRoutes(unlinked, { configured: false, mock: false }));
    renderApp(`/accounts?account=${TT}`);
    const panel = await screen.findByRole('dialog', { name: 'TikTok @creatrgrid' });
    await within(panel).findByText('Not connected to TikTok.');
    expect(
      within(panel).queryByRole('heading', { name: 'Publish through Postiz' }),
    ).not.toBeInTheDocument();
  });

  it('says a linked account cannot post while the key is missing, and still offers Unlink', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      accountRoutes(
        linked,
        { configured: false, mock: false },
        {
          [`DELETE /accounts/${TT}/postiz`]: {
            status: 200,
            body: { account: { ...unlinked, postiz: null } },
          },
        },
      ),
    );
    renderApp(`/accounts?account=${TT}`);
    const panel = await screen.findByRole('dialog', { name: 'TikTok @creatrgrid' });
    expect(
      await within(panel).findByText(new RegExp(POSTIZ_NOT_CONFIGURED_MESSAGE.slice(0, 30))),
    ).toBeInTheDocument();
    await user.click(
      within(panel).getByRole('button', { name: 'Unlink TikTok @creatrgrid from Postiz' }),
    );
    expect(
      await within(panel).findByText('TikTok @creatrgrid no longer posts through Postiz.'),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true);
    expect(within(panel).queryByRole('button', { name: /Unlink/ })).not.toBeInTheDocument();
  });

  it('describes a linked account as posting through Postiz, with no account test', async () => {
    const ctx = { canManage: true, managesOrganisation: true, now: new Date() };
    expect(describeAccount(accountListItemDto(linked), ctx)).toEqual({
      tone: 'ok',
      label: 'Connected',
      detail: 'Posts through Postiz',
      needsYou: false,
      action: undefined,
    });
    mockApi(accountRoutes(linked));
    renderApp(`/accounts?account=${TT}`);
    const panel = await screen.findByRole('dialog', { name: 'TikTok @creatrgrid' });
    expect(await within(panel).findByText(POSTIZ_NO_TEST_MESSAGE)).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Test this account' })).toBeNull();
  });
});
