import { describe, expect, it } from 'vitest';
import {
  SLOT_GROUPS,
  addDays as addDaysTo,
  planPosts,
  slotGroupOf as slotGroup,
  startOfWeek as weekOf,
  utcToZonedDate,
} from './index.js';
import type {
  AccountRecommendation,
  PlanInput,
  PlanPostInput,
  PlannedPost,
  PostingTimes,
  PostingTimesByGroup,
  RecommendAccount,
  RecommendedSlot,
  RecommendedWindow,
  SlotGroup,
  TakenTime,
} from './index.js';

// None of these tests read DEFAULT_POSTING_TIMES: they build the settings they need, so the
// defaults can change without breaking them.

const LONDON = 'Europe/London';
/** Sunday 13 December 2026, 09:00 in London (GMT). The week of 14 December starts the next day. */
const SUNDAY = new Date('2026-12-13T09:00:00Z');

const window = (
  days: readonly number[],
  start: string,
  end: string,
  weight = 2,
): RecommendedWindow => ({ days, start, end, weight });

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

/** Every group gets one daily window 10:00-12:00, 2 a day, 5 a week, 60 minutes apart. */
function timesFor(
  overrides: Partial<Record<SlotGroup, Partial<PostingTimes>>> = {},
): PostingTimesByGroup {
  const base: PostingTimes = {
    windows: [window(EVERY_DAY, '10:00', '12:00')],
    maxPerDay: 2,
    maxPerWeek: 5,
    minGapMinutes: 60,
  };
  return Object.fromEntries(
    SLOT_GROUPS.map((group) => [group, { ...base, ...overrides[group] }]),
  ) as PostingTimesByGroup;
}

const linkedin = (accountId = 'li1'): RecommendAccount => ({ accountId, platform: 'linkedin' });
const x = (accountId = 'x1'): RecommendAccount => ({ accountId, platform: 'x' });
const facebook = (accountId = 'fb1'): RecommendAccount => ({ accountId, platform: 'facebook' });
const instagram = (accountId = 'ig1'): RecommendAccount => ({ accountId, platform: 'instagram' });

const post = (
  key: string,
  accounts: readonly RecommendAccount[],
  plannedDate: string | null = null,
): PlanPostInput => ({ key, accounts, plannedDate });

const taken = (accountId: string, iso: string): TakenTime => ({ accountId, at: new Date(iso) });

function plan(overrides: Partial<PlanInput> & Pick<PlanInput, 'posts'>): PlannedPost[] {
  return planPosts({
    period: null,
    pacing: 'even',
    now: SUNDAY,
    timeZone: LONDON,
    times: timesFor(),
    taken: [],
    ...overrides,
  });
}

function planned(result: readonly PlannedPost[], key: string): PlannedPost {
  const found = result.find((entry) => entry.key === key);
  if (found === undefined) throw new Error(`No plan for ${key}.`);
  return found;
}

function accountOf(result: readonly PlannedPost[], key: string, accountId: string) {
  const found: AccountRecommendation | undefined = planned(result, key).accounts.find(
    (entry) => entry.accountId === accountId,
  );
  if (found === undefined) throw new Error(`No account ${accountId} in ${key}.`);
  return found;
}

function best(result: readonly PlannedPost[], key: string, accountId: string): RecommendedSlot {
  const slot = accountOf(result, key, accountId).slots[0];
  if (slot === undefined) throw new Error(`No slot for ${accountId} in ${key}.`);
  return slot;
}

const iso = (slot: RecommendedSlot): string => slot.at.toISOString();

const period = (startDate: string, endDate: string) => ({ startDate, endDate });

describe('a post with a planned day', () => {
  const tuesday = '2026-12-15';

  it('goes in its strongest window, at the window start', () => {
    const times = timesFor({
      linkedin: { windows: [window([2], '08:00', '10:00', 3), window([1], '08:00', '10:00', 2)] },
    });
    const result = plan({ posts: [post('p1', [linkedin()], tuesday)], times });
    const slot = best(result, 'p1', 'li1');
    expect(iso(slot)).toBe('2026-12-15T08:00:00.000Z');
    expect(slot.date).toBe('2026-12-15');
    expect(slot.time).toBe('08:00');
    expect(slot.inWindow).toBe(true);
    expect(slot.warnings).toEqual([]);
    expect(slot.reason).toBe(
      'Tuesday 15 December 08:00: recommended window for LinkedIn (Tuesday 08:00–10:00, preference 3 of 3); no other post on this account within 14 days',
    );
    expect(planned(result, 'p1')).toMatchObject({ phase: null, targetDate: tuesday });
  });

  it('prefers the heavier window over the earlier one, and offers the other as an alternative', () => {
    const times = timesFor({
      linkedin: {
        windows: [window([2], '10:00', '11:00', 2), window([2], '14:00', '15:00', 3)],
      },
    });
    const result = plan({ posts: [post('p1', [linkedin()], tuesday)], times });
    const slots = accountOf(result, 'p1', 'li1').slots;
    expect(slots.map(iso)).toEqual(['2026-12-15T14:00:00.000Z', '2026-12-15T10:00:00.000Z']);
    expect(slots[1]?.reason).toBe(
      'Tuesday 15 December 10:00: recommended window for LinkedIn (Tuesday 10:00–11:00, preference 2 of 3); no other post on this account within 14 days',
    );
  });

  it('gives alternatives at least an hour apart, from the same day', () => {
    const times = timesFor({ linkedin: { windows: [window([2], '08:00', '10:00', 3)] } });
    const result = plan({ posts: [post('p1', [linkedin()], tuesday)], times });
    // 08:00, then 09:00. 09:45 is less than an hour from 09:00, so there is no third.
    expect(accountOf(result, 'p1', 'li1').slots.map((slot) => slot.time)).toEqual([
      '08:00',
      '09:00',
    ]);
  });

  it('steps past another post by the minimum gap', () => {
    const times = timesFor({
      linkedin: { windows: [window([2], '08:00', '10:00', 3)], minGapMinutes: 60 },
    });
    const result = plan({
      posts: [post('p1', [linkedin()], tuesday)],
      times,
      taken: [taken('li1', '2026-12-15T08:00:00Z')],
    });
    const slot = best(result, 'p1', 'li1');
    expect(iso(slot)).toBe('2026-12-15T09:00:00.000Z');
    expect(slot.reason).toBe(
      'Tuesday 15 December 09:00: recommended window for LinkedIn (Tuesday 08:00–10:00, preference 3 of 3); 1 hour after the previous post on this account',
    );
  });

  it('places it outside the windows when every window time is too close, and says why', () => {
    const times = timesFor({
      linkedin: { windows: [window([2], '08:00', '09:00', 3)], minGapMinutes: 60 },
    });
    const result = plan({
      posts: [post('p1', [linkedin()], tuesday)],
      times,
      taken: [taken('li1', '2026-12-15T08:00:00Z'), taken('li1', '2026-12-15T08:30:00Z')],
    });
    const slot = best(result, 'p1', 'li1');
    expect(iso(slot)).toBe('2026-12-15T09:30:00.000Z');
    expect(slot.inWindow).toBe(false);
    expect(slot.reason).toBe(
      'Tuesday 15 December 09:30: outside the recommended windows for LinkedIn, because every window on this day is taken or too close to another post; the planned day is kept',
    );
  });

  it('places it outside the windows when the group has none that weekday', () => {
    const times = timesFor({ linkedin: { windows: [window([2], '08:00', '09:00', 3)] } });
    const result = plan({ posts: [post('p1', [linkedin()], '2026-12-16')], times });
    const slot = best(result, 'p1', 'li1');
    // Starts from the earliest window start of the group on any day.
    expect(iso(slot)).toBe('2026-12-16T08:00:00.000Z');
    expect(slot.inWindow).toBe(false);
    expect(slot.reason).toBe(
      'Wednesday 16 December 08:00: outside the recommended windows for LinkedIn, because LinkedIn has no recommended window on Wednesdays; the planned day is kept',
    );
  });

  it('starts at 09:00 outside the windows for a group with no windows at all', () => {
    const times = timesFor({ linkedin: { windows: [] } });
    const result = plan({ posts: [post('p1', [linkedin()], tuesday)], times });
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-15T09:00:00.000Z');
    expect(best(result, 'p1', 'li1').inWindow).toBe(false);
  });

  it('says so when the planned day is in the past, and gives no slot', () => {
    const result = plan({ posts: [post('p1', [linkedin()], '2026-12-12')] });
    expect(accountOf(result, 'p1', 'li1')).toEqual({
      accountId: 'li1',
      slots: [],
      noFit: 'The planned day, Saturday 12 December 2026, is in the past.',
    });
  });

  it('uses the rest of today when the planned day is today', () => {
    const result = plan({
      posts: [post('p1', [linkedin()], '2026-12-13')],
      times: timesFor({ linkedin: { windows: [window(EVERY_DAY, '08:00', '12:00', 3)] } }),
    });
    // Now is 09:00, so 09:00 is not in the future: the first time is 09:15.
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-13T09:15:00.000Z');
  });

  it('falls outside the windows when today has no window time left', () => {
    const result = plan({
      posts: [post('p1', [linkedin()], '2026-12-13')],
      now: new Date('2026-12-13T12:00:00Z'),
    });
    const slot = best(result, 'p1', 'li1');
    expect(iso(slot)).toBe('2026-12-13T12:15:00.000Z');
    expect(slot.inWindow).toBe(false);
  });

  it('has no slot when nothing is left of the day', () => {
    const result = plan({
      posts: [post('p1', [linkedin()], '2026-12-13')],
      now: new Date('2026-12-13T23:50:00Z'),
    });
    expect(accountOf(result, 'p1', 'li1').noFit).toBe(
      'No time on Sunday 13 December 2026 is at least 60 minutes away from the other posts on this account and still in the future.',
    );
  });

  it('keeps the plan and warns when the daily and weekly limits are broken', () => {
    const times = timesFor({
      linkedin: {
        windows: [window([2], '08:00', '10:00', 3)],
        maxPerDay: 2,
        maxPerWeek: 3,
      },
    });
    const result = plan({
      posts: [post('p1', [linkedin()], tuesday)],
      times,
      taken: [
        taken('li1', '2026-12-15T14:00:00Z'),
        taken('li1', '2026-12-15T16:00:00Z'),
        taken('li1', '2026-12-17T10:00:00Z'),
      ],
    });
    const slot = best(result, 'p1', 'li1');
    expect(iso(slot)).toBe('2026-12-15T08:00:00.000Z');
    expect(slot.inWindow).toBe(true);
    expect(slot.warnings).toEqual([
      'This is post 3 on this account on Tuesday 15 December; the limit is 2 a day.',
      'This is post 4 on this account in the week of Monday 14 December; the limit is 3 a week.',
    ]);
  });

  it('does not warn when the limits are kept', () => {
    const result = plan({ posts: [post('p1', [linkedin()], tuesday)] });
    expect(best(result, 'p1', 'li1').warnings).toEqual([]);
  });

  it('is kept even when it is outside the campaign period', () => {
    const result = plan({
      posts: [post('p1', [linkedin()], '2026-12-22')],
      period: period('2026-12-14', '2026-12-18'),
    });
    expect(best(result, 'p1', 'li1').date).toBe('2026-12-22');
    expect(planned(result, 'p1').targetDate).toBe('2026-12-22');
  });

  it('does not need a period at all', () => {
    const result = plan({ posts: [post('p1', [linkedin()], tuesday)], period: null });
    expect(best(result, 'p1', 'li1').date).toBe(tuesday);
  });

  it('claims its time before a paced post, wherever it is in the list', () => {
    // The paced post comes first in the list but the fixed post takes 10:00 on the only day.
    const result = plan({
      posts: [post('paced', [linkedin()]), post('fixed', [linkedin()], '2026-12-15')],
      period: period('2026-12-15', '2026-12-15'),
    });
    expect(iso(best(result, 'fixed', 'li1'))).toBe('2026-12-15T10:00:00.000Z');
    expect(iso(best(result, 'paced', 'li1'))).toBe('2026-12-15T11:00:00.000Z');
    expect(result.map((entry) => entry.key)).toEqual(['paced', 'fixed']);
  });
});

