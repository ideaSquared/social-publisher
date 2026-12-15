import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SLOT_RULES,
  assignSlotPositions,
  computeSlot,
  computeSlotsForPost,
  dayInPlan,
  describePlannedSlot,
  nextFreeSlot,
  plannedDateOf,
  plannedSlotOf,
  scheduleSettingsRequestSchema,
  slotGroupOf,
  slotWallTime,
  wallTimeToInstant,
} from './index.js';
import type { PlannedSlot, ScheduleSettings } from './index.js';

/** Monday 5 January 2026 is week 1. */
const settings = (overrides: Partial<ScheduleSettings> = {}): ScheduleSettings => ({
  week1Start: '2026-01-05',
  breakStart: null,
  breakWeeks: 0,
  slots: DEFAULT_SLOT_RULES,
  ...overrides,
});

const week = (weekNumber: number, weekday: number): PlannedSlot => ({
  kind: 'week',
  week: weekNumber,
  weekday,
});

describe('platform groups', () => {
  it('puts Facebook and Instagram in one group and every other platform in its own', () => {
    expect(slotGroupOf('facebook')).toBe('meta');
    expect(slotGroupOf('instagram')).toBe('meta');
    expect(slotGroupOf('x')).toBe('x');
    expect(slotGroupOf('linkedin')).toBe('linkedin');
    expect(slotGroupOf('tiktok')).toBe('tiktok');
  });

  it('has the defaults of the planning sheet', () => {
    expect(DEFAULT_SLOT_RULES.linkedin).toEqual({ firstTime: '08:00', gapMinutes: 180 });
    expect(DEFAULT_SLOT_RULES.x).toEqual({ firstTime: '12:30', gapMinutes: 180 });
    expect(DEFAULT_SLOT_RULES.meta).toEqual({ firstTime: '12:00', gapMinutes: 180 });
    expect(DEFAULT_SLOT_RULES.tiktok).toEqual({ firstTime: '17:00', gapMinutes: 120 });
  });
});

describe('the date of a week and weekday', () => {
  it('puts Monday of week 1 on the start date', () => {
    expect(plannedDateOf(week(1, 1), settings())).toBe('2026-01-05');
  });

  it('counts weeks and weekdays from it', () => {
    expect(plannedDateOf(week(1, 7), settings())).toBe('2026-01-11');
    expect(plannedDateOf(week(3, 2), settings())).toBe('2026-01-20');
    expect(plannedDateOf(week(52, 5), settings())).toBe('2027-01-01');
  });

  it('uses a fixed date as it is', () => {
    expect(plannedDateOf({ kind: 'date', date: '2026-12-25' }, settings())).toBe('2026-12-25');
  });

  describe('with a break', () => {
    // Week 5 starts on Monday 2 February. A two-week break there pushes week 5 to 16 February.
    const withBreak = settings({ breakStart: '2026-02-02', breakWeeks: 2 });

    it('does not move days before the break', () => {
      expect(plannedDateOf(week(4, 7), withBreak)).toBe('2026-02-01');
    });

    it('moves days on or after the break start later by its length', () => {
      expect(plannedDateOf(week(5, 1), withBreak)).toBe('2026-02-16');
      expect(plannedDateOf(week(5, 3), withBreak)).toBe('2026-02-18');
      expect(plannedDateOf(week(10, 1), withBreak)).toBe('2026-03-23');
    });

    it('does not move a fixed date', () => {
      expect(plannedDateOf({ kind: 'date', date: '2026-02-10' }, withBreak)).toBe('2026-02-10');
    });

    it('moves a break that starts in the middle of the plan by whole weeks', () => {
      expect(plannedDateOf(week(2, 1), settings({ breakStart: '2026-01-12', breakWeeks: 1 }))).toBe(
        '2026-01-19',
      );
    });
  });
});

