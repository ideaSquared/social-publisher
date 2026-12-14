/**
 * Working out when a post goes out, from the plan and the workspace's schedule settings.
 *
 * Everything here is pure: the same inputs always give the same answer, and nothing reads the
 * clock or the database. The API and the web app both use it, so the preview on the settings
 * page and the times stored for a post cannot disagree.
 *
 * Calendar dates are "YYYY-MM-DD" strings. Times of day are "HH:mm". Instants are `Date`s.
 */
import { z } from 'zod';
import type { Platform } from './index.js';
import {
  InvalidLocalTimeError,
  addDays,
  isCalendarDate,
  isoWeekday,
  zonedInputToUtc,
} from './time.js';

// ---------- Slot groups ----------

/**
 * Platforms that share one daily slot. Facebook and Instagram are one group, so a post going to
 * both gets the same time on both and uses up one place in the day, not two.
 */
export const SLOT_GROUPS = ['linkedin', 'x', 'meta', 'tiktok', 'youtube', 'discord'] as const;
export type SlotGroup = (typeof SLOT_GROUPS)[number];

export const SLOT_GROUP_LABELS: Readonly<Record<SlotGroup, string>> = {
  linkedin: 'LinkedIn',
  x: 'X',
  meta: 'Facebook and Instagram',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  discord: 'Discord',
};

export function slotGroupOf(platform: Platform): SlotGroup {
  switch (platform) {
    case 'facebook':
    case 'instagram':
      return 'meta';
    case 'x':
    case 'linkedin':
    case 'tiktok':
    case 'youtube':
    case 'discord':
      return platform;
  }
}

/**
 * The first time and gap a group used before posting times existed. Only a row saved before then
 * still holds it (see `postingTimesFromLegacySlots`).
 */
export interface SlotRule {
  /** The first post of the day on this group goes out at this time ("HH:mm", workspace time). */
  readonly firstTime: string;
  /** Each further post on the same day and group goes out this many minutes after the one before. */
  readonly gapMinutes: number;
}

/**
 * What the old `slots` column holds when nothing else has been saved. The column is still NOT NULL,
 * so the API writes this on a first save. Nothing reads it for a row that has posting times.
 */
export const LEGACY_DEFAULT_SLOT_RULES: Readonly<Record<SlotGroup, SlotRule>> = {
  linkedin: { firstTime: '08:00', gapMinutes: 180 },
  x: { firstTime: '12:30', gapMinutes: 180 },
  meta: { firstTime: '12:00', gapMinutes: 180 },
  tiktok: { firstTime: '17:00', gapMinutes: 120 },
  youtube: { firstTime: '16:00', gapMinutes: 180 },
  discord: { firstTime: '19:00', gapMinutes: 60 },
};

// ---------- Posting times ----------

export const MAX_WINDOWS_PER_GROUP = 8;
export const MAX_POSTS_PER_DAY = 24;
export const MAX_POSTS_PER_WEEK = 168;
export const MIN_GAP_MINUTES = 15;
export const MAX_GAP_MINUTES = 24 * 60;

/** A stretch of the day, on some weekdays, when posts to a group do well. */
export interface RecommendedWindow {
  /** ISO weekdays, 1 Monday to 7 Sunday. At least one, no repeats, ascending. */
  readonly days: readonly number[];
  /** "HH:mm" wall-clock in the workspace time zone. start < end. */
  readonly start: string;
  readonly end: string;
  /** 1 to 3. 3 is the strongest preference. */
  readonly weight: number;
}

/** Where and how often one group's posts may go. The limits apply to each account. */
export interface PostingTimes {
  readonly windows: readonly RecommendedWindow[];
  /** 1 to 24, per account. */
  readonly maxPerDay: number;
  /** 1 to 168, per account, counting Monday to Sunday. */
  readonly maxPerWeek: number;
  /** 15 to 1440. The least time between two posts on the same account. */
  readonly minGapMinutes: number;
}

export type PostingTimesByGroup = Readonly<Record<SlotGroup, PostingTimes>>;

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

function windowOf(
  days: readonly number[],
  start: string,
  end: string,
  weight: number,
): RecommendedWindow {
  return { days, start, end, weight };
}

/**
 * The posting times a workspace uses until it saves its own, in the workspace's own clock time.
 *
 * They are seeded from the published studies listed in `docs/POSTING-TIMES.md` ("Proposed
 * defaults"), which records the source of every row. The studies are produced by companies that
 * sell scheduling tools, they disagree with each other, and only one is about the United Kingdom.
 * The minimum gaps and everything for Discord are conventions with no study behind them. These are
 * starting points, not facts about any audience: the owner changes them in the schedule settings.
 */
