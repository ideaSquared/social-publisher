import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import {
  CAMPAIGN_PACINGS,
  CAMPAIGN_PACING_DESCRIPTIONS,
  CAMPAIGN_PACING_LABELS,
  MAX_CAMPAIGN_DAYS,
  campaignPeriodInfo,
  createCampaignRequestSchema,
  describeCampaignPeriod,
  effectiveCampaignStatus,
  periodPosition,
  resolveCampaignPeriod,
  updateCampaignRequestSchema,
} from './index.js';
import type { CampaignStatus } from './index.js';

describe('effective campaign status', () => {
  it('is the stored note for a campaign without dates', () => {
    for (const stored of ['planned', 'active', 'paused', 'finished'] as const) {
      expect(effectiveCampaignStatus(stored, null, null, '2026-06-15')).toBe(stored);
    }
  });

  // The period is 10 to 20 June 2026, inclusive.
  const at = (stored: CampaignStatus, today: string) =>
    effectiveCampaignStatus(stored, '2026-06-10', '2026-06-20', today);

  it.each([
    ['planned', '2026-06-09', 'planned'],
    ['active', '2026-06-09', 'planned'],
    ['planned', '2026-06-10', 'active'],
    ['planned', '2026-06-15', 'active'],
    ['active', '2026-06-20', 'active'],
    ['active', '2026-06-21', 'finished'],
    ['planned', '2026-06-21', 'finished'],
  ] as const)('stored %s on %s is %s', (stored, today, expected) => {
    expect(at(stored, today)).toBe(expected);
  });

  it('keeps a pause while the period is not over, whatever the dates say', () => {
    expect(at('paused', '2026-06-09')).toBe('paused');
    expect(at('paused', '2026-06-10')).toBe('paused');
    expect(at('paused', '2026-06-20')).toBe('paused');
  });

  it('finishes a paused campaign after its end date', () => {
    expect(at('paused', '2026-06-21')).toBe('finished');
  });

  it('treats a stored finished as planned or active until the dates say otherwise', () => {
    expect(at('finished', '2026-06-12')).toBe('active');
  });

  it('works for a one-day campaign', () => {
    expect(effectiveCampaignStatus('planned', '2026-06-10', '2026-06-10', '2026-06-10')).toBe(
      'active',
    );
    expect(effectiveCampaignStatus('planned', '2026-06-10', '2026-06-10', '2026-06-11')).toBe(
      'finished',
    );
  });
});

describe('the period in effect', () => {
  const undated = { status: 'planned' as const, startDate: null, endDate: null };
  const out = (date: string) => ({ dates: [date], pending: [] });
  const toGo = (date: string) => ({ dates: [date], pending: [date] });
  const today = '2026-12-15';

  it('is finished when every post went out before today', () => {
    expect(resolveCampaignPeriod(undated, [out('2026-11-02'), out('2026-11-20')], today)).toEqual({
      status: 'finished',
      periodSource: 'from_posts',
      period: { startDate: '2026-11-02', endDate: '2026-11-20' },
      stillToGo: 0,
    });
  });

  it('is active with posts out in the past and posts still to go later', () => {
    const state = resolveCampaignPeriod(undated, [out('2026-12-01'), toGo('2027-01-05')], today);
    expect(state.status).toBe('active');
    expect(state.period).toEqual({ startDate: '2026-12-01', endDate: '2027-01-05' });
  });

  it('is planned when every post is still to come', () => {
    expect(
      resolveCampaignPeriod(undated, [toGo('2027-01-10'), toGo('2027-02-01')], today).status,
    ).toBe('planned');
  });

  it('keeps the stored status when no post has a date', () => {
    expect(resolveCampaignPeriod(undated, [{ dates: [], pending: [] }], today)).toEqual({
      status: 'planned',
      periodSource: 'none',
      period: null,
      stillToGo: 0,
    });
    expect(resolveCampaignPeriod({ ...undated, status: 'active' }, [], today).status).toBe(
      'active',
    );
  });

  it('keeps a pause until the period from the posts is over', () => {
    const paused = { ...undated, status: 'paused' as const };
    expect(
      resolveCampaignPeriod(paused, [out('2026-12-01'), toGo('2026-12-20')], today).status,
    ).toBe('paused');
    expect(resolveCampaignPeriod(paused, [out('2026-12-01')], today).status).toBe('finished');
  });

  it('uses the campaign own dates over the dates of its posts', () => {
    const own = { status: 'planned' as const, startDate: '2027-03-01', endDate: '2027-03-31' };
    expect(resolveCampaignPeriod(own, [out('2026-11-02')], today)).toEqual({
      status: 'planned',
      periodSource: 'set',
      period: { startDate: '2027-03-01', endDate: '2027-03-31' },
      stillToGo: 0,
    });
  });

  it('stays active after the end date while posts are still to go out today or later', () => {
    const own = { status: 'planned' as const, startDate: '2026-11-01', endDate: '2026-11-30' };
    const posts = [out('2026-11-10'), toGo('2026-12-15'), toGo('2026-12-01')];
    expect(resolveCampaignPeriod(own, posts, today)).toMatchObject({
      status: 'active',
      stillToGo: 1,
    });
    expect(resolveCampaignPeriod({ ...own, status: 'paused' }, posts, today).status).toBe('paused');
    expect(
      resolveCampaignPeriod(own, [out('2026-11-10'), toGo('2026-12-01')], today),
    ).toMatchObject({ status: 'finished', stillToGo: 0 });
  });
});