describe('which week and weekday a date is', () => {
  const withBreak = settings({ breakStart: '2026-02-02', breakWeeks: 2 });

  it('reverses plannedDateOf, including across the break', () => {
    for (const [weekNumber, weekday] of [
      [1, 1],
      [4, 7],
      [5, 1],
      [9, 4],
    ] as const) {
      const date = plannedDateOf(week(weekNumber, weekday), withBreak);
      expect(dayInPlan(date, withBreak)).toEqual({ kind: 'week', week: weekNumber, weekday });
    }
  });

  it('says so for the break and for dates before week 1', () => {
    expect(dayInPlan('2026-02-02', withBreak)).toEqual({ kind: 'break' });
    expect(dayInPlan('2026-02-15', withBreak)).toEqual({ kind: 'break' });
    expect(dayInPlan('2026-01-04', withBreak)).toEqual({ kind: 'before_start' });
  });
});

describe('describing a planned slot', () => {
  it('reads a week as "Week 3 · Tue" and a date as the date', () => {
    expect(describePlannedSlot(week(3, 2))).toBe('Week 3 · Tue');
    expect(describePlannedSlot({ kind: 'date', date: '2026-12-25' })).toBe('2026-12-25');
  });

  it('reads the stored columns', () => {
    expect(plannedSlotOf({ plannedWeek: 3, plannedWeekday: 2, plannedDate: null })).toEqual(
      week(3, 2),
    );
    expect(
      plannedSlotOf({ plannedWeek: null, plannedWeekday: null, plannedDate: '2026-12-25' }),
    ).toEqual({
      kind: 'date',
      date: '2026-12-25',
    });
    expect(
      plannedSlotOf({ plannedWeek: null, plannedWeekday: null, plannedDate: null }),
    ).toBeNull();
  });
});

describe('the time of day', () => {
  it('adds one gap for each place after the first', () => {
    const rule = DEFAULT_SLOT_RULES.x;
    expect(slotWallTime('2026-01-06', rule, 0)).toEqual({ date: '2026-01-06', time: '12:30' });
    expect(slotWallTime('2026-01-06', rule, 1)).toEqual({ date: '2026-01-06', time: '15:30' });
    expect(slotWallTime('2026-01-06', rule, 2)).toEqual({ date: '2026-01-06', time: '18:30' });
  });

  it('carries into the next day when a position runs past midnight', () => {
    expect(slotWallTime('2026-01-06', DEFAULT_SLOT_RULES.tiktok, 4)).toEqual({
      date: '2026-01-07',
      time: '01:00',
    });
  });
});

describe('the instant of a post', () => {
  const at = (
    slot: PlannedSlot,
    platform: Parameters<typeof computeSlot>[0]['platform'],
    position = 0,
    s = settings(),
  ) =>
    computeSlot({
      planned: slot,
      platform,
      position,
      settings: s,
      timeZone: 'Europe/London',
    }).toISOString();

  it('is London time: the same wall time is an hour earlier in UTC in summer', () => {
    // Week 12 Friday is 27 March 2026 (GMT). Week 13 Monday is 30 March (BST, after the change).
    expect(at(week(12, 5), 'linkedin')).toBe('2026-03-27T08:00:00.000Z');
    expect(at(week(13, 1), 'linkedin')).toBe('2026-03-30T07:00:00.000Z');
  });

  it('is right on the day the clocks go forward and the day they go back', () => {
    // Sunday 29 March 2026: clocks go forward at 01:00, so 08:00 is BST.
    expect(at(week(12, 7), 'linkedin')).toBe('2026-03-29T07:00:00.000Z');
    // Sunday 25 October 2026: clocks go back at 02:00, so 08:00 is GMT.
    expect(at({ kind: 'date', date: '2026-10-25' }, 'linkedin')).toBe('2026-10-25T08:00:00.000Z');
    expect(at({ kind: 'date', date: '2026-10-24' }, 'linkedin')).toBe('2026-10-24T07:00:00.000Z');
  });

  it('keeps the gap in wall-clock time across the change', () => {
    const rule = { firstTime: '00:30', gapMinutes: 60 };
    const s = settings({ slots: { ...DEFAULT_SLOT_RULES, x: rule } });
    // 25 October 2026 is 25 hours long. 00:30 BST, then 01:30 (first time), then 02:30 GMT.
    const times = [0, 1, 2].map((position) =>
      at({ kind: 'date', date: '2026-10-25' }, 'x', position, s),
    );
    expect(times).toEqual([
      '2026-10-24T23:30:00.000Z',
      '2026-10-25T00:30:00.000Z',
      '2026-10-25T02:30:00.000Z',
    ]);
  });

  it('moves a time that does not exist to the first one that does', () => {
    // 01:30 on 29 March 2026 does not exist in London.
    expect(wallTimeToInstant('2026-03-29', '01:30', 'Europe/London').toISOString()).toBe(
      '2026-03-29T01:30:00.000Z',
    );
  });

  it('follows the workspace time zone, not London', () => {
    const instant = computeSlot({
      planned: week(1, 1),
      platform: 'linkedin',
      position: 0,
      settings: settings(),
      timeZone: 'America/New_York',
    });
    expect(instant.toISOString()).toBe('2026-01-05T13:00:00.000Z');
  });

  it('uses the platform own group, and later positions are one gap later', () => {
    expect(at(week(1, 2), 'x', 1)).toBe('2026-01-06T15:30:00.000Z');
    expect(at(week(1, 2), 'tiktok', 1)).toBe('2026-01-06T19:00:00.000Z');
    expect(at(week(1, 2), 'instagram')).toBe('2026-01-06T12:00:00.000Z');
  });

  it('gives Facebook and Instagram the same time', () => {
    expect(at(week(1, 2), 'facebook', 1)).toBe(at(week(1, 2), 'instagram', 1));
  });

  it('applies the break', () => {
    const withBreak = settings({ breakStart: '2026-02-02', breakWeeks: 2 });
    expect(at(week(5, 1), 'linkedin', 0, withBreak)).toBe('2026-02-16T08:00:00.000Z');
  });
});

