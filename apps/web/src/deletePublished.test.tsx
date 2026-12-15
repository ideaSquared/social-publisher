import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { INSTAGRAM_DELETE_PERMISSION_MESSAGE } from '@sp/contracts';
import type { Platform, VariantDto } from '@sp/contracts';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { planDeletePost, planPostNow } from './publishing.js';
import {
  accountDto,
  brandDto,
  errorReply,
  listItem,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const FB_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556611';
const IG_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556612';
const X_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556613';
const PUBLISHED_AT = '2027-07-01T08:30:00.000Z';
const DELETED_AT = '2027-07-02T08:30:00.000Z';

const alpha = brandDto({ id: ALPHA, name: 'Alpha' });
const accounts = [
  accountDto({
    id: FB_ACCOUNT,
    brandId: ALPHA,
    platform: 'facebook',
    handle: 'Adopt Dont Shop',
    publishMode: 'automatic',
  }),
  accountDto({ id: IG_ACCOUNT, brandId: ALPHA, platform: 'instagram', handle: 'alpha_ig' }),
  accountDto({ id: X_ACCOUNT, brandId: ALPHA, platform: 'x', handle: 'alpha_x' }),
];

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function workspaceRoutes(canManage = true) {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto({ canManage }) } },
    'GET /workspaces/w1/brands': { status: 200, body: { brands: [alpha] } },
    'GET /workspaces/w1/accounts': { status: 200, body: { accounts } },
  };
}

const PLATFORM_ACCOUNT: Record<string, string> = {
  facebook: FB_ACCOUNT,
  instagram: IG_ACCOUNT,
  x: X_ACCOUNT,
};

/** A published variant. Facebook is linked, so the app posts for it. */
function published(platform: Platform, overrides: Partial<VariantDto> = {}): VariantDto {
  const handle =
    platform === 'facebook' ? 'Adopt Dont Shop' : platform === 'instagram' ? 'alpha_ig' : 'alpha_x';
  return variantDto({
    id: `v-${platform}`,
    socialAccountId: PLATFORM_ACCOUNT[platform] ?? '',
    platform,
    handle,
    publishMode: platform === 'x' ? 'manual' : 'automatic',
    caption: `Caption for ${platform}`,
    status: 'published',
    scheduledAt: PUBLISHED_AT,
    publishedAt: PUBLISHED_AT,
    externalPostId: platform === 'x' ? null : `${platform}_post`,
    ...overrides,
  });
}

const DELETE_ALL = 'Delete post and everything on it';

async function typeDelete(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.type(screen.getByLabelText('Type DELETE to confirm'), 'DELETE');
}

const postOf = (...variants: VariantDto[]) => postDto({ brandId: ALPHA, variants });

