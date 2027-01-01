import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { PostDto } from '@sp/contracts';
import { App } from './App.js';
import {
  approvalItemDto,
  attentionReply,
  errorReply,
  mediaDto,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
} from './test/mockApi.js';

/** The list view. The one-at-a-time view is tested in approvalQueue.test.tsx. */
function renderApp(path = '/needs-approval?view=list') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

/** The full text of each element matching `selector`, such as every "Posted by" tag. */
const texts = (root: HTMLElement, selector: string): string[] =>
  [...root.querySelectorAll(selector)].map((element) => element.textContent);

const session = { 'GET /auth/session': { status: 200, body: sessionDto() } };
const summary = (awaitingApproval: number) => ({
  'GET /attention': attentionReply({ awaitingApproval }),
});
const approvals = (items: readonly unknown[], state = 'awaiting_approval') => ({
  [`GET /approvals?state=${state}`]: { status: 200, body: { items } },
});

const linkedin = (overrides: Parameters<typeof variantDto>[0] = {}) =>
  variantDto({
    id: 'v-li',
    socialAccountId: '9a1d2c3e-1111-4222-8333-444455556611',
    platform: 'linkedin',
    handle: 'alpha-li',
    status: 'draft',
    caption: 'A LinkedIn caption',
    plannedAt: '2099-01-06T08:00:00.000Z',
    plannedAtSource: 'calculated',
    ...overrides,
  });
const xAccount = (overrides: Parameters<typeof variantDto>[0] = {}) =>
  variantDto({
    id: 'v-x',
    socialAccountId: '9a1d2c3e-1111-4222-8333-444455556612',
    platform: 'x',
    handle: 'alpha_x',
    status: 'draft',
    caption: 'An X caption',
    plannedAt: '2099-01-06T12:30:00.000Z',
    plannedAtSource: 'calculated',
    ...overrides,
  });

function item(id: string, post: Partial<PostDto> = {}) {
  return approvalItemDto({
    post: {
      id,
      title: `Post ${id}`,
      variants: [linkedin({ id: `${id}-li` }), xAccount({ id: `${id}-x` })],
      ...post,
    },
  });
}

describe('the menu entry', () => {
  it('shows how many posts wait, and nothing when none do', async () => {
    mockApi({ ...session, ...summary(4), ...approvals([]) });
    renderApp();
    expect(await screen.findByRole('link', { name: 'Needs approval 4 waiting' })).toHaveAttribute(
      'href',
      '/needs-approval',
    );
  });

  it('has no count when nothing waits', async () => {
    mockApi({ ...session, ...summary(0), ...approvals([]) });
    renderApp();
    await screen.findByText('Nothing waiting for approval.');
    expect(screen.getByRole('link', { name: 'Needs approval' })).toBeInTheDocument();
  });
});

