import { describe, expect, it } from 'vitest';
import { InvalidLocalTimeError, zonedInputToUtc } from '@sp/contracts';
import {
  buildVariantInputs,
  captionCounts,
  captionOf,
  deriveShared,
  describeCount,
  mainAction,
  mostCommon,
  overLimitSentence,
  overridesFor,
  quickTimes,
  scheduleOf,
} from './model.js';
import type { AccountForm, CaptionCount } from './model.js';

const account = (id: string, overrides: Partial<AccountForm> = {}): AccountForm => ({
  accountId: id,
  platform: 'instagram',
  handle: id,
  publishMode: 'automatic',
  ownCaption: null,
  ownSchedule: null,
  locked: undefined,
  deleted: undefined,
  ...overrides,
});

const OPTIONS = {
  timeZone: 'Europe/London',
  now: Date.parse('2026-12-15T10:00:00Z'),
  planning: false,
  toUtc: zonedInputToUtc,
  isInvalidTime: (error: unknown): error is Error => error instanceof InvalidLocalTimeError,
};

describe('mostCommon', () => {
  it('takes the value most accounts have', () => {
    expect(mostCommon(['a', 'b', 'b'])).toBe('b');
  });
  it('takes the first account’s value on a tie', () => {
    expect(mostCommon(['a', 'b'])).toBe('a');
    expect(mostCommon(['x', 'a', 'b', 'a', 'b'])).toBe('a');
  });
  it('is empty for no values', () => {
    expect(mostCommon([])).toBe('');
  });
});

describe('deriving the shared values of a saved post', () => {
  const first = { caption: 'Same', schedule: '2099-07-01T09:30' };
  const third = { caption: 'Different', schedule: '2099-07-02T10:00' };
  const saved = [first, first, third];

  it('shares what most accounts have and makes the others overrides', () => {
    const shared = deriveShared(saved);
    expect(shared).toEqual({ caption: 'Same', schedule: '2099-07-01T09:30' });
    expect(overridesFor(first, shared)).toEqual({ ownCaption: null, ownSchedule: null });
    expect(overridesFor(third, shared)).toEqual({
      ownCaption: 'Different',
      ownSchedule: '2099-07-02T10:00',
    });
  });

  it('keeps an account with no time as an override when the others share one', () => {
    const shared = deriveShared([first, first, { caption: 'Same', schedule: '' }]);
    expect(overridesFor({ caption: 'Same', schedule: '' }, shared).ownSchedule).toBe('');
  });
});

describe('building the save request', () => {
  it('sends the same captions and times a post loaded with (three accounts, one differs)', () => {
    const saved = [
      { id: 'a', caption: 'Same', schedule: '2099-07-01T09:30' },
      { id: 'b', caption: 'Same', schedule: '2099-07-01T09:30' },
      { id: 'c', caption: 'Different', schedule: '2099-07-02T10:00' },
    ];
    const shared = deriveShared(saved);
    const accounts = saved.map((item) => account(item.id, overridesFor(item, shared)));
    const built = buildVariantInputs(accounts, shared, OPTIONS);
    expect(built.errors).toEqual({});
    expect(built.inputs).toEqual([
      { socialAccountId: 'a', caption: 'Same', scheduledAt: '2099-07-01T08:30:00.000Z' },
      { socialAccountId: 'b', caption: 'Same', scheduledAt: '2099-07-01T08:30:00.000Z' },
      { socialAccountId: 'c', caption: 'Different', scheduledAt: '2099-07-02T09:00:00.000Z' },
    ]);
  });

  it('copies the shared caption and time into every account without an override', () => {
    const built = buildVariantInputs(
      [account('a'), account('b', { ownCaption: 'Mine' }), account('c', { ownSchedule: '' })],
      { caption: 'All', schedule: '2099-07-01T09:30' },
      OPTIONS,
    );
    expect(built.inputs.map((item) => [item.caption, item.scheduledAt])).toEqual([
      ['All', '2099-07-01T08:30:00.000Z'],
      ['Mine', '2099-07-01T08:30:00.000Z'],
      ['All', null],
    ]);
  });

  it('sends a locked account back unchanged', () => {
    const locked = {
      caption: 'Live',
      scheduledAt: '2027-07-01T09:30:00Z',
    } as unknown as NonNullable<AccountForm['locked']>;
    const built = buildVariantInputs(
      [account('a', { locked })],
      { caption: 'x', schedule: '' },
      OPTIONS,
    );
    expect(built.inputs).toEqual([
      { socialAccountId: 'a', caption: 'Live', scheduledAt: '2027-07-01T09:30:00Z' },
    ]);
  });

  it('refuses a past time on the account’s index, unless the post is held', () => {
    const shared = { caption: '', schedule: '2020-01-01T09:00' };
    expect(buildVariantInputs([account('a')], shared, OPTIONS).errors).toEqual({
      'variants.0.scheduledAt': 'Choose a time in the future.',
    });
    const held = buildVariantInputs([account('a')], shared, { ...OPTIONS, planning: true });
    expect(held.errors).toEqual({});
    expect(held.inputs[0]?.scheduledAt).toBe('2020-01-01T09:00:00.000Z');
  });

  it('refuses a time that does not exist when the clocks go forward', () => {
    const built = buildVariantInputs(
      [account('a')],
      { caption: '', schedule: '2099-03-29T01:30' },
      OPTIONS,
    );
    expect(built.errors['variants.0.scheduledAt']).toMatch(/clocks go forward/);
  });
});

