/**
 * The shapes that cross the API boundary. The server validates requests against these
 * schemas and the web app uses the same types, so the two cannot drift apart.
 */
import { z } from 'zod';
import { DISCORD_LINK_RESERVE, discordSendsVideoAsLink, videoProblems } from './video.js';
import type { VideoAssetDto, VideoFacts } from './video.js';
import type { PostSource } from './imports.js';
import type { PostDraftDto } from './drafts.js';
import { MAX_PLANNED_WEEK } from './schedule.js';
import { isCalendarDate } from './time.js';
import type { AccountLastTestDto, AppDeletion, InstagramDeleteState } from './accountTests.js';
import { tiktokPostSettingsSchema } from './tiktok.js';
import type { TiktokAccountDto, TiktokPostSettings } from './tiktok.js';
import { ventureColourSchema } from './ventureColours.js';
import { youtubePostSettingsSchema } from './youtube.js';
import type { YoutubeAccountDto, YoutubePostSettings } from './youtube.js';
import type { LinkedinAccountDto } from './linkedin.js';
import type { PostizAccountDto } from './postiz.js';
import { POST_KINDS, trendSoundSchema, trendUseBySchema } from './trends.js';
import type { PostKind } from './trends.js';

export {
  InvalidLocalTimeError,
  addDays,
  addMonths,
  daysBetween,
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
export * from './bulkAccounts.js';
export * from './schedule.js';
export * from './campaigns.js';
export * from './campaignSuggestions.js';
export * from './approvals.js';
export * from './overview.js';
export * from './recommend.js';
export * from './plans.js';
export * from './imports.js';
export * from './drafts.js';
export * from './externalPosts.js';
export * from './video.js';
export * from './accountTests.js';
export * from './tiktok.js';
export * from './youtube.js';
export * from './linkedin.js';
export * from './postiz.js';
export * from './ventureColours.js';
export * from './trends.js';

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
    /** `#rrggbb`. Only an organisation owner or admin may change it. */
    colour: ventureColourSchema,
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
  /**
   * The venture's colour, `#rrggbb`, or null when none is stored. Draw `ventureColourOf(...)`,
   * which falls back to a palette colour.
   */
  readonly colour: string | null;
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
  'key_scope',
  'unknown_campaign',
  'code_taken',
  'invalid_content',
  'post_locked',
  'draft_limit',
  'suggestion_limit',
  'stale_claim',
  'post_missing',
  'not_found',
  'conflict',
  'bad_origin',
  'cannot_schedule',
  'confirmation_required',
  'still_on_platform',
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

export const PLATFORMS = [
  'instagram',
  'x',
  'facebook',
  'linkedin',
  'tiktok',
  'youtube',
  'discord',
] as const;
export type Platform = (typeof PLATFORMS)[number];

/**
 * How a platform's posts go out.
 *
 * - `automatic`: the app publishes them itself when they are due, through the platform's API.
 * - `manual`: the app only reminds. When a post is due it becomes "ready to post", and a
 *   person posts it on the platform and then ticks it off in the app.
 * - `either`: decided per account. An account that is linked publishes automatically, and one
 *   that is not stays manual. What "linked" means is the platform's `linkVia`: an assignment
 *   through the organisation's Meta login, or a stored incoming webhook.
 *
 * An account's own mode is always `automatic` or `manual`: see `accountPublishMode`.
 */
export type PublishMode = 'automatic' | 'manual' | 'either';

/** How one account's posts go out. */
export type AccountPublishMode = 'automatic' | 'manual';

/**
 * What an account is called on a platform.
 *
 * - `handle`: a short, unique @name. Stored without the @ and in lower case, shown with an @.
 * - `display_name`: a page or server name such as "Adopt Dont Shop". It may contain spaces and
 *   capitals. Stored and shown as written, never with an @.
 */
export type AccountNameKind = 'handle' | 'display_name';

/**
 * How an account on a platform gets linked, so that the app can publish to it.
 *
 * - `meta_login`: it is assigned to an account of the organisation's Meta login.
 * - `webhook`: an incoming webhook address is stored for it (Discord).
 * - `tiktok_login`: the account has been connected to TikTok with its own login (one login, one
 *   TikTok account, so there is no organisation-wide login as there is for Meta).
 *   A TikTok account linked to a TikTok channel in Postiz counts as linked too (see postiz.ts).
 * - `youtube_login`: the account has been connected to YouTube with its own Google login (one login,
 *   one channel).
 * - `linkedin_login`: the account is linked to a LinkedIn page (company or showcase page) that the
 *   organisation's LinkedIn login administers (one login, many pages, as for Meta).
 * - null: the platform is never linked; it is posted by hand.
 */
export type LinkVia =
  'meta_login' | 'webhook' | 'tiktok_login' | 'youtube_login' | 'linkedin_login' | null;

export interface PlatformRules {
  readonly label: string;
  readonly publishMode: PublishMode;
  /** What links an account on this platform. Only meaningful when posts can be automatic. */
  readonly linkVia: LinkVia;
  /** A plain count of characters. Platforms count some characters differently, so it is approximate. */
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
  /**
   * The most images this platform takes in one post. Checked when a post with two or more
   * images is scheduled to it. Null when no limit is known (UNVERIFIED, see docs/setup/meta-app.md).
   */
  readonly maxImages: number | null;
  /**
   * True when this app's provider for the platform can send a post with several images
   * (Instagram carousel, Facebook multi-photo post, Discord message with several embeds). A
   * post with several images is posted by hand on every platform where this is false.
   */
  readonly multiImagePublishing: boolean;
  /**
   * True when this app's provider for the platform can send a stored video (an Instagram
   * reel, a Facebook Page reel, a Discord attachment or link). A post with a video is posted by
   * hand on every platform where this is false.
   */
  readonly videoPublishing: boolean;
  /**
   * True when this app's provider sends only videos here (TikTok). A post with no stored video,
   * whatever its format, is posted by hand on such a platform.
   */
  readonly videoOnly: boolean;
  readonly nameKind: AccountNameKind;
  /** What the account name field is called in forms: "Handle", "Page name", "Server name". */
  readonly nameLabel: string;
  /** Allowed characters and length of an account name, after it has been trimmed. */
  readonly namePattern: RegExp;
  /** Said when a name does not match `namePattern`. */
  readonly nameProblem: string;
  /** The platform's own domains, without `www.`, `m.` or `mobile.`. Addresses must be on one of these. */
  readonly hosts: readonly string[];
  /** Where "Open <platform>" goes when the account has no profile address. */
  readonly homeUrl: string;
  /** Opens the platform's composer with the caption filled in, for platforms that have one. */
  readonly captionUrl: ((caption: string) => string) | null;
  /** True when posts here are normally video, which this app can store but not send here. */
  readonly videoFirst: boolean;
}

const DISPLAY_NAME_PATTERN = /^[^\p{Cc}]{1,100}$/u;
const DISPLAY_NAME_PROBLEM = 'Use 1 to 100 characters, with no line breaks or control characters.';

/**
 * What each platform accepts. The composer and the server both check posts against this,
 * so a post that cannot be published is caught when it is scheduled, not when it is sent.
 *
 * Whether a platform is automatic, manual or decided per account is only this data: the
 * engine, the API and the web app all read `publishMode` through `accountPublishMode`. To make
 * a platform automatic, change it here and register a provider for it.
 */
export const PLATFORM_RULES: Readonly<Record<Platform, PlatformRules>> = {
  instagram: {
    label: 'Instagram',
    publishMode: 'automatic',
    linkVia: 'meta_login',
    captionMaxLength: 2200,
    maxHashtags: 30,
    imageRequired: true,
    minAspectRatio: 4 / 5,
    maxAspectRatio: 1.91,
    maxImages: 20,
    multiImagePublishing: true,
    videoPublishing: true,
    videoOnly: false,
    nameKind: 'handle',
    nameLabel: 'Handle',
    namePattern: /^[A-Za-z0-9._]{1,30}$/,
    nameProblem: 'Use 1 to 30 letters, numbers, full stops or underscores.',
    hosts: ['instagram.com'],
    homeUrl: 'https://www.instagram.com/',
    captionUrl: null,
    videoFirst: false,
  },
  x: {
    label: 'X',
    publishMode: 'manual',
    linkVia: null,
    // X counts links as a fixed length and some emoji and non-Latin characters as two.
    captionMaxLength: 280,
    maxHashtags: null,
    // The post model keeps one optional image for every account, so X does not insist on one.
    imageRequired: false,
    minAspectRatio: null,
    maxAspectRatio: null,
    maxImages: 4,
    multiImagePublishing: false,
    videoPublishing: false,
    videoOnly: false,
    nameKind: 'handle',
    nameLabel: 'Handle',
    namePattern: /^[A-Za-z0-9_]{1,15}$/,
    nameProblem: 'Use 1 to 15 letters, numbers or underscores.',
    hosts: ['x.com', 'twitter.com'],
    homeUrl: 'https://x.com/home',
    captionUrl: (caption) => `https://x.com/intent/post?text=${encodeURIComponent(caption)}`,
    videoFirst: false,
  },
  facebook: {
    label: 'Facebook',
    // A Page linked through the Meta login publishes automatically; any other account is posted by hand.
    publishMode: 'either',
    linkVia: 'meta_login',
    captionMaxLength: 63206,
    maxHashtags: null,
    imageRequired: false,
    minAspectRatio: null,
    maxAspectRatio: null,
    // A Facebook Page is known by its name, which may have spaces and capitals.
    maxImages: 10,
    multiImagePublishing: true,
    videoPublishing: true,
    videoOnly: false,
    nameKind: 'display_name',
    nameLabel: 'Page name',
    namePattern: DISPLAY_NAME_PATTERN,
    nameProblem: DISPLAY_NAME_PROBLEM,
    hosts: ['facebook.com', 'fb.com', 'fb.me'],
    homeUrl: 'https://www.facebook.com/',
    captionUrl: null,
    videoFirst: false,
  },
  linkedin: {
    label: 'LinkedIn',
    // A LinkedIn account linked to a page of the organisation's LinkedIn login publishes
    // automatically (text, one image, several images as a multi-image post, a video); any other
    // LinkedIn account is posted by hand. Nothing is linked until LinkedIn has approved the app.
    publishMode: 'either',
    linkVia: 'linkedin_login',
    captionMaxLength: 3000,
    maxHashtags: null,
    imageRequired: false,
    minAspectRatio: null,
    maxAspectRatio: null,
    maxImages: 20,
    multiImagePublishing: true,
    videoPublishing: true,
    videoOnly: false,
    nameKind: 'handle',
    nameLabel: 'Handle',
    namePattern: /^[A-Za-z0-9-]{3,100}$/,
    nameProblem: 'Use 3 to 100 letters, numbers or hyphens, as in the page address.',
    hosts: ['linkedin.com', 'lnkd.in'],
    homeUrl: 'https://www.linkedin.com/feed/',
    captionUrl: null,
    videoFirst: false,
  },
  tiktok: {
    label: 'TikTok',
    // A TikTok account connected with its own TikTok login, or linked to a TikTok channel in
    // Postiz, publishes automatically (videos only); any other TikTok account is posted by hand.
    publishMode: 'either',
    linkVia: 'tiktok_login',
    captionMaxLength: 2200,
    maxHashtags: null,
    imageRequired: false,
    minAspectRatio: null,
    maxAspectRatio: null,
    maxImages: 35,
    multiImagePublishing: false,
    videoPublishing: true,
    videoOnly: true,
    nameKind: 'handle',
    nameLabel: 'Handle',
    namePattern: /^[A-Za-z0-9._]{2,24}$/,
    nameProblem: 'Use 2 to 24 letters, numbers, full stops or underscores.',
    hosts: ['tiktok.com'],
    homeUrl: 'https://www.tiktok.com/upload',
    captionUrl: null,
    videoFirst: true,
  },
  youtube: {
    label: 'YouTube',
    // A YouTube account connected with its own Google login publishes automatically (videos
    // only); any other YouTube account is posted by hand.
    publishMode: 'either',
    linkVia: 'youtube_login',
    captionMaxLength: 5000,
    maxHashtags: null,
    imageRequired: false,
    minAspectRatio: null,
    maxAspectRatio: null,
    maxImages: null,
    multiImagePublishing: false,
    videoPublishing: true,
    videoOnly: true,
    nameKind: 'handle',
    nameLabel: 'Handle',
    namePattern: /^[A-Za-z0-9._-]{3,30}$/,
    nameProblem: 'Use 3 to 30 letters, numbers, full stops, hyphens or underscores.',
    hosts: ['youtube.com', 'youtu.be'],
    homeUrl: 'https://studio.youtube.com/',
    captionUrl: null,
    videoFirst: true,
  },
  discord: {
    label: 'Discord',
    // A channel with a stored incoming webhook publishes automatically; any other account is posted by hand.
    publishMode: 'either',
    linkVia: 'webhook',
    captionMaxLength: 2000,
    maxHashtags: null,
    imageRequired: false,
    minAspectRatio: null,
    maxAspectRatio: null,
    // A Discord server is known by its name, which may have spaces and capitals.
    maxImages: 10,
    multiImagePublishing: true,
    videoPublishing: true,
    videoOnly: false,
    nameKind: 'display_name',
    nameLabel: 'Server name',
    namePattern: DISPLAY_NAME_PATTERN,
    nameProblem: DISPLAY_NAME_PROBLEM,
    hosts: ['discord.gg', 'discord.com'],
    homeUrl: 'https://discord.com/channels/@me',
    captionUrl: null,
    videoFirst: false,
  },
};

/**
 * How an account's posts go out. A platform with a fixed mode decides it. A platform that is
 * `either` publishes automatically for an account that is linked (`linked`),
 * and by hand otherwise.
 *
 * `linked` is the one meaning of "linked" for every platform: the account has what its
 * platform's `linkVia` asks for. The API computes it in one place (`isLinked`).
 */
export function accountPublishMode(platform: Platform, linked: boolean): AccountPublishMode {
  const mode = PLATFORM_RULES[platform].publishMode;
  if (mode === 'either') return linked ? 'automatic' : 'manual';
  return mode;
}

/** True when an account on this platform can be posted to by hand: always, or while unlinked. */
export function canPostByHand(platform: Platform): boolean {
  return PLATFORM_RULES[platform].publishMode !== 'automatic';
}

/** True when an account on this platform can be published to by the app: always, or once linked. */
export function canPublishAutomatically(platform: Platform): boolean {
  return PLATFORM_RULES[platform].publishMode !== 'manual';
}

/** Platforms where an account may be posted to by hand (including those decided per account). */
export const MANUAL_PLATFORMS: readonly Platform[] = PLATFORMS.filter(canPostByHand);
/** Platforms where an account may be published to by the engine (including those decided per account). */
export const AUTOMATIC_PLATFORMS: readonly Platform[] = PLATFORMS.filter(canPublishAutomatically);
/** Platforms whose accounts are always published to by the engine. */
export const ALWAYS_AUTOMATIC_PLATFORMS: readonly Platform[] = PLATFORMS.filter(
  (platform) => PLATFORM_RULES[platform].publishMode === 'automatic',
);
/** Platforms whose accounts are always posted to by hand. */
export const ALWAYS_MANUAL_PLATFORMS: readonly Platform[] = PLATFORMS.filter(
  (platform) => PLATFORM_RULES[platform].publishMode === 'manual',
);
/** Platforms whose accounts are published to by the engine only once linked. */
export const EITHER_PLATFORMS: readonly Platform[] = PLATFORMS.filter(
  (platform) => PLATFORM_RULES[platform].publishMode === 'either',
);

/**
 * An account's name as it should be shown: "@alpha" for a handle, "Adopt Dont Shop" for a
 * display name. Every place that shows an account name goes through this.
 */
export function formatAccountName(platform: Platform, name: string): string {
  return PLATFORM_RULES[platform].nameKind === 'handle' ? `@${name}` : name;
}

/** The platform, then the account: "X @alpha", "Facebook Adopt Dont Shop". */
export function formatPlatformAccount(platform: Platform, name: string): string {
  return `${PLATFORM_RULES[platform].label} ${formatAccountName(platform, name)}`;
}

/** The account, then the platform: "@alpha (X)", "Adopt Dont Shop (Facebook)". */
export function formatAccountWithPlatform(platform: Platform, name: string): string {
  return `${formatAccountName(platform, name)} (${PLATFORM_RULES[platform].label})`;
}

/** What a person typed for an account name, tidied: trimmed, and for handles without @ or capitals. */
export function normaliseAccountName(platform: Platform, input: string): string {
  const trimmed = input.trim();
  if (PLATFORM_RULES[platform].nameKind === 'handle') {
    return trimmed.replace(/^@/, '').toLowerCase();
  }
  return trimmed.replace(/ {2,}/g, ' ');
}

/** Why an account name is not valid for the platform, or null when it is. Pass the normalised name. */
export function accountNameProblem(platform: Platform, name: string): string | null {
  const rules = PLATFORM_RULES[platform];
  if (rules.namePattern.test(name)) return null;
  return `That is not a valid ${rules.label} ${rules.nameKind === 'handle' ? 'handle' : 'name'}. ${rules.nameProblem}`;
}

const ADDRESS_MAX_LENGTH = 500;

/** Accepts a prefix on the platform's own domain, so `www.x.com` and `mobile.x.com` count as `x.com`. */
const httpsUrlSchema = z.url({ protocol: /^https$/ });
const HOST_PREFIX = /^(?:www\.|m\.|mobile\.)/;

/** True for an https address on one of the platform's own domains, with no sign-in details or port. */
export function isPlatformUrl(platform: Platform, value: string): boolean {
  if (!httpsUrlSchema.safeParse(value).success) return false;
  // The part between "https://" and the first / ? or #. Sign-in details (@) and ports (:) are refused.
  const authority = /^https:\/\/([^/?#]*)/i.exec(value)?.[1];
  if (authority === undefined || /[@:]/.test(authority)) return false;
  const host = authority.toLowerCase().replace(HOST_PREFIX, '');
  return PLATFORM_RULES[platform].hosts.includes(host);
}

/** "x.com or twitter.com", "facebook.com, fb.com or fb.me". */
export function allowedSitesText(platform: Platform): string {
  const hosts = PLATFORM_RULES[platform].hosts;
  if (hosts.length === 1) return hosts[0] ?? '';
  return `${hosts.slice(0, -1).join(', ')} or ${hosts[hosts.length - 1] ?? ''}`;
}

/**
 * Why an optional address is not acceptable for the platform, or null when it is empty or fine.
 * `what` names the address in the message: "post address", "profile address".
 */
export function platformUrlProblem(platform: Platform, value: string): string | null {
  const text = value.trim();
  if (text === '' || (text.length <= ADDRESS_MAX_LENGTH && isPlatformUrl(platform, text))) {
    return null;
  }
  return `Enter an https address on ${allowedSitesText(platform)}, or leave this empty.`;
}

/**
 * Where "Open <platform>" goes for a post waiting to be made by hand. X opens its composer
 * with the caption in it. Others open the account's profile address when it has one, and
 * otherwise the platform's own home or compose page.
 */
export function platformOpenUrl(
  platform: Platform,
  caption: string,
  profileUrl: string | null,
): string {
  const rules = PLATFORM_RULES[platform];
  if (rules.captionUrl !== null) return rules.captionUrl(caption);
  return profileUrl ?? rules.homeUrl;
}

// ---------- Social accounts ----------

export const CONNECTION_STATUSES = ['not_connected', 'connected', 'needs_attention'] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

const profileUrlInputSchema = z
  .string()
  .trim()
  .max(ADDRESS_MAX_LENGTH)
  .transform((value) => (value === '' ? null : value))
  .nullish();

export const createSocialAccountRequestSchema = z
  .object({
    platform: z.enum(PLATFORMS),
    /**
     * The account's name on the platform. For a handle platform this may have a leading @,
     * which is dropped. For a display-name platform (Facebook, Discord) it is the page or
     * server name as written. The field is called `handle` for every platform.
     */
    handle: z.string().trim().min(1).max(100),
    displayName: z.string().trim().max(100).optional(),
    /** The address of the account's page on the platform. Must be on the platform's own domains. */
    profileUrl: profileUrlInputSchema,
  })
  .transform((value, context) => {
    const handle = normaliseAccountName(value.platform, value.handle);
    const nameProblem = accountNameProblem(value.platform, handle);
    if (nameProblem !== null) {
      context.addIssue({ code: 'custom', path: ['handle'], message: nameProblem });
    }
    const profileUrl = value.profileUrl ?? null;
    if (profileUrl !== null) {
      const urlProblem = platformUrlProblem(value.platform, profileUrl);
      if (urlProblem !== null) {
        context.addIssue({ code: 'custom', path: ['profileUrl'], message: urlProblem });
      }
    }
    return {
      platform: value.platform,
      handle,
      ...(value.displayName === undefined ? {} : { displayName: value.displayName }),
      ...(profileUrl === null ? {} : { profileUrl }),
    };
  });
export type CreateSocialAccountRequest = z.output<typeof createSocialAccountRequestSchema>;

/** Changes an account's profile address. Null or empty clears it. The server checks it against the platform. */
export const updateSocialAccountRequestSchema = z.object({ profileUrl: profileUrlInputSchema });
export type UpdateSocialAccountRequest = z.input<typeof updateSocialAccountRequestSchema>;

// ---------- Discord webhooks ----------

const DISCORD_WEBHOOK_HOSTS: readonly string[] = [
  'discord.com',
  'discordapp.com',
  'canary.discord.com',
  'ptb.discord.com',
  'canary.discordapp.com',
  'ptb.discordapp.com',
];
/** https://<host>/api[/vN]/webhooks/<id>/<token>, then an optional slash, query or fragment. */
const DISCORD_WEBHOOK_ADDRESS =
  /^https:\/\/([^/?#@:]+)\/api(?:\/v\d{1,2})?\/webhooks\/(\d{15,25})\/([A-Za-z0-9._-]{20,200})\/?(?:[?#].*)?$/i;

export interface DiscordWebhookAddress {
  readonly id: string;
  /** The secret part. Whoever holds it can post to the channel. */
  readonly token: string;
}

/**
 * Reads a pasted Discord webhook address: https, a Discord host (including the canary and ptb
 * variants and the older discordapp.com), `/api/webhooks/<id>/<token>` with an optional
 * `/api/v10`-style version, and no sign-in details or port. A query or fragment is ignored.
 * Returns null for anything else. Only the shape is checked: Discord is asked separately.
 */
export function parseDiscordWebhookUrl(value: string): DiscordWebhookAddress | null {
  const match = DISCORD_WEBHOOK_ADDRESS.exec(value.trim());
  const host = match?.[1]?.toLowerCase();
  const id = match?.[2];
  const token = match?.[3];
  if (host === undefined || !DISCORD_WEBHOOK_HOSTS.includes(host)) return null;
  return id === undefined || token === undefined ? null : { id, token };
}

export const DISCORD_WEBHOOK_PROBLEM =
  'Enter the webhook address from Discord. It starts with https://discord.com/api/webhooks/ and has two long parts after that.';

/** Sets or replaces the Discord webhook of an account. The address is a secret: it is never echoed back. */
export const setDiscordWebhookRequestSchema = z.object({
  url: z
    .string()
    .trim()
    .max(600, DISCORD_WEBHOOK_PROBLEM)
    .refine((value) => parseDiscordWebhookUrl(value) !== null, DISCORD_WEBHOOK_PROBLEM),
});
export type SetDiscordWebhookRequest = z.input<typeof setDiscordWebhookRequestSchema>;

export interface DiscordWebhookDto {
  /** The name the webhook has on Discord. */
  readonly name: string;
  readonly channelId: string;
}

export interface SocialAccountDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly platform: Platform;
  /**
   * The account's name on the platform. Without a leading @ for a handle platform, and as
   * written for a display-name platform. Show it with `formatAccountName`.
   */
  readonly handle: string;
  readonly displayName: string;
  /** The address of the account's page on the platform, when one was saved. */
  readonly profileUrl: string | null;
  /** Posts can be drafted and scheduled for any account, but only published to a connected one. */
  readonly connectionStatus: ConnectionStatus;
  /**
   * How this account's posts go out. `automatic` for Instagram and for a Facebook Page linked
   * through the Meta login, `manual` for every other account.
   */
  readonly publishMode: AccountPublishMode;
  /** When the platform login stops working, if the platform said. Null when unknown or not connected. */
  readonly connectionExpiresAt: string | null;
  /**
   * The Discord webhook stored for this account: the webhook's own name and its channel ID. The
   * address itself is a secret and is never returned. Null when none is stored, and for every
   * other platform.
   */
  readonly discordWebhook: DiscordWebhookDto | null;
  /**
   * TikTok only: how the account's own TikTok login stands. Null when the account has none (it is
   * posted by hand), and for every other platform. No token is ever in it.
   */
  readonly tiktok: TiktokAccountDto | null;
  /**
   * YouTube only: how the account's own Google login stands. Null when the account has none (it
   * is posted by hand), and for every other platform. No token is ever in it.
   */
  readonly youtube: YoutubeAccountDto | null;
  /**
   * LinkedIn only: the page the account is linked to through the organisation's LinkedIn login.
   * Null when it is not linked (it is posted by hand), and for every other platform.
   */
  readonly linkedin: LinkedinAccountDto | null;
  /**
   * TikTok only: the Postiz channel the account publishes through. Null when it is not linked to
   * one, and for every other platform. A TikTok account linked to Postiz is published through
   * Postiz whether or not it also has its own TikTok login.
   */
  readonly postiz: PostizAccountDto | null;
  /**
   * Whether the app can delete a post on this account itself, as far as it knows. Instagram is
   * `unknown` until a delete has been tried, then `app` or `by_hand` (refused).
   */
  readonly appDeletion: AppDeletion;
  /** The latest "Test this account" run, or null when the account has never been tested. */
  readonly lastTest: AccountLastTestDto | null;
}

// ---------- Meta connection (Instagram and Facebook) ----------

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
  /** What the last attempt to delete an Instagram post learned. */
  readonly instagramDeletion: InstagramDeleteState;
}

/** The social account a Meta account (an Instagram account or a Facebook Page) is assigned to. */
export interface MetaAssignmentDto {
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
  readonly assignment: MetaAssignmentDto | null;
}

/** A Facebook Page Meta returned for the organisation's login. */
export interface FacebookPageDto {
  /** This app's own ID for the row. It is not Facebook's ID. */
  readonly id: string;
  readonly name: string;
  /** The Page's address on facebook.com, when Meta gave one. */
  readonly link: string | null;
  /** The Page's @username, when it has one. */
  readonly username: string | null;
  /** False once Meta stopped returning the Page. Its history is kept. */
  readonly available: boolean;
  readonly unavailableSince: string | null;
  /** Null when the Page is not used by any workspace. */
  readonly assignment: MetaAssignmentDto | null;
}

/**
 * What the last attempt to list Facebook Pages found.
 *
 * - `not_checked`: never tried, such as for a login made before Pages were supported.
 * - `available`: Meta listed the Pages (there may be none).
 * - `permission_missing`: the login does not include the Page permissions.
 * - `error`: Meta failed for another reason. The Pages already listed are kept.
 */
export const FACEBOOK_PAGES_STATES = [
  'not_checked',
  'available',
  'permission_missing',
  'error',
] as const;
export type FacebookPagesState = (typeof FACEBOOK_PAGES_STATES)[number];

export interface FacebookPagesDto {
  readonly state: FacebookPagesState;
  /** Meta's own message when `state` is `permission_missing` or `error`. Never contains a token. */
  readonly message: string | null;
  readonly checkedAt: string | null;
  readonly pages: readonly FacebookPageDto[];
}

export interface MetaBrandOptionDto {
  readonly id: string;
  readonly name: string;
}

export interface MetaWorkspaceOptionDto {
  readonly id: string;
  readonly name: string;
  readonly brands: readonly MetaBrandOptionDto[];
}

/** Everything the "Meta accounts" page shows. No token or Meta ID is ever in it. */
export interface MetaOverviewDto {
  readonly organisationId: string;
  /** Null when no login has been made. */
  readonly connection: MetaConnectionDto | null;
  readonly accounts: readonly InstagramAccountDto[];
  readonly facebook: FacebookPagesDto;
  /** Where an account can be assigned: every workspace of the organisation, with its brands. */
  readonly workspaces: readonly MetaWorkspaceOptionDto[];
}

/** Assigns an Instagram account or a Facebook Page to a brand, which also fixes its workspace. */
export const assignMetaAccountRequestSchema = z
  .object({ workspaceId: z.uuid(), brandId: z.uuid() })
  .strict();
export type AssignMetaAccountRequest = z.infer<typeof assignMetaAccountRequestSchema>;

// ---------- Media ----------

/** Uploads are JPEG only: the web app converts other formats before sending. */
export const MEDIA_MIME_TYPE = 'image/jpeg';
export const MEDIA_MAX_BYTES = 8 * 1024 * 1024;
/**
 * The most images one post can have. It is the strictest limit among the platforms the app
 * publishes several images to: a Discord message holds 10 embeds, and the app sends a Facebook
 * post with at most 10 photos. Instagram takes up to 20 and X only 4; those are checked per
 * platform when a post is scheduled (`schedulingProblems`).
 */
export const MEDIA_MAX_PER_POST = 10;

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
  /** Was published, and has since been deleted from the platform. Terminal. */
  'deleted',
] as const;
export type VariantStatus = (typeof VARIANT_STATUSES)[number];

/** Statuses in which a variant has reached, or is reaching, the platform and cannot be edited. */
export const LOCKED_VARIANT_STATUSES: readonly VariantStatus[] = ['publishing', 'published'];

/**
 * Platforms where the app tries to delete a post it published: a Facebook post with the Page
 * token, a Discord message with the webhook that sent it, and an Instagram post, which Meta
 * documents only with the `instagram_manage_contents` permission. Instagram is tried, and when
 * Meta refuses because the permission is missing, the person deletes the post on Instagram and
 * marks it as deleted. See docs/setup/meta-app.md.
 */
export const REMOVABLE_VIA_API_PLATFORMS: readonly Platform[] = [
  'instagram',
  'facebook',
  'discord',
  'youtube',
  'linkedin',
];

/**
 * What the app can do about a published post that is no longer wanted on its platform.
 *
 * - `api`: the app tries to delete it on the platform (Instagram, Facebook linked to a Page,
 *   Discord with a webhook). Instagram may refuse for lack of a permission, and then the person
 *   deletes it there.
 * - `check_only`: the app can ask whether it is still there, but the person deletes it.
 * - `by_hand`: the app cannot see the platform. The person deletes it and says so.
 *
 * Only a post the app published itself (it holds the platform's ID for it) on an account the
 * app publishes to can be checked or deleted.
 */
export type VariantRemoval = 'api' | 'check_only' | 'by_hand';

/**
 * Platforms whose API has no way to delete a post or to ask whether one is still there. TikTok's
 * Content Posting API has neither (UNVERIFIED beyond the pages read: no endpoint is documented
 * and the app does not ask for `video.list`), so the person deletes the post in TikTok.
 */
export const NO_API_REMOVAL_PLATFORMS: readonly Platform[] = ['tiktok'];

export function variantRemoval(
  platform: Platform,
  publishMode: AccountPublishMode,
  externalPostId: string | null,
): VariantRemoval {
  if (publishMode !== 'automatic' || externalPostId === null) return 'by_hand';
  if (NO_API_REMOVAL_PLATFORMS.includes(platform)) return 'by_hand';
  return REMOVABLE_VIA_API_PLATFORMS.includes(platform) ? 'api' : 'check_only';
}

/**
 * The longest caption the server stores for any variant: the longest limit of any platform.
 * Each platform's own, lower limit is checked when a variant is scheduled (`schedulingProblems`),
 * so a draft may run over it.
 */
export const CAPTION_MAX_LENGTH = Math.max(
  ...PLATFORMS.map((platform) => PLATFORM_RULES[platform].captionMaxLength),
);

// ---------- Post details ----------

/**
 * What kind of content a post is, as the planning sheet names it.
 *
 * - `text`: words only. The default for a post with no image.
 * - `card`: a single image with words, such as a text card, stat card or quote card. The default
 *   for a post with an image.
 * - `carousel`: several images. Posted by the app where the platform's provider can send them.
 * - `video`: a video. Posted by the app where the platform's provider can send one (a reel on
 *   Instagram and Facebook), and only when a video is stored. Otherwise by hand.
 */
export const POST_FORMATS = ['text', 'card', 'carousel', 'video'] as const;
export type PostFormat = (typeof POST_FORMATS)[number];

export const POST_FORMAT_LABELS: Readonly<Record<PostFormat, string>> = {
  text: 'Text',
  card: 'Card',
  carousel: 'Carousel',
  video: 'Video',
};

/** The most images a post of this app can have is `MEDIA_MAX_PER_POST`; two or more make a carousel. */
export const CAROUSEL_MIN_IMAGES = 2;

/** The format a post has, for a post with this many images. */
export function effectivePostFormat(
  format: PostFormat | null,
  imageCount: number,
  hasVideo = false,
): PostFormat {
  // Attaching a video makes the post a video, whatever format was chosen.
  if (hasVideo || format === 'video') return 'video';
  // Several images are a carousel, whatever format was chosen (decision 188).
  if (imageCount >= CAROUSEL_MIN_IMAGES) return 'carousel';
  return format ?? (imageCount > 0 ? 'card' : 'text');
}

/**
 * True when the app has nothing to send for the post's format, so every account is posted by
 * hand: a video format with no video stored (call this only for a post with no stored video:
 * `variantPublishMode` handles a stored one), or a carousel with fewer than two images stored.
 */
export function formatIsByHand(format: PostFormat | null, imageCount: number): boolean {
  if (format === 'video') return true;
  return format === 'carousel' && imageCount < CAROUSEL_MIN_IMAGES;
}

/**
 * How one variant goes out. This is the one place the account's own mode, the platform, the
 * post's format and its media are put together:
 *
 * - a post with a stored video is by hand unless the platform's provider can send a video
 *   (`videoPublishing`: Instagram, Facebook, Discord; the account must also be automatic);
 * - a post with no stored video is by hand on a platform that is sent videos only (TikTok);
 * - a video format with no video stored is by hand (there is nothing to send);
 * - a post with two or more images is by hand unless the platform's provider can send several
 *   images (`multiImagePublishing`);
 * - a carousel with fewer than two images is by hand (there is nothing to send);
 * - a variant recorded as handled outside the app is by hand (`handledOutside`);
 * - anything else follows the account.
 *
 * `hasVideo` and `imageCount` are what the post holds: a post has either images or one video.
 * Everything that asks whether the app posts a variant goes through this, or its database form,
 * `variantIsAutomatic` in the API.
 */
export function variantPublishMode(
  accountMode: AccountPublishMode,
  format: PostFormat | null,
  platform: Platform,
  imageCount: number,
  hasVideo = false,
  handledOutside = false,
): AccountPublishMode {
  // The import API recorded this variant as already handled on the platform itself (see
  // `HANDLED_OUTSIDE_LABEL`). The app has nothing to send, whatever the account or post.
  if (handledOutside) return 'manual';
  if (hasVideo) return PLATFORM_RULES[platform].videoPublishing ? accountMode : 'manual';
  // TikTok is sent videos only: anything else is posted by hand there.
  if (PLATFORM_RULES[platform].videoOnly) return 'manual';
  if (formatIsByHand(format, imageCount)) return 'manual';
  if (imageCount >= CAROUSEL_MIN_IMAGES && !PLATFORM_RULES[platform].multiImagePublishing) {
    return 'manual';
  }
  return accountMode;
}

/** The sentence shown wherever a post is by hand because of its format. */
export function byHandFormatNotice(format: PostFormat | null): string {
  return format === 'video'
    ? 'This post has the format Video but no video is stored here, so it is posted by hand: the video is uploaded on the platform yourself, and the caption and time here are your reminder. Add a video to have the app post it to Instagram, Facebook and Discord.'
    : 'This carousel has no images stored here, so it is posted by hand: the slides are uploaded on the platform yourself. Add two or more images to have the app post it to Instagram, Facebook and Discord.';
}

/** Said under a post with a stored video, for each account the app cannot send it to. */
export function videoByHandNotice(platform: Platform): string {
  return `The app does not post videos to ${PLATFORM_RULES[platform].label}. This post is posted by hand there: download the video and upload it yourself.`;
}

/** Said under a post with several images, for each account the app cannot send them to. */
export function multiImageByHandNotice(platform: Platform): string {
  return `The app does not post several images to ${PLATFORM_RULES[platform].label}. This post is posted by hand there: download the images and upload them yourself.`;
}

/**
 * Whether a post needs the owner's approval before anything is scheduled.
 *
 * - `not_needed`: the default for a post made in the composer. It is scheduled as it is saved.
 * - `awaiting_approval`: held. Nothing is scheduled or published.
 * - `approved`: the owner approved it, and the ticked accounts were scheduled.
 * - `rejected`: held, and left out of the approval list until reopened.
 */
export const APPROVAL_STATES = ['not_needed', 'awaiting_approval', 'approved', 'rejected'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export const APPROVAL_STATE_LABELS: Readonly<Record<ApprovalState, string>> = {
  not_needed: 'No approval needed',
  awaiting_approval: 'Needs approval',
  approved: 'Approved',
  rejected: 'Rejected',
};

/** Said for an account that was posted on the platform itself, by hand, as recorded from the sheet. */
export const HANDLED_OUTSIDE_POSTED_LABEL = 'Posted by hand (from the sheet)';

/**
 * What to say about an account recorded as handled outside the app. One state with a time is
 * enough: the app does nothing at that time either way, so only the words depend on whether the
 * time has come.
 */
export function handledOutsideState(
  publishedAt: string | null,
  now: Date,
): 'posted' | 'scheduled_outside' {
  return publishedAt !== null && new Date(publishedAt).getTime() > now.getTime()
    ? 'scheduled_outside'
    : 'posted';
}

/** True while nothing may be scheduled or published for the post. */
export function isHeldForApproval(state: ApprovalState): boolean {
  return state === 'awaiting_approval' || state === 'rejected';
}

export const POST_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const POST_CODE_MAX_LENGTH = 40;
const POST_CHECK_NOTES_MAX_LENGTH = 5000;

const optionalTextSchema = (max: number) => z.string().trim().max(max).optional();

const variantInputSchema = z.object({
  socialAccountId: z.uuid(),
  caption: z.string().max(CAPTION_MAX_LENGTH),
  /** UTC instant in ISO 8601 form. Null keeps the variant a draft. */
  scheduledAt: z.iso.datetime().nullable(),
  /**
   * TikTok only: who can view the post, the interaction switches, the commercial content
   * disclosure and the consent. Leaving it out keeps what the variant has; null clears it. Any
   * other platform ignores it.
   */
  tiktok: tiktokPostSettingsSchema.nullable().optional(),
  /**
   * YouTube only: title, visibility, made for kids, category, tags, notify subscribers. Leaving
   * it out keeps what the variant has; null clears it. Any other platform ignores it.
   */
  youtube: youtubePostSettingsSchema.nullable().optional(),
});
export type VariantInput = z.infer<typeof variantInputSchema>;

export const savePostRequestSchema = z
  .object({
    brandId: z.uuid(),
    /** Internal name for the post. Never published. */
    title: z.string().trim().max(120),
    /**
     * The post's images, in order, at most `MEDIA_MAX_PER_POST`. Send this, or the older
     * `mediaAssetId`, which stands for a list of one (or none, when null).
     */
    mediaAssetIds: z.array(z.uuid()).max(MEDIA_MAX_PER_POST).optional(),
    /** The single image, as before. Ignored when `mediaAssetIds` is sent. */
    mediaAssetId: z.uuid().nullable().optional(),
    /**
     * The post's video, from the video upload. A post has images or one video, never both.
     * Null removes it. Leaving it out keeps the video the post has.
     */
    videoAssetId: z.uuid().nullable().optional(),
    /**
     * The video's cover image (an image of the same workspace). Leaving it out uses the cover
     * the video was uploaded with, if any; null means no cover. Only with a video.
     */
    coverMediaAssetId: z.uuid().nullable().optional(),
    /** May be empty: a post with no accounts is a draft that is not going anywhere yet. */
    variants: z.array(variantInputSchema).max(20),
    // The details below are optional. Leaving one out keeps what the post has; null clears it.
    /** The campaign this post belongs to. It must be one of the post's brand. */
    campaignId: z.uuid().nullable().optional(),
    /** The post's code in the planning sheet. Unique across the organisation, ignoring case. */
    postCode: z
      .string()
      .trim()
      .max(POST_CODE_MAX_LENGTH)
      .transform((code) => (code === '' ? null : code))
      .pipe(
        z
          .string()
          .regex(
            POST_CODE_PATTERN,
            'Use letters, numbers, hyphens and underscores, starting with a letter or number.',
          )
          .nullable(),
      )
      .nullable()
      .optional(),
    pillar: optionalTextSchema(100),
    /** Null means the default: text without an image, card with one. */
    format: z.enum(POST_FORMATS).nullable().optional(),
    /** What to check before posting. Shown prominently when the post is approved. */
    checkNotes: optionalTextSchema(POST_CHECK_NOTES_MAX_LENGTH),
    link: z
      .string()
      .trim()
      .max(500)
      .transform((value) => (value === '' ? null : value))
      .pipe(z.url({ protocol: /^https$/, message: 'Enter an https address.' }).nullable())
      .nullable()
      .optional(),
    plannedWeek: z.number().int().min(1).max(MAX_PLANNED_WEEK).nullable().optional(),
    /** 1 for Monday to 7 for Sunday. */
    plannedWeekday: z.number().int().min(1).max(7).nullable().optional(),
    /** A fixed date, "YYYY-MM-DD". Used instead of a week and weekday. */
    plannedDate: z
      .string()
      .refine((value) => isCalendarDate(value), 'Enter a date.')
      .nullable()
      .optional(),
    /**
     * True puts the post (or keeps it) in "needs approval": its accounts are held as drafts with
     * their times kept as plans. False takes it out of approval and schedules it as saved. Leave
     * it out to keep the post's approval state as it is.
     */
    holdForApproval: z.boolean().optional(),
    /**
     * `trend` makes the post a trend: it is never approved, scheduled or published by the app,
     * and is posted by hand from the Trends page (times and approval are ignored). Leave it out to
     * keep the post's kind. See `trendSwitchProblem` for when a post cannot become a trend.
     */
    kind: z.enum(POST_KINDS).optional(),
    /** The sound or trend to use, a name or a link. Leaving it out keeps it; null clears it. */
    trendSound: trendSoundSchema.optional(),
    /** The last day the trend is worth posting. Leaving it out keeps it; null clears it. */
    trendUseBy: trendUseBySchema.optional(),
  })
  .superRefine((value, context) => {
    if (
      value.mediaAssetIds === undefined &&
      value.mediaAssetId === undefined &&
      value.videoAssetId == null
    ) {
      context.addIssue({
        code: 'custom',
        path: ['mediaAssetIds'],
        message: 'Send the images of the post, or an empty list for none.',
      });
    }
    if (value.videoAssetId != null) {
      const images =
        value.mediaAssetIds !== undefined
          ? value.mediaAssetIds.length
          : value.mediaAssetId != null
            ? 1
            : 0;
      if (images > 0) {
        context.addIssue({
          code: 'custom',
          path: ['videoAssetId'],
          message: 'A post has images or a video, not both. Remove the images or the video.',
        });
      }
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
    const hasDate = value.plannedDate != null;
    if (hasWeek !== hasWeekday) {
      context.addIssue({
        code: 'custom',
        path: [hasWeek ? 'plannedWeekday' : 'plannedWeek'],
        message: 'Give both the week and the weekday, or neither.',
      });
    }
    if (hasDate && (hasWeek || hasWeekday)) {
      context.addIssue({
        code: 'custom',
        path: ['plannedDate'],
        message: 'Use a week and weekday, or a fixed date, not both.',
      });
    }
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

/** The images a save request asks for, in order: `mediaAssetIds`, else the single `mediaAssetId`. */
export function requestedMediaIds(
  body: Pick<SavePostRequest, 'mediaAssetIds' | 'mediaAssetId'>,
): string[] {
  if (body.mediaAssetIds !== undefined) return [...body.mediaAssetIds];
  return body.mediaAssetId == null ? [] : [body.mediaAssetId];
}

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
 * The address of the post is optional and, when given, must be an https address on the
 * platform's own domains. The server checks that against the variant's platform
 * (`platformUrlProblem`).
 */
export const markPostedRequestSchema = z.object({
  postUrl: z
    .string()
    .trim()
    .max(ADDRESS_MAX_LENGTH)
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
  /** Published posts that have since been deleted from their platform. */
  readonly deleted: number;
  /** Posts (not accounts) waiting for approval. */
  readonly awaitingApproval: number;
}

export interface VariantDto {
  readonly id: string;
  readonly socialAccountId: string;
  readonly platform: Platform;
  readonly handle: string;
  /** How this account's posts go out. Decided per account for Facebook: see `accountPublishMode`. */
  readonly publishMode: AccountPublishMode;
  readonly caption: string;
  readonly status: VariantStatus;
  /** UTC instant in ISO 8601 form. */
  readonly scheduledAt: string | null;
  /**
   * The time planned for this account while the post is held for approval, or kept from before.
   * Nothing is scheduled at this time. Approving the post schedules the account at it.
   */
  readonly plannedAt: string | null;
  /** `calculated` times follow the schedule settings. `manual` times were typed in. */
  readonly plannedAtSource: 'calculated' | 'manual' | null;
  readonly publishedAt: string | null;
  /** When the variant was marked as deleted from the platform. */
  readonly deletedAt: string | null;
  readonly externalPostId: string | null;
  /** The post's public address on the platform, when the platform gave one. */
  readonly externalUrl: string | null;
  /** What the app can do to remove this published post from its platform. */
  readonly removal: VariantRemoval;
  readonly failureReason: string | null;
  readonly failureKind: FailureKind | null;
  /** TikTok variants only: what was chosen for the post. Null for every other variant. */
  readonly tiktok: TiktokPostSettings | null;
  /**
   * True when the import API recorded this account as already posted, or scheduled, on the
   * platform itself. The status is `published` and `publishedAt` is that time (which may still be
   * ahead). The app never publishes it. See `handledOutsideLabel`.
   */
  readonly handledOutside: boolean;
  /** YouTube variants only: what was chosen for the video. Null for every other variant. */
  readonly youtube: YoutubePostSettings | null;
  /**
   * What the platform said about the post once it was published, for the person to read: for
   * YouTube, what the video's visibility was read back as, or that YouTube kept it private.
   * Null when there is nothing to say.
   */
  readonly publishNote: string | null;
}

/** Whether a published post is still on its platform, as the platform answered when asked. */
export type PresenceResult = 'exists' | 'gone' | 'unknown';

export interface CheckPresenceResponse {
  readonly post: PostDto;
  readonly presence: PresenceResult;
  /** Why the platform could not be asked, when `presence` is `unknown`. */
  readonly message: string | null;
}

export interface DeleteFromPlatformResponse {
  readonly post: PostDto;
  /** `already_gone`: the platform no longer had it, or it was already marked as deleted. */
  readonly outcome: 'removed' | 'already_gone';
}

export interface MarkDeletedResponse {
  readonly post: PostDto;
  /**
   * `gone`: the platform confirmed the post is no longer there. `unknown`: it could not be
   * asked, and the person's word was taken. `not_checked`: the app cannot see this platform.
   */
  readonly checked: 'gone' | 'unknown' | 'not_checked';
}

/**
 * Which accounts "Delete from accounts" acts on. `variantIds` are variant IDs of this post.
 * Leave it out to act on every published account. Each must belong to the post and be published
 * (an account already deleted is accepted and reported as gone, so repeating a request is safe).
 */
export const deleteFromAccountsRequestSchema = z.object({
  variantIds: z.array(z.uuid()).min(1).max(50).optional(),
});
export type DeleteFromAccountsRequest = z.infer<typeof deleteFromAccountsRequestSchema>;

/**
 * What "Delete from accounts" did for one account.
 *
 * - `removed`: the app deleted it on the platform.
 * - `already_gone`: the platform no longer had it. It is marked as deleted.
 * - `must_delete_yourself`: the app cannot delete it, or cannot tell it is gone. It is left as
 *   published. The owner deletes it on the platform, then uses "Mark as deleted".
 * - `still_on_platform`: the platform still has it, so it is not marked as deleted.
 * - `failed`: the app tried to delete it and the platform said no, or could not be reached.
 * - `skipped`: it was not touched, for the reason given.
 */
export type DeleteFromAccountsOutcome =
  'removed' | 'already_gone' | 'must_delete_yourself' | 'still_on_platform' | 'failed' | 'skipped';

export interface DeleteFromAccountsAccountDto {
  readonly variantId: string;
  readonly socialAccountId: string;
  readonly platform: Platform;
  readonly handle: string;
  readonly outcome: DeleteFromAccountsOutcome;
  /** Why, for every outcome but `removed` and `already_gone`. */
  readonly message: string | null;
  /** The post's address on the platform, when known and the owner has to delete it. */
  readonly url: string | null;
}

export interface DeleteFromAccountsResponse {
  /** The post, which stays in the app. */
  readonly post: PostDto;
  /**
   * One entry for each account asked about: every account that was published, being published or
   * already deleted when no `variantIds` were sent, otherwise the accounts named.
   */
  readonly results: readonly DeleteFromAccountsAccountDto[];
}

export interface PostDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly title: string;
  /** The post's images in order. The first is the cover. Empty for a post with no image. */
  readonly media: readonly MediaAssetDto[];
  /**
   * The post's video, or null. A post has images or a video, never both: when this is set,
   * `media` is empty. The video's cover, if it has one, is `video.cover`.
   */
  readonly video: VideoAssetDto | null;
  readonly variants: readonly VariantDto[];
  readonly campaignId: string | null;
  readonly campaignName: string | null;
  readonly postCode: string | null;
  readonly pillar: string;
  /** The format chosen, or null for the default. */
  readonly format: PostFormat | null;
  /**
   * The format in use: the one chosen, or the default for a post with or without an image. Two
   * or more images make it a carousel, and a stored video makes it a video.
   */
  readonly effectiveFormat: PostFormat;
  readonly checkNotes: string;
  readonly link: string | null;
  readonly plannedWeek: number | null;
  readonly plannedWeekday: number | null;
  readonly plannedDate: string | null;
  /**
   * The calendar date the plan falls on, as the schedule settings work it out (a week and weekday
   * move with the break), or the fixed date. Null when there is no plan, or no week 1 yet.
   */
  readonly plannedOn: string | null;
  readonly approvalState: ApprovalState;
  /** Who approved or rejected the post, and when. Null while nobody has. */
  readonly approvalDecidedByName: string | null;
  readonly approvalDecidedAt: string | null;
  /** The reason given when it was rejected. */
  readonly approvalNote: string | null;
  /**
   * When the generator asked for the post to be deleted, while nobody has decided. Optional in the
   * type only because older fixtures omit it; the API always sends it.
   */
  readonly deletionRequestedAt?: string | null;
  /**
   * Where the post came from. Optional in the type only because older fixtures omit it; the
   * API always sends it.
   */
  readonly source?: PostSource;
  /**
   * The draft this post was built from, with what the owner needs to check it: the sources of its
   * claims and what the builder reported. Null for a post that was not built from a draft.
   * Optional in the type only because older fixtures omit it; the API always sends it.
   */
  readonly draft?: PostDraftDto | null;
  /** The generator's key for an imported post (the same as its code unless the code was changed). */
  readonly importRef?: string | null;
  /**
   * When imported content last arrived (the post was created, or its content changed), or null
   * for a post made in the composer. For a rejected post, a time after `approvalDecidedAt`
   * means new content has arrived since it was rejected.
   */
  readonly lastImportedAt?: string | null;
  /**
   * `trend` for a post that is posted by hand from the Trends page. Optional in the type only
   * because older fixtures omit it; the API always sends it.
   */
  readonly kind?: PostKind;
  /** The sound or trend to use, for a trend post. */
  readonly trendSound?: string | null;
  /** "YYYY-MM-DD": the last day the trend is worth posting. */
  readonly trendUseBy?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Counts hashtags the way platforms do: a # followed by letters, digits or underscores. */
export function countHashtags(caption: string): number {
  return caption.match(/(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu)?.length ?? 0;
}

/** What the checks need to know about one image. */
export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Why a variant cannot be scheduled yet. An empty list means it can.
 * Drafts are allowed to fail these checks; scheduled variants are not.
 *
 * `media` is the post's images in order. One image is checked as it always was. With two or
 * more, each image is checked against the platform's shape rule (the message says which one),
 * and the count against the platform's limit. A video format with no video stored, or a carousel
 * with fewer than two images, has nothing the app would send, so only the caption is checked.
 * A stored video (`options.video`) is checked against the platform's video rules instead of
 * any image rule, for an account the app posts to (`options.publishMode`).
 */
export function schedulingProblems(
  platform: Platform,
  variant: { readonly caption: string },
  media: readonly ImageSize[],
  format: PostFormat | null = null,
  options: {
    /** The post's stored video, if it has one. Then `media` is empty. */
    readonly video?: VideoFacts | null;
    /** How this account's posts go out. Platform video rules apply to automatic accounts. */
    readonly publishMode?: AccountPublishMode;
  } = {},
): string[] {
  const rules = PLATFORM_RULES[platform];
  const video = options.video ?? null;
  const problems: string[] = [];
  const length = [...variant.caption].length;
  // A video too big to attach to a Discord message goes as a link, which takes room in it.
  const linkReserve =
    platform === 'discord' && video !== null && discordSendsVideoAsLink(video.fileSize)
      ? DISCORD_LINK_RESERVE
      : 0;
  const captionMax = rules.captionMaxLength - linkReserve;
  if (length > captionMax) {
    problems.push(
      linkReserve === 0
        ? `The caption is ${length} characters. ${rules.label} allows ${rules.captionMaxLength}.`
        : `The caption is ${length} characters. ${rules.label} allows ${rules.captionMaxLength}, and the link to the video takes about ${linkReserve} of them, so the caption can be ${captionMax}.`,
    );
  }
  const hashtags = countHashtags(variant.caption);
  if (rules.maxHashtags !== null && hashtags > rules.maxHashtags) {
    problems.push(
      `The caption has ${hashtags} hashtags. ${rules.label} allows ${rules.maxHashtags}.`,
    );
  }
  if (video !== null) {
    problems.push(...videoProblems(platform, video, options.publishMode ?? 'automatic'));
    return problems;
  }
  // The app does not send the files of a video format with no video stored, or an empty
  // carousel, so they are not checked.
  if (formatIsByHand(format, media.length)) return problems;
  if (media.length === 0) {
    if (rules.imageRequired) problems.push(`${rules.label} posts need an image.`);
    return problems;
  }
  const several = media.length >= CAROUSEL_MIN_IMAGES;
  if (several && rules.maxImages !== null && media.length > rules.maxImages) {
    problems.push(
      `The post has ${media.length} images. ${rules.label} allows ${rules.maxImages} in one post.`,
    );
  }
  media.forEach((image, index) => {
    if (rules.minAspectRatio === null || rules.maxAspectRatio === null) return;
    const ratio = image.width / image.height;
    // A small tolerance, because 1080 x 566 (the usual "1.91:1") is 1.908.
    if (ratio < rules.minAspectRatio - 0.005 || ratio > rules.maxAspectRatio + 0.005) {
      problems.push(
        `${several ? `Image ${index + 1} is` : 'The image is'} ${image.width} x ${image.height}. ${rules.label} needs a shape between 4:5 (tall) and 1.91:1 (wide).`,
      );
    }
  });
  return problems;
}

/**
 * A note, not a problem, about the shapes of several images on one platform. Instagram crops
 * every image of a carousel to the shape of the first one (UNVERIFIED beyond Meta's sentence
 * "all images are cropped to the first image's aspect ratio"), so slides of different shapes
 * lose their edges. Null when there is nothing to say.
 */
export function carouselShapeNote(platform: Platform, media: readonly ImageSize[]): string | null {
  if (platform !== 'instagram' || media.length < CAROUSEL_MIN_IMAGES) return null;
  const first = media[0];
  if (first === undefined) return null;
  const base = first.width / first.height;
  const differs = media.some((image) => Math.abs(image.width / image.height - base) / base > 0.02);
  return differs
    ? 'The images are not all the same shape. Instagram crops every image to the shape of the first one.'
    : null;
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
  /** The account's profile address, when one was saved. */
  readonly profileUrl: string | null;
  /** The post's internal title. May be empty. */
  readonly title: string;
  readonly postCode: string | null;
  /** The format of the post. A carousel or video is on this list whatever the account. */
  readonly postFormat: PostFormat;
  readonly caption: string;
  /** When it was due, as a UTC instant. */
  readonly scheduledAt: string;
  /** The first image, or null when the post has no image. */
  readonly image: ReadyToPostImageDto | null;
  /** Every image in order, including the first. Empty when the post has no image. */
  readonly images: readonly ReadyToPostImageDto[];
  /** The post's stored video, or null. Then `image` and `images` are empty. */
  readonly video: ReadyToPostVideoDto | null;
}

export interface ReadyToPostVideoDto {
  readonly url: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly fileSize: number;
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
  /** The cover image, or null when the video has none. */
  readonly cover: ReadyToPostImageDto | null;
}

export interface ReadyToPostImageDto {
  readonly url: string;
  readonly filename: string;
  readonly width: number;
  readonly height: number;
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
   * has been, otherwise when it is scheduled. For a post waiting for approval it is the planned
   * time, and `approvalState` says so.
   */
  readonly at: string;
  /** The first image's address, or a video's cover (null when it has none). */
  readonly imageUrl: string | null;
  /** How many images the post has. Zero for a post with a video. */
  readonly imageCount: number;
  /** True when the post has a stored video. */
  readonly hasVideo: boolean;
  readonly campaignName: string | null;
  readonly postCode: string | null;
  readonly format: PostFormat;
  /** `awaiting_approval` entries are plans, not scheduled posts. */
  readonly approvalState: ApprovalState;
  /** True for an account recorded as handled on the platform itself, not by the app. */
  readonly handledOutside: boolean;
}