describe('the approval list', () => {
  it('groups posts by week and then day', async () => {
    mockApi({
      ...session,
      ...summary(3),
      ...approvals([
        item('a', { plannedOn: '2099-01-06', plannedWeek: 1 }),
        item('b', { plannedOn: '2099-01-07', plannedWeek: 1 }),
        item('c', { plannedOn: '2099-01-14', plannedWeek: 2 }),
      ]),
    });
    renderApp();
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Week 1, from Mon 5 Jan 2099' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Week 2, from Mon 12 Jan 2099' }),
    ).toBeInTheDocument();
    const days = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
    expect(days).toEqual(['Tue 6 Jan 2099', 'Wed 7 Jan 2099', 'Wed 14 Jan 2099']);
    const posts = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent);
    expect(posts).toEqual(['Post a', 'Post b', 'Post c']);
  });

  it('sorts by venture only, with no weeks or days', async () => {
    const user = userEvent.setup();
    const of = (id: string, workspaceId: string, workspaceName: string, plannedOn: string) => ({
      ...item(id, { workspaceId, plannedOn }),
      workspaceName,
    });
    mockApi({
      ...session,
      ...summary(3),
      ...approvals([
        of('a', 'w-z', 'Zebra', '2099-01-06'),
        of('b', 'w-a', 'Apple', '2099-01-07'),
        of('c', 'w-z', 'Zebra', '2099-01-14'),
      ]),
    });
    renderApp();
    await screen.findByRole('article', { name: 'Post a' });
    await user.selectOptions(screen.getByLabelText('Sort by'), 'venture');
    const names = (level: number) =>
      screen.getAllByRole('heading', { level }).map((heading) => heading.textContent);
    expect(names(2)).toEqual(['Apple', 'Zebra']);
    expect(names(3)).toEqual(['Post b', 'Post a', 'Post c']);
    expect(
      screen.queryByRole('button', { name: 'Approve all in this week' }),
    ).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Sort by'), 'date');
    expect(names(3)).toEqual(['Tue 6 Jan 2099', 'Wed 7 Jan 2099', 'Wed 14 Jan 2099']);
  });

  it('marks a by-hand account as already posted when approving', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary(1),
      ...approvals([
        item('a', {
          variants: [
            linkedin({ id: 'a-li', publishMode: 'automatic' }),
            xAccount({ id: 'a-x', publishMode: 'manual', plannedAt: '2020-01-06T12:30:00.000Z' }),
          ],
        }),
      ]),
      'POST /posts/a/approve': {
        status: 200,
        body: {
          post: postDto({ id: 'a' }),
          scheduledAccounts: 1,
          draftAccounts: 0,
          waitingForTiktok: [],
        },
      },
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    expect(within(card).getByText('This time has passed.')).toBeInTheDocument();
    await user.click(within(card).getByRole('checkbox', { name: /already posted or scheduled/ }));
    expect(within(card).queryByText('This time has passed.')).not.toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByText(/1 account is scheduled, 1 marked as posted\./),
    ).toBeInTheDocument();
    expect(calls.find((call) => call.path === '/posts/a/approve')?.body).toEqual({
      variantIds: ['a-li'],
      postedVariantIds: ['a-x'],
      times: {},
    });
  });

  it('shows everything needed to decide: details, notes, captions, counts, times and image', async () => {
    mockApi({
      ...session,
      ...summary(1),
      ...approvals([
        item('a', {
          brandName: 'Alpha',
          campaignName: 'Spring launch',
          postCode: 'ISQ-V00',
          effectiveFormat: 'card',
          pillar: 'Proof',
          plannedWeek: 3,
          plannedWeekday: 2,
          link: 'https://example.com/report',
          checkNotes: 'Check the figures against the report.',
          media: [mediaDto({ url: '/media/pic.jpg' })],
          variants: [linkedin({ caption: 'x'.repeat(10) }), xAccount({ caption: 'y'.repeat(300) })],
        }),
      ]),
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    expect(within(card).getByText(/Brand: Alpha · Campaign: Spring launch/)).toBeInTheDocument();
    expect(
      within(card).getByText(
        'Code: ISQ-V00 · Format: Card · Pillar: Proof · Planned: Week 3 · Tue',
      ),
    ).toBeInTheDocument();
    expect(
      within(card).getByRole('link', { name: 'https://example.com/report' }),
    ).toBeInTheDocument();
    expect(within(card).getByAltText('Image for Post a')).toHaveAttribute('src', '/media/pic.jpg');
    // The writer's notes are folded away until opened.
    const notes = within(card).getByText("Writer's notes").closest('details');
    expect(notes).not.toHaveAttribute('open');
    expect(notes).toHaveTextContent('Check the figures against the report.');
    expect(within(card).getByText('10 of 3,000 characters')).toBeInTheDocument();
    expect(within(card).getByText('300 of 280 characters (over the limit)')).toBeInTheDocument();
    expect(texts(card, '.approval-problems li')).toContain(
      'Problem: The caption is 300 characters. X allows 280.',
    );
    expect(
      within(card).getByLabelText('Time (Europe/London)', {
        selector: '#' + (within(card).getAllByLabelText('Time (Europe/London)')[0]?.id ?? ''),
      }),
    ).toHaveValue('2099-01-06T08:00');
    const times = within(card)
      .getAllByLabelText('Time (Europe/London)')
      .map((input) => (input as HTMLInputElement).value);
    expect(times).toEqual(['2099-01-06T08:00', '2099-01-06T12:30']);
    // Who posts it is one short tag, not a sentence.
    expect(texts(card, '.who-tag')).toEqual(['Posted by: You', 'Posted by: You']);
    expect(within(card).queryByText(/Posted by hand/)).not.toBeInTheDocument();
  });

  it('approves with the ticked accounts only, and takes the post off the list', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary(2),
      ...approvals([item('a'), item('b')]),
      'POST /posts/a/approve': {
        status: 200,
        body: {
          post: postDto({ id: 'a' }),
          scheduledAccounts: 1,
          draftAccounts: 1,
          waitingForTiktok: [],
        },
      },
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    await user.click(
      within(card).getByRole('checkbox', { name: /alpha_x.*: schedule this account/ }),
    );
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(screen.queryByRole('article', { name: 'Post a' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('article', { name: 'Post b' })).toBeInTheDocument();
    expect(calls.find((call) => call.path === '/posts/a/approve')?.body).toEqual({
      variantIds: ['a-li'],
      times: {},
    });
  });

  it('says which TikTok accounts were left as drafts for being too far ahead', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...summary(1),
      ...approvals([item('a')]),
      'POST /posts/a/approve': {
        status: 200,
        body: {
          post: postDto({ id: 'a' }),
          scheduledAccounts: 1,
          draftAccounts: 1,
          waitingForTiktok: [
            {
              variantId: 'a-tt',
              plannedAt: '2099-03-20T17:00:00.000Z',
              canScheduleFrom: '2099-02-18',
            },
          ],
        },
      },
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByText(
        /A TikTok account is more than 30 days away.*from Wednesday 18 February 2099/,
      ),
    ).toBeInTheDocument();
  });

  it('sends a time that was changed by hand', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary(1),
      ...approvals([item('a')]),
      'POST /posts/a/approve': {
        status: 200,
        body: {
          post: postDto({ id: 'a' }),
          scheduledAccounts: 2,
          draftAccounts: 0,
          waitingForTiktok: [],
        },
      },
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    const [first] = within(card).getAllByLabelText('Time (Europe/London)');
    if (first === undefined) throw new Error('No time field');
    await user.clear(first);
    await user.type(first, '2099-07-01T10:15');
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByText('Post a: Approved. 2 accounts are scheduled.'),
    ).toBeInTheDocument();
    // 10:15 in London on 1 July is 09:15 UTC.
    expect(calls.find((call) => call.path === '/posts/a/approve')?.body).toEqual({
      variantIds: ['a-li', 'a-x'],
      times: { 'a-li': '2099-07-01T09:15:00.000Z' },
    });
  });

  it('shows why an approval was refused, and offers the next free slot', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary(1),
      ...approvals([item('a')]),
      'POST /posts/a/approve': (call) =>
        (call.body as { useNextFreeSlot?: boolean }).useNextFreeSlot === true
          ? {
              status: 200,
              body: {
                post: postDto({ id: 'a' }),
                scheduledAccounts: 2,
                draftAccounts: 0,
                waitingForTiktok: [],
              },
            }
          : errorReply(422, 'cannot_schedule', 'This post cannot be approved yet.', [
              {
                path: 'variants.a-li',
                message: 'The time, 2020-01-01 08:00 (Europe/London), is in the past. Move it.',
              },
            ]),
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(await within(card).findByText(/is in the past/)).toBeInTheDocument();
    expect(within(card).getByText('This post cannot be approved yet:')).toBeInTheDocument();
    await user.click(
      within(card).getByRole('button', { name: 'Move to the next free slot and approve' }),
    );
    expect(
      await screen.findByText(/Post a: Approved\. 2 accounts are scheduled/),
    ).toBeInTheDocument();
    const sent = calls.filter((call) => call.path === '/posts/a/approve');
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({ useNextFreeSlot: true });
  });

  it('warns about a time that has passed before anything is sent', async () => {
    mockApi({
      ...session,
      ...summary(1),
      ...approvals([
        item('a', { variants: [linkedin({ plannedAt: '2020-01-01T08:00:00.000Z' })] }),
      ]),
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    expect(texts(card, '.approval-problems li')).toEqual(['Problem: This time has passed.']);
    // The lead sentence above the problems is gone: the problem says it all.
    expect(within(card).queryByText(/cannot be scheduled as it stands/)).not.toBeInTheDocument();
  });

  it('rejects with a reason after asking, and keeps nothing else', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary(1),
      ...approvals([item('a')]),
      'POST /posts/a/reject': { status: 200, body: { post: postDto({ id: 'a' }) } },
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    await user.click(within(card).getByRole('button', { name: 'Reject' }));
    const group = within(card).getByRole('group', { name: 'Confirm rejecting Post a' });
    await user.type(within(group).getByLabelText('Reason (optional)'), 'Wrong tone.');
    await user.click(within(group).getByRole('button', { name: 'Reject post' }));
    await waitFor(() =>
      expect(screen.queryByRole('article', { name: 'Post a' })).not.toBeInTheDocument(),
    );
    expect(calls.find((call) => call.path === '/posts/a/reject')?.body).toEqual({
      reason: 'Wrong tone.',
    });
  });

  it('can be edited in the composer', async () => {
    mockApi({ ...session, ...summary(1), ...approvals([item('a', { workspaceId: 'w1' })]) });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    expect(within(card).getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/posts/a');
  });

  it('does not offer decisions to someone who cannot manage the workspace', async () => {
    mockApi({
      ...session,
      ...summary(1),
      ...approvals([approvalItemDto({ canManage: false, post: { id: 'a', title: 'Post a' } })]),
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    expect(within(card).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
    expect(within(card).getByText('You cannot approve this post.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Approve all in this week' }),
    ).not.toBeInTheDocument();
  });

  it('marks a by-hand carousel with the short tag only, with no explanation', async () => {
    mockApi({
      ...session,
      ...summary(1),
      ...approvals([
        item('a', {
          effectiveFormat: 'carousel',
          format: 'carousel',
          media: [mediaDto({ url: '/media/a1.jpg' }), mediaDto({ url: '/media/a2.jpg' })],
          variants: [linkedin()],
        }),
      ]),
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    expect(texts(card, '.who-tag')).toEqual(['Posted by: You']);
    expect(within(card).queryByText(/ready to download on Ready to post/)).toBeNull();
    expect(within(card).queryByText(/cannot store/)).toBeNull();
  });
});

describe('approving a whole week', () => {
  it('asks first, with counts, then approves the posts that can be and reports the rest', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary(3),
      ...approvals([
        item('a', { plannedOn: '2099-01-06' }),
        item('b', { plannedOn: '2099-01-06' }),
        item('c', {
          plannedOn: '2099-01-07',
          variants: [linkedin({ id: 'c-li', plannedAt: '2020-01-01T08:00:00.000Z' })],
        }),
      ]),
      'POST /approvals/approve-many': {
        status: 200,
        body: {
          results: [
            {
              postId: 'a',
              outcome: 'approved',
              scheduledAccounts: 2,
              waitingForTiktok: 0,
              reasons: [],
            },
            {
              postId: 'b',
              outcome: 'refused',
              scheduledAccounts: 0,
              waitingForTiktok: 0,
              reasons: ['Something is wrong.'],
            },
          ],
        },
      },
    });
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Approve all in this week' }));
    const group = screen.getByRole('group', { name: 'Confirm approving this week' });
    expect(within(group).getByText('Approve 2 of 3 posts in this week?')).toBeInTheDocument();
    expect(within(group).getByText('Posts: 2 to approve, 1 left alone.')).toBeInTheDocument();
    expect(within(group).getByText('Accounts to schedule: 4.')).toBeInTheDocument();
    expect(within(group).getByText(/Post c: .*This time has passed/)).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/approvals/approve-many')).toBe(false);

    await user.click(within(group).getByRole('button', { name: 'Approve 2 posts' }));
    const report = await screen.findByRole('status', { name: 'What was done' });
    expect(within(report).getByText('1 post approved, 2 accounts scheduled.')).toBeInTheDocument();
    expect(
      within(report).getByText('Post b was not approved: Something is wrong.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'Post a' })).not.toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Post b' })).toBeInTheDocument();
    const sent = calls.find((call) => call.path === '/approvals/approve-many')?.body as {
      posts: Array<{ postId: string; variantIds: string[]; useNextFreeSlot?: boolean }>;
    };
    expect(sent.posts.map((entry) => entry.postId)).toEqual(['a', 'b', 'c']);
    expect(sent.posts[0]?.variantIds).toEqual(['a-li', 'a-x']);
  });

  it('can move times that have passed to the next free slot for the whole week', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...summary(1),
      ...approvals([
        item('a', { variants: [linkedin({ id: 'a-li', plannedAt: '2020-01-01T08:00:00.000Z' })] }),
      ]),
      'POST /approvals/approve-many': {
        status: 200,
        body: {
          results: [
            {
              postId: 'a',
              outcome: 'approved',
              scheduledAccounts: 1,
              waitingForTiktok: 0,
              reasons: [],
            },
          ],
        },
      },
    });
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Approve all in this week' }));
    const group = screen.getByRole('group', { name: 'Confirm approving this week' });
    expect(within(group).getByRole('button', { name: 'Approve 0 posts' })).toBeDisabled();
    await user.click(
      within(group).getByLabelText('Move times that have passed to the next free slot'),
    );
    await user.click(within(group).getByRole('button', { name: 'Approve 1 post' }));
    expect(await screen.findByText('1 post approved, 1 account scheduled.')).toBeInTheDocument();
    expect(
      (
        calls.find((call) => call.path === '/approvals/approve-many')?.body as
          | {
              posts: Array<{ useNextFreeSlot?: boolean }>;
            }
          | undefined
      )?.posts[0]?.useNextFreeSlot,
    ).toBe(true);
  });
});

