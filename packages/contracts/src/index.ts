/**
 * The shapes that cross the API boundary. The server validates requests against these
 * schemas and the web app uses the same types, so the two cannot drift apart.
 */
import { z } from 'zod';

export {
  InvalidLocalTimeError,
  addDays,
  addMonths,
  isCalendarDate,
  isoWeekday,
  monthGridDates,
  startOfWeek,
  startOfZonedDay,
  utcToZonedDate,
  utcToZonedInput,
  weekDates,
  zonedDateRange,
  zonedInputToUtc,
} from './time.js';

export const ORGANISATION_ROLES = ['owner', 'admin', 'member'] as const;
export const WORKSPACE_ROLES = ['admin', 'editor', 'publisher', 'approver', 'viewer'] as const;
export const WORKSPACE_STATUSES = ['active', 'planned', 'archived'] as const;

export type OrganisationRole = (typeof ORGANISATION_ROLES)[number];
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];
export type WorkspaceStatus = (typeof WORKSPACE_STATUSES)[number];

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 200;

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const slugSchema = z
  .string()
  .min(1)
  .max(60)
  .regex(slugPattern, 'Use lowercase letters, numbers and single hyphens.');

const nameSchema = z.string().trim().min(1).max(100);
const descriptionSchema = z.string().trim().max(500);

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const timeZoneSchema = z
  .string()
  .max(64)
  .refine(isTimeZone, 'Use an IANA time zone such as Europe/London.');

/** Turns a name into a slug: "Wellyboot Games!" becomes "wellyboot-games". */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

// ---------- Auth ----------

export const loginRequestSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(254)),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export interface UserDto {
  readonly id: string;
  readonly email: string;
  readonly name: string;
}

export interface OrganisationDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  /** The signed-in user's role in this organisation. */
  readonly role: OrganisationRole;
}

export interface SessionDto {
  readonly user: UserDto;
  readonly organisations: readonly OrganisationDto[];
}

// ---------- Workspaces ----------

export const createWorkspaceRequestSchema = z.object({
  name: nameSchema,
  /** Derived from the name when left out. */
  slug: slugSchema.optional(),
  description: descriptionSchema.optional(),
  timezone: timeZoneSchema.optional(),
  status: z.enum(WORKSPACE_STATUSES).optional(),
});
export type CreateWorkspaceRequest = z.infer<typeof createWorkspaceRequestSchema>;

export const updateWorkspaceRequestSchema = z
  .object({
    name: nameSchema,
    description: descriptionSchema,
    timezone: timeZoneSchema,
    status: z.enum(WORKSPACE_STATUSES),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Send at least one field to change.');
export type UpdateWorkspaceRequest = z.infer<typeof updateWorkspaceRequestSchema>;

export interface WorkspaceDto {
  readonly id: string;
  readonly organisationId: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string;
  readonly timezone: string;
  readonly status: WorkspaceStatus;
  /** Whether the signed-in user may change this workspace and its brands. */
  readonly canManage: boolean;
}

// ---------- Brands ----------

export const createBrandRequestSchema = z.object({
  name: nameSchema,
  /** Derived from the name when left out. */
  slug: slugSchema.optional(),
  description: descriptionSchema.optional(),
});
export type CreateBrandRequest = z.infer<typeof createBrandRequestSchema>;

export const updateBrandRequestSchema = z
  .object({ name: nameSchema, description: descriptionSchema })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Send at least one field to change.');
export type UpdateBrandRequest = z.infer<typeof updateBrandRequestSchema>;

export interface BrandDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string;
}

// ---------- Errors ----------

export const ERROR_CODES = [
  'validation_failed',
  'unauthenticated',
  'invalid_credentials',
  'too_many_attempts',
  'forbidden',
  'not_found',
  'conflict',
  'bad_origin',
  'cannot_schedule',
  'confirmation_required',
  'payload_too_large',
  'unsupported_media',
  'worker_unavailable',
  'internal_error',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    /** Present for validation_failed: one entry per rejected field. */
    readonly fields?: ReadonlyArray<{ readonly path: string; readonly message: string }>;
  };
}

// ---------- Platforms ----------

export const PLATFORMS = ['instagram', 'x'] as const;
export type Platform = (typeof PLATFORMS)[number];