export const DEFAULT_POSTING_TIMES: PostingTimesByGroup = {
  linkedin: {
    windows: [
      windowOf([2, 3, 4], '14:00', '17:00', 3),
      windowOf([5], '13:00', '16:00', 2),
      windowOf([2, 3, 4], '11:00', '13:00', 2),
      windowOf([1], '13:00', '15:00', 1),
    ],
    maxPerDay: 2,
    maxPerWeek: 6,
    minGapMinutes: 240,
  },
  x: {
    windows: [
      windowOf([2, 3, 4], '09:00', '11:00', 2),
      windowOf([2, 3, 4], '12:00', '17:00', 2),
      windowOf([3, 4], '17:00', '21:00', 1),
      windowOf([1], '14:00', '15:00', 1),
    ],
    maxPerDay: 4,
    maxPerWeek: 20,
    minGapMinutes: 60,
  },
  meta: {
    windows: [
      windowOf([2, 3, 4], '17:00', '21:00', 3),
      windowOf([2, 3, 4], '12:00', '14:00', 2),
      windowOf([3, 4], '08:00', '10:00', 1),
      windowOf([6, 7], '19:00', '22:00', 1),
    ],
    maxPerDay: 2,
    maxPerWeek: 10,
    minGapMinutes: 180,
  },
  tiktok: {
    windows: [
      windowOf([1, 2, 3, 4, 5], '18:00', '22:00', 3),
      windowOf([2, 3, 4], '15:00', '18:00', 2),
      windowOf([6, 7], '18:00', '22:00', 2),
      windowOf([7], '09:00', '10:00', 1),
    ],
    maxPerDay: 2,
    maxPerWeek: 7,
    minGapMinutes: 180,
  },
  youtube: {
    windows: [
      windowOf([7], '09:00', '11:00', 2),
      windowOf([5], '16:00', '19:00', 2),
      windowOf([6], '09:00', '12:00', 1),
      windowOf([4], '17:00', '20:00', 1),
    ],
    maxPerDay: 2,
    maxPerWeek: 7,
    minGapMinutes: 240,
  },
  discord: {
    windows: [
      windowOf([1, 2, 3, 4, 5], '18:00', '21:00', 1),
      windowOf([6, 7], '10:00', '13:00', 1),
    ],
    maxPerDay: 2,
    maxPerWeek: 6,
    minGapMinutes: 240,
  },
};

/**
 * Posting times for a row saved before posting times existed, so the owner's own times stay in
 * charge. Each group gets one window on every day, from its first time for an hour (not past
 * 23:59), at the strongest preference. The gap carries over. The daily and weekly limits come
 * from the defaults, because the old rules had none.
 */
export function postingTimesFromLegacySlots(
  slots: Readonly<Record<SlotGroup, SlotRule>>,
): PostingTimesByGroup {
  const derive = (group: SlotGroup): PostingTimes => {
    const rule = slots[group];
    const defaults = DEFAULT_POSTING_TIMES[group];
    // A window needs a start before its end, so the last minute of the day cannot start one.
    const startMinutes = Math.min(timeToMinutes(rule.firstTime), 23 * 60 + 58);
    const endMinutes = Math.min(startMinutes + 60, 23 * 60 + 59);
    return {
      windows: [windowOf(ALL_DAYS, minutesToTime(startMinutes), minutesToTime(endMinutes), 3)],
      maxPerDay: defaults.maxPerDay,
      maxPerWeek: defaults.maxPerWeek,
      minGapMinutes: Math.min(Math.max(rule.gapMinutes, MIN_GAP_MINUTES), MAX_GAP_MINUTES),
    };
  };
  return {
    linkedin: derive('linkedin'),
    x: derive('x'),
    meta: derive('meta'),
    tiktok: derive('tiktok'),
    youtube: derive('youtube'),
    discord: derive('discord'),
  };
}

/** The plan calendar: which date a planned week and weekday fall on. */
export interface PlanCalendar {
  /** The Monday that week 1 starts on. */
  readonly week1Start: string;
  /** The Monday the break starts on, or null for no break. */
  readonly breakStart: string | null;
  /** How many whole weeks the break lasts. Zero when there is no break. */
  readonly breakWeeks: number;
}

export interface ScheduleSettings extends PlanCalendar {
  readonly times: PostingTimesByGroup;
}

// ---------- Validation ----------

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isTimeOfDay(value: string): boolean {
  return TIME_OF_DAY.test(value);
}

export function isMonday(date: string): boolean {
  return isCalendarDate(date) && isoWeekday(date) === 1;
}

const mondaySchema = z
  .string()
  .refine((value) => isCalendarDate(value), 'Enter a date.')
  .refine((value) => !isCalendarDate(value) || isMonday(value), 'This date must be a Monday.');

export const MAX_BREAK_WEEKS = 52;
export const MAX_PLANNED_WEEK = 520;

