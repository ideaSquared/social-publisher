import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import {
  accountDto,
  brandDto,
  calendarEntryDto,
  campaignDto,
  errorReply,
  mockApi,
  postDto,
  readyItemDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const ALPHA_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556601';
const X_ACCOUNT = '9a1d2c3e-1111-4222-8333-444455556602';
const CAMPAIGN = '3b1d2c3e-1111-4222-8333-444455556601';
const OTHER_CAMPAIGN = '3b1d2c3e-1111-4222-8333-444455556602';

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
      body: {
        accounts: [
          accountDto({ id: ALPHA_ACCOUNT, brandId: ALPHA, handle: 'alpha_ig' }),
          accountDto({ id: X_ACCOUNT, brandId: ALPHA, platform: 'x', handle: 'alpha_x' }),
        ],
      },
    },
    'GET /workspaces/w1/campaigns': {
      status: 200,
      body: {
        campaigns: [
          campaignDto({ id: CAMPAIGN, brandId: ALPHA, name: 'Spring launch' }),
          campaignDto({ id: OTHER_CAMPAIGN, brandId: 'other-brand', name: 'Other brand campaign' }),
        ],
      },
    },
  };
}

const savedPost = (overrides: Parameters<typeof postDto>[0] = {}) =>
  postDto({ brandId: ALPHA, ...overrides });

describe('the composer Details section', () => {
  it('is closed and compact for a new post, and offers the brand campaigns only', async () => {
    const user = userEvent.setup();
    mockApi(workspaceRoutes());
    renderApp('/workspaces/w1/posts/new');
    const summary = await screen.findByText('Details');
    expect(summary.closest('details')).not.toHaveAttribute('open');
    await user.click(summary);
    const campaign = screen.getByLabelText('Campaign (optional)');
    expect(
      within(campaign)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['No campaign', 'Spring launch']);
  });

  it('sends only the details that were filled in', async () => {
    const user = userEvent.setup();
    const created = savedPost({ id: 'p1', variants: [] });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p1': { status: 200, body: { post: created } },
    });
    renderApp('/workspaces/w1/posts/new');
    await user.click(await screen.findByText('Details'));
    await user.selectOptions(screen.getByLabelText('Campaign (optional)'), 'Spring launch');
    await user.type(screen.getByLabelText('Post code (optional)'), 'ISQ-V00');
    await user.type(screen.getByLabelText('Pillar (optional)'), 'Proof');
    await user.selectOptions(screen.getByLabelText('Format'), 'Carousel');
    await user.type(screen.getByLabelText('Link (optional)'), 'https://example.com/a');
    await user.type(screen.getByLabelText('Check before posting (optional)'), 'Check the figures.');
    await user.selectOptions(
      screen.getByLabelText('Planned for'),
      'A week and weekday of the plan',
    );
    await user.type(screen.getByLabelText('Week number'), '3');
    await user.selectOptions(screen.getByLabelText('Weekday'), 'Tuesday');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Post saved.')).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      brandId: ALPHA,
      title: '',
      mediaAssetId: null,
      variants: [],
      campaignId: CAMPAIGN,
      postCode: 'ISQ-V00',
      pillar: 'Proof',
      format: 'carousel',
      checkNotes: 'Check the figures.',
      link: 'https://example.com/a',
      plannedWeek: 3,
      plannedWeekday: 2,
      plannedDate: null,
    });
  });

  it('shows a taken post code against its field', async () => {
    const user = userEvent.setup();
    mockApi({
      ...workspaceRoutes(),
      'POST /workspaces/w1/posts': errorReply(
        400,
        'validation_failed',
        'Some fields are not valid.',
        [{ path: 'postCode', message: 'Another post already uses that code.' }],
      ),
    });
    renderApp('/workspaces/w1/posts/new');
    await user.click(await screen.findByText('Details'));
    await user.type(screen.getByLabelText('Post code (optional)'), 'ISQ-V00');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const error = await screen.findByText('Another post already uses that code.');
    expect(screen.getByLabelText('Post code (optional)')).toHaveAccessibleDescription(
      /Another post already uses that code/,
    );
    expect(error).toBeInTheDocument();
  });

  it('opens with the saved details, and does not resend those that did not change', async () => {
    const user = userEvent.setup();
    const post = savedPost({
      id: 'p2',
      postCode: 'ISQ-V00',
      campaignId: CAMPAIGN,
      campaignName: 'Spring launch',
      format: 'video',
      effectiveFormat: 'video',
      variants: [],
    });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'GET /posts/p2': { status: 200, body: { post } },
      'PUT /posts/p2': { status: 200, body: { post } },
    });
    renderApp('/workspaces/w1/posts/p2');
    const code = await screen.findByLabelText('Post code (optional)');
    expect(code).toHaveValue('ISQ-V00');
    expect(screen.getByLabelText('Campaign (optional)')).toHaveValue(CAMPAIGN);
    expect(screen.getByLabelText('Format')).toHaveValue('video');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Post saved.');
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      brandId: ALPHA,
      title: '',
      mediaAssetId: null,
      variants: [],
    });
  });

  it('counts a change to a detail as an unsaved edit', async () => {
    const user = userEvent.setup();
    const post = savedPost({
      id: 'p3',
      variants: [
        variantDto({
          id: 'v-a',
          socialAccountId: X_ACCOUNT,
          platform: 'x',
          handle: 'alpha_x',
          status: 'scheduled',
          scheduledAt: '2099-07-01T08:30:00.000Z',
        }),
      ],
    });
    mockApi({
      ...workspaceRoutes(),
      'GET /posts/p3': { status: 200, body: { post } },
    });
    renderApp('/workspaces/w1/posts/p3');
    await screen.findByRole('button', { name: 'Cancel scheduled post' });
    expect(screen.queryByText('Save your changes before publishing.')).not.toBeInTheDocument();
    await user.click(screen.getByText('Details'));
    await user.type(screen.getByLabelText('Pillar (optional)'), 'Proof');
    expect(await screen.findByText('Save your changes before publishing.')).toBeInTheDocument();
  });
});

