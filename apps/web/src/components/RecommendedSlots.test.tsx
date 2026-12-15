import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RecommendedTimesDto } from '@sp/contracts';
import { errorReply, mockApi, recommendedTimesDto } from '../test/mockApi.js';
import { RecommendedSlots } from './RecommendedSlots.js';
import type { RecommendedSlotsAccount } from './RecommendedSlots.js';

const ACCOUNT_ID = '9a1d2c3e-1111-4222-8333-444455556601';
const SECOND_ID = '9a1d2c3e-1111-4222-8333-444455556602';

const account = (overrides: Partial<RecommendedSlotsAccount> = {}): RecommendedSlotsAccount => ({
  accountId: ACCOUNT_ID,
  platform: 'instagram',
  label: 'alpha_ig',
  currentAt: null,
  ...overrides,
});

type Props = Partial<Parameters<typeof RecommendedSlots>[0]>;

function renderSlots(props: Props = {}) {
  const onUse = vi.fn();
  const view = render(
    <RecommendedSlots
      workspaceId="w1"
      timeZone="Europe/London"
      campaignId="c1"
      plannedWeek={null}
      plannedWeekday={null}
      plannedDate={null}
      accounts={[account()]}
      canManage
      onUse={onUse}
      debounceMs={0}
      {...props}
    />,
  );
  return { onUse, ...view };
}

const reply = (body: RecommendedTimesDto) => ({
  'POST /workspaces/w1/recommended-times': { status: 200, body },
});

const SLOT = '2099-03-03T12:00:00.000Z';