describe('a published post on an account the app can delete from', () => {
  const variant = published('facebook');

  it('offers Check and Delete, and does not call the platform on load', async () => {
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
    });
    renderApp('/posts/p1');
    const block = await screen.findByRole('group', {
      name: /^(Instagram|Facebook|Discord|X) [^:]+$/,
    });
    expect(within(block).getByRole('button', { name: 'Check if still on Facebook' })).toBeVisible();
    expect(within(block).getByRole('button', { name: 'Delete from Facebook' })).toBeVisible();
    expect(within(block).queryByRole('button', { name: 'Mark as deleted' })).toBeNull();
    expect(calls.map((call) => `${call.method} ${call.path}`)).not.toContain(
      'POST /variants/v-facebook/check',
    );
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('asks first, then deletes and shows the Deleted status with its time', async () => {
    const user = userEvent.setup();
    const done = { ...variant, status: 'deleted' as const, deletedAt: DELETED_AT };
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
      'POST /variants/v-facebook/delete-from-platform': {
        status: 200,
        body: { post: postOf(done), outcome: 'removed' },
      },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete from Facebook' }));
    expect(
      screen.getByText('Delete this post from Adopt Dont Shop on Facebook? This cannot be undone.'),
    ).toBeVisible();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText('Deleted from Facebook.')).toBeVisible();
    const block = screen.getByRole('group', { name: /^(Instagram|Facebook|Discord|X) [^:]+$/ });
    expect(within(block).getByText('Deleted')).toBeVisible();
    expect(within(block).getByText('Fri 2 Jul 2027, 09:30')).toBeVisible();
    expect(within(block).queryByRole('button', { name: /Delete from/ })).toBeNull();
  });

  it('can be cancelled without sending anything', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete from Facebook' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Delete from Facebook' })).toBeVisible();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('says so when the post was already gone from the platform', async () => {
    const user = userEvent.setup();
    const done = { ...variant, status: 'deleted' as const, deletedAt: DELETED_AT };
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
      'POST /variants/v-facebook/delete-from-platform': {
        status: 200,
        body: { post: postOf(done), outcome: 'already_gone' },
      },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete from Facebook' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(
      await screen.findByText('This post was already gone from Facebook. It is marked as deleted.'),
    ).toBeVisible();
  });

  it('shows the refusal and keeps the post published when Facebook could not delete it', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
      'POST /variants/v-facebook/delete-from-platform': errorReply(
        409,
        'conflict',
        'Facebook is limiting requests from this app. Try again later.',
      ),
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete from Facebook' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Facebook is limiting requests from this app. Try again later.',
    );
    const block = screen.getByRole('group', { name: /^(Instagram|Facebook|Discord|X) [^:]+$/ });
    expect(within(block).getAllByText('Published').length).toBeGreaterThan(0);
  });
});

describe('checking whether a post is still there', () => {
  const variant = published('instagram');

  it.each([
    ['exists', null, 'This post is still on Instagram.'],
    [
      'gone',
      null,
      'This post is no longer on Instagram. Use Delete from Instagram to record that it is deleted.',
    ],
    [
      'unknown',
      'Instagram could not be reached.',
      'Instagram could not be asked whether this post is still there. Instagram could not be reached.',
    ],
  ])('reports %s', async (presence, message, expected) => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
      'POST /variants/v-instagram/check': {
        status: 200,
        body: { post: postOf(variant), presence, message },
      },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Check if still on Instagram' }));
    expect(await screen.findByText(expected)).toBeVisible();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    // Checking changes nothing.
    expect(
      within(
        screen.getByRole('group', { name: /^(Instagram|Facebook|Discord|X) [^:]+$/ }),
      ).getAllByText('Published').length,
    ).toBeGreaterThan(0);
  });

  it('is not offered for a platform the app cannot see', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(published('x')) } },
    });
    renderApp('/posts/p1');
    await screen.findByRole('button', { name: 'Mark as deleted' });
    expect(screen.queryByRole('button', { name: /Check if still on/ })).toBeNull();
  });
});

