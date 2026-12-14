import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { brandDto, errorReply, mockApi, sessionDto, workspaceDto } from './test/mockApi.js';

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

  it('shows the workspace list after a successful sign-in, at the page first asked for', async () => {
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
      '/workspaces/w1',
    );
    expect(screen.getByText(/Time zone: Europe\/London/)).toBeInTheDocument();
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

describe('workspaces', () => {
  it('hides the New workspace form from a user who is only a member', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto('member') },
      'GET /workspaces': {
        status: 200,
        body: { workspaces: [workspaceDto({ canManage: false })] },
      },
    });
    renderApp('/workspaces');
    await screen.findByRole('link', { name: 'Main workspace' });
    expect(screen.queryByRole('heading', { name: 'New workspace' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create workspace' })).not.toBeInTheDocument();
  });

  it('creates a workspace and adds it to the list', async () => {
    const user = userEvent.setup();
    const created = workspaceDto({ id: 'w2', name: 'Second', description: '' });
    const { calls } = mockApi({
      'GET /auth/session': { status: 200, body: sessionDto('admin') },
      'GET /workspaces': { status: 200, body: { workspaces: [] } },
      'POST /organisations/o1/workspaces': { status: 201, body: { workspace: created } },
    });
    renderApp('/workspaces');
    expect(await screen.findByText('You do not have access to any workspaces yet.')).toBeVisible();
    expect(screen.queryByLabelText('Organisation')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Time zone')).toHaveValue('Europe/London');

    await user.type(screen.getByLabelText('Name'), '  Second ');
    await user.click(screen.getByRole('button', { name: 'Create workspace' }));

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
    await user.click(screen.getByRole('button', { name: 'Create workspace' }));
    expect(await screen.findByText(/already exists/)).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Taken');
    expect(screen.getByLabelText('Name')).toHaveAccessibleDescription(/already exists/);
  });
});

describe('workspace page', () => {
  const workspaceRoutes = (canManage: boolean) => ({
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /workspaces/w1': {
      status: 200,
      body: { workspace: workspaceDto({ canManage }) },
    },
    'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto()] } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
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
    renderApp('/workspaces/w1');
    expect(await screen.findByRole('heading', { name: 'Main workspace' })).toBeInTheDocument();
    // The title is set in an effect, which can run just after the heading appears.
    await waitFor(() => expect(document.title).toBe('Main workspace - Social Publisher'));
    await user.type(screen.getByLabelText('New brand name'), 'Beta');
    await user.click(screen.getByRole('button', { name: 'Add brand' }));

    const list = screen.getByRole('list');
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
    renderApp('/workspaces/w1');
    await user.click(await screen.findByRole('button', { name: 'Delete Alpha' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(screen.queryByText('Alpha')).not.toBeInTheDocument());
    expect(screen.getByText('This workspace has no brands yet.')).toBeInTheDocument();
  });

  it('renames a brand inline', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(true),
      'PATCH /brands/b1': { status: 200, body: { brand: brandDto({ name: 'Alpha Two' }) } },
    });
    renderApp('/workspaces/w1');
    await user.click(await screen.findByRole('button', { name: 'Edit Alpha' }));
    const name = screen.getByLabelText('Brand name');
    await user.clear(name);
    await user.type(name, 'Alpha Two');
    await user.click(screen.getByRole('button', { name: 'Save brand' }));
    expect(await screen.findByText('Alpha Two')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Alpha Two' })).toHaveFocus();
  });

  it('hides brand and workspace controls when the user cannot manage it', async () => {
    mockApi(workspaceRoutes(false));
    renderApp('/workspaces/w1');
    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add brand' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
  });

  it('shows a clear state for a workspace that does not exist', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /workspaces/nope': errorReply(404, 'not_found', 'Not found.'),
      'GET /workspaces/nope/brands': errorReply(404, 'not_found', 'Not found.'),
      'GET /workspaces/nope/accounts': errorReply(404, 'not_found', 'Not found.'),
    });
    renderApp('/workspaces/nope');
    expect(await screen.findByRole('heading', { name: 'Workspace not found' })).toBeInTheDocument();
  });
});

describe('other routes', () => {
  it('shows Page not found with a link to workspaces', async () => {
    mockApi({ 'GET /auth/session': { status: 200, body: sessionDto() } });
    renderApp('/nowhere');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to workspaces' })).toHaveAttribute(
      'href',
      '/workspaces',
    );
  });

  it('redirects / to the calendar', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /workspaces': { status: 200, body: { workspaces: [] } },
      'GET /calendar': { status: 200, body: { entries: [] } },
    });
    renderApp('/');
    const heading = await screen.findByRole('heading', { name: 'Calendar' });
    // The title is set in an effect, which can run just after the heading appears.
    await waitFor(() => expect(document.title).toBe('Calendar - Social Publisher'));
    // The heading is the same element before and after the calendar loads. Replacing it
    // would lose a screen reader's place on the page.
    await screen.findByRole('button', { name: 'Today' });
    expect(heading).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { name: 'Calendar' })).toEqual([heading]);
  });

  it('signs out and returns to the login page', async () => {
    const user = userEvent.setup();
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /workspaces': { status: 200, body: { workspaces: [] } },
      'POST /auth/logout': { status: 204 },
    });
    renderApp('/workspaces');
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
