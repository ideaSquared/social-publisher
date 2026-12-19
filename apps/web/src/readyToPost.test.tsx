import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { downloadName } from './pages/ReadyToPostPage.js';
import {
  accountDto,
  attentionReply,
  brandDto,
  calendarEntryDto,
  errorReply,
  mockApi,
  postDto,
  readyItemDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';
import { accountsPageRoutes } from './test/helpers.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const X_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556699';

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const session = { 'GET /auth/session': { status: 200, body: sessionDto() } };
const summary = (readyToPost: number) => ({
  'GET /attention': attentionReply({ readyToPost }),
});
const list = (items: readonly unknown[]) => ({
  'GET /ready-to-post': { status: 200, body: { items, count: items.length } },
});

const older = readyItemDto({
  variantId: 'v-old',
  postId: 'p-old',
  handle: 'alpha_x',
  caption: 'Older caption & more',
  scheduledAt: '2026-12-13T08:00:00.000Z',
});
const newer = readyItemDto({
  variantId: 'v-new',
  postId: 'p-new',
  handle: 'beta_x',
  brandName: 'Beta',
  caption: 'Newer caption',
  scheduledAt: '2026-12-14T09:30:00.000Z',
  image: null,
});

describe('downloadName', () => {
  it('keeps the name and gives it a .jpg ending', () => {
    expect(downloadName('summer photo.png')).toBe('summer photo.jpg');
    expect(downloadName('photo')).toBe('photo.jpg');
    expect(downloadName('.png')).toBe('image.jpg');
  });
});

describe('the Ready to post menu entry', () => {
  it('shows how many are waiting when there are some', async () => {
    mockApi({ ...session, ...summary(3), ...list([]) });
    renderApp('/ready-to-post');
    expect(await screen.findByRole('link', { name: 'Ready to post 3 waiting' })).toHaveAttribute(
      'href',
      '/ready-to-post',
    );
  });

  it('shows no count when nothing is waiting', async () => {
    mockApi({ ...session, ...summary(0), ...list([]) });
    renderApp('/ready-to-post');
    await screen.findByText(/Nothing to post by hand in the next 14 days/);
    expect(screen.getByRole('link', { name: 'Ready to post' })).toBeInTheDocument();
  });
});

describe('the Ready to post page', () => {
  it('says so when nothing is waiting', async () => {
    mockApi({ ...session, ...summary(0), ...list([]) });
    renderApp('/ready-to-post');
    expect(await screen.findByRole('heading', { name: 'Ready to post' })).toBeInTheDocument();
    expect(
      await screen.findByText(/Nothing to post by hand in the next 14 days/),
    ).toBeInTheDocument();
  });

  it('shows an error when the list cannot be loaded', async () => {
    mockApi({
      ...session,
      ...summary(0),
      'GET /ready-to-post': errorReply(500, 'internal_error', 'Something went wrong.'),
    });
    renderApp('/ready-to-post');
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong.');
  });

  it('lists each post in the order given, with everything needed to post it', async () => {
    mockApi({ ...session, ...summary(2), ...list([older, newer]) });
    renderApp('/ready-to-post');
    const items = (await screen.findByRole('list', { name: 'Posts waiting to be posted' }))
      .children;
    expect(items).toHaveLength(2);
    const first = within(items[0] as HTMLElement);
    expect(first.getByText('X @alpha_x')).toBeInTheDocument();
    expect(first.getByText(/^Due Sun 13 Dec 2026, 08:00/)).toBeInTheDocument();
    expect(first.getByText(/^Overdue by \d+ days?$/)).toBeInTheDocument();
    expect(screen.getByText('All times are Europe/London time.')).toBeInTheDocument();
    expect(first.getByText('Older caption & more')).toBeInTheDocument();
    expect(first.getByText(/^20 of 280 characters\. Brand: Alpha\./)).toBeInTheDocument();
    expect(first.getByAltText('Image for Launch post')).toHaveAttribute('src', '/media/photo.jpg');
    expect(first.getByRole('link', { name: 'Launch post' })).toHaveAttribute(
      'href',
      '/posts/p-old',
    );
    const second = within(items[1] as HTMLElement);
    expect(second.getByText('X @beta_x')).toBeInTheDocument();
    expect(second.queryByRole('link', { name: 'Download image' })).not.toBeInTheDocument();
  });

  it('links to X with the caption encoded, opening in a new tab', async () => {
    mockApi({ ...session, ...summary(1), ...list([older]) });
    renderApp('/ready-to-post');
    const link = await screen.findByRole('link', { name: 'Open X' });
    expect(link).toHaveAttribute(
      'href',
      'https://x.com/intent/post?text=Older%20caption%20%26%20more',
    );
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('offers the image as a download', async () => {
    mockApi({ ...session, ...summary(1), ...list([older]) });
    renderApp('/ready-to-post');
    const link = await screen.findByRole('link', { name: 'Download image' });
    expect(link).toHaveAttribute('href', '/media/photo.jpg');
    expect(link).toHaveAttribute('download', 'summer photo.jpg');
  });

  it('copies the caption', async () => {
    const user = userEvent.setup();
    mockApi({ ...session, ...summary(1), ...list([older]) });
    renderApp('/ready-to-post');
    await user.click(await screen.findByRole('button', { name: 'Copy caption' }));
    expect(await screen.findByText('Caption copied.')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe('Older caption & more');
  });

  it('marks a post as posted with its address, removes it, and updates the count', async () => {
    const user = userEvent.setup();
    let ready = 2;
    const { calls } = mockApi({
      ...session,
      'GET /attention': () => attentionReply({ readyToPost: ready }),
      ...list([older, newer]),
      'POST /variants/v-old/mark-posted': () => {
        ready = 1;
        return { status: 200, body: { post: postDto() } };
      },
    });
    renderApp('/ready-to-post');
    expect(
      await screen.findByRole('link', { name: 'Ready to post 2 waiting' }),
    ).toBeInTheDocument();
    const items = (await screen.findByRole('list', { name: 'Posts waiting to be posted' }))
      .children;
    const first = within(items[0] as HTMLElement);
    await user.type(first.getByLabelText('Post address (optional)'), ' https://x.com/a/status/1 ');
    await user.click(first.getByRole('button', { name: 'Mark as posted' }));

    await waitFor(() =>
      expect(screen.queryByText('X @alpha_x', { selector: 'p' })).not.toBeInTheDocument(),
    );
    expect(calls.find((call) => call.path === '/variants/v-old/mark-posted')?.body).toEqual({
      postUrl: 'https://x.com/a/status/1',
    });
    expect(
      await screen.findByRole('link', { name: 'Ready to post 1 waiting' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/^Marked as posted: X @alpha_x/)).toBeInTheDocument();
  });

  it('marks a post as posted with no address', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary(1),
      ...list([older]),
      'POST /variants/v-old/mark-posted': { status: 200, body: { post: postDto() } },
    });
    renderApp('/ready-to-post');
    await user.click(await screen.findByRole('button', { name: 'Mark as posted' }));
    expect(
      await screen.findByText(/Nothing to post by hand in the next 14 days/),
    ).toBeInTheDocument();
    expect(calls.find((call) => call.path === '/variants/v-old/mark-posted')?.body).toEqual({
      postUrl: null,
    });
  });

  it('refuses an address that is not on x.com or twitter.com without sending anything', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ ...session, ...summary(1), ...list([older]) });
    renderApp('/ready-to-post');
    await user.type(
      await screen.findByLabelText('Post address (optional)'),
      'https://example.com/a',
    );
    await user.click(screen.getByRole('button', { name: 'Mark as posted' }));
    expect(
      await screen.findByText(/Enter an https address on x\.com or twitter\.com/),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    expect(screen.getByLabelText('Post address (optional)')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  it('shows the server’s reason when marking fails, and keeps the post listed', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...summary(1),
      ...list([older]),
      'POST /variants/v-old/mark-posted': errorReply(
        409,
        'conflict',
        'This is not waiting to be posted. It may already be marked as posted.',
      ),
    });
    renderApp('/ready-to-post');
    await user.click(await screen.findByRole('button', { name: 'Mark as posted' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('may already be marked as posted');
    expect(screen.getByText('X @alpha_x')).toBeInTheDocument();
  });

  it('puts a post marked by mistake back on the list in its place', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary(2),
      ...list([older, newer]),
      'POST /variants/v-old/mark-posted': { status: 200, body: { post: postDto() } },
      'POST /variants/v-old/undo-posted': { status: 200, body: { post: postDto() } },
    });
    renderApp('/ready-to-post');
    const listBefore = await screen.findByRole('list', { name: 'Posts waiting to be posted' });
    await user.click(
      within(listBefore.children[0] as HTMLElement).getByRole('button', { name: 'Mark as posted' }),
    );
    await user.click(await screen.findByRole('button', { name: /^Undo/ }));
    await waitFor(() =>
      expect(calls.some((call) => call.path === '/variants/v-old/undo-posted')).toBe(true),
    );
    const listAfter = await screen.findByRole('list', { name: 'Posts waiting to be posted' });
    await waitFor(() => expect(listAfter.children).toHaveLength(2));
    expect(
      within(listAfter.children[0] as HTMLElement).getByText('X @alpha_x'),
    ).toBeInTheDocument();
    expect(await screen.findByText(/^Put back on the list: X @alpha_x/)).toBeInTheDocument();
    expect(screen.queryByText(/^Marked as posted:/)).not.toBeInTheDocument();
  });
});

