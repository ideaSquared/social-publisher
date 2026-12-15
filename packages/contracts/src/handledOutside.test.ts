import { describe, expect, it } from 'vitest';
import {
  HANDLED_OUTSIDE_POSTED_LABEL,
  PLATFORMS,
  accountPublishMode,
  handledOutsideState,
  variantPublishMode,
} from './index.js';

describe('an account handled outside the app', () => {
  it('is by hand on every platform and for every account, so the app has nothing to send', () => {
    for (const platform of PLATFORMS) {
      for (const linked of [true, false]) {
        const account = accountPublishMode(platform, linked);
        expect(variantPublishMode(account, 'text', platform, 0, false, true)).toBe('manual');
        expect(variantPublishMode(account, 'card', platform, 1, false, true)).toBe('manual');
      }
    }
  });

  it('changes nothing for a variant that is not', () => {
    expect(variantPublishMode('automatic', 'card', 'instagram', 1)).toBe('automatic');
    expect(variantPublishMode('automatic', 'card', 'instagram', 1, false, false)).toBe('automatic');
  });

  it('is posted until its time has come, and scheduled outside the app before', () => {
    const now = new Date('2026-12-14T12:00:00.000Z');
    expect(handledOutsideState('2026-11-30T12:00:00.000Z', now)).toBe('posted');
    expect(handledOutsideState('2026-12-14T12:00:00.000Z', now)).toBe('posted');
    expect(handledOutsideState('2026-12-14T12:00:01.000Z', now)).toBe('scheduled_outside');
    expect(handledOutsideState(null, now)).toBe('posted');
    expect(HANDLED_OUTSIDE_POSTED_LABEL).toBe('Posted by hand (from the sheet)');
  });
});
