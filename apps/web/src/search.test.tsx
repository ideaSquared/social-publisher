import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SEARCH_DEBOUNCE_MS, matchPages, resultsFromApi } from './components/SearchDialog.js';
import { errorReply, mockApi, searchResultsDto } from './test/mockApi.js';
import { ADS, ISQ, TWO_VENTURES, currentAddress, renderApp } from './test/helpers.js';

const routes = {
  ...TWO_VENTURES,
  'GET /posts': { status: 200, body: { posts: [] } },
  'GET /search': {
    status: 200,
    body: searchResultsDto({
      posts: [
        {
          postId: 'p1',
          workspaceId: ISQ,
          workspaceName: 'ideaSquared',
          brandName: 'ideaSquared',
          title: 'Studio notes',
          postCode: 'ISQ-01',
          captionPreview: 'Why we write the gates down',
          platforms: ['instagram', 'x'],
        },
      ],
      campaigns: [
        {
          campaignId: 'c1',
          workspaceId: ADS,
          workspaceName: 'AdoptDontShop',
          brandName: 'AdoptDontShop',
          name: 'Studio series',
        },
      ],
      accounts: [
        {
          accountId: 'a1',
          workspaceId: ISQ,
          workspaceName: 'ideaSquared',
          brandName: 'ideaSquared',
          platform: 'x',
          handle: 'studio_hq',
          displayName: 'Studio',
        },
      ],
    }),
  },
};

/** The text box of the open search dialog. The venture switcher is a combobox too. */
async function searchBox(): Promise<HTMLElement> {
  const dialog = await screen.findByRole('dialog', { name: 'Search' });
  return within(dialog).getByRole('combobox');
}

/** The options of the open search dialog, not those of the venture switcher. */
function dialogOptions(): HTMLElement[] {
  return within(screen.getByRole('dialog', { name: 'Search' })).getAllByRole('option');
}

async function openSearch(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { level: 1, name: 'Posts' });
  await user.keyboard('{Control>}k{/Control}');
  return await searchBox();
}

