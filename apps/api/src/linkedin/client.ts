/**
 * The one place that talks to LinkedIn's versioned REST API. `fetch` is injected so tests use a
 * fake LinkedIn. Tokens travel in the Authorization header and are never logged, put in an error
 * message or put in a URL.
 *
 * Facts used here come from Microsoft Learn's LinkedIn pages (Posts API, Images API,
 * Organization Access Control, Versioning). Each is listed in docs/setup/linkedin-app.md with its
 * address. Anything not confirmed there is marked UNVERIFIED in a comment.
 */

/**
 * The API version sent as `Linkedin-Version` on every call. LinkedIn supports each monthly
 * version for at least a year and answers an error once one is sunset, so this needs raising at
 * least once a year. This is the only place it is set.
 */
export const LINKEDIN_VERSION = '202611';
export const LINKEDIN_API_ORIGIN = 'https://api.linkedin.com';
export const LINKEDIN_REST_BASE = `${LINKEDIN_API_ORIGIN}/rest`;
export const DEFAULT_TIMEOUT_MS = 15_000;
/** Uploading image bytes takes longer than a JSON call. */
export const DEFAULT_UPLOAD_TIMEOUT_MS = 45_000;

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
  /** Sent as `X-RestLi-Method`, for example `FINDER`, `BATCH_GET` or `DELETE`. */
  readonly restliMethod?: string;
}

export interface LinkedInResult {
  readonly status: number;
  /** Parsed JSON, or undefined when the answer had no body. */
  readonly body: unknown;
  /** A response header, case-insensitive. */
  readonly header: (name: string) => string | null;
}

export interface PostBody {
  readonly author: string;
  readonly commentary: string;
  /** An image URN to attach, or null for a text post. */
  readonly imageUrn: string | null;
}

export interface ImageUpload {
  readonly uploadUrl: string;
  readonly imageUrn: string;
}

export type ImageStatus =
  'AVAILABLE' | 'PROCESSING' | 'WAITING_UPLOAD' | 'PROCESSING_FAILED' | 'UNKNOWN';

export interface LinkedInPost {
  readonly id: string;
  readonly author: string | undefined;
  readonly commentary: string;
  readonly lifecycleState: string | undefined;
  readonly createdAt: number | undefined;
  readonly imageUrn: string | undefined;
}

export interface LinkedInOrganisation {
  /** `urn:li:organization:123`. Company pages and showcase pages both use this form. */
  readonly urn: string;
  readonly id: string;
  readonly name: string | undefined;
  readonly vanityName: string | undefined;
  /** `BRAND` is how LinkedIn describes a showcase page. `NONE` is a company page. */
  readonly primaryType: string | undefined;
}

