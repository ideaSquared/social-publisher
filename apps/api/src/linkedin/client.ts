/**
 * The one place that talks to LinkedIn: the OAuth token endpoint and the versioned REST API.
 * `fetch` is injected so tests and MOCK_PUBLISHING use a stand-in LinkedIn. Tokens travel in the
 * Authorization header or a form body and are never logged, put in an error message or put in a
 * URL. The client secret is sent only to the token endpoint.
 *
 * Sources (Microsoft Learn, read 2026-12-15). Anything not confirmed there is marked UNVERIFIED:
 * - OAuth: https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow
 *   and https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens
 * - Versions: https://learn.microsoft.com/en-us/linkedin/marketing/versioning
 * - Posts: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
 * - Several images: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api
 * - Images: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api
 * - Videos: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api
 * - Pages and roles: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role
 *   and https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api
 * - Rate limits: https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits
 */

/**
 * The API version sent as `LinkedIn-Version` on every REST call. LinkedIn releases a version
 * each month and supports each "for a minimum of one year" before it is sunset, after which calls
 * fail. 202611 is the newest version on 2026-12-15. Raise it at least once a year (and read the
 * changelog for the Posts, Images, Videos and Organization APIs). This is the only place it is set.
 */
export const LINKEDIN_VERSION = '202611';
export const LINKEDIN_API_ORIGIN = 'https://api.linkedin.com';
export const LINKEDIN_REST_BASE = `${LINKEDIN_API_ORIGIN}/rest`;
export const LINKEDIN_AUTHORIZE_URL = 'https://www.linkedin.com/oauth/v2/authorization';
export const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';
export const DEFAULT_TIMEOUT_MS = 15_000;
/** Sending image or video bytes takes longer than a JSON call. */
export const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface LinkedInClientOptions {
  readonly fetch: FetchLike;
  readonly timeoutMs?: number;
  readonly uploadTimeoutMs?: number;
  /** Overrides {@link LINKEDIN_VERSION}. Tests only. */
  readonly version?: string;
}

export type LinkedInErrorKind =
  /** LinkedIn answered with an error status. */
  | 'api'
  /** The request did not get an answer in time. */
  | 'timeout'
  /** The request failed before any answer. */
  | 'network';

/** A failed LinkedIn call. The message is LinkedIn's own text and contains no token. */
export class LinkedInError extends Error {
  constructor(
    readonly kind: LinkedInErrorKind,
    message: string,
    readonly httpStatus: number | undefined = undefined,
    readonly serviceErrorCode: number | undefined = undefined,
    /** The OAuth `error` word (`invalid_request`, `invalid_grant`), from the token endpoint only. */
    readonly oauthError: string | undefined = undefined,
  ) {
    super(message);
    this.name = 'LinkedInError';
  }
}

export type Query = Readonly<Record<string, string | undefined>>;

export interface LinkedInRequest {
  readonly method: 'GET' | 'POST' | 'DELETE';
  /** Below `/rest`, already encoded, with a leading slash, for example `/posts`. */
  readonly path: string;
  readonly query?: Query;
  readonly body?: unknown;
  readonly token: string;
  /** Sent as `X-RestLi-Method`, for example `FINDER` or `DELETE`. */
  readonly restliMethod?: string;
}

export interface LinkedInResult {
  readonly status: number;
  /** Parsed JSON, or undefined when the answer had no body. */
  readonly body: unknown;
  /** A response header, case-insensitive. */
  readonly header: (name: string) => string | null;
}

/** The app's LinkedIn client ID and secret. */
export interface LinkedInAppCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface LinkedInTokens {
  readonly accessToken: string;
  readonly accessExpiresAt: Date;
  /** Null when LinkedIn gave none: only some apps get refresh tokens. */
  readonly refreshToken: string | null;
  readonly refreshExpiresAt: Date | null;
  /** The scopes LinkedIn said were granted, as it sent them. */
  readonly scope: string;
}

/** What a post carries besides its text. */
export type PostContent =
  | { readonly kind: 'none' }
  /** One image (`urn:li:image:`) or one video (`urn:li:video:`). */
  | { readonly kind: 'media'; readonly id: string }
  /** Two to twenty images (`urn:li:image:`), shown as one multi-image post. */
  | { readonly kind: 'multiImage'; readonly ids: readonly string[] };

export interface PostBody {
  readonly author: string;
  /** Already in LinkedIn's `little` text format: see `toLittleText`. */
  readonly commentary: string;
  readonly content: PostContent;
}

