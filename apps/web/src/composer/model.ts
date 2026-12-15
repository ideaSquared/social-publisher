import { PLATFORM_RULES, addDays, countHashtags, utcToZonedInput } from '@sp/contracts';
import {
  EMPTY_TIKTOK_DRAFT,
  EMPTY_YOUTUBE_DRAFT,
  defaultYoutubeTitle,
  settingsFromDraft,
  youtubeSettingsFromDraft,
} from '@sp/contracts';
import type {
  AccountPublishMode,
  Platform,
  TiktokDraftSettings,
  TiktokPostSettings,
  YoutubeDraftSettings,
  YoutubePostSettings,
  VariantDto,
} from '@sp/contracts';

/*
 * The composer's shared caption and shared time. A save request is still one caption and one
 * time per account; "shared" exists only in the form. Everything here is a pure function.
 */

/** One account of the form. An override is set only when the account differs from the shared value. */
export interface AccountForm {
  readonly accountId: string;
  readonly platform: Platform;
  readonly handle: string;
  /** Whether the app posts for this account or a person does, by the account alone. */
  readonly publishMode: AccountPublishMode;
  /** The account's own caption, or null to use the shared caption. */
  readonly ownCaption: string | null;
  /** The account's own "date and time" input value, or null to use the shared time. Empty means no time. */
  readonly ownSchedule: string | null;
  /** Set for accounts that are publishing or published. They are sent back unchanged. */
  readonly locked: VariantDto | undefined;
  /** Set for an account whose post was deleted from its platform. A record, sent back unchanged. */
  readonly deleted: VariantDto | undefined;
  /** TikTok accounts only: what is being chosen for the post. */
  readonly tiktok?: TiktokDraftSettings | undefined;
  /** YouTube accounts only: what is being chosen for the video. */
  readonly youtube?: YoutubeDraftSettings | undefined;
}

/** What the server holds for an account the form cannot change. */
export const fixedOf = (account: AccountForm): VariantDto | undefined =>
  account.locked ?? account.deleted;

export const isEditable = (account: AccountForm): boolean => fixedOf(account) === undefined;