describe('the campaign period', () => {
  const days = (result: readonly PlannedPost[]): string[] =>
    result.map((entry) => entry.accounts[0]?.slots[0]?.date ?? 'none');

  it('spreads posts evenly over the days, the first and last days included', () => {
    const result = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()]), post('p3', [linkedin()])],
      period: period('2026-12-14', '2026-12-18'),
    });
    expect(days(result)).toEqual(['2026-12-14', '2026-12-16', '2026-12-18']);
    expect(planned(result, 'p1').targetDate).toBe('2026-12-14');
    expect(planned(result, 'p3').targetDate).toBe('2026-12-18');
    expect(best(result, 'p1', 'li1').reason).toBe(
      'Monday 14 December 10:00: recommended window for LinkedIn (Monday 10:00–12:00, preference 2 of 3); no other post on this account within 14 days; post 1 of 3, even pacing',
    );
    expect(best(result, 'p2', 'li1').reason).toBe(
      'Wednesday 16 December 10:00: recommended window for LinkedIn (Wednesday 10:00–12:00, preference 2 of 3); 2 days after the previous post on this account; post 2 of 3, even pacing',
    );
  });

  it('puts one post on the first day, and two on the first and last', () => {
    const one = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-18'),
    });
    expect(days(one)).toEqual(['2026-12-14']);
    const two = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()])],
      period: period('2026-12-14', '2026-12-18'),
    });
    expect(days(two)).toEqual(['2026-12-14', '2026-12-18']);
  });

  it('never goes outside the period', () => {
    const result = plan({
      posts: Array.from({ length: 6 }, (_, index) => post(`p${index}`, [linkedin()])),
      period: period('2026-12-14', '2026-12-18'),
      times: timesFor({ linkedin: { maxPerDay: 3, maxPerWeek: 10 } }),
    });
    for (const entry of result) {
      for (const slot of entry.accounts[0]?.slots ?? []) {
        expect(slot.date >= '2026-12-14' && slot.date <= '2026-12-18').toBe(true);
      }
    }
  });

  it('starts from today when the period has already started', () => {
    // Today is Monday 14 December; the period began on 7 December.
    const result = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()])],
      period: period('2026-12-07', '2026-12-18'),
      now: new Date('2026-12-14T08:00:00Z'),
    });
    expect(days(result)).toEqual(['2026-12-14', '2026-12-18']);
  });

  it('starts at the period start when the period is in the future', () => {
    const result = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()])],
      period: period('2026-12-21', '2026-12-25'),
    });
    expect(days(result)).toEqual(['2026-12-21', '2026-12-25']);
  });

  it('never gives a time that has passed, in the middle of a window', () => {
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-14'),
      now: new Date('2026-12-14T10:30:00Z'),
    });
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-14T10:45:00.000Z');
  });

  it('says so when the last day of the period has no time left', () => {
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-14'),
      now: new Date('2026-12-14T12:00:00Z'),
    });
    expect(accountOf(result, 'p1', 'li1')).toEqual({
      accountId: 'li1',
      slots: [],
      noFit:
        'No slot fits between Monday 14 December 2026 and Monday 14 December 2026: on 1 day every recommended time is in the past or within 60 minutes of another post on this account.',
    });
    expect(planned(result, 'p1').targetDate).toBeNull();
  });

  it('says so when the period is over, for every account', () => {
    const result = plan({
      posts: [post('p1', [linkedin(), x()])],
      period: period('2026-12-01', '2026-12-10'),
    });
    const message = 'The campaign period ended on Thursday 10 December 2026.';
    expect(planned(result, 'p1').accounts).toEqual([
      { accountId: 'li1', slots: [], noFit: message },
      { accountId: 'x1', slots: [], noFit: message },
    ]);
    expect(planned(result, 'p1').targetDate).toBeNull();
  });

  it('says so when a post has no planned day and there is no period', () => {
    const result = plan({ posts: [post('p1', [linkedin()])], period: null });
    expect(accountOf(result, 'p1', 'li1').noFit).toBe(
      'This post has no planned day and its campaign has no dates.',
    );
  });

  it('returns a post with no accounts as an empty result and does not count it for pacing', () => {
    const result = plan({
      posts: [post('p0', []), post('p1', [linkedin()]), post('p2', [linkedin()])],
      period: period('2026-12-14', '2026-12-18'),
    });
    expect(planned(result, 'p0')).toEqual({
      key: 'p0',
      phase: null,
      targetDate: null,
      accounts: [],
    });
    expect(days([planned(result, 'p1'), planned(result, 'p2')])).toEqual([
      '2026-12-14',
      '2026-12-18',
    ]);
  });

  it('returns the posts in the order given', () => {
    const result = plan({
      posts: [
        post('late', [linkedin()], '2026-12-20'),
        post('free', [linkedin()]),
        post('early', [linkedin()], '2026-12-15'),
      ],
      period: period('2026-12-14', '2026-12-18'),
    });
    expect(result.map((entry) => entry.key)).toEqual(['late', 'free', 'early']);
  });

  it('chooses a stronger window near the target over a weaker one on the target day', () => {
    // Monday to Friday 10:00-12:00 at 2, but Tuesday also has a window at 3. One post, five days,
    // tolerance 2 days: Tuesday is within it and heavier than Monday.
    const times = timesFor({
      linkedin: {
        windows: [window([1, 2, 3, 4, 5], '10:00', '12:00', 2), window([2], '16:00', '17:00', 3)],
      },
    });
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-18'),
      times,
    });
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-15T16:00:00.000Z');
  });
});