describe('rejected posts', () => {
  it('are listed under their own filter, with the reason, and can be reopened', async () => {
    const user = userEvent.setup();
    const rejected = approvalItemDto({
      post: {
        id: 'r',
        title: 'Post r',
        approvalState: 'rejected',
        approvalNote: 'Wrong tone.',
        approvalDecidedByName: 'Sam Example',
        approvalDecidedAt: '2099-01-02T10:00:00.000Z',
        variants: [linkedin({ id: 'r-li' })],
      },
    });
    const { calls } = mockApi({
      ...session,
      ...summary(0),
      ...approvals([], 'awaiting_approval'),
      ...approvals([rejected], 'rejected'),
      'POST /posts/r/reopen': { status: 200, body: { post: postDto({ id: 'r' }) } },
    });
    renderApp();
    await screen.findByText('Nothing waiting for approval.');
    await user.click(screen.getByRole('link', { name: 'Rejected' }));
    const card = await screen.findByRole('article', { name: 'Post r' });
    expect(within(card).getByText('Reason given: Wrong tone.')).toBeInTheDocument();
    expect(within(card).getByText(/by Sam Example on 2 Jan 2099/)).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Reopen for approval' }));
    await waitFor(() =>
      expect(screen.queryByRole('article', { name: 'Post r' })).not.toBeInTheDocument(),
    );
    expect(calls.some((call) => call.path === '/posts/r/reopen')).toBe(true);
  });
});