describe('the compact list', () => {
  const third = readyItemDto({
    variantId: 'v-third',
    postId: 'p-third',
    handle: 'gamma_x',
    caption: 'Third caption',
    scheduledAt: '2026-12-15T09:00:00.000Z',
  });
  const markRoutes = {
    'POST /variants/v-old/mark-posted': { status: 200, body: { post: postDto() } },
    'POST /variants/v-new/mark-posted': { status: 200, body: { post: postDto() } },
    'POST /variants/v-third/mark-posted': { status: 200, body: { post: postDto() } },
  };

  it('keeps every action on the row and the caption, image and address behind Details', async () => {
    mockApi({ ...session, ...summary(1), ...list([older]) });
    renderApp('/ready-to-post');
    const row = within(
      (await screen.findByRole('list', { name: 'Posts waiting to be posted' }))
        .children[0] as HTMLElement,
    );
    for (const name of ['Copy caption', 'Mark as posted']) {
      expect(row.getByRole('button', { name })).toBeVisible();
    }
    expect(row.getByRole('link', { name: 'Open X' })).toBeVisible();
    expect(row.getByRole('link', { name: 'Download image' })).toBeVisible();
    // What Open X does is said once at the top, not on every row.
    expect(screen.getAllByText(/Open X fills in the caption/)).toHaveLength(1);
    expect(row.getByText('Details').closest('details')).not.toHaveAttribute('open');
  });

  it('reads the post for its notes and link only when Details is opened', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary(1),
      ...list([older]),
      'GET /posts/p-old': {
        status: 200,
        body: {
          post: postDto({ checkNotes: 'Check the link works', link: 'https://example.com/a' }),
        },
      },
    });
    renderApp('/ready-to-post');
    await screen.findByRole('list', { name: 'Posts waiting to be posted' });
    expect(calls.some((call) => call.path === '/posts/p-old')).toBe(false);
    await user.click(screen.getByText('Details'));
    expect(await screen.findByText('Check the link works')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'https://example.com/a' })).toBeVisible();
  });

  it('moves focus to the next row after marking one as posted', async () => {
    const user = userEvent.setup();
    mockApi({ ...session, ...summary(3), ...list([older, newer, third]), ...markRoutes });
    renderApp('/ready-to-post');
    const rows = (await screen.findByRole('list', { name: 'Posts waiting to be posted' })).children;
    await user.click(
      within(rows[1] as HTMLElement).getByRole('button', { name: 'Mark as posted' }),
    );
    expect(await screen.findByText(/^Marked as posted: X @beta_x/)).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(
          screen.getByRole('list', { name: 'Posts waiting to be posted' })
            .children[1] as HTMLElement,
        ).getByRole('button', { name: 'Copy caption' }),
      ).toHaveFocus(),
    );
  });

  it('moves focus to the banner when the last row was marked, and Undo puts it back', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...summary(1),
      ...list([older]),
      ...markRoutes,
      'POST /variants/v-old/undo-posted': { status: 200, body: { post: postDto() } },
    });
    renderApp('/ready-to-post');
    await user.click(await screen.findByRole('button', { name: 'Mark as posted' }));
    const banner = (await screen.findByText(/^Marked as posted: X @alpha_x/)).closest(
      '.result-banner',
    );
    await waitFor(() => expect(banner).toHaveFocus());
    expect(banner).toHaveAttribute('role', 'status');
    await user.click(within(banner as HTMLElement).getByRole('button', { name: /^Undo/ }));
    expect(await screen.findByText(/^Put back on the list: X @alpha_x/)).toBeInTheDocument();
    expect(screen.getByText('X @alpha_x', { selector: 'p' })).toBeInTheDocument();
  });

  it('filters by platform', async () => {
    const user = userEvent.setup();
    const linkedin = readyItemDto({ variantId: 'v-li', platform: 'linkedin', handle: 'Alpha Co' });
    mockApi({ ...session, ...summary(2), ...list([older, linkedin]) });
    renderApp('/ready-to-post');
    await user.selectOptions(await screen.findByLabelText('Show'), 'linkedin');
    const rows = screen.getByRole('list', { name: 'Posts waiting to be posted' }).children;
    expect(rows).toHaveLength(1);
    expect(within(rows[0] as HTMLElement).getByText(/^LinkedIn .*Alpha Co/)).toBeInTheDocument();
  });
});

