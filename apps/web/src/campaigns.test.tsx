import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import {
  accountDto,
  brandDto,
  campaignDetailDto,
  campaignDto,
  errorReply,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';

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
    'GET /workspaces/w1/brands': {
      status: 200,
      body: { brands: [brandDto({ id: ALPHA, name: 'Alpha' })] },
    },
    'GET /workspaces/w1/accounts': {
      status: 200,
      body: { accounts: [accountDto({ id: 'a1', brandId: ALPHA })] },
    },
  };
}

describe('the campaigns list', () => {
  it('shows each campaign with how many posts are in each state', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': {
        status: 200,
        body: {
          campaigns: [
            campaignDto({
              id: 'c1',
              name: 'Spring launch',
              stage: 'awareness',
              status: 'active',
              type: 'Always-on',
              counts: { total: 12, awaitingApproval: 3, scheduled: 5, published: 4 },
            }),
            campaignDto({ id: 'c2', name: 'Quiet one' }),
          ],
        },
      },
    });
    renderApp('/workspaces/w1/campaigns');
    expect(await screen.findByRole('link', { name: 'Spring launch' })).toHaveAttribute(
      'href',
      '/workspaces/w1/campaigns/c1',
    );
    expect(screen.getByText('Brand: Alpha · Active · Awareness · Always-on')).toBeInTheDocument();
    const counts = screen.getAllByRole('list', { name: 'Posts in this campaign' });
    expect(
      within(counts[0] as HTMLElement)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['12 posts', '3 awaiting approval', '5 scheduled', '4 published']);
    expect(screen.getByRole('link', { name: 'Campaigns' })).toHaveAttribute('aria-current', 'page');
  });

  it('adds a campaign', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
      'POST /workspaces/w1/campaigns': {
        status: 201,
        body: { campaign: campaignDto({ id: 'new', name: 'Autumn push' }) },
      },
    });
    renderApp('/workspaces/w1/campaigns');
    expect(await screen.findByText('This workspace has no campaigns yet.')).toBeInTheDocument();
    const form = screen.getByRole('form', { name: 'New campaign' });
    await user.type(within(form).getByLabelText('Name'), 'Autumn push');
    await user.selectOptions(within(form).getByLabelText('Stage'), 'Conversion');
    await user.type(within(form).getByLabelText('Goal (optional)'), 'More sign-ups');
    await user.click(within(form).getByRole('button', { name: 'Add campaign' }));
    expect(await screen.findByRole('link', { name: 'Autumn push' })).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      brandId: ALPHA,
      name: 'Autumn push',
      stage: 'conversion',
      goal: 'More sign-ups',
      status: 'planned',
    });
    expect(within(form).getByLabelText('Name')).toHaveValue('');
  });

  it('asks for a name, and shows a duplicate name against the field', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
      'POST /workspaces/w1/campaigns': errorReply(409, 'conflict', 'Taken.'),
    });
    renderApp('/workspaces/w1/campaigns');
    const form = await screen.findByRole('form', { name: 'New campaign' });
    await user.click(within(form).getByRole('button', { name: 'Add campaign' }));
    expect(await within(form).findByText('Enter a name for the campaign.')).toBeInTheDocument();
    await user.type(within(form).getByLabelText('Name'), 'Spring launch');
    await user.click(within(form).getByRole('button', { name: 'Add campaign' }));
    expect(
      await within(form).findByText('This brand already has a campaign with that name.'),
    ).toBeInTheDocument();
    expect(within(form).getByLabelText('Name')).toHaveValue('Spring launch');
  });

  it('hides the form without permission to manage', async () => {
    mockApi({
      ...workspaceRoutes(false),
      'GET /workspaces/w1/campaigns': {
        status: 200,
        body: { campaigns: [campaignDto({ name: 'Read only' })] },
      },
    });
    renderApp('/workspaces/w1/campaigns');
    expect(await screen.findByRole('link', { name: 'Read only' })).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'New campaign' })).not.toBeInTheDocument();
  });
});

describe('a campaign page', () => {
  const post = (id: string, title: string, at: string) =>
    postDto({
      id,
      title,
      postCode: `CODE-${id}`,
      variants: [variantDto({ id: `v-${id}`, status: 'scheduled', scheduledAt: at })],
    });

  const detail = campaignDetailDto({
    name: 'Spring launch',
    goal: 'Get sign-ups',
    callToAction: 'Join the list',
    counts: { total: 2, awaitingApproval: 0, scheduled: 2, published: 0 },
    posts: [
      post('p1', 'First post', '2099-02-01T09:00:00.000Z'),
      post('p2', 'Second post', '2099-02-02T09:00:00.000Z'),
    ],
    deletion: { posts: 2, publishedPosts: 0, publishedOn: [] },
  });

  it('lists the posts in the order given, and the details that were filled in', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': { status: 200, body: { campaign: detail } },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    expect(await screen.findByRole('heading', { name: 'Spring launch' })).toBeInTheDocument();
    expect(screen.getByText('Get sign-ups', { selector: 'dd' })).toBeInTheDocument();
    expect(screen.getByText('Join the list', { selector: 'dd' })).toBeInTheDocument();
    const links = screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href')?.includes('/posts/p'))
      .map((link) => link.textContent);
    expect(links).toEqual(['First post', 'Second post']);
    expect(screen.getByText('Code: CODE-p1 · Format: Text')).toBeInTheDocument();
  });

  it('says so when the campaign does not exist', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': errorReply(404, 'not_found', 'Campaign not found.'),
    });
    renderApp('/workspaces/w1/campaigns/c1');
    expect(await screen.findByText('Campaign not found')).toBeInTheDocument();
  });

  it('changes the campaign', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': { status: 200, body: { campaign: detail } },
      'PATCH /campaigns/c1': { status: 200, body: { campaign: campaignDto() } },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    const form = await screen.findByRole('form', { name: 'Change campaign' });
    await user.selectOptions(within(form).getByLabelText('Status'), 'Paused');
    await user.click(within(form).getByRole('button', { name: 'Save campaign' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({
      name: 'Spring launch',
      status: 'paused',
      goal: 'Get sign-ups',
    });
  });
});

