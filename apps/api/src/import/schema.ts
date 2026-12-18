import { z } from 'zod';
import {
  APPROVAL_STATES,
  CAPTION_MAX_LENGTH,
  MEDIA_MAX_PER_POST,
  MAX_PLANNED_WEEK,
  POST_CODE_MAX_LENGTH,
  POST_CODE_PATTERN,
  POST_FORMATS,
  POST_KINDS,
  YOUTUBE_DEFAULT_CATEGORY_ID,
  isCalendarDate,
  trendSoundSchema,
  trendUseBySchema,
  matchPlatform,
  youtubePostSettingsSchema,
  youtubeTagsProblem,
} from '@sp/contracts';
import type { Platform } from '@sp/contracts';

/** The largest JSON body the import API reads: 20 captions at the longest limit, with room to spare. */
export const IMPORT_JSON_MAX_BYTES = 256 * 1024;
export const IMPORT_VARIANT_LIMIT = 20;

/** The `:key` in `/import/posts/:key`: the same rule as a post code. */
export const postKeySchema = z
  .string()
  .max(POST_CODE_MAX_LENGTH)
  .regex(
    POST_CODE_PATTERN,
    'Use letters, numbers, hyphens and underscores, starting with a letter or number.',
  );

/**
 * The `:key` in `/import/drafts/:key`: the same rule as a post code, and not `claim`, which is the
 * name of a route beside it.
 */
export const draftKeySchema = postKeySchema.refine((value) => value.toLowerCase() !== 'claim', {
  message: 'That key is reserved. Choose another.',
});

/**
 * A YouTube video's title, tags and the rest. Made for kids must be sent: the sender states the
 * owner's answer, and the app never fills one in (decisions 270 and 313).
 */
const youtubeVariantSchema = youtubePostSettingsSchema
  .extend({
    visibility: youtubePostSettingsSchema.shape.visibility.default('public'),
    categoryId: youtubePostSettingsSchema.shape.categoryId.default(YOUTUBE_DEFAULT_CATEGORY_ID),
    tags: youtubePostSettingsSchema.shape.tags.default([]),
    notifySubscribers: youtubePostSettingsSchema.shape.notifySubscribers.default(true),
  })
  .strict()
  .superRefine((value, context) => {
    const problem = youtubeTagsProblem(value.tags);
    if (problem !== null) context.addIssue({ code: 'custom', path: ['tags'], message: problem });
  });

const variantSchema = z
  .object({
    /** As the sheet writes it: "Instagram", "X", "Twitter", "LinkedIn". */
    platform: z.string().trim().min(1).max(50),
    caption: z.string().min(1).max(CAPTION_MAX_LENGTH),
    /** The account's name, when the brand has more than one on the platform. */
    account: z.string().trim().min(1).max(100).optional(),
    /** YouTube only. Left out, the variant keeps the settings it has. */
    youtube: youtubeVariantSchema.optional(),
  })
  .strict();

export const HANDLED_OUTSIDE_LIMIT = 20;
const HANDLED_OUTSIDE_EARLIEST = Date.parse('2020-01-01T00:00:00Z');
const HANDLED_OUTSIDE_LATEST = Date.parse('2100-01-01T00:00:00Z');

/**
 * One account the sender says was already posted, or scheduled, on the platform itself (Meta
 * Business Suite, LinkedIn, X, TikTok). The app records it and never publishes it.
 */
const handledOutsideSchema = z
  .object({
    /** As in `variants`: "Instagram", "X", "LinkedIn". A variant for it must be in the same push. */
    platform: z.string().trim().min(1).max(50),
    /** The account's name, only when the brand has several on the platform. Left out: every variant of the platform. */
    account: z.string().trim().min(1).max(100).optional(),
    /** When it was, or will be, posted: an ISO 8601 instant with Z or an offset. */
    at: z.iso
      .datetime({
        offset: true,
        message: 'Enter the time as an ISO 8601 date and time, such as 2026-11-30T12:00:00Z.',
      })
      .refine((value) => {
        const time = Date.parse(value);
        return time >= HANDLED_OUTSIDE_EARLIEST && time < HANDLED_OUTSIDE_LATEST;
      }, 'Enter a time between 2020 and 2099.'),
  })
  .strict();

