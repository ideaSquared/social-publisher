import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PlanDto } from '@sp/contracts';
import { errorReply, mockApi, planDto, planRowDto } from '../test/mockApi.js';
import { PlanReview } from './PlanReview.js';

function renderReview(
  plan: PlanDto,
  options: { canManage?: boolean; onApplied?: () => void; onDiscard?: () => void } = {},
) {
  const onApplied = options.onApplied ?? vi.fn();
  const onDiscard = options.onDiscard ?? vi.fn();
  render(
    <PlanReview
      plan={plan}
      workspaceId="w1"
      canManage={options.canManage ?? true}
      onApplied={onApplied}
      onDiscard={onDiscard}
    />,
  );
  return { onApplied, onDiscard };
}

const TWO_ROWS = planDto({
  rows: [
    planRowDto({
      variantId: 'v1',
      postTitle: 'Launch post',
      postCode: 'L-1',
      accountLabel: 'alpha-li',
      phase: 'last_call',
      conflicts: ['This is post 3 on this account on Tuesday 3 March; the limit is 2 a day.'],
      alternatives: [
        { at: '2099-03-04T09:00:00.000Z', reason: 'Wednesday 4 March 09:00: recommended window' },
      ],
    }),
    planRowDto({
      variantId: 'v2',
      postId: 'p2',
      postTitle: 'Second post',
      accountLabel: 'alpha_x',
      platform: 'x',
      onAccept: 'schedule',
      approvalState: 'approved',
      proposedAt: '2099-03-05T10:00:00.000Z',
    }),
  ],
  leftAlone: { manual: 2, scheduled: 3, published: 4 },
});