export interface LinkedInClient {
  request(request: LinkedInRequest): Promise<LinkedInResult>;
  /** Registers an upload for an image owned by an organisation. */
  initializeImageUpload(token: string, ownerUrn: string): Promise<ImageUpload>;
  /** Sends the image bytes to the address from {@link initializeImageUpload}. */
  uploadImage(
    token: string,
    uploadUrl: string,
    bytes: ArrayBuffer,
    contentType: string,
  ): Promise<void>;
  imageStatus(token: string, imageUrn: string): Promise<ImageStatus>;
  /** Creates the post. Returns the post URN from the `x-restli-id` header, or undefined. */
  createPost(token: string, post: PostBody): Promise<string | undefined>;
  getPost(token: string, postUrn: string): Promise<LinkedInPost | null>;
  /** The organisation's most recent posts, newest first. */
  recentPosts(token: string, authorUrn: string, count: number): Promise<LinkedInPost[]>;
  /** Deletes a post. LinkedIn treats deleting an already deleted post as success. */
  deletePost(token: string, postUrn: string): Promise<void>;
  /** Organisations (company pages and showcase pages) the member administers. */
  administeredOrganisations(token: string): Promise<LinkedInOrganisation[]>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

/** Strips anything that looks like a token from text LinkedIn sent back. */
function scrub(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer [removed]')
    .replace(/\b(access_token|refresh_token|client_secret|ut)=[^&\s"]+/g, '$1=[removed]');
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

/** Only addresses on linkedin.com may receive the token with the image bytes. */
function isLinkedInUploadUrl(value: string): boolean {
  const authority = /^https:\/\/([^/?#]*)/i.exec(value)?.[1];
  if (authority === undefined || /[@:]/.test(authority)) return false;
  const host = authority.toLowerCase();
  return host === 'linkedin.com' || host.endsWith('.linkedin.com');
}

function postFrom(value: unknown): LinkedInPost | undefined {
  if (!isRecord(value)) return undefined;
  const id = textOf(value['id']);
  if (id === undefined) return undefined;
  const content = value['content'];
  const media = isRecord(content) ? content['media'] : undefined;
  return {
    id,
    author: textOf(value['author']),
    commentary: typeof value['commentary'] === 'string' ? value['commentary'] : '',
    lifecycleState: textOf(value['lifecycleState']),
    createdAt: numberOf(value['createdAt']),
    imageUrn: isRecord(media) ? textOf(media['id']) : undefined,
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
      const message =
        isRecord(body) && typeof body['message'] === 'string'
          ? scrub(body['message'])
          : `LinkedIn answered with status ${response.status}.`;
      throw new LinkedInError(
        'api',
        message,
        response.status,
        isRecord(body) ? numberOf(body['serviceErrorCode']) : undefined,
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

  const encodeUrn = (urn: string): string => encodeURIComponent(urn);

  return {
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

    async uploadImage(token, uploadUrl, bytes, contentType) {
      if (!isLinkedInUploadUrl(uploadUrl)) {
        throw new LinkedInError('api', 'LinkedIn gave an upload address that was not trusted.');
      }
      // The Images API sends the bytes with PUT and the same bearer token. UNVERIFIED for
      // `initializeUpload` addresses specifically: the Images API page points to the older
      // Assets API page for this step, which says the token is required for images.
      await send(uploadUrl, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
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
      const status = isRecord(result.body) ? result.body['status'] : undefined;
      if (
        status === 'AVAILABLE' ||
        status === 'PROCESSING' ||
        status === 'WAITING_UPLOAD' ||
        status === 'PROCESSING_FAILED'
      ) {
        return status;
      }
      return 'UNKNOWN';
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
      if (post.imageUrn !== null) body['content'] = { media: { id: post.imageUrn } };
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
      const posts: LinkedInPost[] = [];
      for (const element of elements as unknown[]) {
        const post = postFrom(element);
        if (post !== undefined) posts.push(post);
      }
      return posts;
    },

    async deletePost(token, postUrn) {
      await request({
        method: 'DELETE',
        path: `/posts/${encodeUrn(postUrn)}`,
        restliMethod: 'DELETE',
        token,
      });
    },

    async administeredOrganisations(token) {
      const pageSize = 50;
      const urns: string[] = [];
      for (let start = 0; start < 1000; start += pageSize) {
        const result = await request({
          method: 'GET',
          path: '/organizationAcls',
          query: {
            q: 'roleAssignee',
            role: 'ADMINISTRATOR',
            state: 'APPROVED',
            count: String(pageSize),
            start: String(start),
          },
          token,
        });
        const elements = isRecord(result.body) ? result.body['elements'] : undefined;
        if (!Array.isArray(elements)) {
          throw new LinkedInError('api', 'LinkedIn answered with an unreadable list of pages.');
        }
        for (const element of elements as unknown[]) {
          // The documentation's examples use `organization` here and `organizationTarget` in
          // another sample. Both are read.
          const urn = isRecord(element)
            ? (textOf(element['organization']) ?? textOf(element['organizationTarget']))
            : undefined;
          if (urn !== undefined && /^urn:li:organization(Brand)?:\d+$/.test(urn)) {
            urns.push(urn.replace('organizationBrand', 'organization'));
          }
        }
        if (elements.length < pageSize) break;
      }
      const unique = [...new Set(urns)];
      if (unique.length === 0) return [];
      const ids = unique.map((urn) => urn.slice(urn.lastIndexOf(':') + 1));
      const names = new Map<string, Record<string, unknown>>();
      // organizationsLookup returns only the public fields and needs no admin role.
      for (let i = 0; i < ids.length; i += 50) {
        const result = await request({
          method: 'GET',
          path: '/organizationsLookup',
          query: { ids: `List(${ids.slice(i, i + 50).join(',')})` },
          token,
        });
        const results = isRecord(result.body) ? result.body['results'] : undefined;
        if (isRecord(results)) {
          for (const [id, value] of Object.entries(results)) {
            if (isRecord(value)) names.set(id, value);
          }
        }
      }
      return ids.map((id) => {
        const info = names.get(id);
        return {
          urn: `urn:li:organization:${id}`,
          id,
          name: info === undefined ? undefined : textOf(info['localizedName']),
          vanityName: info === undefined ? undefined : textOf(info['vanityName']),
          primaryType: info === undefined ? undefined : textOf(info['primaryOrganizationType']),
        };
      });
    },
  };
}

export type LinkedInFailure =
  /** The token is expired, revoked or invalid. The page needs to be connected again. */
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
 * limit, 500 and 503 retry). 426 is treated as a refusal: it is how LinkedIn is believed to
 * answer a sunset version header, which is UNVERIFIED (the versioning page says only that an
 * error response is returned).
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