const httpsLink = z
  .string()
  .trim()
  .max(500)
  .transform((value) => (value === '' ? null : value))
  .pipe(z.url({ protocol: /^https$/, message: 'Enter an https address.' }).nullable())
  .nullable();

/**
 * What the generator sends for one post. Unknown fields are refused, so a misspelt field is an
 * error and not silently ignored. Every field that is left out is empty: a push describes the
 * whole post, it does not patch it.
 */
export const importPostRequestSchema = z
  .object({
    /** The brand's name, matched like the bulk account import does. Or send `brandId`. */
    brand: z.string().trim().min(1).max(200).optional(),
    brandId: z.uuid().optional(),
    /** Created in the brand when it does not exist. */
    campaign: z.string().trim().min(1).max(100).nullable().optional(),
    title: z.string().trim().min(1).max(120),
    format: z.enum(POST_FORMATS).nullable().optional(),
    pillar: z.string().trim().max(100).optional(),
    checkNotes: z.string().trim().max(5000).optional(),
    link: httpsLink.optional(),
    plannedWeek: z.number().int().min(1).max(MAX_PLANNED_WEEK).nullable().optional(),
    /** 1 for Monday to 7 for Sunday. */
    plannedWeekday: z.number().int().min(1).max(7).nullable().optional(),
    plannedDate: z
      .string()
      .refine((value) => isCalendarDate(value), 'Enter a date as YYYY-MM-DD.')
      .nullable()
      .optional(),
    /** From `POST /import/media`. One image. Send this or `mediaAssetIds`, not both. */
    mediaAssetId: z.uuid().nullable().optional(),
    /**
     * From `POST /import/media`, one for each image, in the order they are shown. At most
     * `MEDIA_MAX_PER_POST`. The first is the cover. The same ID may appear twice.
     */
    mediaAssetIds: z.array(z.uuid()).max(MEDIA_MAX_PER_POST).optional(),
    /**
     * From `POST /import/media/video/start` and `complete` (`mediaAssetId` in their answers): the
     * post's video. A post has images or a video, so not together with the image fields.
     */
    videoAssetId: z.uuid().nullable().optional(),
    /**
     * An image from `POST /import/media`, used as the video's cover. Leave it out to use the
     * cover the video was started with, if any; null means no cover. Only with `videoAssetId`.
     */
    coverMediaAssetId: z.uuid().nullable().optional(),
    variants: z.array(variantSchema).min(1).max(IMPORT_VARIANT_LIMIT),
    /**
     * Accounts already posted or scheduled outside the app. Needs a `full` key. Optional, and
     * additive: a push without it behaves as before. See docs/IMPORT-API.md.
     */
    handledOutside: z.array(handledOutsideSchema).max(HANDLED_OUTSIDE_LIMIT).optional(),
    /**
     * `trend`: the post is posted by hand from the Trends page with the platform's trending
     * sound, never approved, scheduled or published by the app. Left out, the post keeps the kind
     * it has (a new post is `standard`), so the owner's own switch in the app is not undone.
     */
    kind: z.enum(POST_KINDS).optional(),
    /** The sound or trend to use: a name or a link. Left out keeps it; null or "" clears it. */
    trendSound: trendSoundSchema.optional(),
    /** The last day the trend is worth posting, YYYY-MM-DD. Left out keeps it; null clears it. */
    trendUseBy: trendUseBySchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.brand === undefined) === (value.brandId === undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['brand'],
        message: 'Send either brand (a name) or brandId, not both and not neither.',
      });
    }
    if (value.mediaAssetId != null && value.mediaAssetIds !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['mediaAssetIds'],
        message: 'Send mediaAssetIds or mediaAssetId, not both.',
      });
    }
    if (
      value.videoAssetId != null &&
      (value.mediaAssetId != null || (value.mediaAssetIds?.length ?? 0) > 0)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['videoAssetId'],
        message: 'A post has images or a video, not both. Send videoAssetId or the image ids.',
      });
    }
    if (value.coverMediaAssetId != null && value.videoAssetId == null) {
      context.addIssue({
        code: 'custom',
        path: ['coverMediaAssetId'],
        message: 'A cover goes with a video. Send videoAssetId as well.',
      });
    }
    const hasWeek = value.plannedWeek != null;
    const hasWeekday = value.plannedWeekday != null;
    if (hasWeek !== hasWeekday) {
      context.addIssue({
        code: 'custom',
        path: [hasWeek ? 'plannedWeekday' : 'plannedWeek'],
        message: 'Give both the week and the weekday, or neither.',
      });
    }
    if (value.plannedDate != null && (hasWeek || hasWeekday)) {
      context.addIssue({
        code: 'custom',
        path: ['plannedDate'],
        message: 'Use a week and weekday, or a fixed date, not both.',
      });
    }
    (value.handledOutside ?? []).forEach((entry, index) => {
      if (matchPlatform(entry.platform) === null) {
        context.addIssue({
          code: 'custom',
          path: ['handledOutside', index, 'platform'],
          message: `"${entry.platform}" is not a platform this app knows.`,
        });
      }
    });
    value.variants.forEach((variant, index) => {
      if (matchPlatform(variant.platform) === null) {
        context.addIssue({
          code: 'custom',
          path: ['variants', index, 'platform'],
          message: `"${variant.platform}" is not a platform this app knows.`,
        });
      } else if (variant.youtube !== undefined && matchPlatform(variant.platform) !== 'youtube') {
        context.addIssue({
          code: 'custom',
          path: ['variants', index, 'youtube'],
          message: 'Only a YouTube variant can have youtube settings.',
        });
      }
    });
  });