describe('cadence', () => {
  const week = period('2026-12-14', '2026-12-18');

  it('keeps to the daily limit, counting posts from other campaigns', () => {
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-16'),
      times: timesFor({ linkedin: { maxPerDay: 1 } }),
      taken: [taken('li1', '2026-12-14T10:00:00Z')],
    });
    const slot = best(result, 'p1', 'li1');
    expect(iso(slot)).toBe('2026-12-15T10:00:00.000Z');
    expect(slot.reason).toBe(
      'Tuesday 15 December 10:00: recommended window for LinkedIn (Tuesday 10:00–12:00, preference 2 of 3); 24 hours after the previous post on this account; post 1 of 1, even pacing',
    );
  });

  it('counts a week from Monday to Sunday: a Sunday post does not use up the next Monday', () => {
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-20', '2026-12-23'),
      times: timesFor({ linkedin: { maxPerWeek: 1 } }),
      taken: [taken('li1', '2026-12-20T10:00:00Z')],
    });
    // Sunday 20 December is in the week of 14 December, which is full. Monday starts a new week.
    expect(best(result, 'p1', 'li1').date).toBe('2026-12-21');
  });

  it('counts the days of a week across the boundary from both sides', () => {
    // maxPerWeek 2: Friday and Saturday are taken in the week of 14 December, so Sunday is full
    // but Monday is not.
    const result = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()])],
      period: period('2026-12-20', '2026-12-22'),
      times: timesFor({ linkedin: { maxPerWeek: 2 } }),
      taken: [taken('li1', '2026-12-18T10:00:00Z'), taken('li1', '2026-12-19T10:00:00Z')],
    });
    expect(best(result, 'p1', 'li1').date).toBe('2026-12-21');
    expect(best(result, 'p2', 'li1').date).toBe('2026-12-22');
  });

  it('measures the minimum gap in minutes', () => {
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-14'),
      times: timesFor({ linkedin: { minGapMinutes: 90 } }),
      taken: [taken('li1', '2026-12-14T10:00:00Z')],
    });
    // 10:00 is taken, 11:15 is 75 minutes on, 11:30 is exactly 90.
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-14T11:30:00.000Z');
  });

  it('keeps the gap before a taken time as well as after it', () => {
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-14'),
      times: timesFor({
        linkedin: { minGapMinutes: 60, windows: [window(EVERY_DAY, '10:00', '12:00')] },
      }),
      taken: [taken('li1', '2026-12-14T11:00:00Z')],
    });
    // 10:00 is exactly an hour before the taken 11:00.
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-14T10:00:00.000Z');
    const crowded = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-14'),
      times: timesFor({ linkedin: { minGapMinutes: 60 } }),
      taken: [taken('li1', '2026-12-14T10:30:00Z')],
    });
    expect(iso(best(crowded, 'p1', 'li1'))).toBe('2026-12-14T11:30:00.000Z');
  });

  it('counts the times it has already given to earlier posts', () => {
    const result = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()]), post('p3', [linkedin()])],
      period: period('2026-12-14', '2026-12-14'),
      times: timesFor({ linkedin: { maxPerDay: 2 } }),
    });
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-14T10:00:00.000Z');
    expect(iso(best(result, 'p2', 'li1'))).toBe('2026-12-14T11:00:00.000Z');
    expect(accountOf(result, 'p3', 'li1').slots).toEqual([]);
  });

  it('ignores times on other accounts', () => {
    const result = plan({
      posts: [post('p1', [linkedin('li1')])],
      period: week,
      taken: [taken('li2', '2026-12-14T10:00:00Z')],
    });
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-14T10:00:00.000Z');
  });

  it('gives the posts of one account different times when the account is shared by posts', () => {
    const result = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()])],
      period: period('2026-12-14', '2026-12-14'),
    });
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-14T10:00:00.000Z');
    expect(iso(best(result, 'p2', 'li1'))).toBe('2026-12-14T11:00:00.000Z');
  });

  it('describes the nearest post on the account, before or after, in minutes, hours or days', () => {
    const base = {
      posts: [post('p1', [linkedin()], '2026-12-15')],
      times: timesFor({
        linkedin: { windows: [window([2], '10:00', '11:00')], minGapMinutes: 15 },
      }),
    };
    // The post goes at 10:00 on Tuesday 15 December.
    const spacing = (takenAt: string): string => {
      const result = plan({ ...base, taken: [taken('li1', takenAt)] });
      const slot = best(result, 'p1', 'li1');
      expect(slot.date).toBe('2026-12-15');
      return slot.reason.split('; ')[1] ?? '';
    };
    expect(spacing('2026-12-15T08:00:00Z')).toBe('2 hours after the previous post on this account');
    expect(spacing('2026-12-15T09:30:00Z')).toBe(
      '30 minutes after the previous post on this account',
    );
    expect(spacing('2026-12-15T11:00:00Z')).toBe('1 hour before the next post on this account');
    expect(spacing('2026-12-17T09:59:00Z')).toBe('47 hours before the next post on this account');
    expect(spacing('2026-12-18T10:00:00Z')).toBe('3 days before the next post on this account');
    expect(spacing('2026-12-12T10:00:00Z')).toBe('3 days after the previous post on this account');
    expect(spacing('2026-12-29T10:00:00Z')).toBe('14 days before the next post on this account');
    expect(spacing('2026-12-29T10:01:00Z')).toBe('no other post on this account within 14 days');
    expect(spacing('2026-12-31T10:00:00Z')).toBe('no other post on this account within 14 days');
  });

  it('names the nearer of two neighbours, the earlier one when equally near', () => {
    const result = plan({
      posts: [post('p1', [linkedin()], '2026-12-15')],
      times: timesFor({ linkedin: { windows: [window([2], '10:00', '11:00')] } }),
      taken: [taken('li1', '2026-12-15T08:00:00Z'), taken('li1', '2026-12-15T12:00:00Z')],
    });
    expect(best(result, 'p1', 'li1').reason).toContain('; 2 hours after the previous post');
    const nearer = plan({
      posts: [post('p1', [linkedin()], '2026-12-15')],
      times: timesFor({ linkedin: { windows: [window([2], '10:00', '11:00')] } }),
      taken: [taken('li1', '2026-12-15T07:00:00Z'), taken('li1', '2026-12-15T12:00:00Z')],
    });
    expect(best(nearer, 'p1', 'li1').reason).toContain('; 2 hours before the next post');
  });
});

