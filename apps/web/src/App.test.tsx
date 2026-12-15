import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import {
  accountDto,
  brandDto,
  errorReply,
  mockApi,
  sessionDto,
  workspaceDto,
} from './test/mockApi.js';

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const signedOut = errorReply(401, 'unauthenticated', 'Sign in to continue.');

describe('sign in', () => {
  it('sends a signed-out user visiting /workspaces to the login page', async () => {
    mockApi({ 'GET /auth/session': signedOut });
    renderApp('/workspaces');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    // The title is set in an effect, which can run just after the heading appears.
    await waitFor(() => expect(document.title).toBe('Sign in - Social Publisher'));
  });

  it('shows the venture list after a successful sign-in, at the page first asked for', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      'GET /auth/session': signedOut,
      'POST /auth/login': { status: 200, body: sessionDto() },
      'GET /workspaces': { status: 200, body: { workspaces: [workspaceDto()] } },
    });
    renderApp('/workspaces');
    await user.type(await screen.findByLabelText('Email address'), 'sam@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('link', { name: 'Main workspace' })).toHaveAttribute(
      'href',
      '/ventures/w1',
    );
    expect(screen.getByText(/Time zone: Europe\/London/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ventures' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sam Example' }));
    expect(screen.getByText('Signed in as Sam Example')).toBeInTheDocument();
    expect(calls.find((call) => call.path === '/auth/login')?.body).toEqual({
      email: 'sam@example.com',
      password: 'correct horse battery',
    });
  });

  it('shows the server message on a failed sign-in and keeps what was typed', async () => {
    const user = userEvent.setup();
    mockApi({
      'GET /auth/session': signedOut,
      'POST /auth/login': errorReply(401, 'invalid_credentials', 'Email or password is wrong.'),
    });
    renderApp('/login');
    await user.type(await screen.findByLabelText('Email address'), 'sam@example.com');
    await user.type(screen.getByLabelText('Password'), 'not the password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is wrong.');
    expect(screen.getByLabelText('Email address')).toHaveValue('sam@example.com');
    expect(screen.getByLabelText('Password')).toHaveValue('not the password');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('shows field errors from the schema without calling the API', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ 'GET /auth/session': signedOut });
    renderApp('/login');
    await user.type(await screen.findByLabelText('Email address'), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    const email = screen.getByLabelText('Email address');
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAccessibleDescription(/not valid/);
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription(/required/);
    expect(calls.some((call) => call.path === '/auth/login')).toBe(false);
  });

  it('returns to the login page when a request comes back 401', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /workspaces': signedOut,
    });
    renderApp('/workspaces');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});

describe('ventures', () => {
  it('hides the New venture form from a user who is only a member', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto('member') },
      'GET /workspaces': {
        status: 200,
        body: { workspaces: [workspaceDto({ canManage: false })] },
      },
    });
    renderApp('/workspaces');
    await screen.findByRole('link', { name: 'Main workspace' });
    expect(screen.queryByRole('heading', { name: 'New venture' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create venture' })).not.toBeInTheDocument();
  });

  it('creates a venture and adds it to the list', async () => {
    const user = userEvent.setup();
    const created = workspaceDto({ id: 'w2', name: 'Second', description: '' });
    let exists = false;
    const { calls } = mockApi({
      'GET /auth/session': { status: 200, body: sessionDto('admin') },
      'GET /workspaces': () => ({ status: 200, body: { workspaces: exists ? [created] : [] } }),
      'POST /organisations/o1/workspaces': () => {
        exists = true;
        return { status: 201, body: { workspace: created } };
      },
    });
    renderApp('/workspaces');
    expect(await screen.findByText('You do not have access to any ventures yet.')).toBeVisible();
    expect(screen.queryByLabelText('Organisation')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Time zone')).toHaveValue('Europe/London');

    await user.type(screen.getByLabelText('Name'), '  Second ');
    await user.click(screen.getByRole('button', { name: 'Create venture' }));

    expect(await screen.findByRole('link', { name: 'Second' })).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      name: 'Second',
      timezone: 'Europe/London',
      status: 'active',
    });
  });

  it('shows a conflict against the name field and keeps the typed values', async () => {
    const user = userEvent.setup();
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto('owner') },
      'GET /workspaces': { status: 200, body: { workspaces: [] } },
      'POST /organisations/o1/workspaces': errorReply(409, 'conflict', 'Slug already used.'),
    });
    renderApp('/workspaces');
    await user.type(await screen.findByLabelText('Name'), 'Taken');
    await user.click(screen.getByRole('button', { name: 'Create venture' }));
    expect(await screen.findByText(/already exists/)).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Taken');
    expect(screen.getByLabelText('Name')).toHaveAccessibleDescription(/already exists/);
  });
});

