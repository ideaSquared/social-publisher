import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    renderApp('/campaigns');
    expect(await screen.findByRole('link', { name: 'Spring launch' })).toHaveAttribute(
      'href',
      '/campaigns/c1',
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

  it('shows the period of each campaign, or says it has no dates', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': {
        status: 200,
        body: {
          campaigns: [
            campaignDto({
              id: 'c1',
              name: 'Dated',
              startDate: '2020-12-01',
              endDate: '2020-12-21',
            }),
            campaignDto({
              id: 'c2',
              name: 'Old one',
              startDate: null,
              endDate: null,
              statusSource: 'manual',
            }),
          ],
        },
      },
    });
    renderApp('/workspaces/w1/campaigns');
    expect(
      await screen.findByText(/^1 to 21 December 2020 \(21 days\)\. Ended \d+ days ago\.$/),
    ).toBeInTheDocument();
    expect(
      screen.getByText('No dates set. Add a start and end date under Change campaign.'),
    ).toBeInTheDocument();
  });

  it('shows a period from the posts for a campaign without dates of its own', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': {
        status: 200,
        body: {
          campaigns: [
            campaignDto({
              id: 'c1',
              name: 'Imported',
              status: 'finished',
              startDate: null,
              endDate: null,
              periodSource: 'from_posts',
              period: { startDate: '2020-11-02', endDate: '2020-11-20' },
            }),
          ],
        },
      },
    });
    renderApp('/campaigns');
    expect(
      await screen.findByText(
        /^From its posts: 2 to 20 November 2020 \(19 days\)\. Ended \d+ days ago\.$/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Brand: Alpha · Finished')).toBeInTheDocument();
  });

  it('says when posts are still to go out after the end date', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': {
        status: 200,
        body: {
          campaigns: [
            campaignDto({
              id: 'c1',
              name: 'Ran over',
              status: 'active',
              startDate: '2020-11-01',
              endDate: '2020-11-30',
              stillToGo: 2,
            }),
          ],
        },
      },
    });
    renderApp('/campaigns');
    expect(
      await screen.findByText(
        '2 posts are still to go out after the end date, so the campaign is active.',
      ),
    ).toBeInTheDocument();
  });

  it('adds a campaign', async () => {
    const user = userEvent.setup();
    const created = campaignDto({ id: 'new', name: 'Autumn push' });
    let exists = false;
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': () => ({
        status: 200,
        body: { campaigns: exists ? [created] : [] },
      }),
      'POST /workspaces/w1/campaigns': () => {
        exists = true;
        return { status: 201, body: { campaign: created } };
      },
    });
    renderApp('/campaigns');
    expect(await screen.findByText('Main workspace has no campaigns yet.')).toBeInTheDocument();
    const form = await screen.findByRole('form', { name: 'New campaign' });
    await user.type(within(form).getByLabelText('Name'), 'Autumn push');
    fireEvent.change(within(form).getByLabelText('Start date'), {
      target: { value: '2099-09-01' },
    });
    fireEvent.change(within(form).getByLabelText('End date'), { target: { value: '2099-09-30' } });
    await user.selectOptions(within(form).getByLabelText('Pacing'), 'Front-loaded');
    await user.selectOptions(within(form).getByLabelText('Stage'), 'Conversion');
    await user.type(within(form).getByLabelText('Goal (optional)'), 'More sign-ups');
    await user.click(within(form).getByRole('button', { name: 'Add campaign' }));
    expect(await screen.findByRole('link', { name: 'Autumn push' })).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      brandId: ALPHA,
      name: 'Autumn push',
      stage: 'conversion',
      goal: 'More sign-ups',
      startDate: '2099-09-01',
      endDate: '2099-09-30',
      pacing: 'front_loaded',
    });
    expect(calls.find((call) => call.method === 'POST')?.body).not.toHaveProperty('status');
    expect(within(form).getByLabelText('Name')).toHaveValue('');
  });

  it('asks for a name, and shows a duplicate name against the field', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
      'POST /workspaces/w1/campaigns': errorReply(409, 'conflict', 'Taken.'),
    });
    renderApp('/campaigns');
    const form = await screen.findByRole('form', { name: 'New campaign' });
    await user.click(within(form).getByRole('button', { name: 'Add campaign' }));
    expect(await within(form).findByText('Enter a name for the campaign.')).toBeInTheDocument();
    expect(within(form).getByText('Enter a start date.')).toBeInTheDocument();
    expect(within(form).getByText('Enter an end date.')).toBeInTheDocument();
    await user.type(within(form).getByLabelText('Name'), 'Spring launch');
    fireEvent.change(within(form).getByLabelText('Start date'), {
      target: { value: '2099-09-01' },
    });
    fireEvent.change(within(form).getByLabelText('End date'), { target: { value: '2099-09-30' } });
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
    renderApp('/campaigns');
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
    renderApp('/campaigns/c1');
    expect(await screen.findByRole('heading', { name: 'Spring launch' })).toBeInTheDocument();
    expect(screen.getByText('Get sign-ups', { selector: 'dd' })).toBeInTheDocument();
    expect(screen.getByText('Join the list', { selector: 'dd' })).toBeInTheDocument();
    const links = within(screen.getByRole('region', { name: 'Posts' }))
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
    renderApp('/campaigns/c1');
    expect(await screen.findByText('Campaign not found')).toBeInTheDocument();
  });

  it('changes the campaign, and sends no status when Paused was not touched', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': { status: 200, body: { campaign: detail } },
      'PATCH /campaigns/c1': { status: 200, body: { campaign: campaignDto() } },
    });
    renderApp('/campaigns/c1');
    const form = await screen.findByRole('form', { name: 'Change campaign' });
    expect(within(form).getByLabelText('Start date')).toHaveValue('2099-03-01');
    expect(within(form).getByLabelText('End date')).toHaveValue('2099-03-21');
    await user.selectOptions(within(form).getByLabelText('Pacing'), 'Front-loaded');
    await user.click(within(form).getByRole('button', { name: 'Save campaign' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    const body = calls.find((call) => call.method === 'PATCH')?.body;
    expect(body).toMatchObject({
      name: 'Spring launch',
      startDate: '2099-03-01',
      endDate: '2099-03-21',
      pacing: 'front_loaded',
      goal: 'Get sign-ups',
    });
    expect(body).not.toHaveProperty('status');
  });

  it('pauses a campaign that has dates with a checkbox, not a status list', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': { status: 200, body: { campaign: detail } },
      'PATCH /campaigns/c1': { status: 200, body: { campaign: campaignDto() } },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    const form = await screen.findByRole('form', { name: 'Change campaign' });
    expect(within(form).queryByLabelText('Status')).not.toBeInTheDocument();
    const paused = within(form).getByRole('checkbox', { name: 'Paused' });
    expect(paused).not.toBeChecked();
    expect(paused).toHaveAccessibleDescription(
      'Pausing is a note for you. It does not stop any scheduled post. The status otherwise follows the dates: planned before the start date, active during, finished after the end date.',
    );
    await user.click(paused);
    await user.click(within(form).getByRole('button', { name: 'Save campaign' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({ status: 'paused' });
  });

  it('resumes a paused campaign by sending active', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': {
        status: 200,
        body: { campaign: { ...detail, status: 'paused', paused: true } },
      },
      'PATCH /campaigns/c1': { status: 200, body: { campaign: campaignDto() } },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    const form = await screen.findByRole('form', { name: 'Change campaign' });
    await user.click(within(form).getByRole('checkbox', { name: 'Paused' }));
    await user.click(within(form).getByRole('button', { name: 'Save campaign' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({ status: 'active' });
  });

  it('shows the period and where today is in it', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': {
        status: 200,
        body: {
          campaign: {
            ...detail,
            startDate: '2020-12-01',
            endDate: '2020-12-21',
            period: { startDate: '2020-12-01', endDate: '2020-12-21' },
          },
        },
      },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    expect(
      await screen.findByText(/^1 to 21 December 2020 \(21 days\)\. Ended \d+ days ago\.$/),
    ).toBeInTheDocument();
  });

  describe('a campaign from before dates existed', () => {
    const old = {
      ...detail,
      startDate: null,
      endDate: null,
      periodSource: 'none' as const,
      period: null,
      statusSource: 'manual' as const,
      status: 'active' as const,
    };

    it('needs the dates before it can be saved, and then hides the status list', async () => {
      const user = userEvent.setup();
      const { calls } = mockApi({
        ...workspaceRoutes(),
        'GET /campaigns/c1': { status: 200, body: { campaign: old } },
        'PATCH /campaigns/c1': { status: 200, body: { campaign: campaignDto() } },
      });
      renderApp('/workspaces/w1/campaigns/c1');
      expect(
        await screen.findByText('No dates set. Add a start and end date under Change campaign.'),
      ).toBeInTheDocument();
      const form = screen.getByRole('form', { name: 'Change campaign' });
      expect(within(form).getByLabelText('Status')).toHaveValue('active');
      await user.click(within(form).getByRole('button', { name: 'Save campaign' }));
      expect(await within(form).findByText('Enter a start date.')).toBeInTheDocument();
      expect(calls.some((call) => call.method === 'PATCH')).toBe(false);

      fireEvent.change(within(form).getByLabelText('Start date'), {
        target: { value: '2099-03-10' },
      });
      fireEvent.change(within(form).getByLabelText('End date'), {
        target: { value: '2099-03-01' },
      });
      expect(within(form).queryByLabelText('Status')).not.toBeInTheDocument();
      await user.click(within(form).getByRole('button', { name: 'Save campaign' }));
      expect(
        await within(form).findByText('The end date must be on or after the start date.'),
      ).toBeInTheDocument();

      fireEvent.change(within(form).getByLabelText('End date'), {
        target: { value: '2099-03-31' },
      });
      await user.click(within(form).getByRole('button', { name: 'Save campaign' }));
      await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
      const body = calls.find((call) => call.method === 'PATCH')?.body;
      expect(body).toMatchObject({ startDate: '2099-03-10', endDate: '2099-03-31' });
      expect(body).not.toHaveProperty('status');
    });
  });

  describe('a campaign with a period from its posts', () => {
    const fromPosts = {
      ...detail,
      startDate: null,
      endDate: null,
      periodSource: 'from_posts' as const,
      period: { startDate: '2020-11-02', endDate: '2020-11-20' },
      status: 'finished' as const,
    };

    it('labels the dates and saves them as its own with Set these dates', async () => {
      const user = userEvent.setup();
      let saved = false;
      const { calls } = mockApi({
        ...workspaceRoutes(),
        'GET /campaigns/c1': () => ({
          status: 200,
          body: {
            campaign: saved
              ? {
                  ...fromPosts,
                  startDate: '2020-11-02',
                  endDate: '2020-11-20',
                  periodSource: 'set',
                }
              : fromPosts,
          },
        }),
        'PATCH /campaigns/c1': () => {
          saved = true;
          return { status: 200, body: { campaign: campaignDto() } };
        },
      });
      renderApp('/campaigns/c1');
      expect(
        await screen.findByText(
          /^From its posts: 2 to 20 November 2020 \(19 days\)\. Ended \d+ days ago\.$/,
        ),
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Set these dates' }));
      await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
      expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        startDate: '2020-11-02',
        endDate: '2020-11-20',
      });
      expect(
        await screen.findByText(/^2 to 20 November 2020 \(19 days\)\. Ended \d+ days ago\.$/),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Set these dates' })).not.toBeInTheDocument();
    });

    it('shows the error when the dates cannot be saved', async () => {
      const user = userEvent.setup();
      mockApi({
        ...workspaceRoutes(),
        'GET /campaigns/c1': { status: 200, body: { campaign: fromPosts } },
        'PATCH /campaigns/c1': errorReply(400, 'validation_failed', 'Check the fields.', [
          { path: 'endDate', message: 'A campaign can be at most 731 days long.' },
        ]),
      });
      renderApp('/campaigns/c1');
      await user.click(await screen.findByRole('button', { name: 'Set these dates' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Error: A campaign can be at most 731 days long.',
      );
    });

    it('offers no button without permission to manage', async () => {
      mockApi({
        ...workspaceRoutes(false),
        'GET /campaigns/c1': { status: 200, body: { campaign: fromPosts } },
      });
      renderApp('/campaigns/c1');
      expect(await screen.findByText(/^From its posts: /)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Set these dates' })).not.toBeInTheDocument();
    });
  });

  it('names the workspace time zone under the dates and describes the chosen pacing', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /campaigns/c1': { status: 200, body: { campaign: detail } },
    });
    renderApp('/workspaces/w1/campaigns/c1');
    const form = await screen.findByRole('form', { name: 'Change campaign' });
    expect(within(form).getByLabelText('Start date')).toHaveAccessibleDescription(
      'The campaign runs from the start date to the end date, including both days, in Europe/London time.',
    );
    expect(within(form).getByLabelText('Pacing')).toHaveAccessibleDescription(
      'Posts are spread evenly from the first day to the last.',
    );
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
    renderApp('/campaigns/c1');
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
    renderApp('/campaigns/c1');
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
    renderApp('/campaigns/c1');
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
    renderApp('/campaigns/c1');
    await user.click(
      await screen.findByRole('button', { name: 'Delete campaign but keep its posts' }),
    );
    const group = screen.getByRole('group', {
      name: 'Confirm deleting the campaign and keeping its posts',
    });
    expect(within(group).getByText(/keep its 3 posts/)).toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'Delete campaign, keep posts' }));
    expect(await screen.findByText('Main workspace has no campaigns yet.')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/campaigns/c1/delete-keep-posts')).toBe(true);
    expect(calls.some((call) => call.path === '/campaigns/c1/delete')).toBe(false);
  });

  it('is not offered without permission to manage', async () => {
    mockApi({
      ...workspaceRoutes(false),
      'GET /campaigns/c1': { status: 200, body: { campaign: published } },
    });
    renderApp('/campaigns/c1');
    expect(await screen.findByRole('heading', { name: 'Spring launch' })).toBeInTheDocument();
    expect(screen.queryByText('Danger area')).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Change campaign' })).not.toBeInTheDocument();
  });
});
