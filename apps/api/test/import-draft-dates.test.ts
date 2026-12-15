import { beforeAll, describe, expect, it } from 'vitest';
import { buildWorld, dbDraft, draftBody, putDraft } from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';

/** Warnings about a draft's planned date. */
let world: DraftWorld;

beforeAll(async () => {
  world = await buildWorld('fix');
});

describe('a draft with a date that does not fit', () => {
  const put = (key: string, overrides: Record<string, unknown>) =>
    putDraft(
      world.keys.full,
      key,
      draftBody({ plannedWeek: undefined, plannedWeekday: undefined, ...overrides }),
    );

  it('has no warning when the date is inside the campaign period', async () => {
    const response = await put('DW-IN', { campaign: 'Future Push', plannedDate: '2099-03-15' });
    expect(response.status).toBe(201);
    expect(response.body.warnings).toEqual([]);
  });

  it('keeps the draft and warns when the date is outside the campaign period', async () => {
    for (const [index, date] of ['2099-04-15', '2099-02-28'].entries()) {
      const response = await put(`DW-OUT${index}`, { campaign: 'Future Push', plannedDate: date });
      expect(response.status).toBe(201);
      expect(response.body.warnings).toHaveLength(1);
      expect(response.body.warnings[0]).toContain(`planned date ${date} is outside`);
      expect(response.body.warnings[0]).toContain('Future Push');
      expect(response.body.warnings[0]).toContain('2099-03-01 to 2099-03-31');
      expect(await dbDraft(`DW-OUT${index}`)).toMatchObject({ plannedDate: date });
    }
  });

  it('warns for a week and weekday that fall outside the period', async () => {
    // Week 1 starts on Monday 5 January 2099, so week 1 Tuesday is 6 January.
    const response = await putDraft(
      world.keys.full,
      'DW-WEEK',
      draftBody({ campaign: 'Future Push', plannedWeek: 1, plannedWeekday: 2 }),
    );
    expect(response.status).toBe(201);
    expect(response.body.warnings[0]).toContain('2099-01-06 is outside');
  });

  it('does not warn about a campaign without dates', async () => {
    const response = await put('DW-NODATES', { campaign: 'Launch', plannedDate: '2099-04-15' });
    expect(response.body.warnings).toEqual([]);
  });

  it('warns, without refusing, when the date has passed', async () => {
    const response = await put('DW-PAST', { plannedDate: '2020-05-05' });
    expect(response.status).toBe(201);
    expect(response.body.warnings).toHaveLength(1);
    expect(response.body.warnings[0]).toContain('has already passed');
  });

  it('gives both warnings when the date has passed and is outside the period', async () => {
    const response = await put('DW-BOTH', { campaign: 'Past Push', plannedDate: '2020-05-05' });
    expect(response.status).toBe(201);
    expect(response.body.warnings).toHaveLength(2);
  });

  it('does not warn for a past date inside the period of a past campaign except that it passed', async () => {
    const response = await put('DW-PASTIN', { campaign: 'Past Push', plannedDate: '2020-01-15' });
    expect(response.body.warnings).toHaveLength(1);
    expect(response.body.warnings[0]).toContain('has already passed');
  });

  it('warns again when the same draft is sent again unchanged', async () => {
    const again = await put('DW-OUT0', { campaign: 'Future Push', plannedDate: '2099-04-15' });
    expect(again.body.outcome).toBe('unchanged');
    expect(again.body.warnings).toHaveLength(1);
  });

  it('has no date warning for a draft with no planned date', async () => {
    const response = await put('DW-NONE', { campaign: 'Future Push' });
    expect(response.status).toBe(201);
    expect(response.body.warnings).toEqual([]);
  });
});
