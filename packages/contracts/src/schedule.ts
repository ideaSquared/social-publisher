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

export interface SlotRule {
  /** The first post of the day on this group goes out at this time ("HH:mm", workspace time). */
  readonly firstTime: string;
  /** Each further post on the same day and group goes out this many minutes after the one before. */
  readonly gapMinutes: number;
}

/**
 * The defaults. LinkedIn, X, Facebook with Instagram, and TikTok are the times in the owner's
 * planning sheet. YouTube and Discord are not in the sheet: YouTube is a late-afternoon slot with
 * a long gap, because it is rarely more than one post a day, and Discord is an evening slot with
 * a short gap.
 */
export const DEFAULT_SLOT_RULES: Readonly<Record<SlotGroup, SlotRule>> = {
  linkedin: { firstTime: '08:00', gapMinutes: 180 },
  x: { firstTime: '12:30', gapMinutes: 180 },
  meta: { firstTime: '12:00', gapMinutes: 180 },
  tiktok: { firstTime: '17:00', gapMinutes: 120 },
  youtube: { firstTime: '16:00', gapMinutes: 180 },
  discord: { firstTime: '19:00', gapMinutes: 60 },
};

export interface ScheduleSettings {
  /** The Monday that week 1 starts on. */
  readonly week1Start: string;
  /** The Monday the break starts on, or null for no break. */
  readonly breakStart: string | null;
  /** How many whole weeks the break lasts. Zero when there is no break. */
  readonly breakWeeks: number;
  readonly slots: Readonly<Record<SlotGroup, SlotRule>>;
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
export const MAX_GAP_MINUTES = 12 * 60;
export const MAX_PLANNED_WEEK = 520;

const slotRuleSchema = z.object({
  firstTime: z.string().refine(isTimeOfDay, 'Use a time such as 08:00.'),
  gapMinutes: z.number().int().min(15, 'At least 15 minutes.').max(MAX_GAP_MINUTES),
});

/** What the settings page saves. `breakStart` and `breakWeeks` go together. */
export const scheduleSettingsRequestSchema = z
  .object({
    week1Start: mondaySchema,
    breakStart: mondaySchema.nullable(),
    breakWeeks: z.number().int().min(0).max(MAX_BREAK_WEEKS),
    slots: z.object(
      Object.fromEntries(SLOT_GROUPS.map((group) => [group, slotRuleSchema])) as Record<
        SlotGroup,
        typeof slotRuleSchema
      >,
    ),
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
  readonly slots: Readonly<Record<SlotGroup, SlotRule>>;
  /** False while nothing has been saved: the slots are the defaults and week 1 is unknown. */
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
export function plannedDateOf(slot: PlannedSlot, settings: ScheduleSettings): string {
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
export function dayInPlan(date: string, settings: ScheduleSettings): DayInPlan {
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

function minutesOf(time: string): number {
  const [hours = '0', minutes = '0'] = time.split(':');
  return Number(hours) * 60 + Number(minutes);
}

function timeOfMinutes(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * The wall-clock time of the post at `position` (0 is first) in a group on one day:
 * the first time, then one gap later for each place after it. Positions that run past midnight
 * carry into the next day, so the day is returned too.
 */
export function slotWallTime(
  date: string,
  rule: SlotRule,
  position: number,
): { readonly date: string; readonly time: string } {
  const total = minutesOf(rule.firstTime) + position * rule.gapMinutes;
  const dayShift = Math.floor(total / (24 * 60));
  return { date: addDays(date, dayShift), time: timeOfMinutes(total % (24 * 60)) };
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
    const shifted = slotWallTime(date, { firstTime: time, gapMinutes: 60 }, 1);
    return zonedInputToUtc(`${shifted.date}T${shifted.time}`, timeZone);
  }
}

export interface SlotInput {
  readonly planned: PlannedSlot;
  readonly platform: Platform;
  /**
   * Zero for the first post on that day and group among the workspace's posts, one for the
   * second, and so on. See `assignSlotPositions`.
   */
  readonly position: number;
  readonly settings: ScheduleSettings;
  readonly timeZone: string;
}

/** When a post goes to a platform: the one function the rest of the app asks. */
export function computeSlot(input: SlotInput): Date {
  const date = plannedDateOf(input.planned, input.settings);
  const rule = input.settings.slots[slotGroupOf(input.platform)];
  const wall = slotWallTime(date, rule, input.position);
  return wallTimeToInstant(wall.date, wall.time, input.timeZone);
}

export interface PositionedPost {
  /** Any key that tells posts apart. */
  readonly key: string;
  readonly planned: PlannedSlot;
  readonly platforms: readonly Platform[];
}

/**
 * Positions for a set of posts, in the order the posts are given: the first post on a day that
 * goes to a group is position 0 in that group, the next is 1. A post counts once per group, so a
 * post going to both Facebook and Instagram takes one place in their shared slot, and gets the
 * same time on both. Returns `key -> group -> position`.
 */
export function assignSlotPositions(
  posts: readonly PositionedPost[],
  settings: ScheduleSettings,
): Map<string, Map<SlotGroup, number>> {
  const used = new Map<string, number>();
  const result = new Map<string, Map<SlotGroup, number>>();
  for (const post of posts) {
    const date = plannedDateOf(post.planned, settings);
    const positions = new Map<SlotGroup, number>();
    for (const platform of post.platforms) {
      const group = slotGroupOf(platform);
      if (positions.has(group)) continue;
      const counter = `${date}|${group}`;
      const position = used.get(counter) ?? 0;
      used.set(counter, position + 1);
      positions.set(group, position);
    }
    result.set(post.key, positions);
  }
  return result;
}

/** The time of each platform of one post, given its positions. Facebook and Instagram match. */
export function computeSlotsForPost(
  post: PositionedPost,
  positions: ReadonlyMap<SlotGroup, number>,
  settings: ScheduleSettings,
  timeZone: string,
): Map<Platform, Date> {
  const times = new Map<Platform, Date>();
  for (const platform of post.platforms) {
    times.set(
      platform,
      computeSlot({
        planned: post.planned,
        platform,
        position: positions.get(slotGroupOf(platform)) ?? 0,
        settings,
        timeZone,
      }),
    );
  }
  return times;
}

/** The settings a workspace uses before it saves any: the default slots, and no week 1 yet. */
export function settingsFromDto(dto: ScheduleSettingsDto): ScheduleSettings | null {
  if (dto.week1Start === null) return null;
  return {
    week1Start: dto.week1Start,
    breakStart: dto.breakStart,
    breakWeeks: dto.breakWeeks,
    slots: dto.slots,
  };
}

/**
 * The first slot of a platform's group after `after` that none of `taken` uses, looking up to
 * `maxDays` days ahead. A slot is the group's first time plus whole gaps, up to `perDay` a day and
 * never past midnight.
 * `taken` holds instants (milliseconds) already used by other posts on the same group.
 */
export function nextFreeSlot(options: {
  readonly platform: Platform;
  readonly after: Date;
  readonly taken: ReadonlySet<number>;
  readonly slots: Readonly<Record<SlotGroup, SlotRule>>;
  readonly timeZone: string;
  readonly perDay?: number;
  readonly maxDays?: number;
}): Date | null {
  const rule = options.slots[slotGroupOf(options.platform)];
  const perDay = options.perDay ?? 8;
  const maxDays = options.maxDays ?? 60;
  const todayLocal = new Intl.DateTimeFormat('en-CA', {
    timeZone: options.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(options.after);
  for (let day = 0; day < maxDays; day += 1) {
    const date = addDays(todayLocal, day);
    for (let position = 0; position < perDay; position += 1) {
      const wall = slotWallTime(date, rule, position);
      // A position that runs past midnight is not a slot: the next day starts at its first time.
      if (wall.date !== date) break;
      const instant = wallTimeToInstant(wall.date, wall.time, options.timeZone);
      if (instant.getTime() > options.after.getTime() && !options.taken.has(instant.getTime())) {
        return instant;
      }
    }
  }
  return null;
}