describe('alignment across accounts', () => {
  it('puts the platform groups of one post on the same day, each in its own window', () => {
    const times = timesFor({
      linkedin: { windows: [window(EVERY_DAY, '08:00', '10:00', 3)] },
      x: { windows: [window(EVERY_DAY, '12:00', '14:00', 2)] },
    });
    const result = plan({
      posts: [post('p1', [x(), linkedin()])],
      period: period('2026-12-14', '2026-12-18'),
      times,
    });
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-14T08:00:00.000Z');
    expect(iso(best(result, 'p1', 'x1'))).toBe('2026-12-14T12:00:00.000Z');
    expect(planned(result, 'p1').accounts.map((entry) => entry.accountId)).toEqual(['li1', 'x1']);
  });

  it('gives Facebook and Instagram the same instant, with the shared group name in both reasons', () => {
    const result = plan({
      posts: [post('p1', [instagram(), facebook()])],
      period: period('2026-12-14', '2026-12-18'),
    });
    const facebookSlot = best(result, 'p1', 'fb1');
    const instagramSlot = best(result, 'p1', 'ig1');
    expect(iso(facebookSlot)).toBe('2026-12-14T10:00:00.000Z');
    expect(iso(instagramSlot)).toBe(iso(facebookSlot));
    expect(instagramSlot.reason).toContain('recommended window for Facebook and Instagram (Monday');
    expect(planned(result, 'p1').accounts.map((entry) => entry.accountId)).toEqual(['fb1', 'ig1']);
  });

  it('keeps two accounts of one platform on the same time', () => {
    const result = plan({
      posts: [post('p1', [linkedin('li2'), linkedin('li1')])],
      period: period('2026-12-14', '2026-12-18'),
    });
    expect(iso(best(result, 'p1', 'li1'))).toBe(iso(best(result, 'p1', 'li2')));
  });

  it('finds the time that suits every account of a group together', () => {
    // li1 is busy at 10:00 and li2 at 11:00 (an hour apart each way): the pair needs 12:00 or later
    // than both, which is outside the window, so the day moves on.
    const result = plan({
      posts: [post('p1', [linkedin('li1'), linkedin('li2')])],
      period: period('2026-12-14', '2026-12-15'),
      times: timesFor({ linkedin: { windows: [window(EVERY_DAY, '10:00', '12:00')] } }),
      taken: [taken('li1', '2026-12-14T10:00:00Z'), taken('li2', '2026-12-14T11:00:00Z')],
    });
    // On Monday: 10:00 clashes with li1, 10:15-10:45 clash with li1 (within 60), 11:00 is 60 from
    // li1 but 0 from li2, 11:15 to 11:45 clash with li2. Tuesday has room.
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-15T10:00:00.000Z');
    expect(iso(best(result, 'p1', 'li2'))).toBe('2026-12-15T10:00:00.000Z');
  });

  describe('when one account cannot go on the same day', () => {
    it('moves it to its nearest day that fits and says why: no window that weekday', () => {
      const times = timesFor({
        linkedin: { windows: [window([1, 2, 3], '08:00', '10:00', 3)] },
        x: { windows: [window([4, 5], '12:00', '14:00', 2)] },
      });
      const result = plan({
        posts: [post('p1', [linkedin(), x()])],
        period: period('2026-12-14', '2026-12-18'),
        times,
      });
      const linkedinSlot = best(result, 'p1', 'li1');
      const xSlot = best(result, 'p1', 'x1');
      expect(iso(linkedinSlot)).toBe('2026-12-14T08:00:00.000Z');
      expect(linkedinSlot.reason).not.toContain('not on the same day');
      expect(iso(xSlot)).toBe('2026-12-17T12:00:00.000Z');
      expect(xSlot.reason).toBe(
        "Thursday 17 December 12:00: recommended window for X (Thursday 12:00–14:00, preference 2 of 3); no other post on this account within 14 days; post 1 of 1, even pacing; not on the same day as this post's other accounts, because X has no recommended window on Mondays",
      );
    });

    // LinkedIn can only go on Mondays, so the post's main day is the Monday. The other account
    // cannot go that day for the reason under test, and goes on the nearest day that fits.
    const mondayOnly = window([1], '10:00', '12:00', 2);

    it('says why when the account is at its daily limit on the main day', () => {
      const result = plan({
        posts: [post('p1', [linkedin(), x()])],
        period: period('2026-12-14', '2026-12-16'),
        times: timesFor({ linkedin: { windows: [mondayOnly] }, x: { maxPerDay: 1 } }),
        taken: [taken('x1', '2026-12-14T13:00:00Z')],
      });
      expect(best(result, 'p1', 'li1').date).toBe('2026-12-14');
      const xSlot = best(result, 'p1', 'x1');
      expect(xSlot.date).toBe('2026-12-15');
      expect(xSlot.reason).toBe(
        "Tuesday 15 December 10:00: recommended window for X (Tuesday 10:00–12:00, preference 2 of 3); 21 hours after the previous post on this account; post 1 of 1, even pacing; not on the same day as this post's other accounts, because this account is at the limit of 1 a day",
      );
    });

    it('says why when the account is at its weekly limit on the main day', () => {
      // X has had its one post this week, on Wednesday. LinkedIn is full on Monday 21 December,
      // so the only day left for X is the Monday of the next week.
      const result = plan({
        posts: [post('p1', [linkedin(), x()])],
        period: period('2026-12-14', '2026-12-21'),
        times: timesFor({
          linkedin: { windows: [mondayOnly], maxPerDay: 1 },
          x: { maxPerWeek: 1 },
        }),
        taken: [taken('x1', '2026-12-16T10:00:00Z'), taken('li1', '2026-12-21T10:00:00Z')],
      });
      expect(best(result, 'p1', 'li1').date).toBe('2026-12-14');
      const xSlot = best(result, 'p1', 'x1');
      expect(xSlot.date).toBe('2026-12-21');
      expect(xSlot.reason).toMatch(
        /; not on the same day as this post's other accounts, because this account is in a week at the limit of 1 a week$/,
      );
    });

    it('says why when every time on the main day is in the past or too close', () => {
      const result = plan({
        posts: [post('p1', [linkedin(), x()])],
        period: period('2026-12-14', '2026-12-16'),
        times: timesFor({ linkedin: { windows: [mondayOnly] }, x: { minGapMinutes: 240 } }),
        taken: [taken('x1', '2026-12-14T11:00:00Z')],
      });
      const xSlot = best(result, 'p1', 'x1');
      expect(xSlot.date).toBe('2026-12-15');
      expect(xSlot.reason).toMatch(
        /; not on the same day as this post's other accounts, because every recommended time that day is in the past or within 240 minutes of another post on this account$/,
      );
    });

    it('gives a no-fit for the account that fits on no day, and a time for the others', () => {
      const result = plan({
        posts: [post('p1', [linkedin(), x()])],
        period: period('2026-12-14', '2026-12-18'),
        times: timesFor({ x: { windows: [] } }),
      });
      expect(best(result, 'p1', 'li1').date).toBe('2026-12-14');
      expect(accountOf(result, 'p1', 'x1')).toEqual({
        accountId: 'x1',
        slots: [],
        noFit: 'There are no recommended windows for X. Add one in the schedule settings.',
      });
      expect(planned(result, 'p1').targetDate).toBe('2026-12-14');
    });
  });
});

