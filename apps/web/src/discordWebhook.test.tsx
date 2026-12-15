import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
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
const DISCORD = '9a1d2c3e-1111-4222-8333-444455556614';
const TOKEN = 'SECRETtoken_0123456789-abcdefghijklmnop';
const URL = `https://discord.com/api/webhooks/123456789012345678/${TOKEN}`;

const without = accountDto({
  id: DISCORD,
  brandId: ALPHA,
  platform: 'discord',
  handle: 'Wellyboot Games',
});
const withWebhook = accountDto({
  id: DISCORD,
  brandId: ALPHA,
  platform: 'discord',
  handle: 'Wellyboot Games',
  publishMode: 'automatic',
  connectionStatus: 'connected',
  discordWebhook: { name: 'Social Publisher', channelId: '222222222222222222' },
});

function routes(account: typeof without, canManage = true) {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /publishing/summary': {
      status: 200,
      body: { summary: { scheduled: 0, readyToPost: 0, publishing: 0, published: 0, failed: 0 } },
    },
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto({ canManage }) } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [account] } },
    ...accountsPageRoutes([account], { canManage, brands: [brandDto({ id: ALPHA })] }),
  };
}

function renderApp() {
  return render(
    <MemoryRouter initialEntries={[`/accounts?account=${DISCORD}`]}>
      <App />
    </MemoryRouter>,
  );
}

