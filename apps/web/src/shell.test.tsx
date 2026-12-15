import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { attentionReply, errorReply, mockApi, postDto, workspaceDto } from './test/mockApi.js';
import { SESSION, TWO_VENTURES, currentAddress, renderApp } from './test/helpers.js';
import { setViewportWidth } from './test/viewport.js';

const SECTIONS: ReadonlyArray<readonly [string, string]> = [
  ['This week', '/'],
  ['Calendar', '/calendar'],
  ['Posts', '/posts'],
  ['Drafts', '/drafts'],
  ['Needs approval', '/needs-approval'],
  ['Ready to post', '/ready-to-post'],
  ['Trends', '/trends'],
  ['Campaigns', '/campaigns'],
  ['Accounts', '/accounts'],
  ['Ventures', '/ventures'],
];

function quietRoutes() {
  return {
    ...TWO_VENTURES,
    'GET /calendar': { status: 200, body: { entries: [] } },
    'GET /posts': { status: 200, body: { posts: [] } },
  };
}

describe('the shell on a wide screen', () => {
  it('has one banner, one Main navigation, a main region and a skip link first', async () => {
    mockApi(quietRoutes());
    renderApp('/posts');
    await screen.findByRole('heading', { level: 1, name: 'Posts' });
    expect(screen.getAllByRole('banner')).toHaveLength(1);
    expect(screen.getAllByRole('navigation', { name: 'Main' })).toHaveLength(1);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    const links = screen.getAllByRole('link');
    expect(links[0]).toHaveTextContent('Skip to main content');
    expect(links[0]).toHaveAttribute('href', '#main');
  });

  it('lists the ten sections with their addresses and marks the current one', async () => {
    mockApi(quietRoutes());
    renderApp('/posts');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(SECTIONS.map(([label]) => label));
    for (const [label, to] of SECTIONS) {
      expect(within(nav).getByRole('link', { name: label })).toHaveAttribute('href', to);
    }
    expect(within(nav).getByRole('link', { name: 'Posts' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: 'Calendar' })).not.toHaveAttribute('aria-current');
    expect(within(nav).getByRole('link', { name: 'This week' })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('puts the mark and the product name in one link to This week', async () => {
    mockApi(quietRoutes());
    renderApp('/posts');
    const home = await screen.findByRole('link', { name: 'Social Publisher, home' });
    expect(home).toHaveAttribute('href', '/');
    expect(within(home).getByRole('img', { name: 'ideaSquared' })).toBeInTheDocument();
  });

  it('shows the counts from the attention route, with words for screen readers', async () => {
    mockApi({
      ...quietRoutes(),
      'GET /attention': attentionReply({
        readyToPost: 8,
        awaitingApproval: 2,
        accountsNeedingReconnection: 1,
        failed: 2,
      }),
    });
    renderApp('/posts');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(
      await within(nav).findByRole('link', { name: 'Ready to post 8 waiting' }),
    ).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Needs approval 2 waiting' })).toBeInTheDocument();
    expect(
      within(nav).getByRole('link', { name: 'Accounts 1 need reconnection' }),
    ).toBeInTheDocument();
    // Sections with no count have none.
    expect(within(nav).getByRole('link', { name: 'Campaigns' })).toBeInTheDocument();
  });

  it('shows New post as a link to the composer on every page except the composer', async () => {
    mockApi(quietRoutes());
    renderApp('/posts');
    expect(await screen.findByRole('link', { name: 'New post' })).toHaveAttribute(
      'href',
      '/posts/new',
    );
  });

  it('hides New post on /posts/new and on a post page', async () => {
    mockApi({
      ...quietRoutes(),
      'GET /workspaces': { status: 200, body: { workspaces: [workspaceDto()] } },
      'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
      'GET /workspaces/w1/brands': { status: 200, body: { brands: [] } },
      'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [] } },
      'GET /posts/p1': { status: 200, body: { post: postDto({ id: 'p1' }) } },
    });
    const first = renderApp('/posts/new');
    await screen.findByRole('heading', { level: 1, name: 'New post' });
    expect(screen.queryByRole('link', { name: 'New post' })).not.toBeInTheDocument();
    first.unmount();
    renderApp('/posts/p1');
    await screen.findByRole('heading', { level: 1, name: 'Edit post' });
    expect(screen.queryByRole('link', { name: 'New post' })).not.toBeInTheDocument();
  });

  it('moves focus to the main region after moving to another page', async () => {
    const user = userEvent.setup();
    mockApi(quietRoutes());
    renderApp('/posts');
    await screen.findByRole('heading', { level: 1, name: 'Posts' });
    await user.click(screen.getByRole('link', { name: 'Calendar' }));
    await screen.findByRole('heading', { level: 1, name: 'Calendar' });
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
    expect(currentAddress()).toBe('/calendar');
  });
});

describe('the user menu', () => {
  it('shows who is signed in, the theme choice, System and Sign out', async () => {
    const user = userEvent.setup();
    mockApi(quietRoutes());
    renderApp('/posts');
    const button = await screen.findByRole('button', { name: 'Sam Example' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveAttribute('aria-controls');
    expect(screen.getByText('Signed in as Sam Example')).toBeInTheDocument();
    const theme = screen.getByRole('group', { name: 'Theme' });
    expect(
      within(theme)
        .getAllByRole('radio')
        .map((radio) => radio.parentElement?.textContent),
    ).toEqual(['Use device setting', 'Light', 'Dark']);
    expect(within(theme).getByRole('radio', { name: 'Use device setting' })).toBeChecked();
    expect(screen.getByRole('link', { name: 'System' })).toHaveAttribute('href', '/system');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('closes on Escape and returns focus to the button', async () => {
    const user = userEvent.setup();
    mockApi(quietRoutes());
    renderApp('/posts');
    const button = await screen.findByRole('button', { name: 'Sam Example' });
    await user.click(button);
    await user.keyboard('{Escape}');
    expect(screen.queryByText('Signed in as Sam Example')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it('closes on a click outside', async () => {
    const user = userEvent.setup();
    mockApi(quietRoutes());
    renderApp('/posts');
    await user.click(await screen.findByRole('button', { name: 'Sam Example' }));
    await user.click(screen.getByRole('heading', { level: 1, name: 'Posts' }));
    expect(screen.queryByText('Signed in as Sam Example')).not.toBeInTheDocument();
  });

  it('signs out and goes to the login page', async () => {
    const user = userEvent.setup();
    mockApi({ ...quietRoutes(), 'POST /auth/logout': { status: 204 } });
    renderApp('/posts');
    await user.click(await screen.findByRole('button', { name: 'Sam Example' }));
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(currentAddress()).toBe('/login');
  });

  it('follows the link to System', async () => {
    const user = userEvent.setup();
    mockApi({
      ...quietRoutes(),
      'GET /health/ready': { status: 200, body: { checks: { database: 'ok', scheduler: 'ok' } } },
      'GET /publishing/summary': {
        status: 200,
        body: { summary: { scheduled: 0, readyToPost: 0, publishing: 0, published: 0, failed: 0 } },
      },
    });
    renderApp('/posts');
    await user.click(await screen.findByRole('button', { name: 'Sam Example' }));
    await user.click(screen.getByRole('link', { name: 'System' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'System status' }),
    ).toBeInTheDocument();
  });
});

describe('the shell on a narrow screen', () => {
  async function renderNarrow(path = '/posts') {
    setViewportWidth(390);
    mockApi({
      ...quietRoutes(),
      'GET /attention': attentionReply({
        readyToPost: 8,
        awaitingApproval: 2,
        accountsNeedingReconnection: 1,
      }),
    });
    renderApp(path);
    await screen.findByRole('heading', { level: 1, name: 'Posts' });
  }

  it('has one Main navigation: a tab bar with five items and no sidebar', async () => {
    await renderNarrow();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(screen.getAllByRole('navigation', { name: 'Main' })).toHaveLength(1);
    expect(nav).toHaveClass('tabbar');
    const items = within(nav).getAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(within(nav).getByRole('link', { name: 'This week' })).toHaveAttribute('href', '/');
    expect(within(nav).getByRole('link', { name: 'Calendar' })).toHaveAttribute(
      'href',
      '/calendar',
    );
    expect(within(nav).getByRole('link', { name: 'Posts' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(
      await within(nav).findByRole('link', { name: 'Ready to post 8 waiting' }),
    ).toHaveAttribute('href', '/ready-to-post');
    expect(within(nav).getByRole('button', { name: /^More/ })).toBeInTheDocument();
  });

  it('shows a count on More when Needs approval or Accounts need attention', async () => {
    await renderNarrow();
    expect(
      await screen.findByRole('button', { name: 'More 3 need attention' }),
    ).toBeInTheDocument();
  });

  it('opens a sheet with every section and System, and closes on Escape', async () => {
    const user = userEvent.setup();
    await renderNarrow();
    const more = await screen.findByRole('button', { name: /^More/ });
    await user.click(more);
    const sheet = screen.getByRole('dialog', { name: 'All sections' });
    const labels = within(sheet)
      .getAllByRole('link')
      .map((link) => link.textContent);
    expect(labels.slice(0, 10)).toEqual(
      SECTIONS.map(([label]) => label).map((label) => expect.stringContaining(label)),
    );
    expect(within(sheet).getByRole('link', { name: 'System' })).toHaveAttribute('href', '/system');
    for (const [label, to] of SECTIONS) {
      expect(within(sheet).getByRole('link', { name: new RegExp(`^${label}`) })).toHaveAttribute(
        'href',
        to,
      );
    }
    // A browser moves focus into a modal dialog; the test environment does not.
    within(sheet).getByRole('button', { name: 'Close' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'All sections' })).not.toBeInTheDocument();
    expect(more).toHaveFocus();
  });

  it('goes to a section chosen in the sheet', async () => {
    const user = userEvent.setup();
    await renderNarrow();
    await user.click(await screen.findByRole('button', { name: /^More/ }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'All sections' })).getByRole('link', {
        name: 'Ventures',
      }),
    );
    expect(currentAddress()).toBe('/ventures');
  });

  it('keeps the top bar to the mark, the switcher, search, New post and the user menu', async () => {
    await renderNarrow();
    const bar = screen.getByRole('banner');
    expect(within(bar).getByRole('link', { name: 'Social Publisher, home' })).toBeInTheDocument();
    expect(within(bar).getByLabelText('Venture')).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: /Search/ })).toBeInTheDocument();
    expect(within(bar).getByRole('link', { name: 'New post' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Sam Example' })).toBeInTheDocument();
  });

  it('switches to the sidebar when the window grows', async () => {
    await renderNarrow();
    act(() => setViewportWidth(1280));
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await waitFor(() => expect(nav).not.toHaveClass('tabbar'));
    expect(screen.getAllByRole('navigation', { name: 'Main' })).toHaveLength(1);
  });
});

describe('a signed-in page when the ventures cannot be read', () => {
  it('says so and still shows the page', async () => {
    mockApi({
      ...SESSION,
      'GET /workspaces': errorReply(500, 'internal_error', 'The ventures could not be read.'),
      'GET /posts': { status: 200, body: { posts: [] } },
    });
    renderApp('/posts');
    expect(await screen.findByText('The ventures could not be read.')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: 'Posts' })).toBeInTheDocument();
  });
});
