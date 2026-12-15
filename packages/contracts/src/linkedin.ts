/**
 * LinkedIn: what the connection looks like, and the rules LinkedIn's API puts on a post.
 *
 * The app posts to LinkedIn company pages and showcase pages through the Community Management
 * API, with one LinkedIn login per organisation (an admin of every page logs in once). Sources,
 * read 2026-12-15 (see docs/DECISIONS.md and docs/setup/linkedin-app.md). Anything the pages did
 * not say is marked UNVERIFIED:
 * - permissions and page roles (`w_organization_social`, `r_organization_social`, ADMINISTRATOR,
 *   DIRECT_SPONSORED_CONTENT_POSTER, CONTENT_ADMIN):
 *   https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
 * - which pages a member administers (`rw_organization_admin`, `organizationAcls?q=roleAssignee`):
 *   https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role
 * - showcase pages are organizations (`urn:li:organization:N`, `primaryOrganizationType` BRAND):
 *   https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api
 * - access tokens last 60 days; refresh tokens only for some partners:
 *   https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow and
 *   https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens
 * - videos: MP4, 3 seconds to 30 minutes, 75 KB to 500 MB:
 *   https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api
 */
import { z } from 'zod';

// ---------- The connection ----------

/**
 * The scopes the app asks for. Changing this list invalidates every earlier token (LinkedIn's
 * authorization code flow page), so it is fixed before the first real connection.
 *
 * - `w_organization_social`: create and delete posts, upload images and videos as the page.
 * - `r_organization_social`: read the page's posts, to check a post exists and to settle an
 *   unclear result. Without it the app could post twice.
 * - `rw_organization_admin`: list the pages the person administers and read their names.
 */
export const LINKEDIN_SCOPES = [
  'w_organization_social',
  'r_organization_social',
  'rw_organization_admin',
] as const;

/**
 * How a LinkedIn login ended. The server redirects to the LinkedIn page with one of these as
 * `?linkedin=`, so only a fixed message is ever shown and nothing from LinkedIn reaches the address.
 */
export const LINKEDIN_RESULTS = [
  'connected',
  'denied',
  'state_invalid',
  'not_configured',
  'exchange_failed',
  'scope_missing',
  'no_pages',
] as const;
export type LinkedinResult = (typeof LINKEDIN_RESULTS)[number];

export function isLinkedinResult(value: string | null | undefined): value is LinkedinResult {
  return (
    value !== null && value !== undefined && (LINKEDIN_RESULTS as readonly string[]).includes(value)
  );
}

/** Warn this long before the LinkedIn login stops working. */
export const LINKEDIN_WARN_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;

export const LINKEDIN_NOT_CONFIGURED_MESSAGE =
  'LinkedIn cannot be connected yet: the LinkedIn client ID (LINKEDIN_CLIENT_ID) or client secret (LINKEDIN_CLIENT_SECRET) is not set on the server. LinkedIn accounts stay posted by hand. See docs/setup/linkedin-app.md.';

export const LINKEDIN_RECONNECT_MESSAGE =
  'LinkedIn no longer accepts the login: it has expired or been revoked. Press Reconnect LinkedIn on the LinkedIn page and log in as an admin of the pages.';

export const LINKEDIN_BY_HAND_MESSAGE =
  'This LinkedIn account is not linked to a LinkedIn page, so its posts are made by hand. Link it to a page on the LinkedIn page to have the app post to it.';

/** Said when LinkedIn refused to let the login post to one page. */
export const LINKEDIN_PAGE_REFUSED_MESSAGE =
  'LinkedIn refused to let the app post to this page. The person who connected LinkedIn must be a super admin or content admin of the page. Check the page’s admins on LinkedIn, then press Reconnect LinkedIn.';

export type LinkedinPageKind = 'company' | 'showcase';

/** A LinkedIn account's link to a page, as the accounts list shows it. No token is in it. */
export interface LinkedinAccountDto {
  /** `needs_attention` means the login or the page has to be fixed: see `message`. */
  readonly state: 'connected' | 'needs_attention';
  readonly pageName: string | null;
  readonly vanityName: string | null;
  readonly kind: LinkedinPageKind;
  /** When the organisation's LinkedIn login stops working unless it is reconnected. */
  readonly loginEndsAt: string | null;
  /** Why it needs the person, in words. Null while it is connected. */
  readonly message: string | null;
}

