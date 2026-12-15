/**
 * External posts: a record of a post that is handled outside the app (for example scheduled by
 * hand on the platform itself). The app never publishes one, never shows it as a post, and
 * never counts it. It exists so the weekly drafting task knows the post code and the angle are
 * taken. See `PUT /import/external-posts/:key`.
 */
import { z } from 'zod';
import { matchPlatform } from './bulkAccounts.js';
import type { Platform, PostFormat } from './index.js';
import { isCalendarDate } from './time.js';

/**
 * The formats of a post, written out here because this file is loaded by `index.ts` before its
 * own values exist (and `drafts.ts` may be loaded first).
 */
export const EXTERNAL_POST_FORMATS = [
  'text',
  'card',
  'carousel',
  'video',
] as const satisfies readonly PostFormat[];

export const EXTERNAL_POST_NOTE_MAX_LENGTH = 500;
export const EXTERNAL_POST_TITLE_MAX_LENGTH = 120;

/** The `:key` of an external post: the same rule as a post code. */
export const externalPostKeySchema = z
  .string()
  .max(40)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/,
    'Use letters, numbers, hyphens and underscores, starting with a letter or number.',
  );

const platformName = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .refine((value) => matchPlatform(value) !== null, {
    message: 'That is not a platform this app knows.',
  })
  .transform((value): Platform => {
    const platform = matchPlatform(value);
    if (platform === null) throw new Error('Platform was not validated');
    return platform;
  });

const brandRule = (
  value: { brand?: string | undefined; brandId?: string | undefined },
  context: z.RefinementCtx,
): void => {
  if ((value.brand === undefined) === (value.brandId === undefined)) {
    context.addIssue({
      code: 'custom',
      path: ['brand'],
      message: 'Send either brand (a name) or brandId, not both and not neither.',
    });
  }
};

/**
 * What a `full` import key sends to `PUT /import/external-posts/:key`. It describes the whole
 * record: a field that is left out is empty. Unknown fields are refused.
 */
export const putExternalPostRequestSchema = z
  .object({
    brand: z.string().trim().min(1).max(200).optional(),
    brandId: z.uuid().optional(),
    title: z.string().trim().min(1).max(EXTERNAL_POST_TITLE_MAX_LENGTH),
    format: z.enum(EXTERNAL_POST_FORMATS),
    /** As the sheet writes them ("Instagram", "X", "LinkedIn"). At least one. */
    platforms: z.array(platformName).min(1).max(10),
    /** The name of a campaign that already exists for the brand. It is never created. */
    campaign: z.string().trim().min(1).max(100).nullable().optional(),
    pillar: z.string().trim().max(100).optional(),
    plannedDate: z
      .string()
      .refine((value) => isCalendarDate(value), 'Enter a date as YYYY-MM-DD.')
      .nullable()
      .optional(),
    note: z.string().trim().max(EXTERNAL_POST_NOTE_MAX_LENGTH).optional(),
  })
  .strict()
  .superRefine(brandRule);
export type PutExternalPostRequest = z.infer<typeof putExternalPostRequestSchema>;

/** The query of `GET /import/external-posts`: optionally one brand. */
export const externalPostListQuerySchema = z
  .object({
    brand: z.string().trim().min(1).max(200).optional(),
    brandId: z.uuid().optional(),
  })
  .refine((value) => value.brand === undefined || value.brandId === undefined, {
    path: ['brand'],
    message: 'Send brand or brandId, not both.',
  });

export type ExternalPostOutcome = 'created' | 'updated' | 'unchanged';

/** The answer to `PUT /import/external-posts/:key`. */
export interface PutExternalPostResponse {
  readonly outcome: ExternalPostOutcome;
  readonly key: string;
  /** The stored campaign's name, or null when the record has none. */
  readonly campaign: string | null;
  /** For example: the campaign named does not exist, so the record was stored without one. */
  readonly warnings: readonly string[];
}

export interface DeleteExternalPostResponse {
  readonly outcome: 'deleted';
  readonly key: string;
}

/** One external post as the import API lists it. */
export interface ExternalPostDto {
  readonly key: string;
  readonly brand: string;
  readonly brandId: string;
  readonly title: string;
  readonly format: PostFormat;
  readonly platforms: readonly Platform[];
  readonly campaign: string | null;
  readonly pillar: string;
  readonly plannedDate: string | null;
  readonly note: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ExternalPostListDto {
  readonly externalPosts: readonly ExternalPostDto[];
}