describe('venture page', () => {
  const workspaceRoutes = (canManage: boolean) => ({
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /workspaces/w1': {
      status: 200,
      body: { workspace: workspaceDto({ canManage }) },
    },
    'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto()] } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
  });

  it('opens on a summary, with the edit form behind a button and focus managed', async () => {
    const user = userEvent.setup();
    mockApi(workspaceRoutes(true));
    renderApp('/ventures/w1');
    const open = await screen.findByRole('button', { name: 'Edit venture' });
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    await user.click(open);
    expect(await screen.findByRole('button', { name: 'Save changes' })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Edit venture' })).toHaveFocus(),
    );
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit venture' })).toHaveFocus());
  });

  it('shows each brand with its account count and links to the venture accounts', async () => {
    mockApi({
      ...workspaceRoutes(true),
      'GET /workspaces/w1/brands': {
        status: 200,
        body: { brands: [brandDto(), brandDto({ id: 'b2', name: 'Beta', slug: 'beta' })] },
      },
      'GET /workspaces/w1/accounts': {
        status: 200,
        body: { accounts: [accountDto({ id: 'a1', brandId: 'b1' })] },
      },
    });
    renderApp('/ventures/w1');
    expect(await screen.findByText('1 account')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: "Manage this venture's accounts" })).toHaveAttribute(
      'href',
      '/accounts?venture=w1',
    );
    expect(screen.getByRole('link', { name: 'Add an account' })).toHaveAttribute(
      'href',
      '/accounts?venture=w1&add=1',
    );
    expect(screen.queryByRole('form', { name: /social account/i })).not.toBeInTheDocument();
  });

  it('gives an empty venture one next step that goes to the new brand field', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(true),
      'GET /workspaces/w1/brands': { status: 200, body: { brands: [] } },
    });
    renderApp('/ventures/w1');
    expect(await screen.findByText(/Next step: add a brand\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add a brand' }));
    expect(screen.getByLabelText('New brand name')).toHaveFocus();
  });

  it('adds a brand to the list', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(true),
      'POST /workspaces/w1/brands': {
        status: 201,
        body: { brand: brandDto({ id: 'b2', name: 'Beta', slug: 'beta' }) },
      },
    });
    renderApp('/ventures/w1');
    expect(await screen.findByRole('heading', { name: 'Main workspace' })).toBeInTheDocument();
    // The title is set in an effect, which can run just after the heading appears.
    await waitFor(() => expect(document.title).toBe('Main workspace - Social Publisher'));
    await user.type(screen.getByLabelText('New brand name'), 'Beta');
    await user.click(screen.getByRole('button', { name: 'Add brand' }));

    const list = screen.getByRole('region', { name: 'Brands' });
    expect(await within(list).findByText('Beta')).toBeInTheDocument();
    expect(within(list).getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByLabelText('New brand name')).toHaveValue('');
  });

  it('asks for confirmation before deleting a brand', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(true),
      'DELETE /brands/b1': { status: 204 },
    });
    renderApp('/ventures/w1');
    await user.click(await screen.findByRole('button', { name: 'Delete Alpha' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(screen.queryByText('Alpha')).not.toBeInTheDocument());
    expect(screen.getByText('This venture has no brands yet.')).toBeInTheDocument();
  });

  it('renames a brand inline', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(true),
      'PATCH /brands/b1': { status: 200, body: { brand: brandDto({ name: 'Alpha Two' }) } },
    });
    renderApp('/ventures/w1');
    await user.click(await screen.findByRole('button', { name: 'Edit Alpha' }));
    const name = screen.getByLabelText('Brand name');
    await user.clear(name);
    await user.type(name, 'Alpha Two');
    await user.click(screen.getByRole('button', { name: 'Save brand' }));
    expect(await screen.findByText('Alpha Two')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Alpha Two' })).toHaveFocus();
  });

  it('hides brand and venture controls when the user cannot manage it', async () => {
    mockApi(workspaceRoutes(false));
    renderApp('/ventures/w1');
    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add brand' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
  });

  it('shows a clear state for a venture that does not exist', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /workspaces/nope': errorReply(404, 'not_found', 'Not found.'),
      'GET /workspaces/nope/brands': errorReply(404, 'not_found', 'Not found.'),
      'GET /workspaces/nope/accounts': errorReply(404, 'not_found', 'Not found.'),
    });
    renderApp('/ventures/nope');
    expect(await screen.findByRole('heading', { name: 'Venture not found' })).toBeInTheDocument();
  });
});

describe('other routes', () => {
  it('shows Page not found with a link to This week', async () => {
    mockApi({ 'GET /auth/session': { status: 200, body: sessionDto() } });
    renderApp('/nowhere');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to This week' })).toHaveAttribute('href', '/');
  });

  it('opens on This week', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /calendar': { status: 200, body: { entries: [] } },
    });
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'This week' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('This week - Social Publisher'));
  });

  it('signs out and returns to the login page', async () => {
    const user = userEvent.setup();
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /workspaces': { status: 200, body: { workspaces: [] } },
      'POST /auth/logout': { status: 204 },
    });
    renderApp('/workspaces');
    await user.click(await screen.findByRole('button', { name: 'Sam Example' }));
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