export type ImportPostRequest = z.infer<typeof importPostRequestSchema>;

/** The platform a variant names. Only call on a request that has passed `importPostRequestSchema`. */
export function platformOf(variant: { readonly platform: string }): Platform {
  const platform = matchPlatform(variant.platform);
  if (platform === null) throw new Error('Platform was not validated');
  return platform;
}

/** Query parameters of `POST /import/media`: which brand the image is for. */
export const importMediaQuerySchema = z
  .object({
    brand: z.string().trim().min(1).max(200).optional(),
    brandId: z.uuid().optional(),
  })
  .refine((value) => (value.brand === undefined) !== (value.brandId === undefined), {
    path: ['brand'],
    message: 'Send either brand (a name) or brandId, not both and not neither.',
  });

export const IMPORT_POST_LIST_DEFAULT_LIMIT = 100;
export const IMPORT_POST_LIST_MAX_LIMIT = 500;

/** Query parameters of `GET /import/posts`. Every filter is optional and they combine (AND). */
export const importPostListQuerySchema = z
  .object({
    /** A brand's name (matched like everywhere else in this API) or its id. */
    brand: z.string().trim().min(1).max(200).optional(),
    /** Matches a post when any of its variants has this status. */
    status: z.enum(['draft', 'scheduled', 'published']).optional(),
    /** `true`: only posts with no scheduled and no published variant. */
    unscheduled: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    approvalState: z.enum(APPROVAL_STATES).optional(),
    kind: z.enum(POST_KINDS).optional(),
    updatedSince: z.iso
      .datetime({
        offset: true,
        message: 'Enter the time as an ISO 8601 date and time, such as 2026-11-30T12:00:00Z.',
      })
      .optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(IMPORT_POST_LIST_MAX_LIMIT)
      .default(IMPORT_POST_LIST_DEFAULT_LIMIT),
    cursor: z.string().min(1).max(300).optional(),
  })
  .strict();
export type ImportPostListQuery = z.infer<typeof importPostListQuerySchema>;