/** Where the organisation's LinkedIn login stands. */
export interface LinkedinConnectionDto {
  readonly state: 'connected' | 'needs_attention';
  readonly connectedAt: string;
  /**
   * When the login stops working: the access token's end, or with a refresh token the refresh
   * token's end. Null when LinkedIn did not say.
   */
  readonly loginEndsAt: string | null;
  /** True when LinkedIn gave a refresh token, so the app renews the login itself. */
  readonly refreshable: boolean;
  /** Why it needs the person, in words. Null while it is connected. */
  readonly message: string | null;
  /** When the list of pages was last read from LinkedIn. */
  readonly pagesCheckedAt: string | null;
}

/** The app account a LinkedIn page is linked to. */
export interface LinkedinAssignmentDto {
  readonly accountId: string;
  readonly handle: string;
  readonly workspaceName: string;
  readonly brandName: string;
}

/** A page the login administers (a company page or a showcase page). */
export interface LinkedinPageDto {
  /** This app's own ID for the row. */
  readonly id: string;
  readonly name: string;
  readonly vanityName: string | null;
  readonly kind: LinkedinPageKind;
  /** The page's address on linkedin.com, when its vanity name is known. */
  readonly address: string | null;
  /** The person's role on the page, as LinkedIn named it. */
  readonly role: string;
  /** False once LinkedIn stopped listing the page for this login. */
  readonly available: boolean;
  readonly assignment: LinkedinAssignmentDto | null;
}

/** A LinkedIn account in the app that a page can be linked to. */
export interface LinkedinAccountOptionDto {
  readonly accountId: string;
  readonly handle: string;
  readonly workspaceName: string;
  readonly brandName: string;
  /** The page it is linked to, or null. */
  readonly pageId: string | null;
}

/** Everything the LinkedIn page shows. No token or LinkedIn secret is ever in it. */
export interface LinkedinOverviewDto {
  /** False when the client ID or secret is not set: LinkedIn cannot be connected. */
  readonly configured: boolean;
  /** True when MOCK_PUBLISHING is on: a stand-in LinkedIn is used. */
  readonly mock: boolean;
  /** True when the person manages the organisation, so can connect and link. */
  readonly canManage: boolean;
  readonly connection: LinkedinConnectionDto | null;
  readonly pages: readonly LinkedinPageDto[];
  readonly accounts: readonly LinkedinAccountOptionDto[];
}

/** Links a page to an account, or unlinks it (`accountId` null). */
export const linkLinkedinPageRequestSchema = z.object({ accountId: z.uuid().nullable() }).strict();
export type LinkLinkedinPageRequest = z.infer<typeof linkLinkedinPageRequestSchema>;

/**
 * Whether the login needs the person: `expired` once it has ended, `soon` within
 * `LINKEDIN_WARN_BEFORE_MS` of its end, `ok` otherwise or when no end is known.
 */
export function linkedinLoginState(
  loginEndsAt: string | null,
  now: Date,
): 'ok' | 'soon' | 'expired' {
  if (loginEndsAt === null) return 'ok';
  const left = new Date(loginEndsAt).getTime() - now.getTime();
  if (left <= 0) return 'expired';
  return left <= LINKEDIN_WARN_BEFORE_MS ? 'soon' : 'ok';
}

/** The page's address: `/company/<name>` for a company page, `/showcase/<name>` for a showcase page. */
export function linkedinPageAddress(kind: LinkedinPageKind, vanityName: string): string {
  return `https://www.linkedin.com/${kind === 'showcase' ? 'showcase' : 'company'}/${encodeURIComponent(vanityName)}/`;
}

/**
 * The vanity name in a LinkedIn page address (`linkedin.com/company/ideasquared`,
 * `linkedin.com/showcase/creatrgrid`), lower case, or undefined when it is not a page address.
 */
export function linkedinVanityFromUrl(address: string | null): string | undefined {
  if (address === null) return undefined;
  const match = /^https?:\/\/(?:[a-z]+\.)?linkedin\.com\/(?:company|showcase)\/([^/?#]+)/i.exec(
    address.trim(),
  );
  const name = match?.[1];
  if (name === undefined) return undefined;
  try {
    return decodeURIComponent(name).toLowerCase();
  } catch {
    return undefined;
  }
}

// ---------- Posts ----------

const MIB = 1024 * 1024;

/**
 * What LinkedIn takes for a video (Videos API page): MP4, three seconds to 30 minutes, 75 KB to
 * 500 MB. Whether "MB" means 10^6 or 2^20 bytes is UNVERIFIED; the app's own limit is 500 MiB.
 */
export const LINKEDIN_VIDEO_RULES = {
  minDurationMs: 3000,
  maxDurationMs: 30 * 60 * 1000,
  minBytes: 75 * 1024,
  maxBytes: 500 * MIB,
} as const;

/** Images per post (MultiImage API: 2 to 20; a single image is a plain image post). */
export const LINKEDIN_MAX_IMAGES = 20;
