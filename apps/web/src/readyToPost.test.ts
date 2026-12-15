import { describe, expect, it } from 'vitest';
import { overdueText } from './readyToPost.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');

describe('overdueText', () => {
  it('says how late an item is in hours or days', () => {
    expect(overdueText('2026-12-15T11:30:00Z', NOW)).toBe('Overdue by less than 1 hour');
    expect(overdueText('2026-12-15T11:00:00Z', NOW)).toBe('Overdue by 1 hour');
    expect(overdueText('2026-12-15T07:00:00Z', NOW)).toBe('Overdue by 5 hours');
    expect(overdueText('2026-12-14T11:00:00Z', NOW)).toBe('Overdue by 1 day');
    expect(overdueText('2026-12-09T12:00:00Z', NOW)).toBe('Overdue by 6 days');
  });

  it('says nothing for an item that is not late yet', () => {
    expect(overdueText('2026-12-15T12:00:00Z', NOW)).toBeNull();
    expect(overdueText('2026-12-16T12:00:00Z', NOW)).toBeNull();
  });
});