describe('positions among posts on the same day and group', () => {
  const post = (key: string, slot: PlannedSlot, platforms: readonly string[]) => ({
    key,
    planned: slot,
    platforms: platforms as never,
  });

  it('numbers posts on a day in the order given, per group', () => {
    const positions = assignSlotPositions(
      [
        post('a', week(1, 2), ['x', 'linkedin']),
        post('b', week(1, 2), ['x']),
        post('c', week(1, 3), ['x']),
        post('d', week(1, 2), ['linkedin', 'x']),
      ],
      settings(),
    );
    expect(positions.get('a')?.get('x')).toBe(0);
    expect(positions.get('b')?.get('x')).toBe(1);
    expect(positions.get('c')?.get('x')).toBe(0);
    expect(positions.get('d')?.get('x')).toBe(2);
    expect(positions.get('a')?.get('linkedin')).toBe(0);
    expect(positions.get('d')?.get('linkedin')).toBe(1);
  });

  it('counts a post to Facebook and Instagram once, so they share a time', () => {
    const items = [
      post('a', week(1, 2), ['facebook', 'instagram']),
      post('b', week(1, 2), ['instagram']),
    ];
    const positions = assignSlotPositions(items, settings());
    expect(positions.get('a')?.get('meta')).toBe(0);
    expect(positions.get('b')?.get('meta')).toBe(1);
    const first = items[0];
    if (first === undefined) throw new Error('missing');
    const times = computeSlotsForPost(
      first,
      positions.get('a') ?? new Map(),
      settings(),
      'Europe/London',
    );
    expect(times.get('facebook')?.toISOString()).toBe('2026-01-06T12:00:00.000Z');
    expect(times.get('instagram')?.toISOString()).toBe('2026-01-06T12:00:00.000Z');
  });

  it('counts a fixed date and a week on the same day together', () => {
    const positions = assignSlotPositions(
      [post('a', week(1, 2), ['x']), post('b', { kind: 'date', date: '2026-01-06' }, ['x'])],
      settings(),
    );
    expect(positions.get('b')?.get('x')).toBe(1);
  });

  it('counts by the day after the break, so a moved week does not collide with an old date', () => {
    const withBreak = settings({ breakStart: '2026-02-02', breakWeeks: 2 });
    const positions = assignSlotPositions(
      [post('a', week(5, 1), ['x']), post('b', { kind: 'date', date: '2026-02-16' }, ['x'])],
      withBreak,
    );
    expect(positions.get('b')?.get('x')).toBe(1);
  });
});