describe('a carousel or video in the composer', () => {
  it('says the post is by hand, and does not ask Instagram for an image', async () => {
    const user = userEvent.setup();
    mockApi(workspaceRoutes());
    renderApp('/workspaces/w1/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    const group = screen.getByRole('group', { name: 'Instagram @alpha_ig' });
    expect(within(group).getByText(/Instagram posts need an image/)).toBeInTheDocument();
    expect(within(group).queryByText(/cannot store carousels or videos/)).not.toBeInTheDocument();

    await user.click(screen.getByText('Details'));
    await user.selectOptions(screen.getByLabelText('Format'), 'Video');
    expect(within(group).queryByText(/Instagram posts need an image/)).not.toBeInTheDocument();
    const notices = screen.getAllByText(/The app cannot store carousels or videos yet/);
    expect(notices).toHaveLength(2);
    expect(notices[0]).toHaveTextContent(/uploaded on the platform yourself/);
    expect(
      within(group).getByLabelText('Schedule for (Europe/London time)'),
    ).toHaveAccessibleDescription(/At this time the post becomes ready to post/);
  });
});

describe('holding a post for approval', () => {
  it('keeps the times as plans, accepts a time already past, and sends the hold', async () => {
    const user = userEvent.setup();
    const created = savedPost({ id: 'p4', approvalState: 'awaiting_approval', variants: [] });
    const { calls } = mockApi({
      ...workspaceRoutes(),
      'POST /workspaces/w1/posts': { status: 201, body: { post: created } },
      'GET /posts/p4': { status: 200, body: { post: created } },
    });
    renderApp('/workspaces/w1/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_ig/));
    await user.click(screen.getByLabelText(/@alpha_x/));
    const group = screen.getByRole('group', { name: 'X @alpha_x' });
    await user.type(within(group).getByLabelText('Caption'), 'Hello');
    fireEvent.change(within(group).getByLabelText('Schedule for (Europe/London time)'), {
      target: { value: '2020-01-01T09:30' },
    });
    await user.click(screen.getByText('Details'));
    await user.click(screen.getByLabelText('Needs approval before it is scheduled'));
    expect(within(group).getByLabelText('Planned time (Europe/London time)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Post saved.');
    const body = calls.find((call) => call.method === 'POST')?.body as Record<string, unknown>;
    expect(body['holdForApproval']).toBe(true);
    expect(
      (body['variants'] as Array<{ socialAccountId: string; scheduledAt: string | null }>).find(
        (variant) => variant.socialAccountId === X_ACCOUNT,
      )?.scheduledAt,
    ).toBe('2020-01-01T09:30:00.000Z');
  });

  it('refuses a time in the past when the post is not held', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(workspaceRoutes());
    renderApp('/workspaces/w1/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_x/));
    const group = screen.getByRole('group', { name: 'X @alpha_x' });
    fireEvent.change(within(group).getByLabelText('Schedule for (Europe/London time)'), {
      target: { value: '2020-01-01T09:30' },
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Choose a time in the future.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('shows a held post with its planned time, and who rejected it', async () => {
    const post = savedPost({
      id: 'p5',
      approvalState: 'rejected',
      approvalNote: 'Wrong tone.',
      approvalDecidedByName: 'Sam Example',
      approvalDecidedAt: '2099-01-02T10:00:00.000Z',
      variants: [
        variantDto({
          socialAccountId: X_ACCOUNT,
          platform: 'x',
          handle: 'alpha_x',
          status: 'draft',
          plannedAt: '2099-07-01T08:30:00.000Z',
        }),
      ],
    });
    mockApi({ ...workspaceRoutes(), 'GET /posts/p5': { status: 200, body: { post } } });
    renderApp('/workspaces/w1/posts/p5');
    const group = await screen.findByRole('group', { name: 'X @alpha_x' });
    expect(within(group).getByLabelText('Planned time (Europe/London time)')).toHaveValue(
      '2099-07-01T09:30',
    );
    expect(screen.getByLabelText('Needs approval before it is scheduled')).toBeChecked();
    expect(
      screen.getByText(
        /Rejected\. Rejected by Sam Example on 2 Jan 2099, 10:00 \(Europe\/London\)\. Reason: Wrong tone\./,
      ),
    ).toBeInTheDocument();
  });

  it('offers no publish control for a held post, and points to the approval page', async () => {
    const post = savedPost({
      id: 'p6',
      approvalState: 'awaiting_approval',
      variants: [
        variantDto({
          socialAccountId: X_ACCOUNT,
          platform: 'x',
          handle: 'alpha_x',
          status: 'draft',
          plannedAt: '2099-07-01T08:30:00.000Z',
        }),
      ],
    });
    mockApi({ ...workspaceRoutes(), 'GET /posts/p6': { status: 200, body: { post } } });
    renderApp('/workspaces/w1/posts/p6');
    const group = await screen.findByRole('group', { name: 'X @alpha_x' });
    const publishing = within(group).getByRole('group', { name: 'Publishing' });
    expect(within(publishing).getByText('Planned for')).toBeInTheDocument();
    expect(
      within(publishing).getByText(/This post needs approval, so nothing is scheduled/),
    ).toBeInTheDocument();
    expect(within(publishing).getByRole('link', { name: 'Needs approval' })).toHaveAttribute(
      'href',
      '/needs-approval',
    );
    expect(within(publishing).queryByRole('button')).not.toBeInTheDocument();
  });

  it('does not post a held post now, and says why', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(workspaceRoutes());
    renderApp('/workspaces/w1/posts/new');
    await user.click(await screen.findByLabelText(/@alpha_x/));
    await user.type(screen.getByLabelText('Caption'), 'Hello');
    await user.click(screen.getByText('Details'));
    await user.click(screen.getByLabelText('Needs approval before it is scheduled'));
    await user.click(screen.getByRole('button', { name: 'Save and post now' }));
    expect(
      await screen.findByText(/This post needs approval, so it cannot be posted now/),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });
});

describe('the posts list', () => {
  const campaignPost = savedPost({
    id: 'p1',
    title: 'In the campaign',
    campaignId: CAMPAIGN,
    campaignName: 'Spring launch',
    postCode: 'ISQ-V00',
    format: 'carousel',
    effectiveFormat: 'carousel',
  });
  const plain = savedPost({ id: 'p2', title: 'Loose post' });
  const waiting = savedPost({
    id: 'p3',
    title: 'Waiting post',
    approvalState: 'awaiting_approval',
    variants: [variantDto({ id: 'v3', status: 'draft', plannedAt: '2099-01-06T09:00:00.000Z' })],
  });
  const routes = {
    ...workspaceRoutes(),
    'GET /workspaces/w1/posts': { status: 200, body: { posts: [campaignPost, plain, waiting] } },
  };

  it('shows the code, format, campaign and approval state', async () => {
    mockApi(routes);
    renderApp('/workspaces/w1/posts');
    expect(await screen.findByText('Code: ISQ-V00 · Format: Carousel')).toBeInTheDocument();
    expect(screen.getByText('Brand: Alpha · Campaign: Spring launch')).toBeInTheDocument();
    expect(screen.getAllByText('Needs approval').length).toBeGreaterThan(0);
    expect(
      screen.getByText('@alpha_ig (Instagram), Draft, planned 6 Jan 2099, 09:00 (Europe/London)'),
    ).toBeInTheDocument();
  });

  it('filters by campaign and by approval state', async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp('/workspaces/w1/posts');
    await screen.findByRole('link', { name: 'Loose post' });
    await user.selectOptions(await screen.findByLabelText('Campaign'), 'Spring launch');
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Loose post' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('link', { name: 'In the campaign' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Campaign'), 'Not in a campaign');
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'In the campaign' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('link', { name: 'Loose post' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Campaign'), 'All posts');
    await user.selectOptions(screen.getByLabelText('Approval'), 'awaiting_approval');
    expect(screen.queryByRole('link', { name: 'Loose post' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Waiting post' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Approval'), 'rejected');
    expect(screen.getByText('No posts match these filters.')).toBeInTheDocument();
  });
});

describe('the calendar', () => {
  it('shows a post waiting for approval as a plan, with its campaign and code', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /calendar': {
        status: 200,
        body: {
          entries: [
            calendarEntryDto({
              variantId: 'v1',
              workspaceId: 'w1',
              status: 'draft',
              approvalState: 'awaiting_approval',
              title: 'Planned post',
              campaignName: 'Spring launch',
              postCode: 'ISQ-V00',
              format: 'carousel',
            }),
            calendarEntryDto({
              variantId: 'v2',
              title: 'Scheduled post',
              at: '2026-12-14T11:00:00.000Z',
            }),
          ],
        },
      },
    });
    renderApp('/workspaces/w1/calendar?view=week&date=2026-12-14');
    const planned = await screen.findByRole('link', { name: /Planned post/ });
    expect(planned).toHaveClass('entry-awaiting');
    expect(planned).toHaveAttribute(
      'title',
      expect.stringContaining('Needs approval, Instagram @alpha_ig'),
    );
    expect(within(planned).getByText('Needs approval')).toBeInTheDocument();
    expect(within(planned).getByText('Spring launch')).toBeInTheDocument();
    expect(within(planned).getByText('ISQ-V00')).toBeInTheDocument();
    expect(within(planned).getByText('Carousel')).toBeInTheDocument();
    const scheduled = screen.getByRole('link', { name: /Scheduled post/ });
    expect(scheduled).not.toHaveClass('entry-awaiting');
    expect(within(scheduled).getByText('Scheduled')).toBeInTheDocument();
  });
});

describe('Ready to post', () => {
  it('says why a carousel is posted by hand, and shows its code', async () => {
    mockApi({
      'GET /auth/session': { status: 200, body: sessionDto() },
      'GET /publishing/summary': {
        status: 200,
        body: { summary: { scheduled: 0, readyToPost: 1, publishing: 0, published: 0, failed: 0 } },
      },
      'GET /ready-to-post': {
        status: 200,
        body: {
          items: [
            readyItemDto({
              platform: 'instagram',
              handle: 'alpha_ig',
              postFormat: 'carousel',
              postCode: 'ISQ-V00',
            }),
          ],
          count: 1,
        },
      },
    });
    renderApp('/ready-to-post');
    expect(
      await screen.findByText(/The app cannot store carousels or videos yet/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Code: ISQ-V00\./)).toBeInTheDocument();
  });
});