describe('a published post the app cannot delete', () => {
  it('Instagram: the app tries, and Mark as deleted stays as the fallback when Instagram refuses', async () => {
    const user = userEvent.setup();
    const variant = published('instagram', { externalUrl: 'https://www.instagram.com/p/abc/' });
    const done = { ...variant, status: 'deleted' as const, deletedAt: DELETED_AT };
    const refusal = `${INSTAGRAM_DELETE_PERMISSION_MESSAGE} Delete it on Instagram yourself, then use Mark as deleted.`;
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
      'POST /variants/v-instagram/delete-from-platform': errorReply(409, 'conflict', refusal),
      'POST /variants/v-instagram/mark-deleted': {
        status: 200,
        body: { post: postOf(done), checked: 'gone' },
      },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete from Instagram' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText(refusal)).toBeVisible();

    await user.click(await screen.findByRole('button', { name: 'Mark as deleted' }));
    expect(
      screen.getByText(
        'If Instagram refused to let this app delete the post. Delete this post from @alpha_ig on Instagram yourself, then confirm here that it is deleted.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open the post on Instagram' })).toHaveAttribute(
      'href',
      'https://www.instagram.com/p/abc/',
    );
    expect(calls.some((call) => call.path.endsWith('/mark-deleted'))).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Confirm mark as deleted' }));
    expect(
      await screen.findByText('Marked as deleted. Instagram confirmed that the post is gone.'),
    ).toBeVisible();
  });

  it('Instagram: shows the server refusal while the post is still there', async () => {
    const user = userEvent.setup();
    const variant = published('instagram');
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
      'POST /variants/v-instagram/mark-deleted': errorReply(
        409,
        'still_on_platform',
        'This post is still on Instagram. Delete it there first.',
      ),
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Mark as deleted' }));
    expect(screen.queryByRole('link', { name: /Open the post/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Confirm mark as deleted' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This post is still on Instagram. Delete it there first.',
    );
    expect(
      within(
        screen.getByRole('group', { name: /^(Instagram|Facebook|Discord|X) [^:]+$/ }),
      ).getAllByText('Published').length,
    ).toBeGreaterThan(0);
  });

  it('Instagram: says when it could not be checked', async () => {
    const user = userEvent.setup();
    const variant = published('instagram');
    const done = { ...variant, status: 'deleted' as const, deletedAt: DELETED_AT };
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
      'POST /variants/v-instagram/mark-deleted': {
        status: 200,
        body: { post: postOf(done), checked: 'unknown' },
      },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Mark as deleted' }));
    await user.click(screen.getByRole('button', { name: 'Confirm mark as deleted' }));
    expect(
      await screen.findByText(
        'Marked as deleted. The app could not check with Instagram that the post is gone.',
      ),
    ).toBeVisible();
  });

  it('by hand: marks it on the owner’s word', async () => {
    const user = userEvent.setup();
    const variant = published('x');
    const done = { ...variant, status: 'deleted' as const, deletedAt: DELETED_AT };
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
      'POST /variants/v-x/mark-deleted': {
        status: 200,
        body: { post: postOf(done), checked: 'not_checked' },
      },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Mark as deleted' }));
    expect(
      screen.getByText(
        'This app cannot delete posts on X. Delete this post from @alpha_x on X yourself, then confirm here that it is deleted.',
      ),
    ).toBeVisible();
    expect(screen.queryByText(/will check with X/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Confirm mark as deleted' }));
    expect(
      await screen.findByText(
        'Marked as deleted. The app cannot check X, so this is on your word.',
      ),
    ).toBeVisible();
  });

  it('shows no delete controls to someone who cannot manage the workspace', async () => {
    mockApi({
      ...workspaceRoutes(false),
      'GET /posts/p1': { status: 200, body: { post: postOf(published('facebook')) } },
    });
    renderApp('/posts/p1');
    expect(await screen.findByText(/do not have permission/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Delete|deleted|Check/ })).toBeNull();
  });
});

describe('deleting the whole post', () => {
  const facebook = published('facebook');
  const instagram = published('instagram');
  const x = published('x');

  it('lists what will happen to each account before anything is sent', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(facebook, instagram, x) } },
      'DELETE /posts/p1': { status: 204 },
      'GET /posts': { status: 200, body: { posts: [] } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete post' }));
    const confirm = screen.getByRole('group', { name: 'Confirm deleting this post' });
    expect(
      within(confirm).getByText('Delete this whole post? This cannot be undone.'),
    ).toBeVisible();
    expect(
      within(confirm).getByText(/The post, its captions and its schedule will be removed/),
    ).toBeVisible();
    expect(
      within(confirm).getByText('Adopt Dont Shop (Facebook) will be deleted from Facebook.'),
    ).toBeVisible();
    expect(
      within(confirm).getByText(
        '@alpha_ig (Instagram) will be deleted from Instagram. If Instagram refuses, you delete it on Instagram yourself, then use Mark as deleted.',
      ),
    ).toBeVisible();
    expect(
      within(confirm).getByText(
        '@alpha_x (X): this app cannot delete it on X. It will only be removed from this app. Delete it on X yourself.',
      ),
    ).toBeVisible();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    expect(within(confirm).getByRole('button', { name: DELETE_ALL })).toBeDisabled();
    await typeDelete(user);
    await user.click(within(confirm).getByRole('button', { name: DELETE_ALL }));
    expect(await screen.findByText('There are no posts yet.')).toBeVisible();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true);
  });

  it('shows the refusal and stays on the page when a post is still on the platform', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(instagram) } },
      'DELETE /posts/p1': errorReply(
        409,
        'still_on_platform',
        'This post is still on @alpha_ig on Instagram. Delete it there first.',
      ),
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete post' }));
    await typeDelete(user);
    await user.click(screen.getByRole('button', { name: DELETE_ALL }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This post is still on @alpha_ig on Instagram. Delete it there first.',
    );
    expect(screen.getByRole('button', { name: DELETE_ALL })).toBeVisible();
  });

  it('warns about a variant that is being published, and the server refuses', async () => {
    const user = userEvent.setup();
    const publishing = published('facebook', { status: 'publishing', publishedAt: null });
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(publishing) } },
      'GET /workspaces/w1/posts/p1': { status: 200, body: { post: postOf(publishing) } },
      'DELETE /posts/p1': errorReply(
        409,
        'conflict',
        'This post is being published now. Wait for that to finish, then delete the post.',
      ),
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete post' }));
    expect(
      screen.getByText(
        'Adopt Dont Shop (Facebook) is being published now. Wait for that to finish.',
      ),
    ).toBeVisible();
    await typeDelete(user);
    await user.click(screen.getByRole('button', { name: DELETE_ALL }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This post is being published now.');
  });

  it('still asks the plain question for a post that was never published', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variantDto({ status: 'draft' })) } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete post' }));
    const confirm = screen.getByRole('group', { name: 'Confirm deleting this post' });
    expect(within(confirm).getByText('Delete this post? This cannot be undone.')).toBeVisible();
    expect(within(confirm).queryByRole('list')).toBeNull();
    expect(within(confirm).queryByRole('textbox')).toBeNull();
    expect(within(confirm).getByRole('button', { name: 'Confirm delete' })).toBeEnabled();
  });

  it('keeps the button disabled until DELETE is typed exactly', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(facebook) } },
      'DELETE /posts/p1': { status: 204 },
      'GET /posts': { status: 200, body: { posts: [] } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete post' }));
    const confirm = screen.getByRole('group', { name: 'Confirm deleting this post' });
    // Cancel has focus, as in the other confirmations.
    expect(within(confirm).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    const input = within(confirm).getByLabelText('Type DELETE to confirm');
    const button = within(confirm).getByRole('button', { name: DELETE_ALL });
    expect(button).toBeDisabled();
    for (const wrong of ['delete', 'DELET', 'DELETE ', 'Delete']) {
      await user.clear(input);
      await user.type(input, wrong);
      expect(button).toBeDisabled();
    }
    await user.clear(input);
    await user.type(input, 'DELETE');
    expect(button).toBeEnabled();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(button);
    expect(await screen.findByText('There are no posts yet.')).toBeVisible();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true);
  });

  it('asks for DELETE when the only history is an account deleted on its platform', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': {
        status: 200,
        body: {
          post: postOf({ ...facebook, status: 'deleted' as const, deletedAt: DELETED_AT }),
        },
      },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete post' }));
    const confirm = screen.getByRole('group', { name: 'Confirm deleting this post' });
    expect(within(confirm).getByLabelText('Type DELETE to confirm')).toBeVisible();
    expect(within(confirm).getByText(/was already deleted on Facebook/)).toBeVisible();
  });

  it('puts Delete post in its own danger area', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(facebook, instagram) } },
    });
    renderApp('/posts/p1');
    const heading = await screen.findByRole('heading', { name: 'The whole post' });
    const zone = heading.closest('.danger-zone') as HTMLElement;
    expect(within(zone).getByText('Danger area')).toBeVisible();
    expect(zone).toHaveTextContent(/Removes: every account it was published to/);
    expect(zone).toHaveTextContent(/Keeps: nothing/);
    // The three ways to delete are in one section, with the whole post last.
    const section = screen.getByRole('heading', { name: 'Delete', level: 2 }).closest('section');
    expect(
      within(section as HTMLElement)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['From one account', 'From chosen accounts', 'The whole post']);
  });
});

