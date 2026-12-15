import { describe, expect, it } from 'vitest';
import {
  EMPTY_TIKTOK_DRAFT,
  commercialLabel,
  consentText,
  draftFromSettings,
  isPrivateOnly,
  knownPrivacyOptions,
  mostPrivateOption,
  settingsFromDraft,
  tiktokPostSettingsSchema,
  tiktokScheduleProblems,
  tiktokSettingsProblems,
} from './tiktok.js';
import type { TiktokCreatorFacts, TiktokPostSettings } from './tiktok.js';

const SETTINGS: TiktokPostSettings = {
  privacyLevel: 'SELF_ONLY',
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  commercial: { enabled: false, yourBrand: false, brandedContent: false },
  consentGiven: true,
};
const SANDBOX: TiktokCreatorFacts = {
  privacyOptions: ['SELF_ONLY'],
  commentDisabled: false,
  duetDisabled: true,
  stitchDisabled: true,
  maxVideoDurationSec: 180,
};

describe('privacy options', () => {
  it('orders them from most to least private and knows the sandbox case', () => {
    expect(knownPrivacyOptions(['PUBLIC_TO_EVERYONE', 'SELF_ONLY', 'nonsense'])).toEqual([
      'SELF_ONLY',
      'PUBLIC_TO_EVERYONE',
    ]);
    expect(mostPrivateOption(['FOLLOWER_OF_CREATOR', 'PUBLIC_TO_EVERYONE'])).toBe(
      'FOLLOWER_OF_CREATOR',
    );
    expect(mostPrivateOption([])).toBeNull();
    expect(isPrivateOnly(['SELF_ONLY'])).toBe(true);
    expect(isPrivateOnly(['SELF_ONLY', 'PUBLIC_TO_EVERYONE'])).toBe(false);
    expect(isPrivateOnly([])).toBe(false);
  });
});

describe('the consent line, as the guidelines word it', () => {
  const none = { enabled: false, yourBrand: false, brandedContent: false };
  it('names the Music Usage Confirmation alone unless Branded content is chosen', () => {
    expect(consentText(none)).toBe('By posting, you agree to TikTok’s Music Usage Confirmation');
    expect(consentText({ enabled: true, yourBrand: true, brandedContent: false })).toBe(
      'By posting, you agree to TikTok’s Music Usage Confirmation',
    );
  });
  it('adds the Branded Content Policy, with the full stop only for Branded content alone', () => {
    expect(consentText({ enabled: true, yourBrand: false, brandedContent: true })).toBe(
      'By posting, you agree to TikTok’s Branded Content Policy and Music Usage Confirmation.',
    );
    expect(consentText({ enabled: true, yourBrand: true, brandedContent: true })).toBe(
      'By posting, you agree to TikTok’s Branded Content Policy and Music Usage Confirmation',
    );
    // Ticked boxes under a switch that is off count for nothing.
    expect(consentText({ enabled: false, yourBrand: true, brandedContent: true })).toBe(
      'By posting, you agree to TikTok’s Music Usage Confirmation',
    );
  });
  it('labels the post as TikTok does', () => {
    expect(commercialLabel(none)).toBeNull();
    expect(commercialLabel({ enabled: true, yourBrand: true, brandedContent: false })).toBe(
      'Promotional content',
    );
    expect(commercialLabel({ enabled: true, yourBrand: false, brandedContent: true })).toBe(
      'Paid partnership',
    );
    expect(commercialLabel({ enabled: true, yourBrand: true, brandedContent: true })).toBe(
      'Paid partnership',
    );
  });
});

