import { describe, expect, it } from 'vitest';
import { InvalidLocalTimeError, utcToZonedInput, zonedInputToUtc } from './time.js';

const LONDON = 'Europe/London';
const iso = (input: string, zone: string): string => zonedInputToUtc(input, zone).toISOString();

describe('zonedInputToUtc', () => {
  it('treats London winter time as UTC', () => {
    expect(iso('2027-01-15T09:30', LONDON)).toBe('2027-01-15T09:30:00.000Z');
  });

  it('treats London summer time as one hour ahead of UTC', () => {
    expect(iso('2027-07-15T09:30', LONDON)).toBe('2027-07-15T08:30:00.000Z');
  });

  it('handles the hours either side of the spring change (28 March 2027)', () => {
    expect(iso('2027-03-28T00:59', LONDON)).toBe('2027-03-28T00:59:00.000Z');
    expect(iso('2027-03-28T02:00', LONDON)).toBe('2027-03-28T01:00:00.000Z');
  });

  it('rejects a time skipped when the clocks go forward', () => {
    expect(() => zonedInputToUtc('2027-03-28T01:30', LONDON)).toThrow(InvalidLocalTimeError);
  });

  it('picks the first occurrence of a time repeated when the clocks go back (31 October 2027)', () => {
    expect(iso('2027-10-31T01:30', LONDON)).toBe('2027-10-31T00:30:00.000Z');
    expect(iso('2027-10-31T02:00', LONDON)).toBe('2027-10-31T02:00:00.000Z');
  });

  it('works for zones behind UTC and with half-hour offsets', () => {
    expect(iso('2027-01-15T09:30', 'America/New_York')).toBe('2027-01-15T14:30:00.000Z');
    expect(iso('2027-01-15T09:30', 'Asia/Kolkata')).toBe('2027-01-15T04:00:00.000Z');
  });

  it('crosses midnight correctly', () => {
    expect(iso('2027-07-01T00:15', LONDON)).toBe('2027-06-30T23:15:00.000Z');
  });

  it.each([
    '',
    '2027-01-15',
    '2027-01-15 09:30',
    '2027-13-01T09:30',
    '2027-02-30T09:30',
    '2027-01-15T24:00',
  ])('rejects %j', (input) => {
    expect(() => zonedInputToUtc(input, LONDON)).toThrow(InvalidLocalTimeError);
  });
});

describe('utcToZonedInput', () => {
  it('shows a UTC instant as London wall-clock time', () => {
    expect(utcToZonedInput('2027-07-15T08:30:00.000Z', LONDON)).toBe('2027-07-15T09:30');
    expect(utcToZonedInput('2027-01-15T09:30:00.000Z', LONDON)).toBe('2027-01-15T09:30');
  });

  it('round-trips every hour across both 2027 clock changes', () => {
    for (const start of ['2027-03-27T12:00:00Z', '2027-10-30T12:00:00Z']) {
      for (let hour = 0; hour < 36; hour += 1) {
        const instant = new Date(Date.parse(start) + hour * 3_600_000);
        const shown = utcToZonedInput(instant, LONDON);
        const back = zonedInputToUtc(shown, LONDON);
        // The repeated hour maps back to its first occurrence, one hour earlier.
        const difference = instant.getTime() - back.getTime();
        expect([0, 3_600_000]).toContain(difference);
        expect(utcToZonedInput(back, LONDON)).toBe(shown);
      }
    }
  });
});

describe('calendar dates', () => {
  it('adds days across months, years and leap days', async () => {
    const { addDays } = await import('./time.js');
    expect(addDays('2027-01-31', 1)).toBe('2027-02-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-03-27', 2)).toBe('2027-03-29');
  });

  it('adds months, clamping to the end of a shorter month', async () => {
    const { addMonths } = await import('./time.js');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2027-12-15', 1)).toBe('2028-01-15');
    expect(addMonths('2027-03-31', -1)).toBe('2027-02-28');
  });

  it('starts weeks on Monday', async () => {
    const { startOfWeek, weekDates, isoWeekday } = await import('./time.js');
    // 14 December 2026 is a Monday.
    expect(isoWeekday('2026-12-14')).toBe(1);
    expect(isoWeekday('2026-12-20')).toBe(7);
    expect(startOfWeek('2026-12-20')).toBe('2026-12-14');
    expect(startOfWeek('2026-12-14')).toBe('2026-12-14');
    expect(weekDates('2026-12-16')).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ]);
  });

  it('lays out a month as whole weeks', async () => {
    const { monthGridDates } = await import('./time.js');
    const december = monthGridDates('2026-12-14');
    expect(december[0]).toBe('2026-11-30');
    expect(december.at(-1)).toBe('2027-01-03');
    expect(december).toHaveLength(35);
    // February 2027 starts on a Monday and ends on a Sunday: exactly four weeks.
    expect(monthGridDates('2027-02-10')).toHaveLength(28);
    // A month that touches six weeks.
    expect(monthGridDates('2027-05-01')).toHaveLength(42);
  });

  it('places an instant on the right date for the zone', async () => {
    const { utcToZonedDate } = await import('./time.js');
    // 23:30 UTC in July is already the next day in London.
    expect(utcToZonedDate('2027-07-01T23:30:00Z', LONDON)).toBe('2027-07-02');
    expect(utcToZonedDate('2027-01-01T23:30:00Z', LONDON)).toBe('2027-01-01');
    expect(utcToZonedDate('2027-01-01T02:00:00Z', 'America/New_York')).toBe('2026-12-31');
  });

  it('bounds a day by its real length, including the short and long clock-change days', async () => {
    const { zonedDateRange } = await import('./time.js');
    const hours = (first: string, last: string): number => {
      const { from, to } = zonedDateRange(first, last, LONDON);
      return (to.getTime() - from.getTime()) / 3_600_000;
    };
    expect(hours('2027-01-15', '2027-01-15')).toBe(24);
    expect(hours('2027-03-28', '2027-03-28')).toBe(23);
    expect(hours('2027-10-31', '2027-10-31')).toBe(25);
    expect(zonedDateRange('2027-07-01', '2027-07-01', LONDON).from.toISOString()).toBe(
      '2027-06-30T23:00:00.000Z',
    );
  });

  it('starts the day at the first time that exists when midnight is skipped', async () => {
    const { startOfZonedDay } = await import('./time.js');
    // Clocks in Beirut went from 00:00 straight to 01:00 on 26 March 2023.
    expect(startOfZonedDay('2023-03-26', 'Asia/Beirut').toISOString()).toBe(
      '2023-03-25T22:00:00.000Z',
    );
  });

  it('rejects dates that do not exist', async () => {
    const { isCalendarDate, addDays } = await import('./time.js');
    expect(isCalendarDate('2027-02-30')).toBe(false);
    expect(isCalendarDate('27-02-01')).toBe(false);
    expect(isCalendarDate('2027-02-01')).toBe(true);
    expect(() => addDays('nope', 1)).toThrow(InvalidLocalTimeError);
  });
});
