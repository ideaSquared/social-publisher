/**
 * TikTok: the settings a post carries, what the connection looks like, and the rules TikTok's
 * Direct Post guidelines put on the posting screen.
 *
 * Sources (read 2026-12-15, see docs/DECISIONS.md and docs/setup/tiktok-app.md):
 * - Content Sharing Guidelines (the UX rules, the consent texts, unaudited clients):
 *   https://developers.tiktok.com/doc/content-sharing-guidelines
 * - Query Creator Info (privacy options, interaction switches, maximum duration):
 *   https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info
 * - Direct Post (post_info fields): https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
 */
import { z } from 'zod';
import { formatVideoDuration } from './video.js';

// ---------- Privacy ----------

/**
 * The four values of `privacy_level`. A creator is offered some of them (`privacy_level_options`
 * of creator info). An app TikTok has not audited can only post `SELF_ONLY`: "Until your app
 * passes the Content Posting API audit, every direct post is restricted to private viewing"
 * (https://developers.tiktok.com/doc/content-posting-api-get-started).
 */
export const TIKTOK_PRIVACY_LEVELS = [
  'PUBLIC_TO_EVERYONE',
  'MUTUAL_FOLLOW_FRIENDS',
  'FOLLOWER_OF_CREATOR',
  'SELF_ONLY',
] as const;
export type TiktokPrivacyLevel = (typeof TIKTOK_PRIVACY_LEVELS)[number];

export const TIKTOK_PRIVACY_LABELS: Readonly<Record<TiktokPrivacyLevel, string>> = {
  PUBLIC_TO_EVERYONE: 'Everyone',
  MUTUAL_FOLLOW_FRIENDS: 'Friends (people you follow who follow you back)',
  FOLLOWER_OF_CREATOR: 'Followers',
  SELF_ONLY: 'Only me',
};

/** Most private first. */
const PRIVACY_PRIVATE_FIRST: readonly TiktokPrivacyLevel[] = [
  'SELF_ONLY',
  'FOLLOWER_OF_CREATOR',
  'MUTUAL_FOLLOW_FRIENDS',
  'PUBLIC_TO_EVERYONE',
];

export function isTiktokPrivacyLevel(value: string): value is TiktokPrivacyLevel {
  return (TIKTOK_PRIVACY_LEVELS as readonly string[]).includes(value);
}

/** Keeps the values this app knows, in TikTok's order of privacy (most private first). */
export function knownPrivacyOptions(options: readonly string[]): TiktokPrivacyLevel[] {
  return PRIVACY_PRIVATE_FIRST.filter((level) => options.includes(level));
}

/** The most private of the offered options, or null when there are none. */
export function mostPrivateOption(options: readonly string[]): TiktokPrivacyLevel | null {
  return knownPrivacyOptions(options)[0] ?? null;
}

/**
 * True when the only option TikTok offers is "Only me": the app is not audited (or the account
 * is private), so every post is private to the account.
 */
export function isPrivateOnly(options: readonly string[]): boolean {
  const known = knownPrivacyOptions(options);
  return known.length === 1 && known[0] === 'SELF_ONLY';
}

export const TIKTOK_PRIVATE_NOTICE =
  'While this app has not passed TikTok’s audit, every post it makes to TikTok is private: only this TikTok account can see it.';

// ---------- Settings carried by one post ----------

export const tiktokCommercialSchema = z.object({
  /** The "disclose commercial content" switch. Off by default. */
  enabled: z.boolean(),
  /** "Your brand": the post is labelled "Promotional content". */
  yourBrand: z.boolean(),
  /** "Branded content": the post is labelled "Paid partnership". */
  brandedContent: z.boolean(),
});
export type TiktokCommercial = z.infer<typeof tiktokCommercialSchema>;

/**
 * What TikTok's guidelines make the person choose, for one post on one TikTok account. Saved with
 * the variant. Privacy has no default and no interaction is on by default: the composer starts
 * with none of it chosen. `consentGiven` records that the person ticked the consent line shown
 * before the button, "By posting, you agree to TikTok's Music Usage Confirmation".
 */
