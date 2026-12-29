/**
 * How published posts did. The numbers are typed in by a person, who reads them in each platform's
 * own app: this app does not collect them.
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
  /** The share of viewers who watched to the end. Null when the platform does not show it. */
  watchedPercent: z.number().min(0, 'Use 0 to 100.').max(100, 'Use 0 to 100.').nullable(),
});
export type SaveResultRequest = z.infer<typeof saveResultRequestSchema>;

export interface PostResultDto {
  readonly views: number;
  readonly watchedPercent: number | null;
  /** When the numbers were typed in, as a UTC instant. */
  readonly readAt: string;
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
  readonly canManage: boolean;
  readonly result: PostResultDto | null;
}