describe('the search button', () => {
  it('looks like a search field, names the shortcut and opens a labelled dialog', async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp('/posts');
    const button = await screen.findByRole('button', {
      name: /Search posts, campaigns, accounts and pages/,
    });
    expect(button).toHaveTextContent('Ctrl K');
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    await user.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Search' });
    expect(within(dialog).getByRole('combobox')).toHaveFocus();
  });

  it('opens from anywhere with Ctrl+K and with Cmd+K, and stops the browser’s own action', async () => {
    mockApi(routes);
    renderApp('/posts');
    await screen.findByRole('heading', { level: 1, name: 'Posts' });
    const ctrl = new KeyboardEvent('keydown', {
      key: 'k',
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    document.dispatchEvent(ctrl);
    expect(ctrl.defaultPrevented).toBe(true);
    expect(await screen.findByRole('dialog', { name: 'Search' })).toBeInTheDocument();
    fireEvent.keyDown(await searchBox(), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Search' })).not.toBeInTheDocument();
    const meta = new KeyboardEvent('keydown', {
      key: 'k',
      metaKey: true,
      cancelable: true,
      bubbles: true,
    });
    document.dispatchEvent(meta);
    expect(meta.defaultPrevented).toBe(true);
    expect(await screen.findByRole('dialog', { name: 'Search' })).toBeInTheDocument();
  });

  it('closes with Escape and returns focus to the button', async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp('/posts');
    const button = await screen.findByRole('button', { name: /Search posts/ });
    await user.click(button);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Search' })).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });
});

describe('searching', () => {
  it('asks for at least two characters before asking the API, and lists pages meanwhile', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes);
    renderApp('/posts');
    const box = await openSearch(user);
    const status = screen.getByRole('status', { name: '' });
    expect(status).toHaveTextContent(
      'Type at least 2 characters to search posts, campaigns and accounts.',
    );
    // With no text every page is listed.
    const pages = within(screen.getByRole('group', { name: 'Pages' })).getAllByRole('option');
    expect(
      pages.map(
        (option) => within(option).getByText(/./, { selector: '.search-option-label' }).textContent,
      ),
    ).toEqual([
      'This week',
      'Calendar',
      'Posts',
      'Needs approval',
      'Ready to post',
      'Trends',
      'Campaigns',
      'Accounts',
      'Ventures',
      'System',
      'New post',
      'Add accounts from a list',
      'Instagram and Facebook connection',
      'ideaSquared',
      'AdoptDontShop',
    ]);
    await user.type(box, 'c');
    await new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS + 100));
    expect(calls.some((call) => call.path.startsWith('/search'))).toBe(false);
    expect(status).toHaveTextContent('Type at least 2 characters');
  });

  it('asks the API after a pause, once the text is long enough, and groups the answer', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes);
    renderApp('/posts');
    const box = await openSearch(user);
    await user.type(box, 'stu');
    expect(await screen.findByRole('group', { name: 'Posts' })).toBeInTheDocument();
    expect(calls.filter((call) => call.path.startsWith('/search'))).toHaveLength(1);
    expect(calls.find((call) => call.path.startsWith('/search'))?.path).toBe('/search?q=stu');
    const posts = within(screen.getByRole('group', { name: 'Posts' })).getAllByRole('option');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toHaveTextContent('Studio notes');
    expect(posts[0]).toHaveTextContent('ideaSquared · ideaSquared · ISQ-01 · Instagram, X');
    expect(
      within(screen.getByRole('group', { name: 'Campaigns' })).getByRole('option'),
    ).toHaveTextContent('Studio series');
    expect(
      within(screen.getByRole('group', { name: 'Campaigns' })).getByRole('option'),
    ).toHaveTextContent('AdoptDontShop');
    const accounts = within(screen.getByRole('group', { name: 'Accounts' })).getByRole('option');
    expect(accounts).toHaveTextContent('X @studio_hq');
    expect(screen.getByRole('status')).toHaveTextContent('3 results.');
  });

  it('says Searching while it waits', async () => {
    const user = userEvent.setup();
    mockApi({ ...routes, 'GET /search': () => new Promise(() => undefined) as never });
    renderApp('/posts');
    const box = await openSearch(user);
    await user.type(box, 'studio');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Searching.'));
  });

  it('does not ask for every keystroke, and aborts the request it replaces', async () => {
    const user = userEvent.setup();
    const signals: AbortSignal[] = [];
    const { fetchMock } = mockApi({
      ...routes,
      'GET /search': () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ status: 200, body: searchResultsDto() }), 150),
        ),
    });
    renderApp('/posts');
    const box = await openSearch(user);
    await user.type(box, 'ab');
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/v1/search'))).toBe(
        true,
      ),
    );
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit | undefined;
      if (String(call[0]).startsWith('/api/v1/search') && init?.signal) signals.push(init.signal);
    }
    await user.type(box, 'c');
    await waitFor(() => expect(signals[0]?.aborted).toBe(true));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('No results for "abc".'),
    );
    const searches = fetchMock.mock.calls.filter(([url]) =>
      String(url).startsWith('/api/v1/search'),
    );
    expect(searches.map(([url]) => String(url))).toEqual([
      '/api/v1/search?q=ab',
      '/api/v1/search?q=abc',
    ]);
  });

  it('says when nothing matches', async () => {
    const user = userEvent.setup();
    mockApi({ ...routes, 'GET /search': { status: 200, body: searchResultsDto() } });
    renderApp('/posts');
    const box = await openSearch(user);
    await user.type(box, 'zzz');
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('No results for "zzz".'),
    );
    expect(
      within(screen.getByRole('dialog', { name: 'Search' })).queryByRole('option'),
    ).not.toBeInTheDocument();
  });

  it('says what the API said when the search fails', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes,
      'GET /search': errorReply(500, 'internal_error', 'Search is not available.'),
    });
    renderApp('/posts');
    const box = await openSearch(user);
    await user.type(box, 'zzz');
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Error: Search is not available.'),
    );
  });

  it('matches pages in the browser, including ventures by name, without asking the API', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes);
    renderApp('/posts');
    const box = await openSearch(user);
    await user.type(box, 'c');
    const labels = () =>
      dialogOptions().map((option) => option.querySelector('.search-option-label')?.textContent);
    expect(labels()).toEqual([
      'Calendar',
      'Campaigns',
      'Accounts',
      'Add accounts from a list',
      'Instagram and Facebook connection',
    ]);
    await user.clear(box);
    await user.type(box, 'adopt');
    expect(labels()).toEqual(['AdoptDontShop']);
    expect(dialogOptions()[0]).toHaveTextContent('Venture');
    expect(calls.some((call) => call.path.startsWith('/search'))).toBe(false);
  });

  it('is not narrowed by the venture switcher', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes);
    renderApp(`/posts?venture=${ISQ}`);
    await screen.findByText('Showing ideaSquared only.');
    const box = await openSearch(user);
    await user.type(box, 'stu');
    await screen.findByRole('group', { name: 'Posts' });
    expect(calls.find((call) => call.path.startsWith('/search'))?.path).toBe('/search?q=stu');
  });
});

