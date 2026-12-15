import { isoWeekday, utcToZonedInput } from '@sp/contracts';
import { HANDLED_OUTSIDE_POSTED_LABEL, handledOutsideState } from '@sp/contracts';
import type { VariantStatus } from '@sp/contracts';

export const VARIANT_STATUS_LABELS: Readonly<Record<VariantStatus, string>> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  ready_to_post: 'Ready to post',
  publishing: 'Publishing',
  published: 'Published',
  failed: 'Failed',
  cancelled: 'Cancelled',
  deleted: 'Deleted',
};

/** What a post with no title is called. */
export const UNTITLED_POST = 'Untitled post';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "15 Jan 2027, 09:30 (Europe/London)": a UTC instant as wall-clock time in the given zone. */
export function formatInZone(instant: string, timeZone: string): string {
  const input = utcToZonedInput(instant, timeZone);
  const [date = '', time = ''] = input.split('T');
  const [year = '', month = '', day = ''] = date.split('-');
  const monthName = MONTHS[Number(month) - 1] ?? month;
  return `${Number(day)} ${monthName} ${year}, ${time} (${timeZone})`;
}

/** "Wed 16 Dec 2026, 09:00": a UTC instant as wall-clock time in the zone, without naming the zone. */
export function formatWhen(instant: string, timeZone: string): string {
  const [date = '', time = ''] = utcToZonedInput(instant, timeZone).split('T');
  return `${formatDay(date)}, ${time}`;
}

/** "15 Jan 2027": a UTC instant as a calendar date in UTC. Used where no workspace time zone applies. */
export function formatUtcDate(instant: string): string {
  const date = new Date(instant);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()] ?? ''} ${date.getUTCFullYear()}`;
}

const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "Tue 6 Jan 2099": a calendar date as day, date and month. */
export function formatDay(date: string): string {
  const [year = '', month = '', day = ''] = date.split('-');
  const weekday = WEEKDAY_SHORT[isoWeekday(date) - 1] ?? '';
  return `${weekday} ${Number(day)} ${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

/** "6 Jan 2099": a calendar date without the weekday. */
export function formatShortDate(date: string): string {
  const [year = '', month = '', day = ''] = date.split('-');
  return `${Number(day)} ${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

/** "Mon 14 Dec": a calendar date as weekday, day and month. */
export function formatDayShort(date: string): string {
  const [, month = '', day = ''] = date.split('-');
  const weekday = WEEKDAY_SHORT[isoWeekday(date) - 1] ?? '';
  return `${weekday} ${Number(day)} ${MONTHS[Number(month) - 1] ?? month}`;
}

/** "Mon 14 Dec to Sun 20 Dec 2026". The year is given once, or twice when the range spans two. */
export function formatDateRange(first: string, last: string): string {
  const firstYear = first.slice(0, 4);
  const lastYear = last.slice(0, 4);
  if (firstYear === lastYear)
    return `${formatDayShort(first)} to ${formatDayShort(last)} ${lastYear}`;
  return `${formatDayShort(first)} ${firstYear} to ${formatDayShort(last)} ${lastYear}`;
}

/** "14 Dec 2026, 12:05 UTC": a UTC instant with its time, for where no workspace time zone applies. */
export function formatUtcDateTime(instant: string): string {
  const date = new Date(instant);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${formatUtcDate(instant)}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

/** "under 1 second", "8 seconds" or "1 minute 12 seconds": how long something took. */
export function formatDuration(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000);
  if (milliseconds < 1000) return 'under 1 second';
  if (seconds < 60) return seconds === 1 ? '1 second' : `${seconds} seconds`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const minuteText = minutes === 1 ? '1 minute' : `${minutes} minutes`;
  return rest === 0 ? minuteText : `${minuteText} ${rest === 1 ? '1 second' : `${rest} seconds`}`;
}

/**
 * The short words for an account recorded as handled outside the app: "Posted by hand (from the
 * sheet)" once its time has come, "Scheduled outside the app" before. One state with a time is
 * enough, because the app does nothing at that time either way.
 */
export function handledOutsideLabel(publishedAt: string | null, now: Date = new Date()): string {
  return handledOutsideState(publishedAt, now) === 'posted'
    ? HANDLED_OUTSIDE_POSTED_LABEL
    : 'Scheduled outside the app';
}

/** The same with the time, such as "Scheduled outside the app for Mon 2 Mar 2099, 09:30". */
export function handledOutsideSentence(
  publishedAt: string | null,
  timeZone: string,
  now: Date = new Date(),
): string {
  if (publishedAt === null || handledOutsideState(publishedAt, now) === 'posted') {
    return handledOutsideLabel(publishedAt, now);
  }
  return `Scheduled outside the app for ${formatWhen(publishedAt, timeZone)}`;
}