describe('pacing', () => {
  const longPeriod = period('2026-12-14', '2027-01-03');
  const roomy = timesFor({ linkedin: { maxPerDay: 3, maxPerWeek: 10 } });

  it('spreads evenly with the first at the start and the last at the end', () => {
    const result = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()]), post('p3', [linkedin()])],
      period: period('2026-12-14', '2026-12-24'),
      times: roomy,
    });
    expect(result.map((entry) => entry.targetDate)).toEqual([
      '2026-12-14',
      '2026-12-19',
      '2026-12-24',
    ]);
    expect(result.map((entry) => best([entry], entry.key, 'li1').date)).toEqual([
      '2026-12-14',
      '2026-12-19',
      '2026-12-24',
    ]);
  });

  it('front-loads: the positions follow the square of the even position', () => {
    // 21 days, 5 posts: offsets round((i/4)^2 * 20) = 0, 1, 5, 11, 20.
    const result = plan({
      posts: Array.from({ length: 5 }, (_, index) => post(`p${index}`, [linkedin()])),
      period: longPeriod,
      pacing: 'front_loaded',
      times: roomy,
    });
    expect(result.map((entry) => entry.targetDate)).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-19',
      '2026-12-25',
      '2027-01-03',
    ]);
    expect(best(result, 'p1', 'li1').reason).toMatch(/; post 2 of 5, front-loaded pacing$/);
    expect(planned(result, 'p1').phase).toBeNull();
  });

  it('front-loaded puts about half the posts in the first quarter, and every post no later than even', () => {
    const posts = Array.from({ length: 9 }, (_, index) => post(`p${index}`, [linkedin()]));
    const even = plan({ posts, period: longPeriod, pacing: 'even', times: roomy });
    const front = plan({ posts, period: longPeriod, pacing: 'front_loaded', times: roomy });
    for (const [index, entry] of front.entries()) {
      expect((entry.targetDate ?? '') <= (even[index]?.targetDate ?? '')).toBe(true);
    }
    // The first quarter of 21 days is 14 to 19 December.
    const early = front.filter((entry) => (entry.targetDate ?? '') <= '2026-12-19').length;
    expect(early).toBe(5);
  });

  describe('phases', () => {
    it('gives 20% of the posts and 25% of the days to the teaser, and so on', () => {
      // 20 days (14 December to 2 January), 10 posts. Phases cover days 0-4, 5-7, 8-16, 17-19 and
      // hold 2, 3, 3 and 2 posts.
      const result = plan({
        posts: Array.from({ length: 10 }, (_, index) => post(`p${index}`, [linkedin()])),
        period: period('2026-12-14', '2027-01-02'),
        pacing: 'phases',
        times: roomy,
      });
      expect(result.map((entry) => entry.phase)).toEqual([
        'teaser',
        'teaser',
        'launch',
        'launch',
        'launch',
        'sustain',
        'sustain',
        'sustain',
        'last_call',
        'last_call',
      ]);
      expect(result.map((entry) => entry.targetDate)).toEqual([
        '2026-12-14',
        '2026-12-18',
        '2026-12-19',
        '2026-12-20',
        '2026-12-21',
        '2026-12-22',
        '2026-12-26',
        '2026-12-30',
        '2026-12-31',
        '2027-01-02',
      ]);
      expect(best(result, 'p2', 'li1').reason).toMatch(/; post 3 of 10, launch phase$/);
      expect(best(result, 'p8', 'li1').reason).toMatch(/; post 9 of 10, last call phase$/);
      expect(best(result, 'p0', 'li1').reason).toMatch(/; post 1 of 10, teaser phase$/);
      expect(best(result, 'p5', 'li1').reason).toMatch(/; post 6 of 10, sustain phase$/);
    });

    it('puts a single post in the launch phase, on the first day of it', () => {
      const result = plan({
        posts: [post('p1', [linkedin()])],
        period: period('2026-12-14', '2026-12-17'),
        pacing: 'phases',
        times: roomy,
      });
      expect(planned(result, 'p1')).toMatchObject({ phase: 'launch', targetDate: '2026-12-15' });
    });

    it('shares out posts that do not divide evenly, largest remainders first', () => {
      // 7 posts: 1.4, 2.1, 2.1, 1.4 -> 1, 2, 2, 1 and two left over for the biggest remainders:
      // the teaser (0.4) and last call (0.4) tie with launch and sustain at 0.1, so they win.
      const result = plan({
        posts: Array.from({ length: 7 }, (_, index) => post(`p${index}`, [linkedin()])),
        period: longPeriod,
        pacing: 'phases',
        times: roomy,
      });
      const counts = new Map<string, number>();
      for (const entry of result)
        counts.set(entry.phase ?? 'none', (counts.get(entry.phase ?? 'none') ?? 0) + 1);
      expect(Object.fromEntries(counts)).toEqual({
        teaser: 2,
        launch: 2,
        sustain: 2,
        last_call: 1,
      });
      expect(result.every((entry) => entry.phase !== null)).toBe(true);
    });

    it('falls back to even pacing, with no phase, when there are fewer than four days', () => {
      const result = plan({
        posts: [post('p1', [linkedin()]), post('p2', [linkedin()])],
        period: period('2026-12-14', '2026-12-16'),
        pacing: 'phases',
        times: roomy,
      });
      expect(result.map((entry) => entry.phase)).toEqual([null, null]);
      expect(result.map((entry) => entry.targetDate)).toEqual(['2026-12-14', '2026-12-16']);
      expect(best(result, 'p1', 'li1').reason).toMatch(/; post 1 of 2, even pacing$/);
    });

    it('does not give a phase to a post with a planned day', () => {
      const result = plan({
        posts: [post('p1', [linkedin()], '2026-12-15'), post('p2', [linkedin()])],
        period: period('2026-12-14', '2026-12-24'),
        pacing: 'phases',
        times: roomy,
      });
      expect(planned(result, 'p1').phase).toBeNull();
      expect(planned(result, 'p2').phase).toBe('launch');
    });
  });
});

describe('Europe/London clock changes', () => {
  const night = window(EVERY_DAY, '00:30', '02:30');

  it('measures the gap in real minutes across the spring change on 29 March 2026', () => {
    // At 01:00 clocks go to 02:00. A post at 00:30 and one at 02:00 look 90 minutes apart on the
    // clock but are 30 apart. With a 60 minute gap nothing in the window fits, so the post
    // goes outside it, at 02:30 (01:30 UTC), exactly 60 real minutes on.
    const result = plan({
      posts: [post('p1', [linkedin()], '2026-03-29')],
      now: new Date('2026-03-28T00:00:00Z'),
      times: timesFor({ linkedin: { windows: [night] } }),
      taken: [taken('li1', '2026-03-29T00:30:00Z')],
    });
    const slot = best(result, 'p1', 'li1');
    expect(iso(slot)).toBe('2026-03-29T01:30:00.000Z');
    expect(slot.time).toBe('02:30');
    expect(slot.inWindow).toBe(false);
  });

  it('offers only times that exist, once each, on 28 March 2027', () => {
    // 00:30 and 00:45 are GMT. 01:00-01:59 does not exist, so 01:00 and 01:15 become 02:00 and
    // 02:15 BST (01:00 and 01:15 UTC). 02:30 would be outside the window, so it is dropped.
    const result = plan({
      posts: [post('p1', [linkedin()], '2027-03-28')],
      now: new Date('2027-03-27T00:00:00Z'),
      times: timesFor({ linkedin: { windows: [night] } }),
      alternatives: 5,
    });
    const slots = accountOf(result, 'p1', 'li1').slots;
    // The first is 00:30 UTC. 02:00 BST is only 30 real minutes later, not 90, so it is not
    // an alternative either, and neither are 00:45 or 02:15 BST (01:15 UTC).
    expect(slots.map(iso)).toEqual(['2027-03-28T00:30:00.000Z']);
    expect(slots[0]?.time).toBe('00:30');
  });

  it('gives a time after the change its local clock time', () => {
    const result = plan({
      posts: [post('p1', [linkedin()], '2027-03-28')],
      now: new Date('2027-03-27T00:00:00Z'),
      times: timesFor({ linkedin: { windows: [window(EVERY_DAY, '01:00', '03:00')] } }),
    });
    const slot = best(result, 'p1', 'li1');
    // 01:00 does not exist; the first time that does is 02:00 BST, which is 01:00 UTC.
    expect(iso(slot)).toBe('2027-03-28T01:00:00.000Z');
    expect(slot.time).toBe('02:00');
  });

  it('measures the gap in real minutes across the autumn change on 25 October 2026', () => {
    // Clocks go back at 02:00 BST to 01:00 GMT. A post at 01:00 BST (00:00 UTC) and the next
    // window time at 02:00 GMT look 60 minutes apart on the clock, but are 120 apart. With a
    // 90 minute gap, 02:00 GMT is the first time that fits.
    const result = plan({
      posts: [post('p1', [linkedin()], '2026-10-25')],
      now: new Date('2026-10-24T00:00:00Z'),
      times: timesFor({ linkedin: { windows: [night], minGapMinutes: 90 } }),
      taken: [taken('li1', '2026-10-25T00:00:00Z')],
    });
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-10-25T02:00:00.000Z');
  });

  it('counts a post by its local date, not its UTC date', () => {
    // 23:30 UTC on 24 October is 00:30 BST on the 25th, so the 25th is already at its limit of 1.
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-10-25', '2026-10-26'),
      now: new Date('2026-10-24T00:00:00Z'),
      times: timesFor({ linkedin: { maxPerDay: 1 } }),
      taken: [taken('li1', '2026-10-24T23:30:00Z')],
    });
    const slot = best(result, 'p1', 'li1');
    expect(slot.date).toBe('2026-10-26');
    expect(iso(slot)).toBe('2026-10-26T10:00:00.000Z');
    // From 00:30 BST on the 25th to 10:00 GMT on the 26th is 34 hours and 30 minutes of real time.
    expect(slot.reason).toContain('34 hours after the previous post on this account');
  });

  it('counts the week by local dates around the change', () => {
    // Sunday 25 October is in the week of 19 October. Monday 26 October starts a new week.
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-10-25', '2026-10-27'),
      now: new Date('2026-10-24T00:00:00Z'),
      times: timesFor({ linkedin: { maxPerWeek: 1 } }),
      taken: [taken('li1', '2026-10-25T10:00:00Z')],
    });
    expect(best(result, 'p1', 'li1').date).toBe('2026-10-26');
  });

  it('places a summer time in UTC an hour before its clock time', () => {
    const result = plan({
      posts: [post('p1', [linkedin()], '2026-07-01')],
      now: new Date('2026-06-30T00:00:00Z'),
    });
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-07-01T09:00:00.000Z');
    expect(best(result, 'p1', 'li1').time).toBe('10:00');
  });

  it('follows the workspace time zone', () => {
    const result = plan({
      posts: [post('p1', [linkedin()], '2026-12-15')],
      timeZone: 'America/New_York',
    });
    // 10:00 in New York in December is 15:00 UTC.
    expect(iso(best(result, 'p1', 'li1'))).toBe('2026-12-15T15:00:00.000Z');
  });
});

