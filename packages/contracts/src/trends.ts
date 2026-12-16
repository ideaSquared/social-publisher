/**
 * Trend posts. A trend (a TikTok or Reels trend such as "I'm only staying for one drink") needs
 * the platform's own trending sound, which only the TikTok or Instagram app can add. So a trend
 * post is never approved, scheduled or published by the app: someone downloads it from the Trends
 * page, adds the sound in the app, uploads it there and marks each account as posted.
 */
import { z } from 'zod';
import { isCalendarDate } from './time.js';
import type { FailureKind, Platform, ReadyToPostImageDto, ReadyToPostVideoDto } from './index.js';

/** `standard` is every post as before. `trend` is posted by hand from the Trends page. */
export const POST_KINDS = ['standard', 'trend'] as const;
export type PostKind = (typeof POST_KINDS)[number];

export const TREND_SOUND_MAX_LENGTH = 500;

/** The sound or trend to use: its name, or a link to it. Empty is none. */
export const trendSoundSchema = z
  .string()
  .trim()
  .max(TREND_SOUND_MAX_LENGTH)
  .transform((value) => (value === '' ? null : value))
  .nullable();

/** The last day the trend is worth posting, "YYYY-MM-DD". */
export const trendUseBySchema = z
  .string()
  .refine((value) => isCalendarDate(value), 'Enter a date as YYYY-MM-DD.')
  .nullable();

/** Said before an existing post is made a trend. */
export const MAKE_TREND_CONFIRMATION =
  'This post leaves the approval queue and the schedule. Someone posts it by hand from Trends.';

/** Said before a trend is made a normal post again. */
export const MAKE_STANDARD_CONFIRMATION =
  'This post goes back to Needs approval. Accounts already marked as posted stay posted.';

/** What a variant must say for the rule below. */
export interface TrendSwitchVariant {
  readonly status: string;
  readonly externalPostId: string | null;
  readonly failureKind: FailureKind | null;
  /** True while a platform is still processing a video the app handed over. */
  readonly processing?: boolean;
}

/**
 * Why a post cannot be made a trend, or null when it can. Only something the app itself has
 * sent, is sending, or may have sent stops it: a variant published by the app (it holds the
 * platform's ID, also once deleted), one being published or processed, and one whose last attempt
 * may have gone out (`uncertain`). An account posted by hand, or recorded as handled outside the
 * app, stays posted in Trends.
 */
export function trendSwitchProblem(variants: readonly TrendSwitchVariant[]): string | null {
  if (variants.some((variant) => variant.status === 'publishing' || variant.processing === true)) {
    return 'This post is being published by the app, so it cannot be made a trend.';
  }
  if (variants.some((variant) => variant.externalPostId !== null)) {
    return 'The app has published this post, so it cannot be made a trend.';
  }
  if (
    variants.some((variant) => variant.status === 'failed' && variant.failureKind === 'uncertain')
  ) {
    return 'The app may have published this post (the result is unknown), so it cannot be made a trend. Check the account first.';
  }
  return null;
}

/** True when the use-by date has passed on `today` ("YYYY-MM-DD" in the venture's time zone). */
export function isPastUseBy(useBy: string | null, today: string): boolean {
  return useBy !== null && useBy < today;
}

const SOUND_URL = /https?:\/\/[^\s/?#]+\.[^\s]*/i;

/**
 * The sound's address: the first https or http address in it, so "Last Christmas — https://…"
 * links too. Trailing punctuation is not part of it. Null when the sound is only a name.
 */
export function trendSoundLink(sound: string | null): string | null {
  if (sound === null) return null;
  const match = SOUND_URL.exec(sound);
  if (match === null) return null;
  const link = match[0].replace(/[).,;:!?\]'"’”]+$/, '');
  return link.length > 0 ? link : null;
}

/** What the page shows for a trend's sound: its name, its address, and a search when it has none. */
export interface TrendSoundParts {
  /** The sound's name, without its address. Empty when the sound is only an address. */
  readonly name: string;
  /** The sound's own page, when the sound gives one. */
  readonly link: string | null;
  /** A TikTok search for the name, when the sound gives no address. */
  readonly searchLink: string | null;
}

export function trendSoundParts(sound: string | null): TrendSoundParts | null {
  if (sound === null || sound.trim() === '') return null;
  const link = trendSoundLink(sound);
  // With the address taken out, what is left around it ("Name — ", "Name ()") is not the name.
  const name =
    link === null
      ? sound.trim()
      : sound
          .replace(SOUND_URL, '')
          .replace(/\(\s*\)|\[\s*\]/gu, '')
          .replace(/[\s—–|:,([-]+$/u, '')
          .replace(/^[\s—–|:,)\]-]+/u, '')
          .trim();
  return {
    name,
    link,
    searchLink:
      link === null && name !== ''
        ? `https://www.tiktok.com/search?q=${encodeURIComponent(name)}`
        : null,
  };
}

/** One account of a trend post. */
export interface TrendAccountDto {
  readonly variantId: string;
  readonly socialAccountId: string;
  readonly platform: Platform;
  readonly handle: string;
  /** The account's profile address, when one was saved. */
  readonly profileUrl: string | null;
  readonly caption: string;
  /** True once someone has marked it as posted (or it was recorded as handled outside the app). */
  readonly posted: boolean;
  /** When it was marked as posted. */
  readonly postedAt: string | null;
  /** The post's address on the platform, when one was given. */
  readonly postUrl: string | null;
  /**
   * TikTok only: the name of the Postiz channel the account is linked to, when Postiz is set up
   * on the server. The row then offers "Send to TikTok". Null otherwise.
   */
  readonly postizChannel: string | null;
  /** When the video was last sent to the account's TikTok inbox through Postiz, or null. */
  readonly sentToInboxAt: string | null;
}

/** One trend post on the Trends page. */
export interface TrendItemDto {
  readonly postId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspaceTimezone: string;
  readonly brandId: string;
  readonly brandName: string;
  /** The post's internal title. May be empty. */
  readonly title: string;
  readonly postCode: string | null;
  /** The sound or trend to use: a name, or a link (see `trendSoundLink`). */
  readonly trendSound: string | null;
  /** "YYYY-MM-DD", or null. */
  readonly trendUseBy: string | null;
  /** True when the use-by date is before today in the venture's time zone. */
  readonly pastUseBy: boolean;
  /** True when it has accounts and every one is marked as posted. */
  readonly done: boolean;
  readonly checkNotes: string;
  readonly image: ReadyToPostImageDto | null;
  readonly images: readonly ReadyToPostImageDto[];
  readonly video: ReadyToPostVideoDto | null;
  readonly accounts: readonly TrendAccountDto[];
  readonly createdAt: string;
}

export interface TrendListDto {
  /**
   * Open trends newest first, then open trends past their use-by date (newest first), then done
   * ones (newest first).
   */
  readonly items: readonly TrendItemDto[];
  /** Trend posts that are not done. */
  readonly openCount: number;
}

/** The order of the Trends page, as described on `TrendListDto.items`. */
export function sortTrends<
  T extends Pick<TrendItemDto, 'done' | 'pastUseBy' | 'createdAt' | 'postId'>,
>(items: readonly T[]): T[] {
  const group = (item: T): number => (item.done ? 2 : item.pastUseBy ? 1 : 0);
  return [...items].sort(
    (a, b) =>
      group(a) - group(b) ||
      b.createdAt.localeCompare(a.createdAt) ||
      (a.postId < b.postId ? 1 : a.postId > b.postId ? -1 : 0),
  );
}