describe('the next free slot', () => {
  const base = {
    platform: 'x' as const,
    slots: DEFAULT_SLOT_RULES,
    timeZone: 'Europe/London',
  };

  it('is the first slot after the given time', () => {
    const slot = nextFreeSlot({
      ...base,
      after: new Date('2026-01-06T13:00:00.000Z'),
      taken: new Set(),
    });
    // 12:30 has passed, so the next place in the day is 15:30.
    expect(slot?.toISOString()).toBe('2026-01-06T15:30:00.000Z');
  });

  it('skips slots that are taken', () => {
    const slot = nextFreeSlot({
      ...base,
      after: new Date('2026-01-06T13:00:00.000Z'),
      taken: new Set([Date.parse('2026-01-06T15:30:00.000Z')]),
    });
    expect(slot?.toISOString()).toBe('2026-01-06T18:30:00.000Z');
  });

  it('goes to the next day when the day is full', () => {
    const slot = nextFreeSlot({
      ...base,
      after: new Date('2026-01-06T00:00:00.000Z'),
      taken: new Set(),
      perDay: 1,
    });
    expect(slot?.toISOString()).toBe('2026-01-06T12:30:00.000Z');
    const next = nextFreeSlot({
      ...base,
      after: new Date('2026-01-06T13:00:00.000Z'),
      taken: new Set(),
      perDay: 1,
    });
    expect(next?.toISOString()).toBe('2026-01-07T12:30:00.000Z');
  });

  it("never gives a time past midnight: late in the evening it is the next day's first time", () => {
    // X slots are 12:30, 15:30, 18:30 and 21:30. At 23:41 the day has none left.
    const slot = nextFreeSlot({
      ...base,
      after: new Date('2026-01-06T23:41:00.000Z'),
      taken: new Set(),
    });
    expect(slot?.toISOString()).toBe('2026-01-07T12:30:00.000Z');
  });
});

describe('the settings request', () => {
  const valid = {
    week1Start: '2026-01-05',
    breakStart: null,
    breakWeeks: 0,
    slots: DEFAULT_SLOT_RULES,
  };

  it('accepts valid settings', () => {
    expect(scheduleSettingsRequestSchema.safeParse(valid).success).toBe(true);
    expect(
      scheduleSettingsRequestSchema.safeParse({ ...valid, breakStart: '2026-02-02', breakWeeks: 2 })
        .success,
    ).toBe(true);
  });

  it('needs week 1 to start on a Monday', () => {
    const result = scheduleSettingsRequestSchema.safeParse({ ...valid, week1Start: '2026-01-06' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('This date must be a Monday.');
  });

  it('needs the break to start on a Monday, on or after week 1, and to have a length', () => {
    const notMonday = scheduleSettingsRequestSchema.safeParse({
      ...valid,
      breakStart: '2026-02-03',
      breakWeeks: 1,
    });
    expect(notMonday.success).toBe(false);
    const early = scheduleSettingsRequestSchema.safeParse({
      ...valid,
      breakStart: '2025-12-29',
      breakWeeks: 1,
    });
    expect(early.success).toBe(false);
    const noLength = scheduleSettingsRequestSchema.safeParse({
      ...valid,
      breakStart: '2026-02-02',
      breakWeeks: 0,
    });
    expect(noLength.success).toBe(false);
    const noStart = scheduleSettingsRequestSchema.safeParse({ ...valid, breakWeeks: 2 });
    expect(noStart.success).toBe(false);
  });

  it('checks the times of day and the gaps', () => {
    const slots = { ...DEFAULT_SLOT_RULES, x: { firstTime: '25:00', gapMinutes: 180 } };
    expect(scheduleSettingsRequestSchema.safeParse({ ...valid, slots }).success).toBe(false);
    const shortGap = { ...DEFAULT_SLOT_RULES, x: { firstTime: '12:30', gapMinutes: 5 } };
    expect(scheduleSettingsRequestSchema.safeParse({ ...valid, slots: shortGap }).success).toBe(
      false,
    );
  });
});