describe('a deleted variant', () => {
  const deleted = published('instagram', {
    status: 'deleted',
    deletedAt: DELETED_AT,
    externalPostId: 'instagram_post',
  });

  it('is shown with its own chip and time, is read only, and has no delete controls', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(deleted) } },
    });
    renderApp('/posts/p1');
    const block = await screen.findByRole('group', {
      name: /^(Instagram|Facebook|Discord|X) [^:]+$/,
    });
    expect(within(block).getByText('Deleted')).toBeVisible();
    expect(within(block).getByText('Deleted at')).toBeVisible();
    expect(within(block).getByText(/This post was deleted from Instagram/)).toBeVisible();
    expect(screen.queryByLabelText('Caption')).toBeNull();
    expect(within(block).queryByRole('button', { name: /Delete|Check|Mark/ })).toBeNull();
    // The account can be unticked, which removes it from the post.
    expect(screen.getByRole('checkbox', { name: /@alpha_ig/ })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: /@alpha_ig/ })).toBeChecked();
  });

  it('is sent back unchanged on save, and left out once the account is unticked', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(deleted) } },
      'PUT /posts/p1': { status: 200, body: { post: postOf(deleted) } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    await screen.findByText('Post saved.');
    expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({
      variants: [{ socialAccountId: IG_ACCOUNT, scheduledAt: PUBLISHED_AT }],
    });

    await user.click(screen.getByRole('checkbox', { name: /@alpha_ig/ }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Post saved.');
    expect(calls.filter((call) => call.method === 'PUT').at(-1)?.body).toMatchObject({
      variants: [],
    });
  });

  it('appears with the Deleted chip in the list of posts', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts': { status: 200, body: { posts: [postOf(deleted)].map(listItem) } },
    });
    renderApp('/posts');
    expect(await screen.findByText('Deleted')).toBeVisible();
  });
});

