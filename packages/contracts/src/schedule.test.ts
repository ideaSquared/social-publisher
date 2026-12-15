import { describe, expect, it } from 'vitest';
import {
  DEFAULT_POSTING_TIMES,
  LEGACY_DEFAULT_SLOT_RULES,
  SLOT_GROUPS,
  dayInPlan,
  describePlannedSlot,
  plannedDateOf,
  plannedSlotOf,
  postingTimesFromLegacySlots,
  postingTimesSchema,
  scheduleSettingsRequestSchema,
  settingsFromDto,
  slotGroupOf,
  wallTimeToInstant,
} from './index.js';
import type { PlannedSlot, PostingTimes, ScheduleSettings, ScheduleSettingsDto } from './index.js';

/** Monday 5 January 2026 is week 1. */
const settings = (overrides: Partial<ScheduleSettings> = {}): ScheduleSettings => ({
  week1Start: '2026-01-05',
  breakStart: null,
  breakWeeks: 0,
  times: DEFAULT_POSTING_TIMES,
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

describe('the instant of a wall-clock time', () => {
  const at = (date: string, time: string, zone = 'Europe/London') =>
    wallTimeToInstant(date, time, zone).toISOString();

  it('is London time: the same wall time is an hour earlier in UTC in summer', () => {
    expect(at('2026-03-27', '08:00')).toBe('2026-03-27T08:00:00.000Z');
    expect(at('2026-03-30', '08:00')).toBe('2026-03-30T07:00:00.000Z');
  });

  it('is right on the day the clocks go forward and the day they go back', () => {
    // Sunday 29 March 2026: clocks go forward at 01:00, so 08:00 is BST.
    expect(at('2026-03-29', '08:00')).toBe('2026-03-29T07:00:00.000Z');
    // Sunday 25 October 2026: clocks go back at 02:00, so 08:00 is GMT.
    expect(at('2026-10-25', '08:00')).toBe('2026-10-25T08:00:00.000Z');
    expect(at('2026-10-24', '08:00')).toBe('2026-10-24T07:00:00.000Z');
  });

  it('moves a time that does not exist in Havana, where the change is at midnight', () => {
    // Clocks in Havana go forward from 00:00 to 01:00 on 8 March 2026 (UTC-5 becomes UTC-4).
    expect(at('2026-03-08', '00:30', 'America/Havana')).toBe('2026-03-08T05:30:00.000Z');
  });

  it('moves a time that does not exist to the first one that does', () => {
    // 01:30 on 29 March 2026 does not exist in London, so it becomes 02:30 BST.
    expect(at('2026-03-29', '01:30')).toBe('2026-03-29T01:30:00.000Z');
  });

  it('takes the earlier of the two times when clocks go back', () => {
    // 01:30 happens twice on 25 October 2026. The first is BST.
    expect(at('2026-10-25', '01:30')).toBe('2026-10-25T00:30:00.000Z');
  });

  it('follows the workspace time zone, not London', () => {
    expect(at('2026-01-05', '08:00', 'America/New_York')).toBe('2026-01-05T13:00:00.000Z');
  });
});

describe('posting times', () => {
  const dto = (overrides: Partial<ScheduleSettingsDto> = {}): ScheduleSettingsDto => ({
    workspaceId: 'w',
    week1Start: '2026-01-05',
    breakStart: null,
    breakWeeks: 0,
    times: DEFAULT_POSTING_TIMES,
    timesSource: 'saved',
    saved: true,
    ...overrides,
  });

  it('has valid defaults for every group', () => {
    for (const group of SLOT_GROUPS) {
      const result = postingTimesSchema.safeParse(DEFAULT_POSTING_TIMES[group]);
      expect(result.success, group).toBe(true);
    }
  });

  it('gives settings from a dto, and nothing while week 1 is not set', () => {
    expect(settingsFromDto(dto())).toEqual({
      week1Start: '2026-01-05',
      breakStart: null,
      breakWeeks: 0,
      times: DEFAULT_POSTING_TIMES,
    });
    expect(settingsFromDto(dto({ week1Start: null }))).toBeNull();
  });

  describe('derived from the first time and gap saved before', () => {
    it('makes one window of an hour on every day at the strongest preference', () => {
      const derived = postingTimesFromLegacySlots(LEGACY_DEFAULT_SLOT_RULES);
      expect(derived.x).toEqual({
        windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: '12:30', end: '13:30', weight: 3 }],
        maxPerDay: DEFAULT_POSTING_TIMES.x.maxPerDay,
        maxPerWeek: DEFAULT_POSTING_TIMES.x.maxPerWeek,
        minGapMinutes: 180,
      });
      expect(derived.tiktok.minGapMinutes).toBe(120);
      expect(derived.discord.windows[0]).toMatchObject({ start: '19:00', end: '20:00' });
    });

    it('stops the window at 23:59 and keeps it valid', () => {
      const derived = postingTimesFromLegacySlots({
        ...LEGACY_DEFAULT_SLOT_RULES,
        x: { firstTime: '23:30', gapMinutes: 60 },
        discord: { firstTime: '23:59', gapMinutes: 60 },
      });
      expect(derived.x.windows[0]).toMatchObject({ start: '23:30', end: '23:59' });
      expect(derived.discord.windows[0]).toMatchObject({ start: '23:58', end: '23:59' });
      for (const group of SLOT_GROUPS) {
        expect(postingTimesSchema.safeParse(derived[group]).success, group).toBe(true);
      }
    });
  });

  describe('validation', () => {
    const valid: PostingTimes = {
      windows: [{ days: [1, 2], start: '08:00', end: '10:00', weight: 3 }],
      maxPerDay: 2,
      maxPerWeek: 5,
      minGapMinutes: 60,
    };
    const messagesFor = (value: unknown): string[] => {
      const result = postingTimesSchema.safeParse(value);
      return result.success ? [] : result.error.issues.map((issue) => issue.message);
    };
    const withWindow = (patch: Record<string, unknown>) => ({
      ...valid,
      windows: [{ ...valid.windows[0], ...patch }],
    });

    it('accepts valid posting times, with or without windows', () => {
      expect(messagesFor(valid)).toEqual([]);
      expect(messagesFor({ ...valid, windows: [] })).toEqual([]);
    });

    it.each([
      ['a bad start time', withWindow({ start: '8am' }), 'Use a time such as 08:00.'],
      ['a bad end time', withWindow({ end: '25:00' }), 'Use a time such as 08:00.'],
      [
        'an end before the start',
        withWindow({ end: '07:00' }),
        'The end time must be after the start time.',
      ],
      [
        'an end equal to the start',
        withWindow({ end: '08:00' }),
        'The end time must be after the start time.',
      ],
      ['no days', withWindow({ days: [] }), 'Choose at least one day.'],
      ['a day outside 1 to 7', withWindow({ days: [0] }), 'Choose at least one day.'],
      ['repeated days', withWindow({ days: [2, 2] }), 'List each day once, in order.'],
      ['days out of order', withWindow({ days: [3, 2] }), 'List each day once, in order.'],
      ['a preference of 0', withWindow({ weight: 0 }), 'Preference must be 1, 2 or 3.'],
      ['a preference of 4', withWindow({ weight: 4 }), 'Preference must be 1, 2 or 3.'],
      ['a gap under 15 minutes', { ...valid, minGapMinutes: 10 }, 'At least 15 minutes.'],
      ['a gap over a day', { ...valid, minGapMinutes: 1441 }, 'At most 1440 minutes.'],
      ['no posts a day', { ...valid, maxPerDay: 0 }, 'At least 1 a day.'],
      ['too many posts a day', { ...valid, maxPerDay: 25 }, 'At most 24 a day.'],
      ['no posts a week', { ...valid, maxPerWeek: 0 }, 'At least 1 a week.'],
      ['too many posts a week', { ...valid, maxPerWeek: 169 }, 'At most 168 a week.'],
    ])('rejects %s', (_name, value, message) => {
      expect(messagesFor(value)).toContain(message);
    });

    it('rejects more than 8 windows', () => {
      const window = { days: [1], start: '08:00', end: '09:00', weight: 1 };
      expect(messagesFor({ ...valid, windows: Array.from({ length: 9 }, () => window) })).toEqual([
        'At most 8 windows.',
      ]);
      expect(messagesFor({ ...valid, windows: Array.from({ length: 8 }, () => window) })).toEqual(
        [],
      );
    });

    it('accepts a window from 00:00 to 23:59', () => {
      expect(messagesFor(withWindow({ start: '00:00', end: '23:59' }))).toEqual([]);
    });
  });
});

