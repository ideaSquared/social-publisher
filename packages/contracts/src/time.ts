/**
 * Converts between a UTC instant and the wall-clock time in a named time zone, in the
 * "YYYY-MM-DDTHH:mm" form that <input type="datetime-local"> uses.
 *
 * Times are stored in UTC and shown in the workspace's zone (Europe/London by default),
 * whatever zone the browser is in. That needs explicit conversion, including on the two
 * days a year when the clocks change.
 */

const INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export class InvalidLocalTimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidLocalTimeError';
  }
}

interface Fields {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function fieldsInZone(instant: Date, timeZone: string): Fields {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(instant)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    year: parts['year'] ?? 0,
    month: parts['month'] ?? 0,
    day: parts['day'] ?? 0,
    hour: parts['hour'] ?? 0,
    minute: parts['minute'] ?? 0,
  };
}

const asUtcMs = (f: Fields): number => Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute);

const pad = (value: number, length = 2): string => String(value).padStart(length, '0');

function toInput(f: Fields): string {
  return `${pad(f.year, 4)}-${pad(f.month)}-${pad(f.day)}T${pad(f.hour)}:${pad(f.minute)}`;
}

/** The wall-clock time in `timeZone` at the given instant, as "YYYY-MM-DDTHH:mm". */
export function utcToZonedInput(instant: Date | string, timeZone: string): string {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  if (Number.isNaN(date.getTime())) throw new InvalidLocalTimeError('That is not a valid time.');
  return toInput(fieldsInZone(date, timeZone));
}

/**
 * The instant at which clocks in `timeZone` show the given wall-clock time.
 *
 * - A time skipped when clocks go forward (01:30 on the last Sunday of March in London)
 *   does not exist, and is rejected.
 * - A time that happens twice when clocks go back (01:30 on the last Sunday of October in
 *   London) resolves to the first of the two.
 */
export function zonedInputToUtc(input: string, timeZone: string): Date {
  const match = INPUT_PATTERN.exec(input);
  if (match === null) throw new InvalidLocalTimeError('Enter a date and a time.');
  const wanted: Fields = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
  };
  const wantedMs = asUtcMs(wanted);
  if (toInput(fieldsInZone(new Date(wantedMs), 'UTC')) !== input) {
    throw new InvalidLocalTimeError('That date does not exist.');
  }

  // The zone's offset at an instant: how far its wall clock is ahead of UTC.
  const offsetAt = (ms: number): number => asUtcMs(fieldsInZone(new Date(ms), timeZone)) - ms;

  // Offsets just before and after cover both sides of any clock change near the time.
  const DAY = 24 * 60 * 60 * 1000;
  const candidates = [offsetAt(wantedMs - DAY), offsetAt(wantedMs + DAY)]
    .map((offset) => wantedMs - offset)
    .filter((ms) => asUtcMs(fieldsInZone(new Date(ms), timeZone)) === wantedMs);
  if (candidates.length === 0) {
    throw new InvalidLocalTimeError(
      'That time does not exist on that day, because the clocks go forward.',
    );
  }
  return new Date(Math.min(...candidates));
}

// ---------- Calendar dates ----------
//
// A calendar date is a "YYYY-MM-DD" string with no time and no zone. Which instants fall
// on it depends on the time zone the calendar is shown in.

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function dateToUtcMs(date: string): number {
  const match = DATE_PATTERN.exec(date);
  if (match === null) throw new InvalidLocalTimeError('That is not a valid date.');
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== date) {
    throw new InvalidLocalTimeError('That date does not exist.');
  }
  return ms;
}

export function isCalendarDate(value: string): boolean {
  try {
    dateToUtcMs(value);
    return true;
  } catch {
    return false;
  }
}

/** How many days from the first date to the second. Negative when the second is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((dateToUtcMs(to) - dateToUtcMs(from)) / DAY_MS);
}

/** The date `days` after the given one. Negative moves back. */
export function addDays(date: string, days: number): string {
  return new Date(dateToUtcMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The same day of the month `months` later, clamped to the end of a shorter month. */
export function addMonths(date: string, months: number): string {
  const ms = dateToUtcMs(date);
  const source = new Date(ms);
  const target = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth() + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(source.getUTCDate(), lastDay));
  return target.toISOString().slice(0, 10);
}

/** 1 for Monday to 7 for Sunday. */
export function isoWeekday(date: string): number {
  const day = new Date(dateToUtcMs(date)).getUTCDay();
  return day === 0 ? 7 : day;
}

/** The Monday of the week that contains the date. Weeks run Monday to Sunday. */
export function startOfWeek(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

/** The seven dates of the week that contains the date, Monday first. */
export function weekDates(date: string): string[] {
  const monday = startOfWeek(date);
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

/**
 * The dates shown on a month calendar for the month that contains the date: whole weeks,
 * Monday first, so the first and last rows may include days of the neighbouring months.
 */
export function monthGridDates(date: string): string[] {
  const first = `${date.slice(0, 8)}01`;
  const last = addDays(addMonths(first, 1), -1);
  const start = startOfWeek(first);
  const end = addDays(startOfWeek(last), 6);
  const count = Math.round((dateToUtcMs(end) - dateToUtcMs(start)) / DAY_MS) + 1;
  return Array.from({ length: count }, (_, index) => addDays(start, index));
}

/** The calendar date in `timeZone` at the given instant. */
export function utcToZonedDate(instant: Date | string, timeZone: string): string {
  return utcToZonedInput(instant, timeZone).slice(0, 10);
}

/**
 * The instant at which the date begins in `timeZone`. In the rare zones where a clock
 * change skips midnight, the day begins at the first time that exists.
 */
export function startOfZonedDay(date: string, timeZone: string): Date {
  dateToUtcMs(date);
  for (const time of ['00:00', '00:30', '01:00', '01:30', '02:00']) {
    try {
      return zonedInputToUtc(`${date}T${time}`, timeZone);
    } catch (error) {
      if (!(error instanceof InvalidLocalTimeError)) throw error;
    }
  }
  throw new InvalidLocalTimeError('That date does not exist in that time zone.');
}

/**
 * The instants that bound a run of dates in `timeZone`: from the start of the first date
 * up to, but not including, the start of the day after the last.
 */
export function zonedDateRange(
  firstDate: string,
  lastDate: string,
  timeZone: string,
): { readonly from: Date; readonly to: Date } {
  return {
    from: startOfZonedDay(firstDate, timeZone),
    to: startOfZonedDay(addDays(lastDate, 1), timeZone),
  };
}
