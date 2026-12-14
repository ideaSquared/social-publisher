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