describe('the settings a post carries', () => {
  it('starts with nothing chosen, and is not saveable until privacy and consent are', () => {
    expect(EMPTY_TIKTOK_DRAFT).toMatchObject({
      privacyLevel: null,
      allowComment: false,
      allowDuet: false,
      allowStitch: false,
      consentGiven: false,
    });
    expect(settingsFromDraft(EMPTY_TIKTOK_DRAFT)).toBeNull();
    expect(settingsFromDraft({ ...EMPTY_TIKTOK_DRAFT, privacyLevel: 'SELF_ONLY' })).toBeNull();
    expect(settingsFromDraft({ ...EMPTY_TIKTOK_DRAFT, consentGiven: true })).toBeNull();
    const ready = settingsFromDraft({
      ...EMPTY_TIKTOK_DRAFT,
      privacyLevel: 'SELF_ONLY',
      consentGiven: true,
    });
    expect(ready).toEqual(SETTINGS);
    expect(draftFromSettings(ready)).toEqual(SETTINGS);
    expect(draftFromSettings(null)).toBe(EMPTY_TIKTOK_DRAFT);
  });
  it('is checked by the schema', () => {
    expect(tiktokPostSettingsSchema.safeParse(SETTINGS).success).toBe(true);
    expect(tiktokPostSettingsSchema.safeParse({ ...SETTINGS, consentGiven: false }).success).toBe(
      false,
    );
    expect(
      tiktokPostSettingsSchema.safeParse({ ...SETTINGS, privacyLevel: 'EVERYONE' }).success,
    ).toBe(false);
  });
});

describe('problems with a post to TikTok', () => {
  it('accepts private, nothing allowed, for the sandbox account', () => {
    expect(tiktokSettingsProblems(SETTINGS, SANDBOX)).toEqual([]);
  });
  it('refuses a visibility the account does not offer', () => {
    expect(
      tiktokSettingsProblems({ ...SETTINGS, privacyLevel: 'PUBLIC_TO_EVERYONE' }, SANDBOX)[0],
    ).toContain('does not offer "Everyone"');
  });
  it('refuses interactions the account has switched off', () => {
    const problems = tiktokSettingsProblems(
      { ...SETTINGS, allowDuet: true, allowStitch: true },
      { ...SANDBOX, commentDisabled: true },
    );
    expect(problems).toHaveLength(2);
    expect(problems.join(' ')).toContain('Duet is switched off');
    expect(
      tiktokSettingsProblems(
        { ...SETTINGS, allowComment: true },
        { ...SANDBOX, commentDisabled: true },
      ),
    ).toEqual(['Comments are switched off on this TikTok account, so they cannot be allowed.']);
  });
  it('requires a choice under commercial content, and no private branded content', () => {
    const open = { enabled: true, yourBrand: false, brandedContent: false };
    expect(tiktokSettingsProblems({ ...SETTINGS, commercial: open }, null)).toEqual([
      'You need to indicate if your content promotes yourself, a third party, or both.',
    ]);
    expect(
      tiktokSettingsProblems({ ...SETTINGS, commercial: { ...open, brandedContent: true } }, null),
    ).toEqual(['Branded content visibility cannot be set to private.']);
    expect(
      tiktokSettingsProblems(
        {
          ...SETTINGS,
          privacyLevel: 'PUBLIC_TO_EVERYONE',
          commercial: { ...open, brandedContent: true },
        },
        null,
      ),
    ).toEqual([]);
  });
  it('asks for settings and checks the length against the account’s own limit', () => {
    expect(
      tiktokScheduleProblems({ settings: null, creator: SANDBOX, durationMs: 20_000 }),
    ).toEqual([
      'Choose who can view this TikTok post and agree to TikTok’s terms before scheduling it. Open the TikTok section of the post.',
    ]);
    expect(
      tiktokScheduleProblems({ settings: SETTINGS, creator: SANDBOX, durationMs: 200_000 }),
    ).toEqual([
      'The video is 3 minutes 20 seconds long. This TikTok account can post videos up to 3 minutes. Shorten the video.',
    ]);
    // Not yet read from TikTok: the length is left to the moment of posting.
    expect(
      tiktokScheduleProblems({ settings: SETTINGS, creator: null, durationMs: 900_000 }),
    ).toEqual([]);
  });
});