describe('planning', () => {
  it('describes each published account for deleting the post', () => {
    const plan = planDeletePost([
      published('facebook'),
      published('instagram'),
      published('x'),
      variantDto({ status: 'draft' }),
      published('instagram', { id: 'again', status: 'deleted', socialAccountId: 'z' }),
    ]);
    expect(plan.lines).toHaveLength(4);
    expect(plan.publishing).toBe(false);
    expect(planDeletePost([published('facebook', { status: 'publishing' })]).publishing).toBe(true);
  });

  it('skips a deleted account in Save and post now', () => {
    const plan = planPostNow(
      [
        {
          accountId: IG_ACCOUNT,
          platform: 'instagram',
          handle: 'alpha_ig',
          publishMode: 'automatic',
          caption: 'x',
          schedule: '',
          locked: false,
        },
      ],
      [published('instagram', { status: 'deleted', deletedAt: DELETED_AT })],
      [],
      new Date(),
    );
    expect(plan.automatic).toHaveLength(0);
    expect(plan.skipped[0]?.reasons[0]).toMatch(/Deleted from the platform/);
  });
});

describe('delete from accounts', () => {
  const facebook = published('facebook');
  const instagram = published('instagram');
  const x = published('x', { externalUrl: 'https://x.com/alpha_x/status/1' });
  const result = (
    variant: VariantDto,
    outcome: string,
    message: string | null = null,
    url: string | null = null,
  ) => ({
    variantId: variant.id,
    socialAccountId: variant.socialAccountId,
    platform: variant.platform,
    handle: variant.handle,
    outcome,
    message,
    url,
  });

  it('lets the owner choose accounts, then sends one request with exactly those', async () => {
    const user = userEvent.setup();
    const done = { ...facebook, status: 'deleted' as const, deletedAt: DELETED_AT };
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(facebook, instagram, x) } },
      'POST /posts/p1/delete-from-accounts': {
        status: 200,
        body: {
          post: postOf(done, instagram, x),
          results: [
            result(facebook, 'removed'),
            result(
              x,
              'must_delete_yourself',
              'This app cannot delete posts on X.',
              'https://x.com/alpha_x/status/1',
            ),
          ],
        },
      },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete from accounts…' }));
    const confirm = screen.getByRole('group', { name: 'Confirm deleting from accounts' });
    const boxes = within(confirm).getAllByRole('checkbox');
    expect(boxes).toHaveLength(3);
    for (const box of boxes) expect(box).toBeChecked();
    expect(within(confirm).getByText('Will be deleted on Facebook.')).toBeVisible();
    expect(
      within(confirm).getByText(
        'Will be deleted on Instagram. If Instagram refuses, you delete it on Instagram yourself, then use Mark as deleted.',
      ),
    ).toBeVisible();
    expect(
      within(confirm).getByText(/Posted by hand. This app cannot delete it on X/),
    ).toBeVisible();
    expect(within(confirm).getByRole('link', { name: 'Open the post' })).toHaveAttribute(
      'href',
      'https://x.com/alpha_x/status/1',
    );
    const run = within(confirm).getByRole('button', { name: 'Delete from 3 accounts' });
    expect(calls.some((call) => call.method === 'POST')).toBe(false);

    await user.click(within(confirm).getByRole('button', { name: 'Select none' }));
    expect(within(confirm).getByRole('button', { name: 'Delete from 0 accounts' })).toBeDisabled();
    await user.click(within(confirm).getByRole('checkbox', { name: /Adopt Dont Shop/ }));
    expect(within(confirm).getByRole('button', { name: 'Delete from 1 account' })).toBeEnabled();
    await user.click(within(confirm).getByRole('checkbox', { name: /alpha_x/ }));
    expect(run).toHaveAccessibleName('Delete from 2 accounts');
    await user.click(within(confirm).getByRole('button', { name: 'Select all' }));
    expect(run).toHaveAccessibleName('Delete from 3 accounts');
    await user.click(within(confirm).getByRole('checkbox', { name: /alpha_ig/ }));
    await user.click(run);

    const title = await screen.findByText('Delete from accounts finished.');
    const list = title.closest('.result-banner') as HTMLElement;
    expect(
      within(list).getByRole('row', {
        name: /Adopt Dont Shop \(Facebook\).*deleted from Facebook\./,
      }),
    ).toBeVisible();
    expect(list).toHaveFocus();
    expect(within(list).getByRole('link', { name: 'Open the post on X' })).toHaveAttribute(
      'href',
      'https://x.com/alpha_x/status/1',
    );
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ variantIds: [facebook.id, x.id] });
    expect(screen.getAllByText('Deleted').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Delete post' })).toBeVisible();
  });

  it('can be cancelled without sending anything', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(facebook, instagram) } },
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete from accounts…' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Delete from accounts…' })).toHaveFocus();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('is shown with two published accounts, and hidden with one', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(facebook, instagram) } },
      'GET /posts/p2': { status: 200, body: { post: postOf(facebook) } },
      'GET /posts/p3': {
        status: 200,
        body: {
          post: postOf(
            facebook,
            { ...instagram, status: 'deleted' as const, deletedAt: DELETED_AT },
            published('x', { status: 'cancelled', publishedAt: null }),
          ),
        },
      },
    });
    const first = renderApp('/posts/p1');
    expect(await screen.findByRole('button', { name: 'Delete from accounts…' })).toBeVisible();
    first.unmount();
    // One published account: the account's own button and Delete post cover it.
    const second = renderApp('/posts/p2');
    await screen.findByRole('button', { name: 'Delete from Facebook' });
    expect(screen.queryByRole('button', { name: 'Delete from accounts…' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Delete from accounts' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete post' })).toBeVisible();
    second.unmount();
    // Deleted and cancelled accounts do not count.
    renderApp('/posts/p3');
    await screen.findByRole('button', { name: 'Delete post' });
    expect(screen.queryByRole('button', { name: 'Delete from accounts…' })).toBeNull();
  });

  it('keeps the three actions apart by name', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(facebook, instagram) } },
    });
    renderApp('/posts/p1');
    await screen.findByRole('button', { name: 'Delete from accounts…' });
    expect(screen.getByRole('button', { name: 'Delete from Facebook' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Delete post' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /all accounts/ })).toBeNull();
  });

  it('shows the error when the request fails', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(facebook, instagram) } },
      'POST /posts/p1/delete-from-accounts': errorReply(
        403,
        'forbidden',
        'You cannot delete posts.',
      ),
    });
    renderApp('/posts/p1');
    await user.click(await screen.findByRole('button', { name: 'Delete from accounts…' }));
    await user.click(screen.getByRole('button', { name: 'Delete from 2 accounts' }));
    expect(await screen.findByText('You cannot delete posts.')).toBeVisible();
  });

  it('is not offered for a post with nothing published', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variantDto({ status: 'draft' })) } },
    });
    renderApp('/posts/p1');
    await screen.findByRole('button', { name: 'Delete post' });
    expect(screen.queryByRole('button', { name: 'Delete from accounts…' })).toBeNull();
  });
});