export const tiktokPostSettingsSchema = z.object({
  privacyLevel: z.enum(TIKTOK_PRIVACY_LEVELS),
  allowComment: z.boolean(),
  allowDuet: z.boolean(),
  allowStitch: z.boolean(),
  commercial: tiktokCommercialSchema,
  consentGiven: z.literal(true, { error: 'Agree to TikTok’s terms before posting.' }),
});
export type TiktokPostSettings = z.infer<typeof tiktokPostSettingsSchema>;

/** What the composer holds while the person is still choosing: privacy not chosen yet is `null`. */
export interface TiktokDraftSettings {
  readonly privacyLevel: TiktokPrivacyLevel | null;
  readonly allowComment: boolean;
  readonly allowDuet: boolean;
  readonly allowStitch: boolean;
  readonly commercial: TiktokCommercial;
  readonly consentGiven: boolean;
}

export const EMPTY_TIKTOK_DRAFT: TiktokDraftSettings = {
  privacyLevel: null,
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  commercial: { enabled: false, yourBrand: false, brandedContent: false },
  consentGiven: false,
};

/** The saved settings of a variant, as a draft the form can edit. */
export function draftFromSettings(settings: TiktokPostSettings | null): TiktokDraftSettings {
  return settings === null ? EMPTY_TIKTOK_DRAFT : { ...settings };
}

/** The draft as saved settings, or null while privacy or consent is still missing. */
export function settingsFromDraft(draft: TiktokDraftSettings): TiktokPostSettings | null {
  if (draft.privacyLevel === null || !draft.consentGiven) return null;
  return {
    privacyLevel: draft.privacyLevel,
    allowComment: draft.allowComment,
    allowDuet: draft.allowDuet,
    allowStitch: draft.allowStitch,
    commercial: { ...draft.commercial },
    consentGiven: true,
  };
}

// ---------- The consent line and labels (Content Sharing Guidelines) ----------

/** Where the two documents the consent line names are. UNVERIFIED: the guidelines page links them without giving the addresses. */
export const TIKTOK_MUSIC_USAGE_URL =
  'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en';
export const TIKTOK_BRANDED_CONTENT_POLICY_URL =
  'https://www.tiktok.com/legal/page/global/bc-policy/en';

/** The parts of the consent line, so the screen can make the document names links. */
export interface TiktokConsentParts {
  readonly brandedContentPolicy: boolean;
  /** The line ends with a full stop only when "Branded content" alone is ticked (as the guidelines write it). */
  readonly fullStop: boolean;
}

export function consentParts(commercial: TiktokCommercial): TiktokConsentParts {
  const branded = commercial.enabled && commercial.brandedContent;
  return { brandedContentPolicy: branded, fullStop: branded && !commercial.yourBrand };
}

/** The consent line as plain text, exactly as the guidelines word it for each choice. */
export function consentText(commercial: TiktokCommercial): string {
  const parts = consentParts(commercial);
  if (!parts.brandedContentPolicy) {
    return 'By posting, you agree to TikTok’s Music Usage Confirmation';
  }
  return `By posting, you agree to TikTok’s Branded Content Policy and Music Usage Confirmation${parts.fullStop ? '.' : ''}`;
}

/** What the post is labelled as on TikTok for the chosen disclosure, or null when there is none. */
export function commercialLabel(commercial: TiktokCommercial): string | null {
  if (!commercial.enabled) return null;
  if (commercial.brandedContent) return 'Paid partnership';
  if (commercial.yourBrand) return 'Promotional content';
  return null;
}

export const TIKTOK_COMMERCIAL_REQUIRED_MESSAGE =
  'You need to indicate if your content promotes yourself, a third party, or both.';
export const TIKTOK_BRANDED_PRIVATE_MESSAGE =
  'Branded content visibility cannot be set to private.';

// ---------- What creator info says ----------