describe('explaining that nothing fits', () => {
  const fiveDays = period('2026-12-14', '2026-12-18');
  const noFitOf = (overrides: Partial<PlanInput>): string | null =>
    accountOf(plan({ posts: [post('p1', [linkedin()])], ...overrides }), 'p1', 'li1').noFit;

  it('counts days with no window that weekday', () => {
    expect(
      noFitOf({
        period: fiveDays,
        times: timesFor({ linkedin: { windows: [window([6, 7], '10:00', '12:00')] } }),
      }),
    ).toBe(
      'No slot fits between Monday 14 December 2026 and Friday 18 December 2026: 5 days have no recommended window for LinkedIn.',
    );
  });

  it('uses the singular for one day', () => {
    expect(
      noFitOf({
        period: period('2026-12-14', '2026-12-14'),
        times: timesFor({ linkedin: { windows: [window([2], '10:00', '12:00')] } }),
      }),
    ).toBe(
      'No slot fits between Monday 14 December 2026 and Monday 14 December 2026: 1 day has no recommended window for LinkedIn.',
    );
  });

  it('counts days at the daily limit', () => {
    expect(
      noFitOf({
        period: period('2026-12-14', '2026-12-15'),
        times: timesFor({ linkedin: { maxPerDay: 1 } }),
        taken: [taken('li1', '2026-12-14T10:00:00Z'), taken('li1', '2026-12-15T10:00:00Z')],
      }),
    ).toBe(
      'No slot fits between Monday 14 December 2026 and Tuesday 15 December 2026: 2 days are at the limit of 1 a day for this account.',
    );
    expect(
      noFitOf({
        period: period('2026-12-14', '2026-12-14'),
        times: timesFor({ linkedin: { maxPerDay: 1 } }),
        taken: [taken('li1', '2026-12-14T10:00:00Z')],
      }),
    ).toBe(
      'No slot fits between Monday 14 December 2026 and Monday 14 December 2026: 1 day is at the limit of 1 a day for this account.',
    );
  });

  it('counts days in a week at the weekly limit', () => {
    expect(
      noFitOf({
        period: period('2026-12-14', '2026-12-15'),
        times: timesFor({ linkedin: { maxPerWeek: 1 } }),
        taken: [taken('li1', '2026-12-17T10:00:00Z')],
      }),
    ).toBe(
      'No slot fits between Monday 14 December 2026 and Tuesday 15 December 2026: 2 days are in a week at the limit of 1 a week.',
    );
    expect(
      noFitOf({
        period: period('2026-12-14', '2026-12-14'),
        times: timesFor({ linkedin: { maxPerWeek: 1 } }),
        taken: [taken('li1', '2026-12-17T10:00:00Z')],
      }),
    ).toContain(': 1 day is in a week at the limit of 1 a week.');
  });

  it('counts days where every time is in the past or too close', () => {
    expect(
      noFitOf({
        period: period('2026-12-14', '2026-12-15'),
        times: timesFor({ linkedin: { minGapMinutes: 1440 } }),
        taken: [taken('li1', '2026-12-14T23:00:00Z')],
        now: new Date('2026-12-14T00:00:00Z'),
      }),
    ).toBe(
      'No slot fits between Monday 14 December 2026 and Tuesday 15 December 2026: on 2 days every recommended time is in the past or within 1440 minutes of another post on this account.',
    );
  });

  it('puts the categories in order, naming only the ones that apply', () => {
    // Monday to Thursday have windows. Monday is in the past (now is 11:50). Tuesday to Thursday
    // are at the daily limit. Friday to Sunday have no window. The week has room.
    expect(
      noFitOf({
        period: period('2026-12-14', '2026-12-20'),
        now: new Date('2026-12-14T11:50:00Z'),
        times: timesFor({
          linkedin: {
            windows: [window([1, 2, 3, 4], '10:00', '12:00')],
            maxPerDay: 1,
            maxPerWeek: 4,
          },
        }),
        taken: [
          taken('li1', '2026-12-15T10:00:00Z'),
          taken('li1', '2026-12-16T10:00:00Z'),
          taken('li1', '2026-12-17T10:00:00Z'),
        ],
      }),
    ).toBe(
      'No slot fits between Monday 14 December 2026 and Sunday 20 December 2026: 3 days have no recommended window for LinkedIn; 3 days are at the limit of 1 a day for this account; on 1 day every recommended time is in the past or within 60 minutes of another post on this account.',
    );
  });

  it('puts the weekly limit between the daily limit and the time', () => {
    expect(
      noFitOf({
        period: period('2026-12-14', '2026-12-17'),
        times: timesFor({
          linkedin: { windows: [window([1, 2, 3], '10:00', '12:00')], maxPerDay: 1, maxPerWeek: 2 },
        }),
        taken: [taken('li1', '2026-12-14T10:00:00Z'), taken('li1', '2026-12-18T10:00:00Z')],
      }),
    ).toBe(
      'No slot fits between Monday 14 December 2026 and Thursday 17 December 2026: 1 day has no recommended window for LinkedIn; 1 day is at the limit of 1 a day for this account; 2 days are in a week at the limit of 2 a week.',
    );
  });

  it('says to add a window when the group has none', () => {
    expect(noFitOf({ period: fiveDays, times: timesFor({ linkedin: { windows: [] } }) })).toBe(
      'There are no recommended windows for LinkedIn. Add one in the schedule settings.',
    );
  });

  it('names the group of the account that does not fit', () => {
    const result = plan({
      posts: [post('p1', [instagram()])],
      period: period('2026-12-14', '2026-12-14'),
      times: timesFor({ meta: { windows: [window([2], '10:00', '12:00')] } }),
    });
    expect(accountOf(result, 'p1', 'ig1').noFit).toContain(
      '1 day has no recommended window for Facebook and Instagram.',
    );
  });

  it('gives nothing to a later post once the days are used up', () => {
    const result = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()]), post('p3', [linkedin()])],
      period: period('2026-12-14', '2026-12-15'),
      times: timesFor({ linkedin: { maxPerDay: 1 } }),
    });
    expect(best(result, 'p1', 'li1').date).toBe('2026-12-14');
    expect(best(result, 'p2', 'li1').date).toBe('2026-12-15');
    expect(accountOf(result, 'p3', 'li1').noFit).toBe(
      'No slot fits between Monday 14 December 2026 and Tuesday 15 December 2026: 2 days are at the limit of 1 a day for this account.',
    );
    expect(planned(result, 'p3').targetDate).toBeNull();
  });
});