describe('a published post on a Discord account', () => {
  const discordVariant = (linked: boolean) =>
    variantDto({
      id: 'v-discord',
      socialAccountId: '9a1d2c3e-1111-4222-8333-444455556614',
      platform: 'discord',
      handle: 'Sample Server',
      publishMode: linked ? 'automatic' : 'manual',
      caption: 'Caption for discord',
      status: 'published',
      scheduledAt: PUBLISHED_AT,
      publishedAt: PUBLISHED_AT,
      externalPostId: '444444444444444444',
    });

  it('with a webhook offers Check and Delete from Discord, and deletes after asking', async () => {
    const user = userEvent.setup();
    const variant = discordVariant(true);
    expect(variant.removal).toBe('api');
    const done = { ...variant, status: 'deleted' as const, deletedAt: DELETED_AT };
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
      'POST /variants/v-discord/delete-from-platform': {
        status: 200,
        body: { post: postOf(done), outcome: 'removed' },
      },
    });
    renderApp('/posts/p1');
    const block = await screen.findByRole('group', {
      name: /^(Instagram|Facebook|Discord|X) [^:]+$/,
    });
    expect(within(block).getByRole('button', { name: 'Check if still on Discord' })).toBeVisible();
    expect(within(block).queryByRole('button', { name: 'Mark as deleted' })).toBeNull();
    await user.click(within(block).getByRole('button', { name: 'Delete from Discord' }));
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText('Deleted from Discord.')).toBeVisible();
  });

  it('without a webhook is posted by hand: only Mark as deleted is offered', async () => {
    const variant = discordVariant(false);
    expect(variant.removal).toBe('by_hand');
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p1': { status: 200, body: { post: postOf(variant) } },
    });
    renderApp('/posts/p1');
    const block = await screen.findByRole('group', {
      name: /^(Instagram|Facebook|Discord|X) [^:]+$/,
    });
    expect(within(block).queryByRole('button', { name: /Delete from Discord/ })).toBeNull();
    expect(within(block).queryByRole('button', { name: /Check if still on/ })).toBeNull();
    expect(within(block).getByRole('button', { name: 'Mark as deleted' })).toBeVisible();
  });

  it('is described as deleted from Discord when the post is deleted', () => {
    const plan = planDeletePost([discordVariant(true)]);
    expect(plan.lines).toHaveLength(1);
    expect(plan.lines[0]).toContain('will be deleted from Discord');
  });
});
