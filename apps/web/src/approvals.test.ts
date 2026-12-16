import { describe, expect, it } from 'vitest';
import { accountProblems, groupByWeekAndDay, plannedDayOf, readTime } from './approvals.js';
import { approvalItemDto, mediaDto, postDto, variantDto } from './test/mockApi.js';

const item = (
  id: string,
  plannedOn: string | null,
  plannedWeek: number | null = null,
  plannedAt: string | null = null,
) =>
  approvalItemDto({
    post: {
      id,
      plannedOn,
      plannedWeek,
      variants: [variantDto({ id: `${id}-v`, status: 'draft', plannedAt })],
    },
  });

describe('grouping posts for approval', () => {
  it('groups by week and then day, in date order, with unplanned posts last', () => {
    const groups = groupByWeekAndDay([
      item('later-week', '2099-01-14', 2),
      item('none', null),
      item('tue-b', '2099-01-06', 1),
      item('mon', '2099-01-05', 1),
      item('tue-a', '2099-01-06', 1),
    ]);
    expect(groups.map((group) => group.monday)).toEqual(['2099-01-05', '2099-01-12', null]);
    expect(groups[0]?.planWeek).toBe(1);
    expect(groups[0]?.days.map((day) => day.date)).toEqual(['2099-01-05', '2099-01-06']);
    expect(groups[0]?.days[1]?.items.map((entry) => entry.post.id)).toEqual(['tue-b', 'tue-a']);
    expect(groups[1]?.planWeek).toBe(2);
    expect(groups[2]?.days[0]?.date).toBeNull();
  });

  it('uses the day of the earliest planned time for a post with no planned day', () => {
    const entry = item('timed', null, null, '2099-03-10T23:30:00.000Z');
    expect(plannedDayOf(entry)).toBe('2099-03-10');
    // 23:30 UTC on 30 June is already 1 July in London.
    expect(plannedDayOf(item('summer', null, null, '2099-06-30T23:30:00.000Z'))).toBe('2099-07-01');
    expect(plannedDayOf(item('nothing', null))).toBeNull();
  });
});

describe('reading a time field', () => {
  it('reads London time as an instant, and says what is wrong otherwise', () => {
    const read = readTime('2099-07-01T09:30', 'Europe/London');
    expect('at' in read && read.at.toISOString()).toBe('2099-07-01T08:30:00.000Z');
    expect(readTime('', 'Europe/London')).toEqual({
      problem: 'No time is planned. Choose a time.',
    });
    const skipped = readTime('2099-03-29T01:30', 'Europe/London');
    expect('problem' in skipped && skipped.problem).toContain('clocks go forward');
  });
});

describe('what stops an account being scheduled', () => {
  const now = new Date('2099-01-01T00:00:00.000Z');
  const post = postDto({ media: [] });

  it('is nothing for a good time and caption', () => {
    const variant = variantDto({ platform: 'x', handle: 'a', caption: 'Hello' });
    expect(accountProblems(post, variant, '2099-02-01T09:00', 'Europe/London', now)).toEqual([]);
  });

  it('names a time that has passed and a platform rule, but not a missing time', () => {
    const variant = variantDto({ platform: 'x', handle: 'a', caption: 'x'.repeat(300) });
    // No time is fine: the server puts the account in the next free slot.
    expect(accountProblems(post, variant, '', 'Europe/London', now)).toEqual([
      'The caption is 300 characters. X allows 280.',
    ]);
    expect(
      accountProblems(
        post,
        variantDto({ platform: 'x' }),
        '2098-12-31T09:00',
        'Europe/London',
        now,
      ),
    ).toEqual(['This time has passed.']);
  });

  it('asks for an Instagram image unless the post is a carousel or video', () => {
    const variant = variantDto({ platform: 'instagram', caption: 'Hi' });
    expect(accountProblems(post, variant, '2099-02-01T09:00', 'Europe/London', now)).toEqual([
      'Instagram posts need an image.',
    ]);
    expect(
      accountProblems(
        postDto({ format: 'carousel' }),
        variant,
        '2099-02-01T09:00',
        'Europe/London',
        now,
      ),
    ).toEqual([]);
    expect(
      accountProblems(
        postDto({ media: [mediaDto()] }),
        variant,
        '2099-02-01T09:00',
        'Europe/London',
        now,
      ),
    ).toEqual([]);
  });
});
