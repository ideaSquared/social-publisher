import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { downloadName } from './pages/ReadyToPostPage.js';
import {
  accountDto,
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
  'GET /publishing/summary': {
    status: 200,
    body: { summary: { scheduled: 0, readyToPost, publishing: 0, published: 0, failed: 0 } },
  },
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
    await screen.findByText(/Nothing is waiting to be posted/);
    expect(screen.getByRole('link', { name: 'Ready to post' })).toBeInTheDocument();
  });
});

describe('the Ready to post page', () => {
  it('says so when nothing is waiting', async () => {
    mockApi({ ...session, ...summary(0), ...list([]) });
    renderApp('/ready-to-post');
    expect(await screen.findByRole('heading', { name: 'Ready to post' })).toBeInTheDocument();
    expect(await screen.findByText(/Nothing is waiting to be posted/)).toBeInTheDocument();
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
    expect(first.getByText(/Brand: Alpha\. Workspace: Main workspace\./)).toBeInTheDocument();
    expect(first.getByText('Due 13 Dec 2026, 08:00 (Europe/London).')).toBeInTheDocument();
    expect(first.getByText('Older caption & more')).toBeInTheDocument();
    expect(first.getByText('20 of 280 characters')).toBeInTheDocument();
    expect(first.getByAltText('Image for Launch post')).toHaveAttribute('src', '/media/photo.jpg');
    expect(first.getByRole('link', { name: 'Launch post' })).toHaveAttribute(
      'href',
      '/workspaces/w1/posts/p-old',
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
      'GET /publishing/summary': () => ({
        status: 200,
        body: {
          summary: { scheduled: 0, readyToPost: ready, publishing: 0, published: 0, failed: 0 },
        },
      }),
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
    expect(screen.getByRole('heading', { name: 'Marked as posted just now' })).toBeInTheDocument();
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
    expect(await screen.findByText(/Nothing is waiting to be posted/)).toBeInTheDocument();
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
    expect(
      screen.queryByRole('heading', { name: 'Marked as posted just now' }),
    ).not.toBeInTheDocument();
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
    mockApi(workspaceRoutes);
    renderApp('/workspaces/w1');
    expect(await screen.findByText('X @alpha_x')).toBeInTheDocument();
    expect(screen.getByText('Posted by hand')).toBeInTheDocument();
    expect(screen.queryByText('Not connected')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Disconnect/ })).not.toBeInTheDocument();
  });

  it('offers X when adding an account', async () => {
    mockApi(workspaceRoutes);
    renderApp('/workspaces/w1');
    const form = await screen.findByRole('form', { name: 'Add social account to Alpha' });
    expect(within(form).getByRole('option', { name: 'X (posted by hand)' })).toBeInTheDocument();
  });

  it('counts X captions against 280 characters with no hashtag limit', async () => {
    const user = userEvent.setup();
    mockApi(workspaceRoutes);
    renderApp('/workspaces/w1/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_x/));
    const group = screen.getByRole('group', { name: 'X @alpha_x' });
    expect(within(group).getByText('0 of 280 characters')).toBeInTheDocument();
    await user.type(within(group).getByLabelText('Caption'), 'Hello #one');
    expect(within(group).getByText('10 of 280 characters')).toBeInTheDocument();
    expect(within(group).queryByText(/hashtags/)).not.toBeInTheDocument();
    // No image is needed to schedule an X post.
    expect(within(group).queryByText(/need an image/)).not.toBeInTheDocument();
    expect(
      within(group).getByLabelText('Schedule for (Europe/London time)'),
    ).toHaveAccessibleDescription(/becomes ready to post/);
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
    renderApp('/workspaces/w1/posts/p1');
    const status = await screen.findByText('Status');
    expect(status.nextElementSibling).toHaveTextContent('Ready to post');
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
    renderApp('/workspaces/w1/posts/p1');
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