/**
 * How a platform's posts go out.
 *
 * - `automatic`: the app publishes them itself when they are due, through the platform's API.
 * - `manual`: the app only reminds. When a post is due it becomes "ready to post", and a
 *   person posts it on the platform and then ticks it off in the app.
 */
export type PublishMode = 'automatic' | 'manual';

export interface PlatformRules {
  readonly label: string;
  readonly publishMode: PublishMode;
  readonly captionMaxLength: number;
  /** Null when the platform sets no limit. */
  readonly maxHashtags: number | null;
  readonly imageRequired: boolean;
  /**
   * Width divided by height. Images outside this range are rejected by the platform.
   * Null when the platform accepts any shape.
   */
  readonly minAspectRatio: number | null;
  readonly maxAspectRatio: number | null;
  /** Allowed characters and length of an account handle, without the leading @. */
  readonly handlePattern: RegExp;
}

/**
 * What each platform accepts. The composer and the server both check posts against this,
 * so a post that cannot be published is caught when it is scheduled, not when it is sent.
 */
export const PLATFORM_RULES: Readonly<Record<Platform, PlatformRules>> = {
  instagram: {
    label: 'Instagram',
    publishMode: 'automatic',
    captionMaxLength: 2200,
    maxHashtags: 30,
    imageRequired: true,
    minAspectRatio: 4 / 5,
    maxAspectRatio: 1.91,
    handlePattern: /^[A-Za-z0-9._]{1,30}$/,
  },
  x: {
    label: 'X',
    publishMode: 'manual',
    // A plain count of characters. X counts links as a fixed length and some emoji and
    // non-Latin characters as two, so this is approximate.
    captionMaxLength: 280,
    maxHashtags: null,
    // The post model keeps one optional image for every account, so X does not insist on one.
    imageRequired: false,
    minAspectRatio: null,
    maxAspectRatio: null,
    handlePattern: /^[A-Za-z0-9_]{1,15}$/,
  },
};

export function isManualPlatform(platform: Platform): boolean {
  return PLATFORM_RULES[platform].publishMode === 'manual';
}

/** Platforms the app posts to by hand: it reminds, a person posts. */
export const MANUAL_PLATFORMS: readonly Platform[] = PLATFORMS.filter(isManualPlatform);
/** Platforms the engine publishes to itself. */
export const AUTOMATIC_PLATFORMS: readonly Platform[] = PLATFORMS.filter(
  (platform) => !isManualPlatform(platform),
);