describe('effective values', () => {
  it('uses the override when there is one', () => {
    expect(captionOf(account('a'), 'Shared')).toBe('Shared');
    expect(captionOf(account('a', { ownCaption: 'Own' }), 'Shared')).toBe('Own');
    expect(scheduleOf(account('a', { ownSchedule: '' }), '2099-01-01T09:00')).toBe('');
  });
});

describe('caption counts', () => {
  it('counts once per platform and says which are over the limit', () => {
    const counts = captionCounts('a'.repeat(289), ['x', 'instagram', 'x']);
    expect(counts.map(describeCount)).toEqual([
      'X 289 of 280, over the limit',
      'Instagram 289 of 2,200, 0 of 30 hashtags',
    ]);
    expect(counts[0]?.over).toBe(true);
    expect(counts[1]?.over).toBe(false);
  });

  it('names the platform, the limit and what to do', () => {
    const [x] = captionCounts('a'.repeat(389), ['x']);
    expect(overLimitSentence(x as CaptionCount, true)).toBe(
      'X allows 280 characters. This caption is 389. Shorten the caption, or give X its own caption below.',
    );
  });
});

describe('the main button', () => {
  it('says what will happen', () => {
    expect(mainAction([], false, 0)).toEqual({ label: 'Save draft', note: null });
    expect(mainAction([], false, 2)).toEqual({ label: 'Save', note: null });
    expect(mainAction([false, false], false, 0).label).toBe('Save draft');
    expect(mainAction([true], false, 0).label).toBe('Schedule for 1 account');
    expect(mainAction([true, true, true, true], false, 0).label).toBe('Schedule for 4 accounts');
    expect(mainAction([true, true, false], false, 0)).toEqual({
      label: 'Save',
      note: '2 accounts scheduled, 1 saved as a draft.',
    });
    expect(mainAction([true, false, false], false, 0).note).toBe(
      '1 account scheduled, 2 saved as drafts.',
    );
  });

  it('says nothing is scheduled until approval for a held post', () => {
    expect(mainAction([true, true], true, 0)).toEqual({
      label: 'Save for approval',
      note: 'Nothing is scheduled until the post is approved.',
    });
  });
});

describe('quick times', () => {
  it('gives 09:00 tomorrow and in seven days, in the venture’s date', () => {
    expect(quickTimes(new Date('2026-12-15T23:30:00Z'), 'Europe/London')).toEqual([
      { label: 'Tomorrow 09:00', value: '2026-12-16T09:00' },
      { label: 'In 7 days, 09:00', value: '2026-12-22T09:00' },
    ]);
    expect(quickTimes(new Date('2026-12-15T23:30:00Z'), 'Pacific/Auckland')[0]?.value).toBe(
      '2026-12-17T09:00',
    );
  });
});