/** What the scheduling checks need to know about the TikTok account, as last read from TikTok. */
export interface TiktokCreatorFacts {
  readonly privacyOptions: readonly TiktokPrivacyLevel[];
  readonly commentDisabled: boolean;
  readonly duetDisabled: boolean;
  readonly stitchDisabled: boolean;
  /** The longest video this account can post, in seconds. */
  readonly maxVideoDurationSec: number;
}

/**
 * The account's current creator info, read from TikTok each time the posting section is shown
 * (the guidelines ask for that). The avatar address is left out: it expires after two hours.
 */
export interface TiktokCreatorInfoDto extends TiktokCreatorFacts {
  readonly nickname: string;
  readonly username: string;
  /** True when "Only me" is the only option: every post is private. */
  readonly privateOnly: boolean;
}

export interface TiktokCreatorInfoResponse {
  readonly creator: TiktokCreatorInfoDto;
}

/** Why the checks that need the TikTok account's own limits ask for them. */
export function tiktokDurationProblem(
  durationMs: number,
  maxVideoDurationSec: number | null,
): string | null {
  if (maxVideoDurationSec === null) return null;
  if (durationMs <= maxVideoDurationSec * 1000) return null;
  return `The video is ${formatVideoDuration(durationMs)} long. This TikTok account can post videos up to ${formatVideoDuration(maxVideoDurationSec * 1000)}. Shorten the video.`;
}

/**
 * Why these settings cannot be sent, in plain words. Empty when they can. `creator` is what
 * TikTok last said about the account, or null when it has not been read yet (the checks that
 * need it are then left to the moment of posting).
 */
export function tiktokSettingsProblems(
  settings: TiktokPostSettings,
  creator: TiktokCreatorFacts | null,
): string[] {
  const problems: string[] = [];
  if (creator !== null && !creator.privacyOptions.includes(settings.privacyLevel)) {
    problems.push(
      `This TikTok account does not offer "${TIKTOK_PRIVACY_LABELS[settings.privacyLevel]}" now. Choose who can view the post again.`,
    );
  }
  if (settings.commercial.enabled) {
    if (!settings.commercial.yourBrand && !settings.commercial.brandedContent) {
      problems.push(TIKTOK_COMMERCIAL_REQUIRED_MESSAGE);
    }
    if (settings.commercial.brandedContent && settings.privacyLevel === 'SELF_ONLY') {
      problems.push(TIKTOK_BRANDED_PRIVATE_MESSAGE);
    }
  } else if (settings.commercial.yourBrand || settings.commercial.brandedContent) {
    problems.push('Commercial content is ticked but switched off. Switch it on or untick it.');
  }
  if (creator !== null) {
    if (settings.allowComment && creator.commentDisabled) {
      problems.push('Comments are switched off on this TikTok account, so they cannot be allowed.');
    }
    if (settings.allowDuet && creator.duetDisabled) {
      problems.push('Duet is switched off on this TikTok account, so it cannot be allowed.');
    }
    if (settings.allowStitch && creator.stitchDisabled) {
      problems.push('Stitch is switched off on this TikTok account, so it cannot be allowed.');
    }
  }
  return problems;
}

/** Said when a TikTok account's variant is scheduled with no posting settings. */
export const TIKTOK_SETTINGS_MISSING_MESSAGE =
  'Choose who can view this TikTok post and agree to TikTok’s terms before scheduling it. Open the TikTok section of the post.';

/**
 * Everything that stops a video being scheduled to a TikTok account the app posts to: the
 * settings are missing or refused, or the video is longer than the account may post. Used by the
 * server when a variant is scheduled and by the composer, so both say the same words.
 */
export function tiktokScheduleProblems(options: {
  readonly settings: TiktokPostSettings | null;
  readonly creator: TiktokCreatorFacts | null;
  readonly durationMs: number;
}): string[] {
  const { settings, creator } = options;
  const problems: string[] = [];
  if (settings === null) problems.push(TIKTOK_SETTINGS_MISSING_MESSAGE);
  else problems.push(...tiktokSettingsProblems(settings, creator));
  const duration = tiktokDurationProblem(options.durationMs, creator?.maxVideoDurationSec ?? null);
  if (duration !== null) problems.push(duration);
  return problems;
}

