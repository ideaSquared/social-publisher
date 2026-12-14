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