const dayOfWeekSchema = z
  .number('Choose at least one day.')
  .int('Choose at least one day.')
  .min(1, 'Choose at least one day.')
  .max(7, 'Choose at least one day.');

const recommendedWindowSchema = z
  .object(
    {
      days: z
        .array(dayOfWeekSchema, 'Choose at least one day.')
        .min(1, 'Choose at least one day.')
        .refine(
          (days) => days.every((day, index) => index === 0 || day > (days[index - 1] ?? 0)),
          'List each day once, in order.',
        ),
      start: z.string('Use a time such as 08:00.').refine(isTimeOfDay, 'Use a time such as 08:00.'),
      end: z.string('Use a time such as 08:00.').refine(isTimeOfDay, 'Use a time such as 08:00.'),
      weight: z
        .number('Preference must be 1, 2 or 3.')
        .int('Preference must be 1, 2 or 3.')
        .min(1, 'Preference must be 1, 2 or 3.')
        .max(3, 'Preference must be 1, 2 or 3.'),
    },
    'Enter a recommended window.',
  )
  .superRefine((value, context) => {
    if (isTimeOfDay(value.start) && isTimeOfDay(value.end) && value.start >= value.end) {
      context.addIssue({
        code: 'custom',
        path: ['end'],
        message: 'The end time must be after the start time.',
      });
    }
  });

/** One group's posting times, as the settings page sends and the API stores them. */
export const postingTimesSchema = z.object(
  {
    windows: z
      .array(recommendedWindowSchema, 'Enter the recommended windows.')
      .max(MAX_WINDOWS_PER_GROUP, `At most ${MAX_WINDOWS_PER_GROUP} windows.`),
    maxPerDay: z
      .number('Enter a number from 1 to 24.')
      .int('Enter a whole number.')
      .min(1, 'At least 1 a day.')
      .max(MAX_POSTS_PER_DAY, `At most ${MAX_POSTS_PER_DAY} a day.`),
    maxPerWeek: z
      .number('Enter a number from 1 to 168.')
      .int('Enter a whole number.')
      .min(1, 'At least 1 a week.')
      .max(MAX_POSTS_PER_WEEK, `At most ${MAX_POSTS_PER_WEEK} a week.`),
    minGapMinutes: z
      .number('Enter a number of minutes.')
      .int('Enter a whole number of minutes.')
      .min(MIN_GAP_MINUTES, `At least ${MIN_GAP_MINUTES} minutes.`)
      .max(MAX_GAP_MINUTES, `At most ${MAX_GAP_MINUTES} minutes.`),
  },
  'Enter the recommended times.',
);

const timesByGroupSchema = z.object(
  Object.fromEntries(SLOT_GROUPS.map((group) => [group, postingTimesSchema])) as Record<
    SlotGroup,
    typeof postingTimesSchema
  >,
  'Enter the recommended times for every platform.',
);

/**
 * What the settings page saves. `breakStart` and `breakWeeks` go together. The old `slots` are
 * refused, so a client that still sends them learns that they no longer do anything.
 */
export const scheduleSettingsRequestSchema = z
  .object({
    week1Start: mondaySchema,
    breakStart: mondaySchema.nullable(),
    breakWeeks: z.number().int().min(0).max(MAX_BREAK_WEEKS),
    times: timesByGroupSchema,
    slots: z
      .never('The first time and gap were replaced by recommended windows. Send `times`.')
      .optional(),
  })
  .superRefine((value, context) => {
    if (value.breakStart !== null && value.breakWeeks < 1) {
      context.addIssue({
        code: 'custom',
        path: ['breakWeeks'],
        message: 'Enter how many weeks the break lasts, or remove the break start.',
      });
    }
    if (value.breakStart === null && value.breakWeeks > 0) {
      context.addIssue({
        code: 'custom',
        path: ['breakStart'],
        message: 'Enter the Monday the break starts, or set the length to 0.',
      });
    }
    if (
      value.breakStart !== null &&
      isCalendarDate(value.breakStart) &&
      isCalendarDate(value.week1Start) &&
      value.breakStart < value.week1Start
    ) {
      context.addIssue({
        code: 'custom',
        path: ['breakStart'],
        message: 'The break must start on or after the Monday week 1 starts.',
      });
    }
  });
export type ScheduleSettingsRequest = z.infer<typeof scheduleSettingsRequestSchema>;

/** The settings as the API returns them. `week1Start` is null until the owner has set it. */
export interface ScheduleSettingsDto {
  readonly workspaceId: string;
  readonly week1Start: string | null;
  readonly breakStart: string | null;
  readonly breakWeeks: number;
  readonly times: PostingTimesByGroup;
  /**
   * Where `times` came from: `defaults` when nothing has been saved, `previous_settings` when
   * derived from a first time and gap saved before posting times existed, `saved` otherwise.
   */
  readonly timesSource: 'defaults' | 'previous_settings' | 'saved';
  /** False while nothing has been saved: the times are the defaults and week 1 is unknown. */
  readonly saved: boolean;
}