const xPostUrlSchema = z
  .url({ protocol: /^https$/, hostname: /^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i })
  // Reject sign-in details in the address, such as https://name@x.com/.
  .refine((value) => !/^https:\/\/[^/?#]*@/i.test(value));

/** True for an https address on x.com or twitter.com, with no sign-in details in it. */
export function isXPostUrl(value: string): boolean {
  return xPostUrlSchema.safeParse(value).success;
}

/** The address that opens X's composer with the text filled in. */
export function xIntentUrl(caption: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(caption)}`;
}

// ---------- Social accounts ----------

export const CONNECTION_STATUSES = ['not_connected', 'connected', 'needs_attention'] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export const createSocialAccountRequestSchema = z
  .object({
    platform: z.enum(PLATFORMS),
    /** With or without a leading @. Stored without it. */
    handle: z
      .string()
      .trim()
      .transform((value) => value.replace(/^@/, ''))
      .pipe(z.string().min(1).max(60)),
    displayName: z.string().trim().max(100).optional(),
  })
  .superRefine((value, context) => {
    if (!PLATFORM_RULES[value.platform].handlePattern.test(value.handle)) {
      context.addIssue({
        code: 'custom',
        path: ['handle'],
        message: `That is not a valid ${PLATFORM_RULES[value.platform].label} handle.`,
      });
    }
  });
export type CreateSocialAccountRequest = z.infer<typeof createSocialAccountRequestSchema>;

export interface SocialAccountDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly platform: Platform;
  /** Without the leading @. */
  readonly handle: string;
  readonly displayName: string;
  /** Posts can be drafted and scheduled for any account, but only published to a connected one. */
  readonly connectionStatus: ConnectionStatus;
  /** When the platform login stops working, if the platform said. Null when unknown or not connected. */
  readonly connectionExpiresAt: string | null;
}

// ---------- Instagram connection (Meta login) ----------

/**
 * How a Meta login ended. The server redirects to the app with one of these as `?meta=`, so
 * the app can show a fixed message and nothing else from Meta ever reaches the address bar.
 */
export const META_RESULTS = [
  'connected',
  'denied',
  'state_invalid',
  'not_configured',
  'exchange_failed',
  'no_accounts',
] as const;
export type MetaResult = (typeof META_RESULTS)[number];

export function isMetaResult(value: string | null | undefined): value is MetaResult {
  return (
    value !== null && value !== undefined && (META_RESULTS as readonly string[]).includes(value)
  );
}

/** Where the organisation's Meta login stands. "Reconnect needed" is `needs_attention`. */
export interface MetaConnectionDto {
  readonly id: string;
  readonly state: ConnectionStatus;
  /** When Meta said the login stops working. Null when Meta did not say, or when not connected. */
  readonly expiresAt: string | null;
  /** When the list of accounts was last read from Meta. */
  readonly refreshedAt: string | null;
}

/** The social account an Instagram account from the login is assigned to. */
export interface InstagramAssignmentDto {
  readonly accountId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly connectionStatus: ConnectionStatus;
}

/** An Instagram account Meta returned for the organisation's login. */
export interface InstagramAccountDto {
  /** This app's own ID for the row. It is not Instagram's ID. */
  readonly id: string;
  readonly username: string;
  /** False once Meta stopped returning the account. Its history is kept. */
  readonly available: boolean;
  readonly unavailableSince: string | null;
  /** Null when the account is not used by any workspace. */
  readonly assignment: InstagramAssignmentDto | null;
}

export interface InstagramBrandOptionDto {
  readonly id: string;
  readonly name: string;
}

export interface InstagramWorkspaceOptionDto {
  readonly id: string;
  readonly name: string;
  readonly brands: readonly InstagramBrandOptionDto[];
}

/** Everything the "Instagram accounts" page shows. No token or Instagram ID is ever in it. */
export interface InstagramOverviewDto {
  readonly organisationId: string;
  /** Null when no login has been made. */
  readonly connection: MetaConnectionDto | null;
  readonly accounts: readonly InstagramAccountDto[];
  /** Where an account can be assigned: every workspace of the organisation, with its brands. */
  readonly workspaces: readonly InstagramWorkspaceOptionDto[];
}

/** Assigns an Instagram account to a brand, which also fixes its workspace. */
export const assignInstagramAccountRequestSchema = z
  .object({ workspaceId: z.uuid(), brandId: z.uuid() })
  .strict();
export type AssignInstagramAccountRequest = z.infer<typeof assignInstagramAccountRequestSchema>;

// ---------- Media ----------

/** Uploads are JPEG only: the web app converts other formats before sending. */
export const MEDIA_MIME_TYPE = 'image/jpeg';
export const MEDIA_MAX_BYTES = 8 * 1024 * 1024;

export interface MediaAssetDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly filename: string;
  /** Public address of the image. */
  readonly url: string;
  readonly fileSize: number;
  readonly width: number;
  readonly height: number;
}

// ---------- Posts ----------

export const VARIANT_STATUSES = [
  'draft',
  'scheduled',
  'ready_to_post',
  'publishing',
  'published',
  'failed',
  'cancelled',
] as const;
export type VariantStatus = (typeof VARIANT_STATUSES)[number];

/** Statuses in which a variant has reached, or is reaching, the platform and cannot be edited. */
export const LOCKED_VARIANT_STATUSES: readonly VariantStatus[] = ['publishing', 'published'];

export const CAPTION_MAX_LENGTH = 5000;

const variantInputSchema = z.object({
  socialAccountId: z.uuid(),
  caption: z.string().max(CAPTION_MAX_LENGTH),
  /** UTC instant in ISO 8601 form. Null keeps the variant a draft. */
  scheduledAt: z.iso.datetime().nullable(),
});
export type VariantInput = z.infer<typeof variantInputSchema>;

export const savePostRequestSchema = z
  .object({
    brandId: z.uuid(),
    /** Internal name for the post. Never published. */
    title: z.string().trim().max(120),
    mediaAssetId: z.uuid().nullable(),
    /** May be empty: a post with no accounts is a draft that is not going anywhere yet. */
    variants: z.array(variantInputSchema).max(20),
  })
  .superRefine((value, context) => {
    const seen = new Set<string>();
    value.variants.forEach((variant, index) => {
      if (seen.has(variant.socialAccountId)) {
        context.addIssue({
          code: 'custom',
          path: ['variants', index, 'socialAccountId'],
          message: 'Each account can appear only once in a post.',
        });
      }
      seen.add(variant.socialAccountId);
    });
  });
export type SavePostRequest = z.infer<typeof savePostRequestSchema>;

/**
 * Why a variant failed, which decides what is safe to do next.
 *
 * - `rejected`: the platform refused it. It was not published. Fix it and try again.
 * - `not_connected`: the account cannot be published to yet. It was not published.
 * - `gave_up`: temporary errors continued through every automatic retry. It was not published.
 * - `missed`: the time passed while the app was not running. It was not published.
 * - `uncertain`: contact with the platform was lost partway through. It may have been
 *   published. Check the account before trying again, or the post may go out twice.
 */
export const FAILURE_KINDS = [
  'rejected',
  'not_connected',
  'gave_up',
  'missed',
  'uncertain',
] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];

/** Statuses from which a variant can be sent for publishing straight away. */
export const PUBLISHABLE_NOW_STATUSES: readonly VariantStatus[] = [
  'draft',
  'scheduled',
  'failed',
  'cancelled',
];

export const publishNowRequestSchema = z.object({
  /**
   * Must be true to publish a variant whose last failure was `uncertain`. It states that
   * the person has checked the account and the post is not already there.
   */
  confirmNotPublished: z.boolean().optional(),
});
export type PublishNowRequest = z.infer<typeof publishNowRequestSchema>;

/**
 * Posts to every account of a saved post that can be posted now. Nothing here confirms an
 * `uncertain` failure: those accounts are always skipped.
 */
export const publishPostNowRequestSchema = z.object({
  /**
   * Accounts whose last attempt ended `uncertain` before the post was saved. Saving clears
   * that mark, so the web app names them here to keep them out of this action.
   */
  uncertainAccountIds: z.array(z.uuid()).max(20).optional(),
});
export type PublishPostNowRequest = z.infer<typeof publishPostNowRequestSchema>;

/** What "post now" did for one account. */
export interface PublishPostNowAccountDto {
  readonly variantId: string;
  readonly socialAccountId: string;
  readonly platform: Platform;
  readonly handle: string;
  /**
   * `publishing`: scheduled for now, the scheduler publishes it.
   * `ready_to_post`: ready to be posted by hand.
   * `skipped`: left as it was, for the reasons given.
   */
  readonly outcome: 'publishing' | 'ready_to_post' | 'skipped';
  /** Plain reasons, one or more when skipped, empty otherwise. */
  readonly reasons: readonly string[];
}

export interface PublishPostNowResponse {
  readonly post: PostDto;
  readonly results: readonly PublishPostNowAccountDto[];
}

/**
 * Marks a ready-to-post variant as posted. The person has posted it on the platform by hand.
 * The address of the post is optional and, when given, must be an https x.com or twitter.com one.
 */
export const markPostedRequestSchema = z.object({
  postUrl: z
    .string()
    .trim()
    .max(500)
    .refine((value) => value === '' || isXPostUrl(value), {
      message: 'Enter an https address on x.com or twitter.com, or leave this empty.',
    })
    .transform((value) => (value === '' ? null : value))
    .nullish(),
});
export type MarkPostedRequest = z.input<typeof markPostedRequestSchema>;

export interface PublishingSummaryDto {
  readonly scheduled: number;
  /** Posts to be made by hand whose time has come. */
  readonly readyToPost: number;
  readonly publishing: number;
  readonly published: number;
  readonly failed: number;
}

export interface VariantDto {
  readonly id: string;
  readonly socialAccountId: string;
  readonly platform: Platform;
  readonly handle: string;
  readonly caption: string;
  readonly status: VariantStatus;
  /** UTC instant in ISO 8601 form. */
  readonly scheduledAt: string | null;
  readonly publishedAt: string | null;
  readonly externalPostId: string | null;
  /** The post's public address on the platform, when the platform gave one. */
  readonly externalUrl: string | null;
  readonly failureReason: string | null;
  readonly failureKind: FailureKind | null;
}

export interface PostDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly title: string;
  readonly media: MediaAssetDto | null;
  readonly variants: readonly VariantDto[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Counts hashtags the way platforms do: a # followed by letters, digits or underscores. */
export function countHashtags(caption: string): number {
  return caption.match(/(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu)?.length ?? 0;
}

/**
 * Why a variant cannot be scheduled yet. An empty list means it can.
 * Drafts are allowed to fail these checks; scheduled variants are not.
 */
export function schedulingProblems(
  platform: Platform,
  variant: { readonly caption: string },
  media: { readonly width: number; readonly height: number } | null,
): string[] {
  const rules = PLATFORM_RULES[platform];
  const problems: string[] = [];
  const length = [...variant.caption].length;
  if (length > rules.captionMaxLength) {
    problems.push(
      `The caption is ${length} characters. ${rules.label} allows ${rules.captionMaxLength}.`,
    );
  }
  const hashtags = countHashtags(variant.caption);
  if (rules.maxHashtags !== null && hashtags > rules.maxHashtags) {
    problems.push(
      `The caption has ${hashtags} hashtags. ${rules.label} allows ${rules.maxHashtags}.`,
    );
  }
  if (media === null) {
    if (rules.imageRequired) problems.push(`${rules.label} posts need an image.`);
  } else if (rules.minAspectRatio !== null && rules.maxAspectRatio !== null) {
    const ratio = media.width / media.height;
    // A small tolerance, because 1080 x 566 (the usual "1.91:1") is 1.908.
    if (ratio < rules.minAspectRatio - 0.005 || ratio > rules.maxAspectRatio + 0.005) {
      problems.push(
        `The image is ${media.width} x ${media.height}. ${rules.label} needs a shape between 4:5 (tall) and 1.91:1 (wide).`,
      );
    }
  }
  return problems;
}

/** A post waiting to be made by hand. */
export interface ReadyToPostItemDto {
  readonly variantId: string;
  readonly postId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  /** The zone the workspace shows times in. */
  readonly workspaceTimezone: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly platform: Platform;
  readonly handle: string;
  /** The post's internal title. May be empty. */
  readonly title: string;
  readonly caption: string;
  /** When it was due, as a UTC instant. */
  readonly scheduledAt: string;
  /** Null when the post has no image. */
  readonly image: {
    readonly url: string;
    readonly filename: string;
    readonly width: number;
    readonly height: number;
  } | null;
}

export interface ReadyToPostDto {
  /** Oldest first. */
  readonly items: readonly ReadyToPostItemDto[];
  readonly count: number;
}

// ---------- Calendar ----------

/** The zone the organisation-wide calendar is shown in. Workspace calendars use their own. */
export const DEFAULT_TIME_ZONE = 'Europe/London';

/** The longest span one calendar request may cover. A month view shows at most six weeks. */
export const CALENDAR_MAX_RANGE_DAYS = 45;

export const calendarQuerySchema = z
  .object({
    /** UTC instants in ISO 8601 form. Entries at or after `from` and before `to` are returned. */
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    workspaceId: z.uuid().optional(),
    brandId: z.uuid().optional(),
  })
  .superRefine((value, context) => {
    const span = Date.parse(value.to) - Date.parse(value.from);
    if (span <= 0) {
      context.addIssue({ code: 'custom', path: ['to'], message: 'Must be after "from".' });
    } else if (span > CALENDAR_MAX_RANGE_DAYS * 24 * 60 * 60 * 1000) {
      context.addIssue({
        code: 'custom',
        path: ['to'],
        message: `The range can cover at most ${CALENDAR_MAX_RANGE_DAYS} days.`,
      });
    }
  });
export type CalendarQuery = z.infer<typeof calendarQuerySchema>;

/** One variant on the calendar: a post going to one account at one time. */
export interface CalendarEntryDto {
  readonly variantId: string;
  readonly postId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly platform: Platform;
  readonly handle: string;
  /** The post's internal title. May be empty. */
  readonly title: string;
  /** The start of the caption, at most 140 characters. */
  readonly captionPreview: string;
  readonly status: VariantStatus;
  /**
   * Where the entry sits on the calendar, as a UTC instant: when it was published if it
   * has been, otherwise when it is scheduled.
   */
  readonly at: string;
  readonly imageUrl: string | null;
}