describe('recommended times on the approval page', () => {
  const recommended = {
    'POST /workspaces/w1/recommended-times': {
      status: 200,
      body: {
        accounts: [
          {
            socialAccountId: '9a1d2c3e-1111-4222-8333-444455556611',
            platform: 'linkedin',
            slots: [
              {
                at: '2099-03-03T12:00:00.000Z',
                reason: 'Tuesday 3 March 12:00: recommended window for LinkedIn',
                inWindow: true,
                warnings: [],
              },
            ],
            noFit: null,
          },
        ],
        period: { startDate: '2099-03-01', endDate: '2099-03-21' },
      },
    },
  };

  it('flags a planned day outside the campaign period and offers a time inside it', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...summary(1),
      ...approvals([
        item('a', {
          campaignId: 'c1',
          plannedOn: '2099-04-07',
          variants: [linkedin({ id: 'a-li' })],
        }),
      ]),
      ...recommended,
    });
    renderApp();
    const card = await screen.findByRole('article', { name: 'Post a' });
    expect(
      await within(card).findByText(/Problem: The planned day, Tuesday 7 April 2099, is outside/),
    ).toBeInTheDocument();
    expect(
      within(card).getByText(
        'Recommended, inside the campaign period: Tue 3 Mar 2099, 12:00 (Europe/London)',
      ),
    ).toBeInTheDocument();
    // Using the time fills that account's time for approval only.
    await user.click(within(card).getByRole('button', { name: 'Use this time' }));
    expect(within(card).getByLabelText('Time (Europe/London)')).toHaveValue('2099-03-03T12:00');
  });
});
