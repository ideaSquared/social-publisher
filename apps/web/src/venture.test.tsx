import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  approvalItemDto,
  attentionReply,
  mockApi,
  postDto,
  postListItemDto,
  readyItemDto,
} from './test/mockApi.js';
import { ADS, ISQ, TWO_VENTURES, currentAddress, renderApp } from './test/helpers.js';
import { VENTURE_STORAGE_KEY } from './venture.js';

function requests(calls: readonly { readonly path: string }[], prefix: string): string[] {
  return calls.filter((call) => call.path.startsWith(prefix)).map((call) => call.path);
}

const listRoutes = {
  ...TWO_VENTURES,
  'GET /posts': { status: 200, body: { posts: [] } },
  'GET /calendar': { status: 200, body: { entries: [] } },
};

describe('the venture switcher', () => {
  it('is a labelled select that starts on All ventures and lists every venture by name', async () => {
    mockApi(listRoutes);
    renderApp('/posts');
    await screen.findByRole('option', { name: 'AdoptDontShop' });
    const select = screen.getByLabelText('Venture');
    expect(select).toHaveValue('');
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['All ventures', 'ideaSquared', 'AdoptDontShop']);
  });

  it('filters the counts in the navigation and the page at once', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...listRoutes,
      'GET /attention': (call) =>
        attentionReply({ readyToPost: call.path.includes(`workspaceId=${ISQ}`) ? 1 : 7 }),
    });
    renderApp('/posts');
    expect(
      await screen.findByRole('link', { name: 'Ready to post 7 waiting' }),
    ).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Venture'), ISQ);
    expect(
      await screen.findByRole('link', { name: 'Ready to post 1 waiting' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(requests(calls, '/posts')).toContain(`/posts?workspaceId=${ISQ}`));
    expect(requests(calls, '/attention')).toContain(`/attention?workspaceId=${ISQ}`);
    // Back to every venture: no workspaceId again.
    await user.selectOptions(screen.getByLabelText('Venture'), '');
    await screen.findByRole('link', { name: 'Ready to post 7 waiting' });
    expect(requests(calls, '/posts').pop()).toBe('/posts');
  });

  it('says on each filtered page that it shows one venture only, with a way back', async () => {
    const user = userEvent.setup();
    mockApi(listRoutes);
    renderApp('/posts');
    await screen.findByRole('heading', { level: 1, name: 'Posts' });
    expect(screen.queryByText(/only\.$/)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Venture'), ADS);
    expect(await screen.findByText('Showing AdoptDontShop only.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all ventures' }));
    expect(screen.queryByText('Showing AdoptDontShop only.')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Venture')).toHaveValue('');
  });

  it('filters Ready to post by asking the API for one venture', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...TWO_VENTURES,
      'GET /ready-to-post': (call) => {
        const items = call.path.includes(ISQ)
          ? [
              readyItemDto({
                variantId: 'v1',
                workspaceId: ISQ,
                workspaceName: 'ideaSquared',
                title: 'Only mine',
              }),
            ]
          : [
              readyItemDto({
                variantId: 'v1',
                workspaceId: ISQ,
                workspaceName: 'ideaSquared',
                title: 'Only mine',
              }),
              readyItemDto({
                variantId: 'v2',
                workspaceId: ADS,
                workspaceName: 'AdoptDontShop',
                title: 'Theirs',
              }),
            ];
        return { status: 200, body: { items, count: items.length } };
      },
    });
    renderApp('/ready-to-post');
    expect(await screen.findByText('Theirs')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Venture'), ISQ);
    await waitFor(() => expect(screen.queryByText('Theirs')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Only mine' })).toBeInTheDocument();
    expect(requests(calls, '/ready-to-post')).toContain(`/ready-to-post?workspaceId=${ISQ}`);
  });

  it('says in the empty state which venture has nothing waiting', async () => {
    mockApi({
      ...TWO_VENTURES,
      'GET /ready-to-post': { status: 200, body: { items: [], count: 0 } },
    });
    renderApp(`/ready-to-post?venture=${ADS}`);
    expect(
      await screen.findByText(/Nothing to post by hand in the next 14 days in AdoptDontShop\./),
    ).toBeInTheDocument();
  });

  it('filters Needs approval by venture in the browser, and its empty state agrees', async () => {
    const user = userEvent.setup();
    mockApi({
      ...TWO_VENTURES,
      'GET /approvals?state=awaiting_approval': {
        status: 200,
        body: {
          items: [
            approvalItemDto({
              post: postDto({ id: 'pa', workspaceId: ISQ, title: 'Mine' }),
              workspaceName: 'ideaSquared',
            }),
            approvalItemDto({
              post: postDto({ id: 'pb', workspaceId: ADS, title: 'Theirs' }),
              workspaceName: 'AdoptDontShop',
            }),
          ],
        },
      },
    });
    renderApp('/needs-approval?view=list');
    expect(await screen.findByRole('article', { name: 'Theirs' })).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Mine' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Venture'), ISQ);
    await waitFor(() =>
      expect(screen.queryByRole('article', { name: 'Theirs' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('article', { name: 'Mine' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Venture'), '');
    await screen.findByRole('article', { name: 'Theirs' });
  });

  it('says which venture has no posts waiting for approval', async () => {
    mockApi({
      ...TWO_VENTURES,
      'GET /approvals?state=awaiting_approval': { status: 200, body: { items: [] } },
    });
    renderApp(`/needs-approval?venture=${ISQ}`);
    expect(
      await screen.findByText('Nothing waiting for approval in ideaSquared.'),
    ).toBeInTheDocument();
  });

  it('lists posts of one venture with the venture’s own time zone and no venture label', async () => {
    mockApi({
      ...listRoutes,
      'GET /posts': {
        status: 200,
        body: {
          posts: [
            postListItemDto({
              id: 'p1',
              title: 'Hello',
              workspaceId: ADS,
              workspaceName: 'AdoptDontShop',
            }),
          ],
        },
      },
    });
    renderApp(`/posts?venture=${ADS}`);
    await screen.findByRole('link', { name: 'Hello' });
    expect(screen.getByText('Brand: Alpha')).toBeInTheDocument();
    expect(screen.queryByText(/Venture: AdoptDontShop/)).not.toBeInTheDocument();
  });
});

describe('the ?venture= parameter', () => {
  it('sets the choice, then removes itself from the address and keeps the rest', async () => {
    const { calls } = mockApi(listRoutes);
    renderApp(`/posts?filter=failed&venture=${ADS}#top`);
    await waitFor(() => expect(currentAddress()).toBe('/posts?filter=failed#top'));
    expect(screen.getByLabelText('Venture')).toHaveValue(ADS);
    expect(window.sessionStorage.getItem(VENTURE_STORAGE_KEY)).toBe(ADS);
    // The page asked for the venture straight away, never for all of them first.
    const posts = requests(calls, '/posts');
    expect(posts.every((path) => path.includes(`workspaceId=${ADS}`))).toBe(true);
  });

  it('clears the choice with ?venture=all', async () => {
    window.sessionStorage.setItem(VENTURE_STORAGE_KEY, ISQ);
    mockApi(listRoutes);
    renderApp('/posts?venture=all');
    await waitFor(() => expect(currentAddress()).toBe('/posts'));
    expect(screen.getByLabelText('Venture')).toHaveValue('');
    expect(window.sessionStorage.getItem(VENTURE_STORAGE_KEY)).toBeNull();
  });

  it('falls back to All ventures for an id the user cannot see', async () => {
    mockApi(listRoutes);
    renderApp('/posts?venture=nobody');
    await waitFor(() => expect(currentAddress()).toBe('/posts'));
    expect(screen.getByLabelText('Venture')).toHaveValue('');
    expect(window.sessionStorage.getItem(VENTURE_STORAGE_KEY)).toBeNull();
  });
});

describe('keeping the choice', () => {
  it('stores the choice for this browser session', async () => {
    const user = userEvent.setup();
    mockApi(listRoutes);
    renderApp('/posts');
    await screen.findByRole('option', { name: 'ideaSquared' });
    await user.selectOptions(screen.getByLabelText('Venture'), ISQ);
    expect(window.sessionStorage.getItem(VENTURE_STORAGE_KEY)).toBe(ISQ);
    await user.selectOptions(screen.getByLabelText('Venture'), '');
    expect(window.sessionStorage.getItem(VENTURE_STORAGE_KEY)).toBeNull();
  });

  it('applies a stored choice on a fresh load', async () => {
    window.sessionStorage.setItem(VENTURE_STORAGE_KEY, ADS);
    const { calls } = mockApi(listRoutes);
    renderApp('/posts');
    await waitFor(() => expect(screen.getByLabelText('Venture')).toHaveValue(ADS));
    await screen.findByText('Showing AdoptDontShop only.');
    expect(requests(calls, '/posts')).toEqual([`/posts?workspaceId=${ADS}`]);
  });

  it('falls back to All ventures, and forgets it, when the stored venture is not visible', async () => {
    window.sessionStorage.setItem(VENTURE_STORAGE_KEY, 'gone');
    const { calls } = mockApi(listRoutes);
    renderApp('/posts');
    await screen.findByRole('heading', { level: 1, name: 'Posts' });
    expect(screen.getByLabelText('Venture')).toHaveValue('');
    await waitFor(() => expect(window.sessionStorage.getItem(VENTURE_STORAGE_KEY)).toBeNull());
    expect(requests(calls, '/posts').every((path) => path === '/posts')).toBe(true);
  });

  it('starts a new browser session on All ventures', async () => {
    mockApi(listRoutes);
    renderApp('/posts');
    expect(await screen.findByLabelText('Venture')).toHaveValue('');
  });
});