// ---------- The connection ----------

/**
 * How a TikTok login ended. The server redirects to the accounts page with one of these as
 * `?tiktok=`, so only a fixed message is ever shown and nothing from TikTok reaches the address.
 */
export const TIKTOK_RESULTS = [
  'connected',
  'denied',
  'state_invalid',
  'not_configured',
  'exchange_failed',
  'scope_missing',
  'already_used',
] as const;
export type TiktokResult = (typeof TIKTOK_RESULTS)[number];

export function isTiktokResult(value: string | null | undefined): value is TiktokResult {
  return (
    value !== null && value !== undefined && (TIKTOK_RESULTS as readonly string[]).includes(value)
  );
}

/** The scopes the app asks for. `video.upload` is not needed for Direct Post. */
export const TIKTOK_SCOPES = ['user.info.basic', 'video.publish'] as const;

/** Where the TikTok connection of one account stands. */
export interface TiktokAccountDto {
  /** `needs_attention` means the account has to be connected again: see `message`. */
  readonly state: 'connected' | 'needs_attention';
  /** The TikTok @name as TikTok gave it, without the @. Null when TikTok did not say. */
  readonly username: string | null;
  /** The name shown on the TikTok profile. */
  readonly nickname: string | null;
  /** Why the account needs to be connected again, in words. Null while it is connected. */
  readonly message: string | null;
  /**
   * True when the last read of creator info offered only "Only me", so posts are private. Null
   * when it has not been read yet.
   */
  readonly privateOnly: boolean | null;
}

/** What the server can say about TikTok before any account is asked. */
export interface TiktokStatusDto {
  /** False when the TikTok client secret is not set: TikTok cannot be connected. */
  readonly configured: boolean;
  /** True when MOCK_PUBLISHING is on: a stand-in TikTok is used and nothing is sent to TikTok. */
  readonly mock: boolean;
}

/** The message shown when TikTok no longer accepts the stored login. */
export const TIKTOK_RECONNECT_MESSAGE =
  'TikTok no longer accepts this connection. Connect this account to TikTok again to post to it.';

/** Said where TikTok cannot be connected because the client secret is not set. */
export const TIKTOK_NOT_CONFIGURED_MESSAGE =
  'The TikTok client secret is not set on the server (TIKTOK_CLIENT_SECRET), so TikTok cannot be connected. TikTok posts stay by hand. See docs/setup/tiktok-app.md.';

/** Said under a TikTok account that is not connected. */
export const TIKTOK_BY_HAND_MESSAGE =
  'This TikTok account is not connected, so its posts are made by hand. Connect it to have the app post videos to it.';

/** Said where a published TikTok post has to be deleted by the person. */
export const TIKTOK_DELETE_BY_HAND_MESSAGE =
  'TikTok does not let apps delete posts. Open the post in the TikTok app, choose Delete, then confirm here that it is deleted.';

/** TikTok photo posts are not sent by the app. */
export const TIKTOK_VIDEO_ONLY_MESSAGE =
  'The app posts only videos to TikTok. Photo and text posts are posted by hand.';

// ---------- How far ahead TikTok can be scheduled ----------

/** TikTok only accepts a scheduled post up to this many days from now (a rolling window). */
export const TIKTOK_SCHEDULE_WINDOW_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The latest time a TikTok post can be scheduled for, as of `now`. */
export function tiktokScheduleLimit(now: Date): Date {
  return new Date(now.getTime() + TIKTOK_SCHEDULE_WINDOW_DAYS * DAY_MS);
}

/** True when `at` is further ahead than TikTok lets a post be scheduled, as of `now`. */
export function beyondTiktokWindow(at: Date, now: Date): boolean {
  return at.getTime() > tiktokScheduleLimit(now).getTime();
}

/** The first moment a post for `at` can be scheduled on TikTok: the window reaches it. */
export function tiktokSchedulableFrom(at: Date): Date {
  return new Date(at.getTime() - TIKTOK_SCHEDULE_WINDOW_DAYS * DAY_MS);
}
