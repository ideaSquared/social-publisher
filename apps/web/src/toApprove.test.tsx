import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalItemDto, PostDto } from '@sp/contracts';
import { groupByCampaign } from './components/ToApprove.js';
import { ADS, ISQ, TWO_VENTURES, renderApp } from './test/helpers.js';
import { approvalItemDto, mockApi, variantDto } from './test/mockApi.js';

/** "To approve" on the Inbox: posts waiting for approval by campaign, with Approve all. */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
  window.localStorage.removeItem('sp.approve.includeByHand');
});
afterEach(() => {
  vi.useRealTimers();
  window.localStorage.removeItem('sp.approve.includeByHand');
});

const automatic = (id: string) =>
  variantDto({
    id,
    platform: 'instagram',
    handle: 'auto',
    status: 'draft',
    publishMode: 'automatic',
  });
const byHand = (id: string) =>
  variantDto({ id, platform: 'tiktok', handle: 'hand', status: 'draft', publishMode: 'manual' });

function item(
  id: string,
  post: Partial<PostDto> = {},
  extra: Partial<Omit<ApprovalItemDto, 'post'>> = {},
): ApprovalItemDto {
  return approvalItemDto({
    post: {
      id,
      title: `Post ${id}`,
      workspaceId: ISQ,
      campaignId: 'c1',
      campaignName: 'Winter launch',
      variants: [automatic(`${id}-ig`), byHand(`${id}-tt`)],
      ...post,
    },
    workspaceName: 'ideaSquared',
    ...extra,
  });
}

const routes = (items: readonly ApprovalItemDto[]) => ({
  ...TWO_VENTURES,
  'GET /calendar': { status: 200, body: { entries: [] } },
  'GET /approvals?state=awaiting_approval': { status: 200, body: { items } },
});

describe('groupByCampaign', () => {
  it('groups by venture and campaign, the largest group first', () => {
    const groups = groupByCampaign([
      item('a', { campaignId: null, campaignName: null }),
      item('b'),
      item('c'),
      item('d', { workspaceId: ADS }, { workspaceName: 'AdoptDontShop' }),
    ]);
    expect(groups.map((group) => [group.campaign, group.items.length])).toEqual([
      ['Winter launch', 2],
      ['Winter launch', 1],
      [null, 1],
    ]);
    expect(groups[1]?.workspaceName).toBe('AdoptDontShop');
  });
});

describe('To approve', () => {
  it('shows one row per campaign with its count, a link to review and Approve all', async () => {
    mockApi(routes([item('a'), item('b'), item('c', { campaignId: null, campaignName: null })]));
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'To approve' });
    await within(section).findByText('Winter launch');
    expect(
      within(section).getByText(
        "3 posts waiting. Approving puts each account in its next free slot, inside the campaign's dates when it has them.",
      ),
    ).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Approve all 2' })).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Approve all 1' })).toBeInTheDocument();
    expect(within(section).getByText('No campaign')).toBeInTheDocument();
    expect(
      within(section)
        .getAllByRole('link', { name: 'Review one by one' })
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/needs-approval?post=a', '/needs-approval?post=c']);
  });

  it('says so when nothing waits', async () => {
    mockApi(routes([]));
    renderApp('/');
    expect(await screen.findByText('Nothing to approve.')).toBeInTheDocument();
  });

  it('leaves out posts the person cannot approve', async () => {
    mockApi(routes([item('a', {}, { canManage: false })]));
    renderApp('/');
    expect(await screen.findByText('Nothing to approve.')).toBeInTheDocument();
  });

  it('approves a campaign into its next free slots, and says what happened', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = mockApi({
      ...routes([item('a'), item('b')]),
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
              reasons: ['The video is still processing.'],
            },
          ],
        },
      },
    });
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'To approve' });
    await user.click(await within(section).findByRole('button', { name: 'Approve all 2' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/approvals/approve-many')?.body).toEqual({
        posts: [
          { postId: 'a', variantIds: ['a-ig', 'a-tt'], useNextFreeSlot: true },
          { postId: 'b', variantIds: ['b-ig', 'b-tt'], useNextFreeSlot: true },
        ],
      }),
    );
    const outcome = await within(section).findByRole('status');
    expect(outcome).toHaveTextContent('Approved 1 post from Winter launch.');
    expect(outcome).toHaveTextContent('Not approved: Post b. The video is still processing.');
    // The approved post leaves the list; the refused one stays.
    expect(within(section).getByRole('button', { name: 'Approve all 1' })).toBeInTheDocument();
  });

  it('leaves out the accounts posted by hand when the switch is off', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { calls } = mockApi({
      ...routes([item('a'), item('b', { variants: [byHand('b-tt')] })]),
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
            {
              postId: 'b',
              outcome: 'approved',
              scheduledAccounts: 1,
              waitingForTiktok: 0,
              reasons: [],
            },
          ],
        },
      },
    });
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'To approve' });
    await user.click(
      await within(section).findByRole('checkbox', { name: 'Include accounts I post by hand' }),
    );
    await user.click(within(section).getByRole('button', { name: 'Approve all 2' }));
    // A post with only by-hand accounts keeps them: leaving all out would approve nothing.
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/approvals/approve-many')?.body).toEqual({
        posts: [
          { postId: 'a', variantIds: ['a-ig'], useNextFreeSlot: true },
          { postId: 'b', variantIds: ['b-tt'], useNextFreeSlot: true },
        ],
      }),
    );
    expect(
      await within(section).findByText(
        'Approved 2 posts from Winter launch. Nothing else to approve.',
      ),
    ).toBeInTheDocument();
  });
});