// ---------- The planned slot of a post ----------

/** Where a post sits in the plan: a week and a weekday, or one fixed date. */
export type PlannedSlot =
  | { readonly kind: 'week'; readonly week: number; readonly weekday: number }
  | { readonly kind: 'date'; readonly date: string };

export const WEEKDAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

/** "Week 3 · Tue", or the date for a fixed one. */
export function describePlannedSlot(slot: PlannedSlot): string {
  if (slot.kind === 'date') return slot.date;
  return `Week ${slot.week} · ${(WEEKDAY_NAMES[slot.weekday - 1] ?? '').slice(0, 3)}`;
}

/** Reads the three stored columns of a post as one planned slot, or null when it has none. */
export function plannedSlotOf(post: {
  readonly plannedWeek: number | null;
  readonly plannedWeekday: number | null;
  readonly plannedDate: string | null;
}): PlannedSlot | null {
  if (post.plannedDate !== null) return { kind: 'date', date: post.plannedDate };
  if (post.plannedWeek !== null && post.plannedWeekday !== null) {
    return { kind: 'week', week: post.plannedWeek, weekday: post.plannedWeekday };
  }
  return null;
}

/**
 * The calendar date a week and weekday fall on.
 *
 * Week 1 starts on `week1Start`. A date on or after the break start moves later by the length of
 * the break, so week numbers carry on from where they were after it. A fixed date is a real date
 * and is never moved by the break.
 */
export function plannedDateOf(slot: PlannedSlot, settings: PlanCalendar): string {
  if (slot.kind === 'date') return slot.date;
  const date = addDays(settings.week1Start, (slot.week - 1) * 7 + (slot.weekday - 1));
  if (settings.breakStart !== null && settings.breakWeeks > 0 && date >= settings.breakStart) {
    return addDays(date, settings.breakWeeks * 7);
  }
  return date;
}

export type DayInPlan =
  | { readonly kind: 'week'; readonly week: number; readonly weekday: number }
  | { readonly kind: 'break' }
  | { readonly kind: 'before_start' };

/** Which week and weekday of the plan a calendar date is, the opposite of `plannedDateOf`. */
export function dayInPlan(date: string, settings: PlanCalendar): DayInPlan {
  if (date < settings.week1Start) return { kind: 'before_start' };
  let shifted = date;
  if (settings.breakStart !== null && settings.breakWeeks > 0) {
    const breakEnd = addDays(settings.breakStart, settings.breakWeeks * 7);
    if (date >= settings.breakStart && date < breakEnd) return { kind: 'break' };
    if (date >= breakEnd) shifted = addDays(date, -settings.breakWeeks * 7);
  }
  // Both are midnight UTC, so the difference is a whole number of days whatever the clocks do.
  const days = Math.round((Date.parse(shifted) - Date.parse(settings.week1Start)) / 86_400_000);
  return { kind: 'week', week: Math.floor(days / 7) + 1, weekday: (days % 7) + 1 };
}

// ---------- Times ----------

/** Minutes after midnight of an "HH:mm" time. */
export function timeToMinutes(time: string): number {
  const [hours = '0', minutes = '0'] = time.split(':');
  return Number(hours) * 60 + Number(minutes);
}

/** "HH:mm" of a number of minutes after midnight, 0 to 1439. */
export function minutesToTime(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * The instant a wall-clock time falls on in the time zone. A time that does not exist because the
 * clocks go forward (01:30 in London on the last Sunday of March) is moved to the first time that
 * does exist, an hour on. A time that happens twice when clocks go back is the earlier of the two.
 */
export function wallTimeToInstant(date: string, time: string, timeZone: string): Date {
  try {
    return zonedInputToUtc(`${date}T${time}`, timeZone);
  } catch (error) {
    if (!(error instanceof InvalidLocalTimeError)) throw error;
    const later = timeToMinutes(time) + 60;
    const shiftedDate = later >= 24 * 60 ? addDays(date, 1) : date;
    return zonedInputToUtc(`${shiftedDate}T${minutesToTime(later % (24 * 60))}`, timeZone);
  }
}

/** The settings the plan needs, or null while the owner has not set week 1. */
export function settingsFromDto(dto: ScheduleSettingsDto): ScheduleSettings | null {
  if (dto.week1Start === null) return null;
  return {
    week1Start: dto.week1Start,
    breakStart: dto.breakStart,
    breakWeeks: dto.breakWeeks,
    times: dto.times,
  };
}