describe('alternatives', () => {
  const times = timesFor({
    linkedin: { windows: [window(EVERY_DAY, '10:00', '11:00', 3)], maxPerDay: 3, maxPerWeek: 10 },
  });

  it('gives the recommendation and then two others by default, on other days nearest first', () => {
    const result = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()]), post('p3', [linkedin()])],
      period: period('2026-12-14', '2026-12-18'),
      times,
    });
    const middle = accountOf(result, 'p2', 'li1').slots;
    // The middle post is on Wednesday 16. Distance one is Tuesday and Thursday, the earlier first.
    expect(middle.map((slot) => slot.date)).toEqual(['2026-12-16', '2026-12-15', '2026-12-17']);
    expect(middle[1]?.reason).toBe(
      'Tuesday 15 December 10:00: recommended window for LinkedIn (Tuesday 10:00–11:00, preference 3 of 3); 24 hours after the previous post on this account; post 2 of 3, even pacing',
    );
  });

  it('takes the number from the input, and zero means the recommendation only', () => {
    const posts = [post('p1', [linkedin()])];
    const base = { posts, period: period('2026-12-14', '2026-12-20'), times };
    expect(accountOf(plan({ ...base, alternatives: 0 }), 'p1', 'li1').slots).toHaveLength(1);
    expect(accountOf(plan({ ...base, alternatives: 1 }), 'p1', 'li1').slots).toHaveLength(2);
    expect(accountOf(plan({ ...base, alternatives: 4 }), 'p1', 'li1').slots).toHaveLength(5);
    expect(accountOf(plan(base), 'p1', 'li1').slots).toHaveLength(3);
  });

  it('are distinct instants, at least an hour apart', () => {
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-14'),
      times: timesFor({
        linkedin: {
          windows: [window(EVERY_DAY, '10:00', '12:00', 3), window(EVERY_DAY, '10:30', '13:00', 2)],
          maxPerDay: 5,
        },
      }),
      alternatives: 5,
    });
    const slots = accountOf(result, 'p1', 'li1').slots;
    const ms = slots.map((slot) => slot.at.getTime());
    expect(new Set(ms).size).toBe(ms.length);
    for (const [index, value] of ms.entries()) {
      for (const other of ms.slice(index + 1)) {
        expect(Math.abs(value - other)).toBeGreaterThanOrEqual(3_600_000);
      }
    }
  });

  it('offers other windows on the recommended day first', () => {
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-18'),
      times: timesFor({
        linkedin: {
          windows: [window(EVERY_DAY, '10:00', '11:00', 3), window(EVERY_DAY, '15:00', '16:00', 2)],
        },
      }),
    });
    expect(accountOf(result, 'p1', 'li1').slots.map(iso)).toEqual([
      '2026-12-14T10:00:00.000Z',
      '2026-12-14T15:00:00.000Z',
      '2026-12-15T10:00:00.000Z',
    ]);
  });

  it('are always allowed: in the future, clear of other posts and within the limits', () => {
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-18'),
      times: timesFor({ linkedin: { maxPerDay: 1, minGapMinutes: 120 } }),
      taken: [
        taken('li1', '2026-12-15T10:00:00Z'),
        taken('li1', '2026-12-16T11:00:00Z'),
        taken('li1', '2026-12-17T09:00:00Z'),
      ],
      alternatives: 4,
    });
    const slots = accountOf(result, 'p1', 'li1').slots;
    // Tuesday to Thursday each already have a post and a limit of 1 a day.
    expect(slots.map((slot) => slot.date)).toEqual(['2026-12-14', '2026-12-18']);
  });

  it('are not reserved: the next post may take another post alternative', () => {
    const result = plan({
      posts: [post('p1', [linkedin()]), post('p2', [linkedin()])],
      period: period('2026-12-14', '2026-12-14'),
      times: timesFor({
        linkedin: {
          windows: [window(EVERY_DAY, '10:00', '11:00', 3), window(EVERY_DAY, '15:00', '16:00', 2)],
        },
      }),
    });
    expect(accountOf(result, 'p1', 'li1').slots.map(iso)).toEqual([
      '2026-12-14T10:00:00.000Z',
      '2026-12-14T15:00:00.000Z',
    ]);
    // The first post's alternative at 15:00 is still free, so the second post takes it.
    expect(iso(best(result, 'p2', 'li1'))).toBe('2026-12-14T15:00:00.000Z');
  });

  it('is empty, with the reason in noFit, when nothing fits', () => {
    const result = plan({ posts: [post('p1', [linkedin()])], period: null });
    expect(accountOf(result, 'p1', 'li1').slots).toEqual([]);
    expect(accountOf(result, 'p1', 'li1').noFit).not.toBeNull();
  });

  it('keeps noFit null when there are slots', () => {
    const result = plan({
      posts: [post('p1', [linkedin()])],
      period: period('2026-12-14', '2026-12-18'),
    });
    expect(accountOf(result, 'p1', 'li1').noFit).toBeNull();
  });
});

describe('determinism', () => {
  const times = timesFor({
    linkedin: { windows: [window([1, 2, 3, 4, 5], '08:00', '10:00', 3)], maxPerDay: 2 },
    meta: { windows: [window(EVERY_DAY, '11:00', '13:00', 2)] },
    x: { windows: [window([2, 4], '12:00', '14:00', 1), window(EVERY_DAY, '17:00', '18:00', 1)] },
  });
  const takenTimes: TakenTime[] = [
    taken('li1', '2026-12-14T08:00:00Z'),
    taken('li1', '2026-12-15T09:00:00Z'),
    taken('x1', '2026-12-16T12:00:00Z'),
    taken('fb1', '2026-12-16T11:00:00Z'),
    taken('ig1', '2026-12-17T12:00:00Z'),
    taken('li2', '2026-12-14T08:15:00Z'),
  ];
  const posts = (accounts: readonly RecommendAccount[]): PlanPostInput[] => [
    post('a', accounts),
    post('b', accounts),
    post('c', accounts, '2026-12-16'),
    post('d', accounts),
  ];
  const everyAccount = [linkedin('li1'), linkedin('li2'), x(), facebook(), instagram()];
  const input = (overrides: Partial<PlanInput> = {}): PlanInput => ({
    posts: posts(everyAccount),
    period: period('2026-12-14', '2026-12-24'),
    pacing: 'phases',
    now: SUNDAY,
    timeZone: LONDON,
    times,
    taken: takenTimes,
    ...overrides,
  });

  it('gives the same answer when run twice', () => {
    expect(planPosts(input())).toEqual(planPosts(input()));
  });

  it('does not depend on the order of the taken times', () => {
    const expected = planPosts(input());
    expect(planPosts(input({ taken: [...takenTimes].reverse() }))).toEqual(expected);
    const shuffled = [3, 0, 5, 1, 4, 2].map((index) => takenTimes[index] as TakenTime);
    expect(planPosts(input({ taken: shuffled }))).toEqual(expected);
  });

  it('does not depend on the order of the accounts of a post', () => {
    const expected = planPosts(input());
    const reversed = [...everyAccount].reverse();
    const rotated = [...everyAccount.slice(2), ...everyAccount.slice(0, 2)];
    expect(planPosts(input({ posts: posts(reversed) }))).toEqual(expected);
    expect(planPosts(input({ posts: posts(rotated) }))).toEqual(expected);
  });

  it('does not change its input', () => {
    const original = input();
    const before = JSON.stringify(original);
    planPosts(original);
    expect(JSON.stringify(original)).toBe(before);
  });

  it('puts each account once in its post, in id order', () => {
    const result = planPosts(input());
    for (const entry of result) {
      expect(entry.accounts.map((account) => account.accountId)).toEqual([
        'fb1',
        'ig1',
        'li1',
        'li2',
        'x1',
      ]);
    }
  });
});