describe('the Discord webhook on an account', () => {
  it('says an account with no webhook is posted by hand and offers to add one', async () => {
    mockApi(routes(without));
    renderApp();
    const panel = await screen.findByRole('dialog', { name: 'Discord Wellyboot Games' });
    expect(within(panel).queryByText(/Discord webhook:/)).toBeNull();
    expect(within(panel).getByText('Posted by hand')).toBeInTheDocument();
    expect(within(panel).getByText('No Discord webhook.')).toBeInTheDocument();
    // Adding the webhook is the panel's one main action.
    expect(
      within(panel).getByRole('button', { name: 'Add webhook for Discord Wellyboot Games' }),
    ).toHaveClass('secondary');
    expect(screen.queryByRole('button', { name: /Remove webhook/ })).not.toBeInTheDocument();
  });

  it('sets a webhook through a hidden field, then shows its name and channel but never the address', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes(without),
      [`PUT /accounts/${DISCORD}/discord-webhook`]: {
        status: 200,
        body: { account: withWebhook },
      },
    });
    renderApp();
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Discord Wellyboot Games' })).getByRole(
        'button',
        { name: 'Add webhook for Discord Wellyboot Games' },
      ),
    );
    const form = screen.getByRole('form', { name: 'Add webhook for Discord Wellyboot Games' });
    const field = within(form).getByLabelText('Discord webhook address');
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('type', 'password');
    expect(form).toHaveTextContent('This address is a secret');
    await user.type(field, URL);
    await user.click(within(form).getByRole('button', { name: 'Save webhook' }));

    expect(
      await screen.findByText(/Social Publisher, channel 222222222222222222/),
    ).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Webhook saved for Discord Wellyboot Games.',
    );
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ url: URL });
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(screen.queryByRole('form', { name: /Add webhook/ })).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Replace webhook for Discord Wellyboot Games' }),
    ).toBeInTheDocument();
  });

  it('refuses an address of the wrong shape without sending it', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes(without));
    renderApp();
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Discord Wellyboot Games' })).getByRole(
        'button',
        { name: 'Add webhook for Discord Wellyboot Games' },
      ),
    );
    await user.type(screen.getByLabelText('Discord webhook address'), 'https://example.com/x');
    await user.click(screen.getByRole('button', { name: 'Save webhook' }));
    expect(
      await screen.findByText(/Enter the webhook address from Discord/, {
        selector: '[id$="-error"]',
      }),
    ).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0);
  });

  it("shows Discord's refusal against the field", async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes(without),
      [`PUT /accounts/${DISCORD}/discord-webhook`]: errorReply(
        400,
        'validation_failed',
        'Some fields are not valid.',
        [
          {
            path: 'url',
            message: 'Discord does not recognise this webhook. It may have been deleted.',
          },
        ],
      ),
    });
    renderApp();
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Discord Wellyboot Games' })).getByRole(
        'button',
        { name: 'Add webhook for Discord Wellyboot Games' },
      ),
    );
    await user.type(screen.getByLabelText('Discord webhook address'), URL);
    await user.click(screen.getByRole('button', { name: 'Save webhook' }));
    expect(await screen.findByText(/Discord does not recognise this webhook/)).toBeInTheDocument();
  });

  it('removes a webhook only after confirmation, and the account goes back to by hand', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes(withWebhook),
      [`DELETE /accounts/${DISCORD}/discord-webhook`]: {
        status: 200,
        body: { account: { ...without } },
      },
    });
    renderApp();
    await user.click(
      await screen.findByRole('button', { name: 'Remove webhook for Discord Wellyboot Games' }),
    );
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(0);
    const group = screen.getByRole('group', {
      name: 'Confirm removing the webhook for Discord Wellyboot Games',
    });
    await user.click(within(group).getByRole('button', { name: 'Confirm remove webhook' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Posts for it are posted by hand.');
    expect(
      within(screen.getByRole('dialog', { name: 'Discord Wellyboot Games' })).getByText(
        'No Discord webhook.',
      ),
    ).toBeInTheDocument();
  });

  it('shows the reason when removing is refused', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes(withWebhook),
      [`DELETE /accounts/${DISCORD}/discord-webhook`]: errorReply(
        409,
        'conflict',
        'Discord Wellyboot Games has 1 post scheduled or publishing. Cancel it first.',
      ),
    });
    renderApp();
    await user.click(
      await screen.findByRole('button', { name: 'Remove webhook for Discord Wellyboot Games' }),
    );
    await user.click(screen.getByRole('button', { name: 'Confirm remove webhook' }));
    expect(await screen.findByText(/has 1 post scheduled or publishing/)).toBeInTheDocument();
  });

  it('says a webhook that Discord rejected needs replacing', async () => {
    mockApi(routes({ ...withWebhook, connectionStatus: 'needs_attention' }));
    renderApp();
    const panel = await screen.findByRole('dialog', { name: 'Discord Wellyboot Games' });
    expect(within(panel).getByText('Needs reconnection')).toBeInTheDocument();
    expect(within(panel).getByText('Discord no longer accepts the webhook.')).toBeInTheDocument();
    // Replace is the main action, once; Remove stays as a quiet action.
    const replace = within(panel).getAllByRole('button', {
      name: 'Replace webhook for Discord Wellyboot Games',
    });
    expect(replace).toHaveLength(1);
    expect(replace[0]).toHaveClass('secondary');
    expect(
      within(panel).getByRole('button', { name: 'Remove webhook for Discord Wellyboot Games' }),
    ).not.toHaveClass('secondary');
  });

  it("opens the webhook form at once from the row's Add webhook", async () => {
    const user = userEvent.setup();
    mockApi(routes(without));
    render(
      <MemoryRouter initialEntries={['/accounts']}>
        <App />
      </MemoryRouter>,
    );
    const row = (
      await screen.findByRole('button', { name: 'Manage Discord Wellyboot Games' })
    ).closest('tr') as HTMLElement;
    await user.click(
      within(row).getByRole('button', { name: 'Add webhook for Discord Wellyboot Games' }),
    );
    const form = await screen.findByRole('form', {
      name: 'Add webhook for Discord Wellyboot Games',
    });
    expect(within(form).getByLabelText('Discord webhook address')).toHaveFocus();
  });

  it('shows the state to someone who cannot manage, with no actions', async () => {
    mockApi(routes(withWebhook, false));
    renderApp();
    expect(await screen.findByText(/Social Publisher, channel/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /webhook/i })).not.toBeInTheDocument();
  });
});