describe('X in the rest of the app', () => {
  const workspace = workspaceDto();
  const brand = brandDto({ id: ALPHA });
  const xAccount = accountDto({
    id: X_ACCOUNT,
    brandId: ALPHA,
    platform: 'x',
    handle: 'alpha_x',
  });
  const workspaceRoutes = {
    ...session,
    ...summary(0),
    'GET /workspaces/w1': { status: 200, body: { workspace } },
    'GET /workspaces/w1/brands': { status: 200, body: { brands: [brand] } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts: [xAccount] } },
  };

  it('shows an X account as posted by hand, never as not connected', async () => {
    mockApi({ ...workspaceRoutes, ...accountsPageRoutes([xAccount]) });
    renderApp(`/accounts?account=${X_ACCOUNT}`);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'X @alpha_x' }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('dialog', { name: 'X @alpha_x' })).getByText('Posted by hand'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Not connected')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Disconnect/ })).not.toBeInTheDocument();
  });

  it('offers X when adding an account', async () => {
    const user = userEvent.setup();
    mockApi({ ...workspaceRoutes, ...accountsPageRoutes([xAccount], { brands: [brand] }) });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Add an account' }));
    const form = await screen.findByRole('form', { name: 'Add an account' });
    expect(within(form).getByRole('option', { name: 'X (posted by hand)' })).toBeInTheDocument();
  });

  it('counts X captions against 280 characters with no hashtag limit', async () => {
    const user = userEvent.setup();
    mockApi(workspaceRoutes);
    renderApp('/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_x/));
    const caption = screen.getByLabelText('Caption (all accounts)');
    expect(caption).toHaveAccessibleDescription(/X 0 of 280\./);
    await user.type(caption, 'Hello #one');
    expect(caption).toHaveAccessibleDescription(/X 10 of 280\./);
    expect(caption).not.toHaveAccessibleDescription(/hashtags/);
    // No image is needed to schedule an X post.
    expect(screen.queryByText(/need an image/)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        /@alpha_x \(X\) is posted by hand\. At its time the post becomes ready to post/,
      ),
    ).toBeInTheDocument();
  });

  it('explains a ready-to-post variant in the post view, and lets it be cancelled', async () => {
    mockApi({
      ...workspaceRoutes,
      'GET /workspaces/w1/posts/p1': { status: 404, body: {} },
      'GET /posts/p1': {
        status: 200,
        body: {
          post: postDto({
            brandId: ALPHA,
            variants: [
              variantDto({
                id: 'v1',
                socialAccountId: X_ACCOUNT,
                platform: 'x',
                handle: 'alpha_x',
                caption: 'Waiting',
                status: 'ready_to_post',
                scheduledAt: '2026-12-14T09:30:00.000Z',
              }),
            ],
          }),
        },
      },
    });
    renderApp('/posts/p1');
    const row = await screen.findByRole('group', { name: 'X @alpha_x' });
    expect(row.querySelector('.status-chip')).toHaveTextContent('Ready to post');
    expect(screen.getByText(/Post it on X by hand/)).toBeInTheDocument();
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Ready to post' }),
    ).toHaveAttribute('href', '/ready-to-post');
    expect(screen.queryByRole('button', { name: 'Publish now' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel this post' })).toBeInTheDocument();
  });

  it('puts a post marked as posted back from the post view', async () => {
    const user = userEvent.setup();
    const published = postDto({
      brandId: ALPHA,
      variants: [
        variantDto({
          id: 'v1',
          socialAccountId: X_ACCOUNT,
          platform: 'x',
          handle: 'alpha_x',
          status: 'published',
          scheduledAt: '2026-12-14T09:30:00.000Z',
          publishedAt: '2026-12-14T10:00:00.000Z',
          externalUrl: 'https://x.com/a/status/1',
        }),
      ],
    });
    const back = postDto({
      brandId: ALPHA,
      variants: [
        variantDto({
          id: 'v1',
          socialAccountId: X_ACCOUNT,
          platform: 'x',
          handle: 'alpha_x',
          status: 'ready_to_post',
          scheduledAt: '2026-12-14T09:30:00.000Z',
        }),
      ],
    });
    mockApi({
      ...workspaceRoutes,
      'GET /posts/p1': { status: 200, body: { post: published } },
      'POST /variants/v1/undo-posted': { status: 200, body: { post: back } },
    });
    renderApp('/posts/p1');
    expect(await screen.findByText('Posted by hand at')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View the post on X' })).toHaveAttribute(
      'href',
      'https://x.com/a/status/1',
    );
    await user.click(screen.getByRole('button', { name: 'Mark as not posted' }));
    expect(await screen.findByText(/Post it on X by hand/)).toBeInTheDocument();
  });

  it('shows the ready to post status on the calendar with its own chip', async () => {
    mockApi({
      ...session,
      ...summary(1),
      'GET /workspaces': { status: 200, body: { workspaces: [workspace] } },
      'GET /calendar': {
        status: 200,
        body: {
          entries: [
            calendarEntryDto({
              status: 'ready_to_post',
              platform: 'x',
              handle: 'alpha_x',
              at: new Date().toISOString(),
            }),
          ],
        },
      },
    });
    renderApp('/calendar');
    const chip = await screen.findByText('Ready to post', { selector: '.status-chip' });
    expect(chip).toHaveClass('status-ready_to_post');
  });
});
