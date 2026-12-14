import { isoWeekday, utcToZonedInput } from '@sp/contracts';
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "15 Jan 2027, 09:30 (Europe/London)": a UTC instant as wall-clock time in the given zone. */
export function formatInZone(instant: string, timeZone: string): string {
  const input = utcToZonedInput(instant, timeZone);
  const [date = '', time = ''] = input.split('T');
  const [year = '', month = '', day = ''] = date.split('-');
  const monthName = MONTHS[Number(month) - 1] ?? month;
  return `${Number(day)} ${monthName} ${year}, ${time} (${timeZone})`;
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