export interface ImageUpload {
  readonly uploadUrl: string;
  readonly imageUrn: string;
}

export interface VideoPartInstruction {
  readonly uploadUrl: string;
  readonly firstByte: number;
  /** Inclusive. */
  readonly lastByte: number;
}

export interface VideoUpload {
  readonly videoUrn: string;
  /** Passed back to `finalizeUpload`. LinkedIn's examples show it empty. */
  readonly uploadToken: string;
  readonly parts: readonly VideoPartInstruction[];
}

export type MediaStatus =
  'AVAILABLE' | 'PROCESSING' | 'WAITING_UPLOAD' | 'PROCESSING_FAILED' | 'UNKNOWN';

export interface VideoState {
  readonly status: MediaStatus;
  /** LinkedIn's reason, only when the status is PROCESSING_FAILED. */
  readonly failureReason: string | undefined;
}

export interface LinkedInPost {
  readonly id: string;
  readonly author: string | undefined;
  readonly commentary: string;
  readonly lifecycleState: string | undefined;
  readonly createdAt: number | undefined;
  /** Every image or video URN the post carries, in order. Empty for a text post. */
  readonly mediaUrns: readonly string[];
}

export interface LinkedInPage {
  /** The number in `urn:li:organization:N`. Company pages and showcase pages both use this form. */
  readonly organizationId: string;
  readonly name: string | undefined;
  readonly vanityName: string | undefined;
  /** `BRAND` is how LinkedIn describes a showcase page. `NONE` is a company page. */
  readonly primaryType: string | undefined;
  /** The member's role on the page. */
  readonly role: string;
}

/**
 * Page roles that may post as the page. The Posts API names ADMINISTRATOR,
 * DIRECT_SPONSORED_CONTENT_POSTER and CONTENT_ADMIN; the access-control page calls the last one
 * CONTENT_ADMINISTRATOR, so both spellings are read. DIRECT_SPONSORED_CONTENT_POSTER is left out:
 * it is described as "read and create direct sponsored content", not organic posts (UNVERIFIED).
 */
export const POSTING_ROLES: readonly string[] = [
  'ADMINISTRATOR',
  'CONTENT_ADMINISTRATOR',
  'CONTENT_ADMIN',
];

