import { describe, expect, it } from 'vitest';
import {
  countDays,
  daysBetween,
  describeSummary,
  groupEntriesByPost,
  groupRowsByDay,
  summariseStatuses,
} from './thisWeek.js';
import { calendarEntryDto } from './test/mockApi.js';

describe('summariseStatuses', () => {
  it('gives the one status when every account has it', () => {
    const summary = summariseStatuses(['scheduled', 'scheduled', 'scheduled']);
    expect(summary).toEqual({ status: 'scheduled', total: 3, matching: 3, mixed: false });
    expect(describeSummary(summary)).toBe('Scheduled');
  });

  it('gives the most urgent status and how many accounts have it when they differ', () => {
    const summary = summariseStatuses(['scheduled', 'failed', 'scheduled', 'scheduled']);
    expect(summary).toEqual({ status: 'failed', total: 4, matching: 1, mixed: true });
    expect(describeSummary(summary)).toBe('Failed, 1 of 4 accounts');
    expect(
      describeSummary(
        summariseStatuses(['ready_to_post', 'ready_to_post', 'scheduled', 'published']),
      ),
    ).toBe('Ready to post, 2 of 4 accounts');
  });

  it('orders urgency: failed, ready to post, publishing, scheduled, draft, published, cancelled, deleted', () => {
    const order = [
      'failed',
      'ready_to_post',
      'publishing',
      'scheduled',
      'draft',
      'published',
      'cancelled',
      'deleted',
    ] as const;
    for (let index = 0; index < order.length - 1; index += 1) {
      const rest = order.slice(index);
      expect(summariseStatuses([...rest].reverse()).status).toBe(order[index]);
    }
  });

  it('has no "of" for a post with one account', () => {
    expect(describeSummary(summariseStatuses(['failed']))).toBe('Failed');
  });
});

describe('groupEntriesByPost', () => {
  const entries = [
    calendarEntryDto({
      variantId: 'v1',
      postId: 'p1',
      platform: 'instagram',
      status: 'scheduled',
      at: '2026-12-16T09:00:00.000Z',
      title: 'One',
    }),
    calendarEntryDto({
      variantId: 'v2',
      postId: 'p1',
      platform: 'x',
      status: 'failed',
      at: '2026-12-16T09:30:00.000Z',
      title: 'One',
    }),
    calendarEntryDto({
      variantId: 'v3',
      postId: 'p1',
      platform: 'instagram',
      status: 'scheduled',
      at: '2026-12-16T09:00:00.000Z',
      title: 'One',
    }),
    calendarEntryDto({
      variantId: 'v4',
      postId: 'p2',
      platform: 'linkedin',
      status: 'scheduled',
      at: '2026-12-15T08:00:00.000Z',
      title: '',
      captionPreview: 'Caption start',
    }),
    calendarEntryDto({
      variantId: 'v5',
      postId: 'p3',
      status: 'draft',
      at: '2026-12-17T08:00:00.000Z',
      approvalState: 'awaiting_approval',
      title: '',
      captionPreview: '',
    }),
  ];

  it('makes one row per post, earliest first', () => {
    const rows = groupEntriesByPost(entries);
    expect(rows.map((row) => row.postId)).toEqual(['p2', 'p1', 'p3']);
  });

  it('puts a post at its earliest time and lists the other times', () => {
    const row = groupEntriesByPost(entries).find((item) => item.postId === 'p1');
    expect(row?.at).toBe('2026-12-16T09:00:00.000Z');
    expect(row?.otherTimes).toEqual(['2026-12-16T09:30:00.000Z']);
    expect(row?.accounts).toBe(3);
  });

  it('lists each platform once, in the order it first appears', () => {
    expect(groupEntriesByPost(entries).find((item) => item.postId === 'p1')?.platforms).toEqual([
      'instagram',
      'x',
    ]);
  });

  it('builds one status summary from the accounts', () => {
    const row = groupEntriesByPost(entries).find((item) => item.postId === 'p1');
    expect(row && describeSummary(row.summary)).toBe('Failed, 1 of 3 accounts');
  });

  it('names a post by its title, then its caption, then as untitled', () => {
    const rows = groupEntriesByPost(entries);
    expect(rows.find((row) => row.postId === 'p1')?.label).toBe('One');
    expect(rows.find((row) => row.postId === 'p2')?.label).toBe('Caption start');
    expect(rows.find((row) => row.postId === 'p3')?.label).toBe('Untitled post');
  });

  it('notes a post waiting for approval', () => {
    const rows = groupEntriesByPost(entries);
    expect(rows.find((row) => row.postId === 'p3')?.awaitingApproval).toBe(true);
    expect(rows.find((row) => row.postId === 'p1')?.awaitingApproval).toBe(false);
  });
});

describe('groupRowsByDay', () => {
  const dates = ['2026-12-14', '2026-12-15', '2026-12-16'];

  it('lists every date, with an empty list for a day with nothing', () => {
    const rows = groupEntriesByPost([
      calendarEntryDto({ postId: 'p1', at: '2026-12-16T09:00:00.000Z' }),
    ]);
    const byDay = groupRowsByDay(rows, dates, 'Europe/London');
    expect([...byDay.keys()]).toEqual(dates);
    expect(byDay.get('2026-12-14')).toEqual([]);
    expect(byDay.get('2026-12-16')?.map((row) => row.postId)).toEqual(['p1']);
  });

  it('uses the day in the zone, not in UTC', () => {
    const rows = groupEntriesByPost([
      calendarEntryDto({ postId: 'p1', at: '2026-12-15T02:30:00.000Z' }),
    ]);
    expect(groupRowsByDay(rows, dates, 'America/New_York').get('2026-12-14')?.length).toBe(1);
    expect(groupRowsByDay(rows, dates, 'Europe/London').get('2026-12-15')?.length).toBe(1);
  });

  it('ignores a row outside the dates', () => {
    const rows = groupEntriesByPost([
      calendarEntryDto({ postId: 'p1', at: '2026-12-30T09:00:00.000Z' }),
    ]);
    const byDay = groupRowsByDay(rows, dates, 'Europe/London');
    expect([...byDay.values()].flat()).toEqual([]);
  });
});

describe('days', () => {
  it('counts the days between two dates, and words them', () => {
    expect(daysBetween('2026-12-09', '2026-12-14')).toBe(5);
    expect(daysBetween('2026-12-14', '2026-12-14')).toBe(0);
    expect(daysBetween('2026-12-16', '2026-12-14')).toBe(-2);
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
    expect(countDays(1)).toBe('1 day');
    expect(countDays(5)).toBe('5 days');
  });
});
