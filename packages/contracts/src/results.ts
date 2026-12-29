/**
 * How published posts did. YouTube's numbers are read from YouTube, once the channel's login allows
 * it. The rest are typed in by a person, who reads them in each platform's own app.
 */
import { z } from 'zod';
import type { Platform } from './index.js';

/** How far back the Results page goes, in days since the post was published. */
export const RESULTS_WINDOW_DAYS = 90;

/** A post's numbers are worth reading once it has been live this long, in days. */
export const RESULTS_DUE_DAYS = 7;

/** Saving again within this many hours corrects the last reading. Later, it adds a new one. */
export const RESULTS_CORRECTION_HOURS = 24;

export const saveResultRequestSchema = z.object({
  views: z
    .number({ error: 'Type the number of views.' })
    .int('Use a whole number.')
    .min(0, 'Use 0 or more.')
    .max(100_000_000_000, 'That is too many views.'),
  /**
   * How much of the video people watched on average. Null when the platform does not show it. A
   * short video that people watch more than once can go over 100.
   */
  watchedPercent: z.number().min(0, 'Use 0 or more.').max(1000, 'That is too much.').nullable(),
});
export type SaveResultRequest = z.infer<typeof saveResultRequestSchema>;

export interface PostResultDto {
  readonly views: number;
  readonly watchedPercent: number | null;
  /** When the numbers were typed in or read, as a UTC instant. */
  readonly readAt: string;
  /** True when the app read them from the platform. */
  readonly automatic: boolean;
}

/** One account of one published post, with its newest numbers. */
export interface ResultItemDto {
  readonly variantId: string;
  readonly postId: string;
  readonly workspaceId: string;
  readonly brandName: string;
  readonly platform: Platform;
  readonly handle: string;
  /** The post's internal title. May be empty. */
  readonly title: string;
  readonly publishedAt: string;
  /** The post's address on the platform, when known. */
  readonly externalUrl: string | null;
  /** How long the post's video is. Null for a post without one, or once the app has removed it. */
  readonly videoSeconds: number | null;
  readonly canManage: boolean;
  readonly result: PostResultDto | null;
}

export interface ResultsDto {
  readonly items: readonly ResultItemDto[];
  /** Connected YouTube accounts whose login is too old to read results. Only ones the user manages. */
  readonly reconnect: ReadonlyArray<{
    readonly accountId: string;
    readonly workspaceId: string;
    readonly handle: string;
  }>;
}