export interface LinkedInClient {
  /** Exchanges the login code for tokens. */
  exchangeCode(
    app: LinkedInAppCredentials,
    code: string,
    redirectUri: string,
    now: Date,
  ): Promise<LinkedInTokens>;
  /** Uses a refresh token. Only apps LinkedIn gave refresh tokens to can. */
  refresh(app: LinkedInAppCredentials, refreshToken: string, now: Date): Promise<LinkedInTokens>;
  request(request: LinkedInRequest): Promise<LinkedInResult>;
  /** Registers an upload for an image owned by a page. */
  initializeImageUpload(token: string, ownerUrn: string): Promise<ImageUpload>;
  /** Sends the image bytes to the address from {@link initializeImageUpload}. */
  uploadImage(token: string, uploadUrl: string, bytes: Uint8Array): Promise<void>;
  imageStatus(token: string, imageUrn: string): Promise<MediaStatus>;
  /** Registers a video upload. LinkedIn answers with the parts to send (4 MiB each). */
  initializeVideoUpload(
    token: string,
    ownerUrn: string,
    fileSizeBytes: number,
  ): Promise<VideoUpload>;
  /** Sends one part. Returns the ETag LinkedIn gave, which `finalizeVideoUpload` needs. */
  uploadVideoPart(uploadUrl: string, bytes: Uint8Array): Promise<string>;
  finalizeVideoUpload(
    token: string,
    videoUrn: string,
    uploadToken: string,
    etags: readonly string[],
  ): Promise<void>;
  videoStatus(token: string, videoUrn: string): Promise<VideoState>;
  /** Creates the post. Returns the post URN from the `x-restli-id` header, or undefined. */
  createPost(token: string, post: PostBody): Promise<string | undefined>;
  /** The post, or null when LinkedIn says it does not exist. */
  getPost(token: string, postUrn: string): Promise<LinkedInPost | null>;
  /** The page's most recent posts, newest first. */
  recentPosts(token: string, authorUrn: string, count: number): Promise<LinkedInPost[]>;
  /**
   * Deletes a post. LinkedIn treats deleting an already deleted post as success (204), so
   * `gone` only comes back when LinkedIn answers 404.
   */
  deletePost(token: string, postUrn: string): Promise<'deleted' | 'gone'>;
  /** Pages (company and showcase) the member may post to, with names where LinkedIn gives them. */
  administeredPages(token: string): Promise<LinkedInPage[]>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Strips anything that looks like a token from text LinkedIn sent back. */
export function scrub(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer [removed]')
    .replace(/\b(access_token|refresh_token|client_secret|code|ut|sau)=[^&\s"]+/g, '$1=[removed]');
}

/**
 * Rest.li wants URNs encoded but the brackets and commas of a `List(...)` left alone.
 * `encodeURIComponent` already leaves brackets alone, so only the comma is put back.
 */
function encodeQueryValue(value: string): string {
  return encodeURIComponent(value).replace(/%2C/g, ',');
}

function buildUrl(path: string, query: Query | undefined): string {
  const parts: string[] = [];
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value !== undefined) parts.push(`${encodeURIComponent(name)}=${encodeQueryValue(value)}`);
  }
  const suffix = parts.length === 0 ? '' : `?${parts.join('&')}`;
  return `${LINKEDIN_REST_BASE}${path}${suffix}`;
}

/**
 * Only https addresses on linkedin.com may receive upload bytes (and, for images, the token).
 * LinkedIn's examples all use `https://www.linkedin.com/dms-uploads/...`.
 */
export function isLinkedInUploadUrl(value: string): boolean {
  const authority = /^https:\/\/([^/?#]*)/i.exec(value)?.[1];
  if (authority === undefined || /[@:]/.test(authority)) return false;
  const host = authority.toLowerCase();
  return host === 'linkedin.com' || host.endsWith('.linkedin.com');
}

function mediaUrnsOf(content: unknown): string[] {
  if (!isRecord(content)) return [];
  const media = content['media'];
  if (isRecord(media)) {
    const id = textOf(media['id']);
    return id === undefined ? [] : [id];
  }
  const multi = content['multiImage'];
  const images = isRecord(multi) ? multi['images'] : undefined;
  if (Array.isArray(images)) {
    return (images as unknown[]).flatMap((image) => {
      const id = isRecord(image) ? textOf(image['id']) : undefined;
      return id === undefined ? [] : [id];
    });
  }
  return [];
}

function postFrom(value: unknown): LinkedInPost | undefined {
  if (!isRecord(value)) return undefined;
  const id = textOf(value['id']);
  if (id === undefined) return undefined;
  return {
    id,
    author: textOf(value['author']),
    commentary: typeof value['commentary'] === 'string' ? value['commentary'] : '',
    lifecycleState: textOf(value['lifecycleState']),
    createdAt: numberOf(value['createdAt']),
    mediaUrns: mediaUrnsOf(value['content']),
  };
}

function mediaStatusOf(value: unknown): MediaStatus {
  return value === 'AVAILABLE' ||
    value === 'PROCESSING' ||
    value === 'WAITING_UPLOAD' ||
    value === 'PROCESSING_FAILED'
    ? value
    : 'UNKNOWN';
}

function tokensFrom(body: unknown, now: Date): LinkedInTokens {
  const accessToken = isRecord(body) ? textOf(body['access_token']) : undefined;
  const expiresIn = isRecord(body) ? numberOf(body['expires_in']) : undefined;
  if (accessToken === undefined) {
    throw new LinkedInError('api', 'LinkedIn did not give an access token.');
  }
  const refreshToken = isRecord(body) ? (textOf(body['refresh_token']) ?? null) : null;
  const refreshIn = isRecord(body) ? numberOf(body['refresh_token_expires_in']) : undefined;
  // "Currently, all access tokens are issued with a 60-day lifespan." Used when LinkedIn says nothing.
  const accessSeconds = expiresIn ?? 60 * 24 * 60 * 60;
  return {
    accessToken,
    accessExpiresAt: new Date(now.getTime() + accessSeconds * 1000),
    refreshToken,
    refreshExpiresAt:
      refreshToken === null
        ? null
        : new Date(now.getTime() + (refreshIn ?? 365 * 24 * 60 * 60) * 1000),
    scope: isRecord(body) && typeof body['scope'] === 'string' ? body['scope'] : '',
  };
}

export function createLinkedInClient(options: LinkedInClientOptions): LinkedInClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
  const version = options.version ?? LINKEDIN_VERSION;

  async function send(url: string, init: RequestInit): Promise<LinkedInResult> {
    let response: Response;
    let text: string;
    try {
      response = await options.fetch(url, init);
      text = await response.text();
    } catch (error) {
      const timedOut =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new LinkedInError(
        timedOut ? 'timeout' : 'network',
        timedOut ? 'LinkedIn did not answer in time.' : 'Could not reach LinkedIn.',
      );
    }
    let body: unknown;
    try {
      body = text === '' ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      const raw = isRecord(body)
        ? (textOf(body['message']) ?? textOf(body['error_description']) ?? textOf(body['error']))
        : undefined;
      throw new LinkedInError(
        'api',
        raw === undefined ? `LinkedIn answered with status ${response.status}.` : scrub(raw),
        response.status,
        isRecord(body) ? numberOf(body['serviceErrorCode']) : undefined,
        isRecord(body) ? textOf(body['error']) : undefined,
      );
    }
    return { status: response.status, body, header: (name) => response.headers.get(name) };
  }

  async function request(req: LinkedInRequest): Promise<LinkedInResult> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${req.token}`,
      'LinkedIn-Version': version,
      'X-Restli-Protocol-Version': '2.0.0',
    };
    if (req.restliMethod !== undefined) headers['X-RestLi-Method'] = req.restliMethod;
    const init: RequestInit = {
      method: req.method,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (req.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(req.body);
    }
    return send(buildUrl(req.path, req.query), init);
  }

  async function tokenCall(form: Record<string, string>, now: Date): Promise<LinkedInTokens> {
    const result = await send(LINKEDIN_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return tokensFrom(result.body, now);
  }

  const encodeUrn = (urn: string): string => encodeURIComponent(urn);

  /** Names and kinds of pages, one GET each: BATCH_GET is not allowed in the development tier. */
  async function describePage(
    token: string,
    organizationId: string,
  ): Promise<Record<string, unknown> | undefined> {
    try {
      // Admin-only lookup: answers for an ADMINISTRATOR of the page.
      const result = await request({
        method: 'GET',
        path: `/organizations/${organizationId}`,
        token,
      });
      if (isRecord(result.body)) return result.body;
    } catch {
      // A content admin is refused here (403). Fall back to the public lookup.
    }
    try {
      // The public fields, which need no admin role. A batch call with one ID: UNVERIFIED whether
      // the development tier's ban on BATCH_GET covers it. A refusal leaves the name unknown.
      const result = await request({
        method: 'GET',
        path: '/organizationsLookup',
        query: { ids: `List(${organizationId})` },
        token,
      });
      const results = isRecord(result.body) ? result.body['results'] : undefined;
      const found = isRecord(results) ? results[organizationId] : undefined;
      return isRecord(found) ? found : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    async exchangeCode(app, code, redirectUri, now) {
      return tokenCall(
        {
          grant_type: 'authorization_code',
          code,
          client_id: app.clientId,
          client_secret: app.clientSecret,
          redirect_uri: redirectUri,
        },
        now,
      );
    },

    async refresh(app, refreshToken, now) {
      return tokenCall(
        {
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: app.clientId,
          client_secret: app.clientSecret,
        },
        now,
      );
    },

    request,

    async initializeImageUpload(token, ownerUrn) {
      const result = await request({
        method: 'POST',
        path: '/images',
        query: { action: 'initializeUpload' },
        body: { initializeUploadRequest: { owner: ownerUrn } },
        token,
      });
      const value = isRecord(result.body) ? result.body['value'] : undefined;
      const uploadUrl = isRecord(value) ? textOf(value['uploadUrl']) : undefined;
      const imageUrn = isRecord(value) ? textOf(value['image']) : undefined;
      if (uploadUrl === undefined || imageUrn === undefined) {
        throw new LinkedInError('api', 'LinkedIn did not give an upload address.', result.status);
      }
      return { uploadUrl, imageUrn };
    },

    async uploadImage(token, uploadUrl, bytes) {
      if (!isLinkedInUploadUrl(uploadUrl)) {
        throw new LinkedInError('api', 'LinkedIn gave an upload address that is not trusted.');
      }
      // The Images API sends this step to the older Assets API page, whose example sends the
      // bytes with PUT and the bearer token (UNVERIFIED for `initializeUpload` addresses). The
      // token only ever goes to an https address on linkedin.com.
      await send(uploadUrl, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
        body: bytes,
        signal: AbortSignal.timeout(uploadTimeoutMs),
      });
    },

    async imageStatus(token, imageUrn) {
      const result = await request({
        method: 'GET',
        path: `/images/${encodeUrn(imageUrn)}`,
        token,
      });
      return mediaStatusOf(isRecord(result.body) ? result.body['status'] : undefined);
    },

    async initializeVideoUpload(token, ownerUrn, fileSizeBytes) {
      const result = await request({
        method: 'POST',
        path: '/videos',
        query: { action: 'initializeUpload' },
        body: {
          initializeUploadRequest: {
            owner: ownerUrn,
            fileSizeBytes,
            uploadCaptions: false,
            uploadThumbnail: false,
          },
        },
        token,
      });
      const value = isRecord(result.body) ? result.body['value'] : undefined;
      const videoUrn = isRecord(value) ? textOf(value['video']) : undefined;
      const instructions = isRecord(value) ? value['uploadInstructions'] : undefined;
      const parts: VideoPartInstruction[] = [];
      if (Array.isArray(instructions)) {
        for (const item of instructions as unknown[]) {
          if (!isRecord(item)) continue;
          const uploadUrl = textOf(item['uploadUrl']);
          const firstByte = numberOf(item['firstByte']);
          const lastByte = numberOf(item['lastByte']);
          if (uploadUrl !== undefined && firstByte !== undefined && lastByte !== undefined) {
            parts.push({ uploadUrl, firstByte, lastByte });
          }
        }
      }
      parts.sort((a, b) => a.firstByte - b.firstByte);
      // The parts must cover the file exactly, in order, with nothing missing or overlapping.
      let expected = 0;
      for (const part of parts) {
        if (part.firstByte !== expected || part.lastByte < part.firstByte) {
          expected = -1;
          break;
        }
        expected = part.lastByte + 1;
      }
      if (videoUrn === undefined || parts.length === 0 || expected !== fileSizeBytes) {
        throw new LinkedInError(
          'api',
          'LinkedIn did not give usable upload instructions for the video.',
          result.status,
        );
      }
      const uploadToken =
        isRecord(value) && typeof value['uploadToken'] === 'string' ? value['uploadToken'] : '';
      return { videoUrn, uploadToken, parts };
    },

    async uploadVideoPart(uploadUrl, bytes) {
      if (!isLinkedInUploadUrl(uploadUrl)) {
        throw new LinkedInError('api', 'LinkedIn gave an upload address that is not trusted.');
      }
      // LinkedIn's example sends each part with PUT and no Authorization header: the address is
      // signed. The ETag of each answer is kept for finalizeUpload.
      const result = await send(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: bytes,
        signal: AbortSignal.timeout(uploadTimeoutMs),
      });
      const etag = textOf(result.header('etag'));
      if (etag === undefined) {
        throw new LinkedInError('api', 'LinkedIn took a part of the video but gave no ETag.');
      }
      return etag;
    },

    async finalizeVideoUpload(token, videoUrn, uploadToken, etags) {
      await request({
        method: 'POST',
        path: '/videos',
        query: { action: 'finalizeUpload' },
        body: { finalizeUploadRequest: { video: videoUrn, uploadToken, uploadedPartIds: etags } },
        token,
      });
    },

    async videoStatus(token, videoUrn) {
      const result = await request({
        method: 'GET',
        path: `/videos/${encodeUrn(videoUrn)}`,
        token,
      });
      const body = isRecord(result.body) ? result.body : {};
      return {
        status: mediaStatusOf(body['status']),
        failureReason: textOf(body['processingFailureReason']),
      };
    },

    async createPost(token, post) {
      const body: Record<string, unknown> = {
        author: post.author,
        commentary: post.commentary,
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
      };
      if (post.content.kind === 'media') body['content'] = { media: { id: post.content.id } };
      if (post.content.kind === 'multiImage') {
        body['content'] = { multiImage: { images: post.content.ids.map((id) => ({ id })) } };
      }
      const result = await request({ method: 'POST', path: '/posts', body, token });
      return textOf(result.header('x-restli-id'));
    },

    async getPost(token, postUrn) {
      try {
        const result = await request({
          method: 'GET',
          path: `/posts/${encodeUrn(postUrn)}`,
          query: { viewContext: 'AUTHOR' },
          token,
        });
        return postFrom(result.body) ?? null;
      } catch (error) {
        if (error instanceof LinkedInError && error.httpStatus === 404) return null;
        throw error;
      }
    },

    async recentPosts(token, authorUrn, count) {
      const result = await request({
        method: 'GET',
        path: '/posts',
        query: {
          q: 'author',
          author: authorUrn,
          count: String(count),
          sortBy: 'CREATED',
          viewContext: 'AUTHOR',
        },
        restliMethod: 'FINDER',
        token,
      });
      const elements = isRecord(result.body) ? result.body['elements'] : undefined;
      if (!Array.isArray(elements)) {
        throw new LinkedInError('api', 'LinkedIn answered with an unreadable list of posts.');
      }
      const found: LinkedInPost[] = [];
      for (const element of elements as unknown[]) {
        const post = postFrom(element);
        if (post !== undefined) found.push(post);
      }
      return found;
    },

    async deletePost(token, postUrn) {
      try {
        await request({
          method: 'DELETE',
          path: `/posts/${encodeUrn(postUrn)}`,
          restliMethod: 'DELETE',
          token,
        });
        return 'deleted';
      } catch (error) {
        if (error instanceof LinkedInError && error.httpStatus === 404) return 'gone';
        throw error;
      }
    },

    async administeredPages(token) {
      const pageSize = 100;
      const roles = new Map<string, string>();
      for (let start = 0; start < 1000; start += pageSize) {
        const result = await request({
          method: 'GET',
          path: '/organizationAcls',
          query: {
            q: 'roleAssignee',
            state: 'APPROVED',
            count: String(pageSize),
            start: String(start),
          },
          restliMethod: 'FINDER',
          token,
        });
        const elements = isRecord(result.body) ? result.body['elements'] : undefined;
        if (!Array.isArray(elements)) {
          throw new LinkedInError('api', 'LinkedIn answered with an unreadable list of pages.');
        }
        for (const element of elements as unknown[]) {
          if (!isRecord(element)) continue;
          // The page's examples use `organization` in one answer and `organizationTarget` in
          // another. Both are read. `urn:li:organizationBrand:N` "is mapped to"
          // `urn:li:organization:N`, so both are read as the same page.
          const urn = textOf(element['organization']) ?? textOf(element['organizationTarget']);
          const role = textOf(element['role']);
          const state = textOf(element['state']);
          const match =
            urn === undefined ? null : /^urn:li:organization(?:Brand)?:(\d+)$/.exec(urn);
          const id = match?.[1];
          if (
            id === undefined ||
            role === undefined ||
            (state !== undefined && state !== 'APPROVED')
          ) {
            continue;
          }
          if (!POSTING_ROLES.includes(role)) continue;
          // ADMINISTRATOR wins over a content role for the same page.
          if (roles.get(id) !== 'ADMINISTRATOR') roles.set(id, role);
        }
        if (elements.length < pageSize) break;
      }
      const pages: LinkedInPage[] = [];
      for (const [organizationId, role] of roles) {
        const info = await describePage(token, organizationId);
        pages.push({
          organizationId,
          role,
          name: info === undefined ? undefined : textOf(info['localizedName']),
          vanityName: info === undefined ? undefined : textOf(info['vanityName']),
          primaryType: info === undefined ? undefined : textOf(info['primaryOrganizationType']),
        });
      }
      return pages;
    },
  };
}

export type LinkedInFailure =
  /** The token is expired, revoked or invalid. The login needs to be made again. */
  | 'token'
  /** The token is valid but lacks a permission, or the member lacks a role on the page. */
  | 'permission'
  /** Too many calls. Try again later. */
  | 'rate_limit'
  /** LinkedIn had a problem, or the network did. Worth trying again. */
  | 'transient'
  /** LinkedIn refused this request itself. Retrying unchanged will not help. */
  | 'rejected';

/**
 * Maps a failure to what to do about it. The statuses come from the Posts API error table
 * (401 token, 403 permission, 409 write conflict to retry, 422 and 400 validation, 429 rate
 * limit, 500 and 503 retry). A sunset version is answered with "an error response" (versioning
 * page; the status is UNVERIFIED), which lands in `rejected` with LinkedIn's own words.
 */
export function classifyLinkedInError(error: LinkedInError): LinkedInFailure {
  if (error.kind !== 'api') return 'transient';
  const status = error.httpStatus;
  if (status === 401) return 'token';
  if (status === 403) return 'permission';
  if (status === 429) return 'rate_limit';
  if (status === 409 || status === 408) return 'transient';
  if (status !== undefined && status >= 500) return 'transient';
  return 'rejected';
}