describe('choosing a result', () => {
  it('moves with the arrow keys and opens the active result with Enter', async () => {
    const user = userEvent.setup();
    mockApi({ ...routes, 'GET /posts/p1': { status: 404, body: {} } });
    renderApp('/posts');
    const box = await openSearch(user);
    await user.type(box, 'stu');
    await screen.findByRole('group', { name: 'Posts' });
    const options = dialogOptions();
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(box).toHaveAttribute('aria-activedescendant', options[0]?.id);
    await user.keyboard('{ArrowDown}');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(box).toHaveAttribute('aria-activedescendant', options[1]?.id);
    await user.keyboard('{ArrowUp}{ArrowUp}');
    // Moving up from the first wraps to the last.
    expect(options[options.length - 1]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(currentAddress()).toBe('/posts/p1');
    expect(screen.queryByRole('dialog', { name: 'Search' })).not.toBeInTheDocument();
  });

  it('opens a campaign, an account on its venture page, a page and a venture', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes,
      'GET /campaigns/c1': { status: 404, body: {} },
    });
    renderApp('/posts');
    let box = await openSearch(user);
    await user.type(box, 'stu');
    await user.click(
      await within(await screen.findByRole('dialog', { name: 'Search' })).findByRole('option', {
        name: /Studio series/,
      }),
    );
    expect(currentAddress()).toBe('/campaigns/c1');

    await user.keyboard('{Control>}k{/Control}');
    box = await searchBox();
    await user.type(box, 'stu');
    await user.click(
      await within(await screen.findByRole('dialog', { name: 'Search' })).findByRole('option', {
        name: /X @studio_hq/,
      }),
    );
    expect(currentAddress()).toBe('/accounts?account=a1');

    await user.keyboard('{Control>}k{/Control}');
    box = await searchBox();
    await user.type(box, 'calendar');
    await user.click(dialogOptions()[0] as HTMLElement);
    expect(currentAddress()).toBe('/calendar');

    await user.keyboard('{Control>}k{/Control}');
    box = await searchBox();
    await user.type(box, 'adopt');
    await user.click(dialogOptions()[0] as HTMLElement);
    expect(currentAddress()).toBe(`/ventures/${ADS}`);
  });

  it('closes when the Close button is pressed', async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp('/posts');
    await openSearch(user);
    await user.click(
      within(screen.getByRole('dialog', { name: 'Search' })).getByRole('button', { name: 'Close' }),
    );
    expect(screen.queryByRole('dialog', { name: 'Search' })).not.toBeInTheDocument();
  });
});

describe('the helpers', () => {
  it('matches pages ignoring case and lists all of them for no text', () => {
    expect(matchPages('', []).length).toBe(13);
    expect(matchPages('SYSTEM', []).map((page) => page.to)).toEqual(['/system']);
    expect(matchPages('x', [{ id: 'v1', name: 'Boot Camp' }])).toEqual([]);
  });

  it('turns an answer into options in the order posts, campaigns, accounts', () => {
    const results = resultsFromApi(
      searchResultsDto({
        campaigns: [
          { campaignId: 'c', workspaceId: 'w', workspaceName: 'W', brandName: 'B', name: 'N' },
        ],
        posts: [
          {
            postId: 'p',
            workspaceId: 'w',
            workspaceName: 'W',
            brandName: 'B',
            title: '',
            postCode: null,
            captionPreview: '',
            platforms: [],
          },
        ],
      }),
    );
    expect(results.map((result) => [result.group, result.label])).toEqual([
      ['Posts', 'Untitled post'],
      ['Campaigns', 'N'],
    ]);
  });
});