describe('the settings request', () => {
  const valid = {
    week1Start: '2026-01-05',
    breakStart: null,
    breakWeeks: 0,
    times: DEFAULT_POSTING_TIMES,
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

  it('needs times for every group, with the field named in the error', () => {
    const rest = Object.fromEntries(
      Object.entries(DEFAULT_POSTING_TIMES).filter(([group]) => group !== 'x'),
    );
    const result = scheduleSettingsRequestSchema.safeParse({ ...valid, times: rest });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['times', 'x']);
    expect(result.error?.issues[0]?.message).toBe('Enter the recommended times.');
  });

  it('reports a bad window at its own path', () => {
    const times = {
      ...DEFAULT_POSTING_TIMES,
      x: {
        ...DEFAULT_POSTING_TIMES.x,
        windows: [{ days: [1], start: '12:00', end: '11:00', weight: 2 }],
      },
    };
    const result = scheduleSettingsRequestSchema.safeParse({ ...valid, times });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['times', 'x', 'windows', 0, 'end']);
    expect(result.error?.issues[0]?.message).toBe('The end time must be after the start time.');
  });

  it('refuses the old slots, with a message on the slots field', () => {
    const result = scheduleSettingsRequestSchema.safeParse({
      ...valid,
      slots: LEGACY_DEFAULT_SLOT_RULES,
    });
    expect(result.success).toBe(false);
    const issue = result.error?.issues.find((entry) => entry.path[0] === 'slots');
    expect(issue?.message).toBe(
      'The first time and gap were replaced by recommended windows. Send `times`.',
    );
  });

  it('refuses slots sent as null as well', () => {
    const result = scheduleSettingsRequestSchema.safeParse({ ...valid, slots: null });
    expect(result.success).toBe(false);
  });
});