describe('the recommended times for a post', () => {
  it('asks for nothing when the post has no campaign and no planned day', () => {
    const { calls } = mockApi({});
    renderSlots({ campaignId: null });
    expect(calls).toHaveLength(0);
    expect(screen.queryByText('Recommended times')).not.toBeInTheDocument();
  });

  it('asks when the post has a planned week and weekday, or a planned date, without a campaign', async () => {
    const { calls } = mockApi(reply(recommendedTimesDto()));
    const { rerender } = renderSlots({ campaignId: null, plannedWeek: 2, plannedWeekday: 3 });
    await screen.findByText(/Recommended: /);
    expect(calls[0]?.body).toEqual({
      campaignId: null,
      plannedWeek: 2,
      plannedWeekday: 3,
      plannedDate: null,
      socialAccountIds: [ACCOUNT_ID],
    });
    rerender(
      <RecommendedSlots
        workspaceId="w1"
        timeZone="Europe/London"
        postId="p1"
        campaignId={null}
        plannedWeek={null}
        plannedWeekday={null}
        plannedDate="2099-03-03"
        accounts={[account()]}
        canManage
        debounceMs={0}
      />,
    );
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]?.body).toMatchObject({ postId: 'p1', plannedDate: '2099-03-03' });
  });

  it('shows the loading state as text', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockApi({
      'POST /workspaces/w1/recommended-times': async () => {
        await gate;
        return { status: 200, body: recommendedTimesDto() };
      },
    });
    renderSlots();
    expect(await screen.findByRole('status')).toHaveTextContent('Loading recommended times.');
    release();
    await screen.findByText(/Recommended: /);
    expect(screen.queryByText('Loading recommended times.')).not.toBeInTheDocument();
  });

  it('shows an error as an alert', async () => {
    mockApi({
      'POST /workspaces/w1/recommended-times': errorReply(
        400,
        'validation_failed',
        'Choose an account.',
      ),
    });
    renderSlots();
    expect(await screen.findByRole('alert')).toHaveTextContent('Error: Choose an account.');
  });

  it('shows the recommended time, its reason, and up to two other times', async () => {
    const user = userEvent.setup();
    mockApi(
      reply(
        recommendedTimesDto({
          accounts: [
            {
              socialAccountId: ACCOUNT_ID,
              platform: 'instagram',
              noFit: null,
              slots: [
                { at: SLOT, reason: 'First reason.', inWindow: true, warnings: [] },
                {
                  at: '2099-03-04T09:00:00.000Z',
                  reason: 'Second reason.',
                  inWindow: true,
                  warnings: [],
                },
                {
                  at: '2099-03-05T09:00:00.000Z',
                  reason: 'Third reason.',
                  inWindow: true,
                  warnings: [],
                },
                {
                  at: '2099-03-06T09:00:00.000Z',
                  reason: 'Fourth reason.',
                  inWindow: true,
                  warnings: [],
                },
              ],
            },
          ],
        }),
      ),
    );
    const { onUse } = renderSlots();
    expect(
      await screen.findByText('Recommended: Tue 3 Mar 2099, 12:00 (Europe/London)'),
    ).toBeInTheDocument();
    expect(screen.getByText('First reason.')).toBeInTheDocument();
    expect(screen.getByText('Other times:')).toBeInTheDocument();
    const second = screen.getByRole('button', {
      name: 'Use Wed 4 Mar 2099, 09:00 (Europe/London)',
    });
    expect(second).toHaveAccessibleDescription(expect.stringContaining('Second reason.'));
    expect(
      screen.getByRole('button', { name: 'Use Thu 5 Mar 2099, 09:00 (Europe/London)' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Use Fri 6 Mar 2099, 09:00 (Europe/London)' }),
    ).not.toBeInTheDocument();
    await user.click(second);
    expect(onUse).toHaveBeenCalledWith(ACCOUNT_ID, '2099-03-04T09:00:00.000Z', true);
    await user.click(screen.getByRole('button', { name: 'Use this time' }));
    expect(onUse).toHaveBeenLastCalledWith(ACCOUNT_ID, SLOT, true);
  });

  it('changes nothing until a button is pressed', async () => {
    mockApi(reply(recommendedTimesDto()));
    const { onUse } = renderSlots({
      accounts: [account({ currentAt: '2099-03-10T08:00:00.000Z' })],
    });
    await screen.findByText(/Recommended: /);
    expect(onUse).not.toHaveBeenCalled();
  });

  it('shows why nothing fits', async () => {
    mockApi(
      reply(
        recommendedTimesDto({
          accounts: [
            {
              socialAccountId: ACCOUNT_ID,
              platform: 'instagram',
              slots: [],
              noFit: 'The campaign period ended on 1 March 2099.',
            },
          ],
        }),
      ),
    );
    renderSlots();
    expect(
      await screen.findByText('The campaign period ended on 1 March 2099.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use this time' })).not.toBeInTheDocument();
  });

  it('shows the warnings of a slot as problems', async () => {
    mockApi(
      reply(
        recommendedTimesDto({
          accounts: [
            {
              socialAccountId: ACCOUNT_ID,
              platform: 'instagram',
              noFit: null,
              slots: [
                {
                  at: SLOT,
                  reason: 'Outside the windows.',
                  inWindow: false,
                  warnings: [
                    'This is post 3 on this account on Tuesday 3 March; the limit is 2 a day.',
                  ],
                },
              ],
            },
          ],
        }),
      ),
    );
    renderSlots();
    expect(
      await screen.findByText(
        'Problem: This is post 3 on this account on Tuesday 3 March; the limit is 2 a day.',
      ),
    ).toBeInTheDocument();
  });

  it("flags an account's time outside the campaign period and says it was not moved", async () => {
    mockApi(reply(recommendedTimesDto()));
    renderSlots({ accounts: [account({ currentAt: '2099-04-02T08:00:00.000Z' })] });
    expect(
      await screen.findByText(
        "Problem: this account's time, 2 Apr 2099, 09:00 (Europe/London), is outside the campaign period (1 March 2099 to 21 March 2099). It was not moved.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use this time' })).toBeInTheDocument();
  });

  it('does not flag a time inside the period', async () => {
    mockApi(reply(recommendedTimesDto()));
    renderSlots({ accounts: [account({ currentAt: '2099-03-10T08:00:00.000Z' })] });
    await screen.findByText(/Recommended: /);
    expect(screen.queryByText(/is outside the campaign period/)).not.toBeInTheDocument();
  });

  it('flags a planned day outside the period and labels the recommendation as inside it', async () => {
    mockApi(reply(recommendedTimesDto()));
    const { onUse } = renderSlots({ plannedDay: '2099-04-07' });
    expect(
      await screen.findByText(
        'Problem: The planned day, Tuesday 7 April 2099, is outside the campaign period (Sunday 1 March 2099 to Saturday 21 March 2099).',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Recommended, inside the campaign period: Tue 3 Mar 2099, 12:00 (Europe/London)',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "The post's planned week and weekday stay as they are. Change them in Details if the post should move for every account.",
      ),
    ).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Use this time' }));
    expect(onUse).toHaveBeenCalledWith(ACCOUNT_ID, SLOT, true);
  });

  it('uses the plain label and no planned-day sentence when the planned day is inside the period', async () => {
    mockApi(reply(recommendedTimesDto()));
    renderSlots({ plannedDay: '2099-03-03' });
    await screen.findByText('Recommended: Tue 3 Mar 2099, 12:00 (Europe/London)');
    expect(screen.queryByText(/inside the campaign period/)).not.toBeInTheDocument();
    expect(screen.queryByText(/planned week and weekday stay/)).not.toBeInTheDocument();
  });

  it('says when the account already has the recommended time, with no button', async () => {
    mockApi(reply(recommendedTimesDto()));
    renderSlots({ accounts: [account({ currentAt: SLOT })] });
    expect(
      await screen.findByText('This account already has the recommended time.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use this time' })).not.toBeInTheDocument();
  });

  it('shows the times without buttons to someone who cannot manage', async () => {
    mockApi(reply(recommendedTimesDto()));
    renderSlots({ canManage: false });
    await screen.findByText(/Recommended: /);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('gives each account its own recommendation', async () => {
    const user = userEvent.setup();
    mockApi(
      reply(
        recommendedTimesDto({
          accounts: [
            {
              socialAccountId: ACCOUNT_ID,
              platform: 'instagram',
              noFit: null,
              slots: [{ at: SLOT, reason: 'A.', inWindow: true, warnings: [] }],
            },
            {
              socialAccountId: SECOND_ID,
              platform: 'linkedin',
              noFit: null,
              slots: [
                { at: '2099-03-03T10:00:00.000Z', reason: 'B.', inWindow: true, warnings: [] },
              ],
            },
          ],
        }),
      ),
    );
    const { onUse } = renderSlots({
      accounts: [
        account(),
        account({ accountId: SECOND_ID, platform: 'linkedin', label: 'alpha-li' }),
      ],
    });
    await screen.findByText('Recommended: Tue 3 Mar 2099, 10:00 (Europe/London)');
    const items = screen
      .getAllByRole('listitem')
      .filter((item) => item.className === 'recommended-account');
    expect(items).toHaveLength(2);
    await user.click(
      within(items[1] as HTMLElement).getByRole('button', { name: 'Use this time' }),
    );
    expect(onUse).toHaveBeenCalledWith(SECOND_ID, '2099-03-03T10:00:00.000Z', false);
  });

  it('waits before asking, and asks once for several quick changes', async () => {
    const { calls } = mockApi(reply(recommendedTimesDto()));
    const { rerender } = renderSlots({ debounceMs: 300, plannedDate: null });
    const again = (campaignId: string) =>
      rerender(
        <RecommendedSlots
          workspaceId="w1"
          timeZone="Europe/London"
          campaignId={campaignId}
          plannedWeek={null}
          plannedWeekday={null}
          plannedDate={null}
          accounts={[account()]}
          canManage
          debounceMs={300}
        />,
      );
    again('c2');
    again('c3');
    expect(calls).toHaveLength(0);
    await screen.findByText(/Recommended: /);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({ campaignId: 'c3' });
  });

  it('does not show an answer to an earlier request after the request changed', async () => {
    let first = true;
    mockApi({
      'POST /workspaces/w1/recommended-times': async () => {
        if (first) {
          first = false;
          await new Promise((resolve) => setTimeout(resolve, 150));
          return {
            status: 200,
            body: recommendedTimesDto({
              accounts: [
                {
                  socialAccountId: ACCOUNT_ID,
                  platform: 'instagram',
                  noFit: 'Old answer.',
                  slots: [],
                },
              ],
            }),
          };
        }
        return { status: 200, body: recommendedTimesDto() };
      },
    });
    const { rerender } = renderSlots();
    await waitFor(() => expect(first).toBe(false));
    rerender(
      <RecommendedSlots
        workspaceId="w1"
        timeZone="Europe/London"
        campaignId="c2"
        plannedWeek={null}
        plannedWeekday={null}
        plannedDate={null}
        accounts={[account()]}
        canManage
        debounceMs={0}
      />,
    );
    await screen.findByText(/Recommended: /);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(screen.queryByText('Old answer.')).not.toBeInTheDocument();
  });
});