describe('deleting a campaign', () => {
  const published = campaignDetailDto({
    name: 'Spring launch',
    posts: [postDto({ id: 'p1', title: 'Out there' })],
    deletion: {
      posts: 3,
      publishedPosts: 2,
      publishedOn: [
        { platform: 'facebook', accounts: 2 },
        { platform: 'linkedin', accounts: 1 },
      ],
    },
  });

  it('says how many posts there are and where they are published', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': { status: 200, body: { campaign: published } },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    const zone = await screen.findByRole('region', { name: 'Delete campaign' });
    expect(zone).toHaveTextContent(
      'This campaign has 3 posts. 2 have been published, on Facebook (2), LinkedIn (1).',
    );
    expect(within(zone).getByText('Danger area')).toBeInTheDocument();
  });

  it('does not delete until the name is typed exactly', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': { status: 200, body: { campaign: published } },
      'POST /campaigns/c1/delete': {
        status: 200,
        body: {
          campaignDeleted: true,
          results: [
            { postId: 'p1', title: 'Out there', postCode: null, outcome: 'deleted', message: null },
          ],
        },
      },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    await user.click(
      await screen.findByRole('button', { name: 'Delete campaign and all its posts…' }),
    );
    const group = screen.getByRole('group', {
      name: 'Confirm deleting the campaign and all its posts',
    });
    const confirm = within(group).getByRole('button', {
      name: 'Delete campaign and all its posts',
    });
    expect(confirm).toBeDisabled();
    const input = within(group).getByLabelText('Type Spring launch to confirm');
    await user.type(input, 'spring launch');
    expect(confirm).toBeDisabled();
    await user.clear(input);
    await user.type(input, 'Spring launch');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(
      await screen.findByText(/The campaign and all 1 of its post were deleted/),
    ).toBeInTheDocument();
    expect(
      calls.find((call) => call.method === 'POST' && call.path.endsWith('/delete'))?.body,
    ).toEqual({
      confirmName: 'Spring launch',
    });
    expect(screen.queryByRole('button', { name: /Delete campaign/ })).not.toBeInTheDocument();
  });

  it('reports the posts that were kept, and keeps the campaign', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': { status: 200, body: { campaign: published } },
      'POST /campaigns/c1/delete': {
        status: 200,
        body: {
          campaignDeleted: false,
          results: [
            {
              postId: 'p1',
              title: 'Out there',
              postCode: 'ISQ-V00',
              outcome: 'kept',
              message: 'This post is still on Instagram. Delete it there first.',
            },
            { postId: 'p2', title: 'Gone', postCode: null, outcome: 'deleted', message: null },
          ],
        },
      },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    await user.click(
      await screen.findByRole('button', { name: 'Delete campaign and all its posts…' }),
    );
    await user.type(screen.getByLabelText('Type Spring launch to confirm'), 'Spring launch');
    await user.click(screen.getByRole('button', { name: 'Delete campaign and all its posts' }));
    expect(
      await screen.findByText(
        'The campaign was kept, because 1 post was not deleted. 1 post was deleted.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Out there (ISQ-V00): This post is still on Instagram. Delete it there first.',
      ),
    ).toBeInTheDocument();
    // The campaign is read again, and can be deleted once more.
    expect(
      await screen.findByRole('button', { name: 'Delete campaign and all its posts…' }),
    ).toBeInTheDocument();
  });

  it('can delete the campaign alone and keep its posts', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': { status: 200, body: { campaign: published } },
      'POST /campaigns/c1/delete-keep-posts': { status: 200, body: { postsKept: 3 } },
      'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    await user.click(
      await screen.findByRole('button', { name: 'Delete campaign but keep its posts' }),
    );
    const group = screen.getByRole('group', {
      name: 'Confirm deleting the campaign and keeping its posts',
    });
    expect(within(group).getByText(/keep its 3 posts/)).toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'Delete campaign, keep posts' }));
    expect(await screen.findByText('This workspace has no campaigns yet.')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/campaigns/c1/delete-keep-posts')).toBe(true);
    expect(calls.some((call) => call.path === '/campaigns/c1/delete')).toBe(false);
  });

  it('is not offered without permission to manage', async () => {
    mockApi({
      ...workspaceRoutes(false),
      'GET /campaigns/c1': { status: 200, body: { campaign: published } },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    expect(await screen.findByRole('heading', { name: 'Spring launch' })).toBeInTheDocument();
    expect(screen.queryByText('Danger area')).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Change campaign' })).not.toBeInTheDocument();
  });
});
