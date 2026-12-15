import {
  InvalidLocalTimeError,
  schedulingProblems,
  startOfWeek,
  utcToZonedDate,
  zonedInputToUtc,
} from '@sp/contracts';
import type { ApprovalItemDto, PostDto, VariantDto } from '@sp/contracts';

export interface DayGroup {
  /** "YYYY-MM-DD", or null for posts with no planned day. */
  readonly date: string | null;
  readonly items: readonly ApprovalItemDto[];
}

export interface WeekGroup {
  /** The Monday of the week, or null for posts with no planned day. */
  readonly monday: string | null;
  /** The week number of the plan when the posts in it have one. */
  readonly planWeek: number | null;
  readonly days: readonly DayGroup[];
  readonly items: readonly ApprovalItemDto[];
}

/** The day a post is planned for: its planned date, or the day of its earliest planned time. */
export function plannedDayOf(item: ApprovalItemDto): string | null {
  if (item.post.plannedOn !== null) return item.post.plannedOn;
  const times = item.post.variants
    .map((variant) => variant.plannedAt)
    .filter((time): time is string => time !== null)
    .sort();
  const first = times[0];
  return first === undefined ? null : utcToZonedDate(first, item.workspaceTimezone);
}

/** Groups posts by week, then by day, in date order. Posts with no day come last. */
export function groupByWeekAndDay(items: readonly ApprovalItemDto[]): WeekGroup[] {
  const weeks = new Map<string, Map<string, ApprovalItemDto[]>>();
  for (const item of items) {
    const day = plannedDayOf(item);
    const weekKey = day === null ? '' : startOfWeek(day);
    const dayKey = day ?? '';
    const days = weeks.get(weekKey) ?? new Map<string, ApprovalItemDto[]>();
    days.set(dayKey, [...(days.get(dayKey) ?? []), item]);
    weeks.set(weekKey, days);
  }
  const keys = [...weeks.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a < b ? -1 : 1));
  return keys.map((key) => {
    const days = weeks.get(key) ?? new Map<string, ApprovalItemDto[]>();
    const dayKeys = [...days.keys()].sort((a, b) =>
      a === '' ? 1 : b === '' ? -1 : a < b ? -1 : 1,
    );
    const dayGroups = dayKeys.map((dayKey) => ({
      date: dayKey === '' ? null : dayKey,
      items: days.get(dayKey) ?? [],
    }));
    const all = dayGroups.flatMap((group) => group.items);
    return {
      monday: key === '' ? null : key,
      planWeek: all.find((item) => item.post.plannedWeek !== null)?.post.plannedWeek ?? null,
      days: dayGroups,
      items: all,
    };
  });
}

/** What a person has done to one account of a post on the approval page, before approving. */
export interface AccountChoice {
  /** Ticked accounts are scheduled when the post is approved. */
  readonly ticked: boolean;
  /** The time field, as "YYYY-MM-DDTHH:mm" in the workspace's zone. Empty means no time. */
  readonly time: string;
}

/** The instant a time field holds, or why it cannot. */
export function readTime(
  input: string,
  timeZone: string,
): { readonly at: Date } | { readonly problem: string } {
  if (input.trim() === '') return { problem: 'No time is planned. Choose a time.' };
  try {
    return { at: zonedInputToUtc(input, timeZone) };
  } catch (error) {
    if (error instanceof InvalidLocalTimeError) return { problem: error.message };
    throw error;
  }
}

/**
 * What would stop this account being scheduled if the post were approved now: no time, a time
 * that has passed, or a rule of the platform. The server checks again when it is approved.
 */
export function accountProblems(
  post: PostDto,
  variant: VariantDto,
  input: string,
  timeZone: string,
  now: Date,
): string[] {
  const problems: string[] = [];
  const time = readTime(input, timeZone);
  if ('problem' in time) problems.push(time.problem);
  else if (time.at.getTime() <= now.getTime()) problems.push('This time has passed.');
  problems.push(
    ...schedulingProblems(variant.platform, { caption: variant.caption }, post.media, post.format, {
      video: post.video,
      publishMode: variant.publishMode,
    }),
  );
  return problems;
}

/**
 * The post to show after `id` leaves the queue or is skipped: the next one, or the first when `id`
 * is the last. Undefined when no other post is left.
 */
export function nextInQueue(ids: readonly string[], id: string): string | undefined {
  const others = ids.filter((candidate) => candidate !== id);
  if (others.length === 0) return undefined;
  const index = ids.indexOf(id);
  if (index === -1) return others[0];
  return ids[index + 1] ?? others[0];
}

/** The post before `id` in the queue, or undefined at the start. */
export function previousInQueue(ids: readonly string[], id: string): string | undefined {
  const index = ids.indexOf(id);
  return index <= 0 ? undefined : ids[index - 1];
}

/** One short problem line per account for the one-at-a-time view, and whether a time fixes it. */
export interface QueueProblem {
  readonly text: string;
  /** True when choosing a time fixes it; false when the post itself must be edited. */
  readonly time: boolean;
}

/** `accountProblems`, in the short words of the one-at-a-time view. */
export function queueProblems(
  post: PostDto,
  variant: VariantDto,
  input: string,
  timeZone: string,
  now: Date,
): QueueProblem[] {
  const time = readTime(input, timeZone);
  const problems: QueueProblem[] = [];
  if ('problem' in time) {
    problems.push({ text: input.trim() === '' ? 'Choose a time.' : time.problem, time: true });
  } else if (time.at.getTime() <= now.getTime()) {
    problems.push({ text: 'This time has passed. Choose a new time.', time: true });
  }
  const content = accountProblems(post, variant, input, timeZone, now).filter(
    (text) => text !== 'This time has passed.' && !('problem' in time && text === time.problem),
  );
  return [...problems, ...content.map((text) => ({ text, time: false }))];
}