/** The value most accounts have. A tie goes to the value that comes first in the list. */
export function mostCommon(values: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best = '';
  let bestCount = 0;
  for (const value of values) {
    const count = counts.get(value) ?? 0;
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

export interface SavedAccountValues {
  readonly caption: string;
  /** The "date and time" input value. Empty means no time. */
  readonly schedule: string;
}

/** The shared caption and time of saved accounts: the value most of them have. */
export function deriveShared(saved: readonly SavedAccountValues[]): SavedAccountValues {
  return {
    caption: mostCommon(saved.map((item) => item.caption)),
    schedule: mostCommon(saved.map((item) => item.schedule)),
  };
}

/** The overrides an account needs so that it keeps what it has while the others share. */
export function overridesFor(
  saved: SavedAccountValues,
  shared: SavedAccountValues,
): { readonly ownCaption: string | null; readonly ownSchedule: string | null } {
  return {
    ownCaption: saved.caption === shared.caption ? null : saved.caption,
    ownSchedule: saved.schedule === shared.schedule ? null : saved.schedule,
  };
}

/** The caption an account will be saved with. */
export function captionOf(account: AccountForm, sharedCaption: string): string {
  return fixedOf(account)?.caption ?? account.ownCaption ?? sharedCaption;
}

/**
 * The time input value an account will be saved with. `sharedSchedule` is already empty when
 * the person chose "No time yet". A locked account has none: it is sent back unchanged.
 */
export function scheduleOf(account: AccountForm, sharedSchedule: string): string {
  return fixedOf(account) === undefined ? (account.ownSchedule ?? sharedSchedule) : '';
}

export interface CaptionCount {
  readonly platform: Platform;
  readonly label: string;
  readonly length: number;
  readonly max: number;
  readonly over: boolean;
  /** Only for platforms with a hashtag limit. */
  readonly hashtags: {
    readonly count: number;
    readonly max: number;
    readonly over: boolean;
  } | null;
}

/** The length of one caption against the limit of each platform, once per platform. */
export function captionCounts(caption: string, platforms: readonly Platform[]): CaptionCount[] {
  const length = [...caption].length;
  const hashtagCount = countHashtags(caption);
  const seen = new Set<Platform>();
  const counts: CaptionCount[] = [];
  for (const platform of platforms) {
    if (seen.has(platform)) continue;
    seen.add(platform);
    const rules = PLATFORM_RULES[platform];
    counts.push({
      platform,
      label: rules.label,
      length,
      max: rules.captionMaxLength,
      over: length > rules.captionMaxLength,
      hashtags:
        rules.maxHashtags === null
          ? null
          : {
              count: hashtagCount,
              max: rules.maxHashtags,
              over: hashtagCount > rules.maxHashtags,
            },
    });
  }
  return counts;
}

const NUMBER = new Intl.NumberFormat('en-GB');

/** "X 389 of 280, over the limit" or "Instagram 65 of 2,200, 3 of 30 hashtags". */
export function describeCount(count: CaptionCount): string {
  const parts = [
    `${count.label} ${NUMBER.format(count.length)} of ${NUMBER.format(count.max)}${
      count.over ? ', over the limit' : ''
    }`,
  ];
  if (count.hashtags !== null) {
    parts.push(
      `${count.hashtags.count} of ${count.hashtags.max} hashtags${
        count.hashtags.over ? ', over the limit' : ''
      }`,
    );
  }
  return parts.join(', ');
}

/** The sentence under a caption for a platform it is too long for. Names the platform, the limit and the fix. */
export function overLimitSentence(count: CaptionCount, ownCaptionAvailable: boolean): string {
  return `${count.label} allows ${NUMBER.format(count.max)} characters. This caption is ${NUMBER.format(
    count.length,
  )}. Shorten the caption${ownCaptionAvailable ? `, or give ${count.label} its own caption below` : ''}.`;
}

export interface MainAction {
  readonly label: string;
  /** A line of plain text beside the button, or null. */
  readonly note: string | null;
}

const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

/**
 * What the main button says and does. `times` has one entry for each account that can be
 * changed: whether it has a time. Accounts that cannot be changed are not counted.
 */
export function mainAction(
  times: readonly boolean[],
  held: boolean,
  fixedCount: number,
): MainAction {
  if (held) {
    return {
      label: 'Save for approval',
      note: 'Nothing is scheduled until the post is approved.',
    };
  }
  const withTime = times.filter(Boolean).length;
  const without = times.length - withTime;
  if (times.length === 0) {
    return { label: fixedCount > 0 ? 'Save' : 'Save draft', note: null };
  }
  if (withTime === 0) return { label: 'Save draft', note: null };
  if (without === 0) {
    return { label: `Schedule for ${plural(withTime, 'account', 'accounts')}`, note: null };
  }
  return {
    label: 'Save',
    note: `${plural(withTime, 'account', 'accounts')} scheduled, ${without} saved as ${
      without === 1 ? 'a draft' : 'drafts'
    }.`,
  };
}

/** The "date and time" input values for quick-fill buttons, at 09:00 in the venture's zone. */
export function quickTimes(
  now: Date,
  timeZone: string,
): ReadonlyArray<{ readonly label: string; readonly value: string }> {
  const today = utcToZonedInput(now, timeZone).split('T')[0] ?? '';
  const sevenDays = addDays(today, 7);
  return [
    { label: 'Tomorrow 09:00', value: `${addDays(today, 1)}T09:00` },
    { label: 'In 7 days, 09:00', value: `${sevenDays}T09:00` },
  ];
}

export interface VariantInputBuild {
  readonly inputs: ReadonlyArray<{
    readonly socialAccountId: string;
    readonly caption: string;
    readonly scheduledAt: string | null;
    /** TikTok accounts the app posts a video to: the settings, or null while they are incomplete. */
    readonly tiktok?: TiktokPostSettings | null;
    /** YouTube accounts the app uploads a video to: the settings, or null while they are incomplete. */
    readonly youtube?: YoutubePostSettings | null;
  }>;
  /** Messages keyed `variants.<index>.scheduledAt`. */
  readonly errors: Readonly<Record<string, string>>;
}

/**
 * One request entry per account, in the form's order. The shared caption and time go to every
 * account without an override. A locked or deleted account is sent back as the server holds it.
 * A post waiting for approval keeps its times as plans, so a time already past is accepted
 * there and refused when the post is approved.
 */
export function buildVariantInputs(
  accounts: readonly AccountForm[],
  shared: { readonly caption: string; readonly schedule: string },
  options: {
    readonly timeZone: string;
    readonly now: number;
    readonly planning: boolean;
    /** True for a trend post: it is never given a time, so every time is left out. */
    readonly trend?: boolean;
    /** True when the post has a stored video: only then does the app post to TikTok. */
    readonly hasVideo?: boolean;
    /** The post's own title, the default YouTube title. */
    readonly postTitle?: string;
    readonly toUtc: (input: string, timeZone: string) => Date;
    readonly isInvalidTime: (error: unknown) => error is Error;
  },
): VariantInputBuild {
  const errors: Record<string, string> = {};
  const inputs = accounts.map((account, index) => {
    const fixed = fixedOf(account);
    if (fixed !== undefined) {
      return {
        socialAccountId: account.accountId,
        caption: fixed.caption,
        scheduledAt: fixed.scheduledAt,
      };
    }
    const schedule = options.trend === true ? '' : scheduleOf(account, shared.schedule);
    let scheduledAt: string | null = null;
    if (schedule.trim() !== '') {
      const key = `variants.${index}.scheduledAt`;
      try {
        const at = options.toUtc(schedule, options.timeZone);
        if (!options.planning && at.getTime() <= options.now) {
          errors[key] = 'Choose a time in the future.';
        } else scheduledAt = at.toISOString();
      } catch (error) {
        if (!options.isInvalidTime(error)) throw error;
        errors[key] = error.message;
      }
    }
    const sendsToTiktok =
      account.platform === 'tiktok' &&
      account.publishMode === 'automatic' &&
      options.hasVideo === true;
    const sendsToYoutube =
      account.platform === 'youtube' &&
      account.publishMode === 'automatic' &&
      options.hasVideo === true;
    const caption = captionOf(account, shared.caption);
    return {
      socialAccountId: account.accountId,
      caption,
      scheduledAt,
      ...(sendsToTiktok ? { tiktok: settingsFromDraft(account.tiktok ?? EMPTY_TIKTOK_DRAFT) } : {}),
      ...(sendsToYoutube
        ? {
            youtube: youtubeSettingsFromDraft(
              account.youtube ?? EMPTY_YOUTUBE_DRAFT,
              defaultYoutubeTitle(options.postTitle ?? '', caption),
            ),
          }
        : {}),
    };
  });
  return { inputs, errors };
}