describe('invariants on random inputs', () => {
  /** A small deterministic random source, so a failure can be reproduced from its seed. */
  function lcg(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
  }
  const pick = <T>(random: () => number, items: readonly T[]): T =>
    items[Math.floor(random() * items.length)] as T;
  const between = (random: () => number, low: number, high: number): number =>
    low + Math.floor(random() * (high - low + 1));

  function randomWindow(random: () => number): RecommendedWindow {
    const days = EVERY_DAY.filter(() => random() < 0.55);
    const start = between(random, 6 * 4, 20 * 4) * 15;
    const end = Math.min(start + between(random, 2, 16) * 15, 23 * 60 + 45);
    const time = (minutes: number) =>
      `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    return {
      days: days.length > 0 ? days : [between(random, 1, 7)],
      start: time(start),
      end: time(end),
      weight: between(random, 1, 3),
    };
  }

  function randomTimes(random: () => number): PostingTimesByGroup {
    const group = (): PostingTimes => ({
      windows: Array.from({ length: between(random, 0, 3) }, () => randomWindow(random)),
      maxPerDay: between(random, 1, 3),
      maxPerWeek: between(random, 1, 8),
      minGapMinutes: pick(random, [15, 30, 60, 90, 180, 360]),
    });
    return {
      linkedin: group(),
      x: group(),
      meta: group(),
      tiktok: group(),
      youtube: group(),
      discord: group(),
    };
  }

  const pool: RecommendAccount[] = [
    linkedin('li1'),
    linkedin('li2'),
    x('x1'),
    facebook('fb1'),
    instagram('ig1'),
    { accountId: 'tt1', platform: 'tiktok' },
    { accountId: 'yt1', platform: 'youtube' },
    { accountId: 'dc1', platform: 'discord' },
  ];

  const zones = ['Europe/London', 'Europe/London', 'America/New_York', 'Asia/Tokyo'];

  it('keeps every rule for 300 seeded inputs', () => {
    let placedCount = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = lcg(seed);
      const timeZone = pick(random, zones);
      // Around both clock changes of 2026 in London and across the year end.
      const now = new Date(
        Date.parse(
          pick(random, ['2026-03-26T06:00:00Z', '2026-10-22T06:00:00Z', '2026-12-28T06:00:00Z']),
        ) +
          between(random, 0, 5 * 24 * 4) * 15 * 60_000,
      );
      const today = utcToZonedDate(now, timeZone);
      const startOffset = between(random, -3, 6);
      const startDate = addDaysTo(today, startOffset);
      const endDate = addDaysTo(startDate, between(random, 0, 24));
      const pacing = pick(random, ['even', 'front_loaded', 'phases'] as const);
      const times = randomTimes(random);
      const posts: PlanPostInput[] = Array.from({ length: between(random, 1, 7) }, (_, index) => ({
        key: `p${index}`,
        accounts: pool.filter(() => random() < 0.35),
        plannedDate: random() < 0.25 ? addDaysTo(today, between(random, -1, 30)) : null,
      }));
      const takenTimes: TakenTime[] = Array.from({ length: between(random, 0, 25) }, () => ({
        accountId: pick(random, pool).accountId,
        at: new Date(now.getTime() + between(random, -2 * 96, 30 * 96) * 15 * 60_000),
      }));
      const alternatives = between(random, 0, 3);
      const input: PlanInput = {
        posts,
        period: random() < 0.9 ? { startDate, endDate } : null,
        pacing,
        now,
        timeZone,
        times,
        taken: takenTimes,
        alternatives,
      };
      const where = `seed ${seed}`;

      const result = planPosts(input);
      expect(planPosts({ ...input, taken: [...takenTimes].reverse() }), where).toEqual(result);
      expect(
        result.map((entry) => entry.key),
        where,
      ).toEqual(posts.map((entry) => entry.key));

      placedCount += result.reduce(
        (sum, entry) => sum + entry.accounts.filter((account) => account.slots.length > 0).length,
        0,
      );
      const nowMs = now.getTime();
      const firstSlots: Array<{ accountId: string; ms: number; date: string; paced: boolean }> = [];
      for (const [index, entry] of result.entries()) {
        const source = posts[index] as PlanPostInput;
        for (const account of entry.accounts) {
          const group = pool.find((candidate) => candidate.accountId === account.accountId);
          const rules = times[group?.platform === undefined ? 'x' : slotGroup(group.platform)];
          expect(account.slots.length === 0, where).toBe(account.noFit !== null);
          expect(account.slots.length, where).toBeLessThanOrEqual(1 + alternatives);
          const takenOnAccount = takenTimes
            .filter((candidate) => candidate.accountId === account.accountId)
            .map((candidate) => candidate.at.getTime());
          for (const [slotIndex, slot] of account.slots.entries()) {
            expect(slot.at.getTime(), where).toBeGreaterThan(nowMs);
            expect(utcToZonedDate(slot.at, timeZone), where).toBe(slot.date);
            for (const other of takenOnAccount) {
              expect(Math.abs(slot.at.getTime() - other), where).toBeGreaterThanOrEqual(
                rules.minGapMinutes * 60_000,
              );
            }
            if (source.plannedDate !== null) {
              expect(slot.date, where).toBe(source.plannedDate);
            } else if (input.period !== null) {
              expect(
                slot.date >= input.period.startDate && slot.date <= input.period.endDate,
                where,
              ).toBe(true);
              expect(slot.date >= today, where).toBe(true);
              expect(slot.inWindow, where).toBe(true);
              expect(slot.warnings, where).toEqual([]);
            }
            if (slotIndex === 0) {
              firstSlots.push({
                accountId: account.accountId,
                ms: slot.at.getTime(),
                date: slot.date,
                paced: source.plannedDate === null,
              });
            }
          }
          const listed = account.slots.map((slot) => slot.at.getTime());
          expect(new Set(listed).size, where).toBe(listed.length);
        }
      }

      // The first slots of the same account respect the minimum gap among themselves.
      for (const account of pool) {
        const mine = firstSlots.filter((slot) => slot.accountId === account.accountId);
        const gap = times[slotGroup(account.platform)].minGapMinutes * 60_000;
        for (const [index, slot] of mine.entries()) {
          for (const other of mine.slice(index + 1)) {
            expect(Math.abs(slot.ms - other.ms), where).toBeGreaterThanOrEqual(gap);
          }
        }
        // A paced post is never added to a day or a week that is already full.
        const rules = times[slotGroup(account.platform)];
        const everything = [
          ...takenTimes
            .filter((candidate) => candidate.accountId === account.accountId)
            .map((candidate) => ({ date: utcToZonedDate(candidate.at, timeZone) })),
          ...mine.map((slot) => ({ date: slot.date })),
        ];
        for (const slot of mine.filter((entry) => entry.paced)) {
          const sameDay = everything.filter((entry) => entry.date === slot.date).length;
          expect(sameDay, where).toBeLessThanOrEqual(rules.maxPerDay);
          const week = weekOf(slot.date);
          const sameWeek = everything.filter((entry) => weekOf(entry.date) === week).length;
          expect(sameWeek, where).toBeLessThanOrEqual(rules.maxPerWeek);
        }
      }
    }
    // The loop must have placed plenty of posts, or it would prove nothing.
    expect(placedCount).toBeGreaterThan(300);
  }, 60_000);
});