describe('campaign period info', () => {
  it('counts the days inclusively', () => {
    expect(campaignPeriodInfo('2026-06-10', '2026-06-10', '2026-06-10').totalDays).toBe(1);
    expect(campaignPeriodInfo('2026-06-01', '2026-06-21', '2026-06-10').totalDays).toBe(21);
  });

  it('counts across a year end and a leap day', () => {
    expect(campaignPeriodInfo('2026-12-30', '2027-01-02', '2026-12-30').totalDays).toBe(4);
    expect(campaignPeriodInfo('2028-02-28', '2028-03-01', '2028-02-28').totalDays).toBe(3);
  });

  it('before the start', () => {
    expect(campaignPeriodInfo('2026-06-10', '2026-06-20', '2026-06-07')).toEqual({
      totalDays: 11,
      state: 'before',
      daysUntilStart: 3,
      dayNumber: 0,
      elapsedDays: 0,
      remainingDays: 11,
    });
  });

  it('on the first day', () => {
    expect(campaignPeriodInfo('2026-06-10', '2026-06-20', '2026-06-10')).toEqual({
      totalDays: 11,
      state: 'during',
      daysUntilStart: 0,
      dayNumber: 1,
      elapsedDays: 1,
      remainingDays: 11,
    });
  });

  it('on the last day', () => {
    expect(campaignPeriodInfo('2026-06-10', '2026-06-20', '2026-06-20')).toEqual({
      totalDays: 11,
      state: 'during',
      daysUntilStart: 0,
      dayNumber: 11,
      elapsedDays: 11,
      remainingDays: 1,
    });
  });

  it('after the end', () => {
    expect(campaignPeriodInfo('2026-06-10', '2026-06-20', '2026-06-22')).toEqual({
      totalDays: 11,
      state: 'after',
      daysUntilStart: 0,
      dayNumber: 0,
      elapsedDays: 11,
      remainingDays: 0,
    });
  });
});

describe('describing a period', () => {
  const describeOn = (today: string) =>
    describeCampaignPeriod(
      campaignPeriodInfo('2026-06-01', '2026-06-21', today),
      '2026-06-21',
      today,
    );

  it('says when it starts', () => {
    expect(describeOn('2026-05-29')).toBe('Starts in 3 days.');
    expect(describeOn('2026-05-31')).toBe('Starts in 1 day.');
  });

  it('says which day it is and how many are left', () => {
    expect(describeOn('2026-06-04')).toBe('Day 4 of 21. 18 days left, including today.');
    expect(describeOn('2026-06-20')).toBe('Day 20 of 21. 2 days left, including today.');
    expect(describeOn('2026-06-21')).toBe('Day 21 of 21. 1 day left, including today.');
  });

  it('says how long ago it ended', () => {
    expect(describeOn('2026-06-23')).toBe('Ended 2 days ago.');
    expect(describeOn('2026-06-22')).toBe('Ended 1 day ago.');
  });
});