describe('the plan review', () => {
  it('moves focus to its heading when it opens', () => {
    renderReview(TWO_ROWS);
    expect(screen.getByRole('heading', { name: 'Review proposed times' })).toHaveFocus();
  });

  it('says what accepting does, with counts', () => {
    renderReview(TWO_ROWS);
    expect(
      screen.getByText(
        'Accepting sets the planned time of 1 account on posts that are waiting for approval. Nothing is scheduled for them: approving a post schedules it.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '1 account is on a post that does not need approval. Accepting schedules it: it will be published at the time shown.',
      ),
    ).toBeInTheDocument();
  });

  it('leaves out the sentence about scheduling when no row schedules', () => {
    renderReview(planDto());
    expect(screen.queryByText(/do not need approval/)).not.toBeInTheDocument();
    expect(screen.queryByText(/does not need approval/)).not.toBeInTheDocument();
  });

  it('writes the plural counts out', () => {
    renderReview(
      planDto({
        rows: [
          planRowDto({ variantId: 'a' }),
          planRowDto({ variantId: 'b', socialAccountId: 's2' }),
          planRowDto({ variantId: 'c', onAccept: 'schedule', socialAccountId: 's3' }),
          planRowDto({ variantId: 'd', onAccept: 'schedule', socialAccountId: 's4' }),
        ],
      }),
    );
    expect(screen.getByText(/sets the planned time of 2 accounts on posts/)).toBeInTheDocument();
    expect(
      screen.getByText(
        '2 accounts are on posts that do not need approval. Accepting schedules them: they will be published at the time shown.',
      ),
    ).toBeInTheDocument();
  });

  it('lists each row as a block with its times, reason, phase, action and problems', () => {
    renderReview(TWO_ROWS);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Proposed times' });
    const items = within(list).getAllByRole('listitem');
    const first = items.find((item) => item.textContent?.includes('Launch post'));
    if (first === undefined) throw new Error('The first row is missing.');
    expect(first).toHaveTextContent('Launch post (L-1) \u2014 alpha-li');
    expect(within(first).getByText('Current time')).toBeInTheDocument();
    expect(within(first).getByText('None')).toBeInTheDocument();
    expect(within(first).getByLabelText('Proposed time for Launch post on alpha-li')).toHaveValue(
      '2099-03-03T12:00',
    );
    expect(
      within(first).getByText('Tuesday 3 March 12:00: recommended window for LinkedIn'),
    ).toBeInTheDocument();
    expect(within(first).getByText('Phase: last call')).toBeInTheDocument();
    expect(within(first).getByText('On accept: Sets the planned time')).toBeInTheDocument();
    expect(
      within(first).getByText(
        'Problem: This is post 3 on this account on Tuesday 3 March; the limit is 2 a day.',
      ),
    ).toBeInTheDocument();
    const second = items.find((item) => item.textContent?.includes('Second post'));
    if (second === undefined) throw new Error('The second row is missing.');
    expect(within(second).getByText('On accept: Schedules this account')).toBeInTheDocument();
  });

  it('shows the current time in the workspace time zone', () => {
    renderReview(
      planDto({
        rows: [
          planRowDto({
            currentAt: '2099-07-01T08:30:00.000Z',
            currentSource: 'calculated',
            proposedAt: '2099-07-02T08:30:00.000Z',
          }),
        ],
      }),
    );
    expect(screen.getByText('1 Jul 2099, 09:30 (Europe/London)')).toBeInTheDocument();
  });

  it('says what was left alone', () => {
    renderReview(TWO_ROWS);
    expect(
      screen.getByText(
        'Not in this plan and not changed: 2 times typed by hand, 3 scheduled accounts, 4 published accounts.',
      ),
    ).toBeInTheDocument();
  });

  it('accepts every proposed time, in whole, and reports the result', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      'POST /workspaces/w1/plan/apply': {
        status: 200,
        body: {
          results: [
            { variantId: 'v1', outcome: 'planned', message: null },
            { variantId: 'v2', outcome: 'scheduled', message: null },
          ],
        },
      },
    });
    const { onApplied } = renderReview(TWO_ROWS);
    await user.click(screen.getByRole('button', { name: 'Accept 2 times' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      '1 planned times set. 1 accounts scheduled. 0 refused.',
    );
    expect(screen.getByRole('status')).toHaveFocus();
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      rows: [
        { variantId: 'v1', at: '2099-03-03T12:00:00.000Z', edited: false },
        { variantId: 'v2', at: '2099-03-05T10:00:00.000Z', edited: false },
      ],
    });
  });

  it('lists each refusal with its post and account', async () => {
    const user = userEvent.setup();
    mockApi({
      'POST /workspaces/w1/plan/apply': {
        status: 200,
        body: {
          results: [
            { variantId: 'v1', outcome: 'refused', message: 'Choose a time in the future.' },
            { variantId: 'v2', outcome: 'scheduled', message: null },
          ],
        },
      },
    });
    renderReview(TWO_ROWS);
    await user.click(screen.getByRole('button', { name: 'Accept 2 times' }));
    expect(
      await screen.findByText('Launch post on alpha-li: Choose a time in the future.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      '0 planned times set. 1 accounts scheduled. 1 refused.',
    );
  });

  it('sends only the ticked rows', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      'POST /workspaces/w1/plan/apply': {
        status: 200,
        body: { results: [{ variantId: 'v2', outcome: 'scheduled', message: null }] },
      },
    });
    renderReview(TWO_ROWS);
    await user.click(screen.getByRole('checkbox', { name: 'Include Launch post on alpha-li' }));
    expect(screen.getByRole('button', { name: 'Accept 1 time' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Accept 1 time' }));
    await screen.findByRole('status');
    expect(
      (calls.find((call) => call.method === 'POST')?.body as { rows: unknown[] } | undefined)?.rows,
    ).toEqual([{ variantId: 'v2', at: '2099-03-05T10:00:00.000Z', edited: false }]);
  });

  it('marks a typed time as changed by you and sends it as edited', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      'POST /workspaces/w1/plan/apply': {
        status: 200,
        body: { results: [{ variantId: 'v1', outcome: 'planned', message: null }] },
      },
    });
    renderReview(planDto());
    expect(screen.queryByText('Changed by you')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Proposed time for Launch post on alpha-li'), {
      target: { value: '2099-03-04T10:15' },
    });
    expect(screen.getByText('Changed by you')).toBeInTheDocument();
    // The reason says the time was typed, and still gives the recommendation.
    expect(
      screen.getByText(/^You typed this time\. The recommended time was: /),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Accept 1 time' }));
    await screen.findByRole('status');
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      rows: [{ variantId: 'v1', at: '2099-03-04T10:15:00.000Z', edited: true }],
    });
  });

  it('puts an other time in the field without marking it as changed by you', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      'POST /workspaces/w1/plan/apply': {
        status: 200,
        body: { results: [{ variantId: 'v1', outcome: 'planned', message: null }] },
      },
    });
    renderReview(TWO_ROWS);
    const field = screen.getByLabelText('Proposed time for Launch post on alpha-li');
    const other = screen.getByRole('button', { name: 'Use Wed 4 Mar 2099, 09:00 (Europe/London)' });
    expect(other).toHaveAccessibleDescription(
      expect.stringContaining('Wednesday 4 March 09:00: recommended window'),
    );
    await user.click(other);
    expect(field).toHaveValue('2099-03-04T09:00');
    expect(screen.queryByText('Changed by you')).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Include Second post on alpha_x' }));
    await user.click(screen.getByRole('button', { name: 'Accept 1 time' }));
    await screen.findByRole('status');
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      rows: [{ variantId: 'v1', at: '2099-03-04T09:00:00.000Z', edited: false }],
    });
  });

  it('leaves a row with no proposed time unticked until a time is typed', async () => {
    const user = userEvent.setup();
    renderReview(
      planDto({
        rows: [
          planRowDto({
            variantId: 'v9',
            proposedAt: null,
            reason: null,
            changed: false,
            conflicts: ['No slot fits between 1 March and 21 March.'],
          }),
        ],
      }),
    );
    const box = screen.getByRole('checkbox', { name: 'Include Launch post on alpha-li' });
    expect(box).not.toBeChecked();
    expect(box).toBeDisabled();
    expect(screen.getByText('Problem: No slot fits between 1 March and 21 March.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Accept 0 times' })).toBeDisabled();
    expect(
      screen.getByText('No row is ticked with a time, so there is nothing to accept.'),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText('Proposed time for Launch post on alpha-li'), {
      target: { value: '2099-03-06T11:00' },
    });
    expect(box).toBeEnabled();
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(screen.getByRole('button', { name: 'Accept 1 time' })).toBeEnabled();
  });

  it('keeps rows that already have the proposed time under No change, and does not send them', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      'POST /workspaces/w1/plan/apply': {
        status: 200,
        body: { results: [{ variantId: 'v1', outcome: 'planned', message: null }] },
      },
    });
    renderReview(
      planDto({
        rows: [
          planRowDto({ variantId: 'v1' }),
          planRowDto({
            variantId: 'v3',
            postTitle: 'Same time post',
            currentAt: '2099-03-03T12:00:00.000Z',
            currentSource: 'calculated',
            changed: false,
          }),
        ],
      }),
    );
    const details = screen.getByText('No change (1)').closest('details');
    expect(details).not.toHaveAttribute('open');
    expect(within(details as HTMLElement).getByText(/Same time post on alpha-li/)).toBeDefined();
    expect(screen.getByRole('list', { name: 'Proposed times' })).not.toHaveTextContent(
      'Same time post',
    );
    await user.click(screen.getByRole('button', { name: 'Accept 1 time' }));
    await screen.findByRole('status');
    expect(
      (calls.find((call) => call.method === 'POST')?.body as { rows: unknown[] } | undefined)?.rows,
    ).toHaveLength(1);
  });

  it('discards without sending anything', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({});
    const { onDiscard } = renderReview(TWO_ROWS);
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
  });

  it('shows a refused request and keeps the review open', async () => {
    const user = userEvent.setup();
    mockApi({
      'POST /workspaces/w1/plan/apply': errorReply(403, 'forbidden', 'You cannot change times.'),
    });
    const { onApplied } = renderReview(planDto());
    await user.click(screen.getByRole('button', { name: 'Accept 1 time' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You cannot change times.');
    expect(onApplied).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Accept 1 time' })).toBeEnabled(),
    );
  });

  it('shows an unusable time as an error and does not count it', () => {
    renderReview(planDto());
    // 01:30 on 29 March 2099 does not exist in London: the clocks go forward at 01:00.
    fireEvent.change(screen.getByLabelText('Proposed time for Launch post on alpha-li'), {
      target: { value: '2099-03-29T01:30' },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Error: ');
    expect(screen.getByRole('button', { name: 'Accept 0 times' })).toBeDisabled();
  });

  it('shows the proposal without a way to accept it to someone who cannot manage', () => {
    renderReview(TWO_ROWS, { canManage: false });
    expect(screen.queryByRole('button', { name: /^Accept/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByText(/Only people who manage this venture can accept them/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('says so when there is nothing to propose, with no accept button', () => {
    renderReview(planDto({ rows: [] }));
    expect(screen.queryByRole('list', { name: 'Proposed times' })).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "Every account in this plan's scope already has a time, or nothing needs one. Nothing to accept.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Accept/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('says there is nothing to accept when every row already has its time', () => {
    renderReview(
      planDto({ rows: [planRowDto({ currentAt: '2099-03-03T12:00:00.000Z', changed: false })] }),
    );
    expect(screen.getByRole('button', { name: 'Accept 0 times' })).toBeDisabled();
    expect(screen.getByText('There are no proposed times to accept.')).toBeVisible();
  });
});