describe('where an instant sits against a period', () => {
  const position = (at: string) => periodPosition(at, '2026-06-10', '2026-06-20', 'Europe/London');

  it('uses the date in the time zone, not in UTC', () => {
    // 23:30 UTC on 9 June is 00:30 on 10 June in London (BST).
    expect(position('2026-06-09T22:59:00.000Z')).toBe('before');
    expect(position('2026-06-09T23:00:00.000Z')).toBe('inside');
    // 23:30 UTC on 20 June is already 21 June in London.
    expect(position('2026-06-20T22:59:00.000Z')).toBe('inside');
    expect(position('2026-06-20T23:00:00.000Z')).toBe('after');
  });

  it('takes a Date as well as a string', () => {
    expect(
      periodPosition(new Date('2026-06-15T12:00:00Z'), '2026-06-10', '2026-06-20', 'UTC'),
    ).toBe('inside');
  });
});

describe('pacing labels', () => {
  it('has a label and a sentence for every pacing', () => {
    for (const pacing of CAMPAIGN_PACINGS) {
      expect(CAMPAIGN_PACING_LABELS[pacing].length).toBeGreaterThan(0);
      expect(CAMPAIGN_PACING_DESCRIPTIONS[pacing].endsWith('.')).toBe(true);
    }
    expect(CAMPAIGN_PACING_LABELS.front_loaded).toBe('Front-loaded');
    expect(CAMPAIGN_PACING_LABELS.phases).toBe('Teaser, launch, sustain, last call');
  });
});

describe('the campaign requests', () => {
  const brandId = '8f4c1d0e-3b1a-4f4e-9d0a-0f6a8c2b7e11';
  const valid = { brandId, name: 'Spring', startDate: '2026-06-10', endDate: '2026-06-20' };
  const messages = (value: unknown, schema: ZodType = createCampaignRequestSchema): string[] => {
    const result = schema.safeParse(value);
    return result.success ? [] : result.error.issues.map((issue) => issue.message);
  };

  it('accepts a campaign with dates, and a pacing', () => {
    expect(messages(valid)).toEqual([]);
    expect(messages({ ...valid, pacing: 'phases' })).toEqual([]);
  });

  it('accepts a one-day campaign and one of exactly 731 days', () => {
    expect(messages({ ...valid, endDate: valid.startDate })).toEqual([]);
    expect(messages({ ...valid, startDate: '2026-01-01', endDate: '2028-01-01' })).toEqual([]);
    expect(MAX_CAMPAIGN_DAYS).toBe(731);
  });

  it('needs both dates on create', () => {
    expect(messages({ brandId, name: 'Spring', endDate: '2026-06-20' })).toEqual([
      'Enter a start date.',
    ]);
    expect(messages({ brandId, name: 'Spring', startDate: '2026-06-10' })).toEqual([
      'Enter an end date.',
    ]);
    expect(messages({ ...valid, startDate: '2026-02-30' })).toContain('Enter a start date.');
  });

  it('needs the end on or after the start', () => {
    expect(messages({ ...valid, endDate: '2026-06-09' })).toEqual([
      'The end date must be on or after the start date.',
    ]);
  });

  it('allows at most 731 days', () => {
    expect(messages({ ...valid, startDate: '2026-01-01', endDate: '2028-01-02' })).toEqual([
      'A campaign can be at most 731 days long.',
    ]);
  });

  it('refuses an unknown pacing', () => {
    expect(messages({ ...valid, pacing: 'random' }).length).toBe(1);
  });

  describe('changing a campaign', () => {
    it('sets dates and pacing', () => {
      expect(
        messages(
          { startDate: '2026-06-10', endDate: '2026-06-20', pacing: 'even' },
          updateCampaignRequestSchema,
        ),
      ).toEqual([]);
      expect(messages({ endDate: '2026-06-20' }, updateCampaignRequestSchema)).toEqual([]);
    });

    it('does not clear a date', () => {
      expect(messages({ startDate: null }, updateCampaignRequestSchema).length).toBe(1);
      expect(messages({ endDate: null }, updateCampaignRequestSchema).length).toBe(1);
    });

    it('checks the two dates against each other when both are sent', () => {
      expect(
        messages({ startDate: '2026-06-20', endDate: '2026-06-10' }, updateCampaignRequestSchema),
      ).toEqual(['The end date must be on or after the start date.']);
      expect(
        messages({ startDate: '2026-01-01', endDate: '2028-01-02' }, updateCampaignRequestSchema),
      ).toEqual(['A campaign can be at most 731 days long.']);
    });

    it('still needs at least one field, and still allows other fields alone', () => {
      expect(messages({}, updateCampaignRequestSchema)).toEqual([
        'Send at least one field to change.',
      ]);
      expect(messages({ goal: 'More sign-ups' }, updateCampaignRequestSchema)).toEqual([]);
    });
  });
});
