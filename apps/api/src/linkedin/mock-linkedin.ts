/**
 * A stand-in LinkedIn, for MOCK_PUBLISHING and for tests. It answers the same addresses as
 * LinkedIn (the OAuth token endpoint, organizationAcls, organizations, images, videos, the upload
 * addresses and posts) through an injected `fetch`, so the real client, access and provider code
 * runs against it. It keeps everything in memory and never contacts LinkedIn. Nothing here is a
 * real token.
 *
 * Choosing what the "login" gives. The login code is `mock-code` followed by options:
 *
 *   mock-code                  four pages (one company page, three showcase pages), no refresh token
 *   mock-code+refresh          a refresh token too (only some LinkedIn apps get one)
 *   mock-code+refreshfails     a refresh token LinkedIn will refuse
 *   mock-code+soon             an access token that ends in three days, so the warning shows
 *   mock-code+noscope          a login that did not grant w_organization_social
 *   mock-code+nopages          a member who administers no page
 *   mock-code+contentadmin     the member is a content admin (not a super admin) of the pages
 *   mock-code+badcode          a code LinkedIn refuses
 *
 * Choosing what a post does, by words in its text:
 *
 *   [li-reject]                the post is refused (422)
 *   [li-lost]                  the post is made, but the answer is lost (503)
 *
 * Media is uploaded before the text is sent, so how media behaves is set with
 * `setMediaBehaviour` (slow: three looks before AVAILABLE; fails: PROCESSING_FAILED).
 */
import type { FetchLike } from './client.js';
import { LINKEDIN_TOKEN_URL } from './client.js';

const PART_BYTES = 4 * 1024 * 1024;
const UPLOAD_ORIGIN = 'https://www.linkedin.com/dms-uploads/';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface MockLinkedinPage {
  readonly id: string;
  readonly name: string;
  readonly vanityName: string;
  readonly type: 'NONE' | 'BRAND';
}

/** The pages every mock login administers. */
export const MOCK_LINKEDIN_PAGES: readonly MockLinkedinPage[] = [
  { id: '1001', name: 'ideaSquared', vanityName: 'ideasquared', type: 'NONE' },
  { id: '1002', name: 'CreatrGrid', vanityName: 'creatrgrid', type: 'BRAND' },
  { id: '1003', name: 'Adopt Dont Shop', vanityName: 'adoptdontshopapp', type: 'BRAND' },
  { id: '1004', name: 'Welly Boot Games', vanityName: 'wellybootgames', type: 'BRAND' },
];

interface Login {
  readonly flags: ReadonlySet<string>;
}

interface TokenRecord {
  readonly login: Login;
  readonly expiresAt: number;
}

interface MediaRecord {
  readonly urn: string;
  readonly owner: string;
  readonly kind: 'image' | 'video';
  readonly size: number;
  received: number;
  readonly etags: string[];
  finalized: boolean;
  looks: number;
  slow: boolean;
  fails: boolean;
}

export interface MockLinkedinPost {
  readonly id: string;
  readonly author: string;
  readonly commentary: string;
  readonly content: unknown;
  readonly mediaUrns: readonly string[];
  readonly createdAt: number;
  deleted: boolean;
}

export interface MockLinkedin {
  readonly fetch: FetchLike;
  /** Posts the mock holds, in the order they were made, deleted ones included. */
  posts(): readonly MockLinkedinPost[];
  /** How many video parts were received, in all. */
  readonly partsReceived: () => number;
  /** How many times `POST /rest/posts` was called. */
  readonly createCalls: () => number;
  /** The next upload of a video part answers this status instead (once). */
  failNextPart(status: number): void;
  /** Every access token the mock gave out stops working (as if LinkedIn revoked them). */
  invalidateAccessTokens(): void;
  /** `DELETE /rest/posts` answers this status while set. */
  setDeleteStatus(status: number | null): void;
  /** Removes the post as if it was deleted on LinkedIn. */
  deleteOnLinkedin(postId: string): void;
  /** How media uploaded from now on behaves. */
  setMediaBehaviour(behaviour: { readonly slow?: boolean; readonly fails?: boolean }): void;
  /** Moves the mock's clock, in milliseconds. */
  advance(ms: number): void;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const error = (status: number, message: string): Response => json(status, { status, message });

export function createMockLinkedin(): MockLinkedin {
  let clock = Date.now();
  let counter = 0;
  let parts = 0;
  let creates = 0;
  let failPart: number | null = null;
  let deleteStatus: number | null = null;
  let behaviour: { slow: boolean; fails: boolean } = { slow: false, fails: false };
  const tokens = new Map<string, TokenRecord>();
  const refreshTokens = new Map<string, { login: Login; expiresAt: number }>();
  const media = new Map<string, MediaRecord>();
  const uploads = new Map<string, { urn: string; part: number }>();
  const posts: MockLinkedinPost[] = [];

  const next = (): number => {
    counter += 1;
    return counter;
  };

  function issue(login: Login, withRefresh: boolean): Record<string, unknown> {
    const accessToken = `mock-li-access-${next()}`;
    const lifetime = login.flags.has('soon') ? 3 * DAY_MS : 60 * DAY_MS;
    tokens.set(accessToken, { login, expiresAt: clock + lifetime });
    const body: Record<string, unknown> = {
      access_token: accessToken,
      expires_in: Math.round(lifetime / 1000),
      scope: login.flags.has('noscope')
        ? 'r_organization_social,rw_organization_admin'
        : 'r_organization_social,rw_organization_admin,w_organization_social',
    };
    if (withRefresh) {
      const refreshToken = `mock-li-refresh-${next()}`;
      refreshTokens.set(refreshToken, { login, expiresAt: clock + 365 * DAY_MS });
      body['refresh_token'] = refreshToken;
      body['refresh_token_expires_in'] = 365 * 24 * 60 * 60;
    }
    return body;
  }

  async function tokenEndpoint(init: RequestInit | undefined): Promise<Response> {
    const form = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    if (form.get('client_id') === null || form.get('client_secret') === null) {
      return json(401, {
        error: 'invalid_client',
        error_description: 'Client authentication failed',
      });
    }
    if (form.get('grant_type') === 'authorization_code') {
      const code = form.get('code') ?? '';
      if (!code.startsWith('mock-code') || code.includes('+badcode')) {
        return json(400, {
          error: 'invalid_request',
          error_description:
            'Unable to retrieve access token: appid/redirect uri/code verifier does not match authorization code. Or authorization code expired.',
        });
      }
      const flags = new Set(code.split('+').slice(1));
      const login = { flags };
      return json(200, issue(login, flags.has('refresh') || flags.has('refreshfails')));
    }
    if (form.get('grant_type') === 'refresh_token') {
      const record = refreshTokens.get(form.get('refresh_token') ?? '');
      if (
        record === undefined ||
        record.login.flags.has('refreshfails') ||
        record.expiresAt <= clock
      ) {
        return json(400, {
          error: 'invalid_request',
          error_description:
            'The provided authorization grant or refresh token is invalid, expired or revoked.',
        });
      }
      const body = issue(record.login, false);
      return json(200, {
        ...body,
        refresh_token: form.get('refresh_token'),
        refresh_token_expires_in: Math.round((record.expiresAt - clock) / 1000),
      });
    }
    return json(400, { error: 'invalid_request', error_description: 'Unknown grant type' });
  }

  function authorised(init: RequestInit | undefined): TokenRecord | undefined {
    const header = new Headers(init?.headers).get('authorization') ?? '';
    const record = tokens.get(header.replace(/^Bearer /, ''));
    return record === undefined || record.expiresAt <= clock ? undefined : record;
  }

  function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
    if (typeof init?.body !== 'string') return {};
    const parsed: unknown = JSON.parse(init.body);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  }

  const pageOf = (owner: unknown): MockLinkedinPage | undefined =>
    typeof owner === 'string'
      ? MOCK_LINKEDIN_PAGES.find((page) => `urn:li:organization:${page.id}` === owner)
      : undefined;

  function statusOf(record: MediaRecord): string {
    const complete = record.kind === 'image' ? record.received > 0 : record.finalized;
    if (!complete) return 'WAITING_UPLOAD';
    if (record.fails) return 'PROCESSING_FAILED';
    record.looks += 1;
    if (record.slow && record.looks < 3) return 'PROCESSING';
    return 'AVAILABLE';
  }

  function postJson(post: MockLinkedinPost): Record<string, unknown> {
    return {
      id: post.id,
      author: post.author,
      commentary: post.commentary,
      lifecycleState: 'PUBLISHED',
      visibility: 'PUBLIC',
      createdAt: post.createdAt,
      publishedAt: post.createdAt,
      ...(post.content === undefined ? {} : { content: post.content }),
    };
  }

  async function upload(url: URL, init: RequestInit | undefined): Promise<Response> {
    const target = uploads.get(url.pathname);
    if (target === undefined) return error(404, 'Unknown upload address');
    const record = media.get(target.urn);
    if (record === undefined) return error(404, 'Unknown upload');
    const raw = init?.body;
    const size =
      raw instanceof Uint8Array ? raw.byteLength : raw instanceof ArrayBuffer ? raw.byteLength : 0;
    if (record.kind === 'image') {
      if (size === 0) return error(400, 'Empty image');
      record.received = size;
      return new Response(null, { status: 201 });
    }
    if (failPart !== null) {
      const status = failPart;
      failPart = null;
      return error(status, 'The upload failed');
    }
    parts += 1;
    record.received += size;
    const etag = `/ambry-video/signedId/mock-${target.part}-${next()}.bin`;
    record.etags[target.part] = etag;
    return new Response(null, { status: 200, headers: { etag } });
  }

  const fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    if (url.href === LINKEDIN_TOKEN_URL && method === 'POST') return tokenEndpoint(init);
    if (url.href.startsWith(UPLOAD_ORIGIN) && method === 'PUT') return upload(url, init);
    if (url.hostname !== 'api.linkedin.com' || !url.pathname.startsWith('/rest/')) {
      return error(404, `The mock LinkedIn does not know ${url.hostname}${url.pathname}`);
    }
    const headers = new Headers(init?.headers);
    if (headers.get('linkedin-version') === null) return error(400, 'LinkedIn-Version is missing');
    const login = authorised(init);
    if (login === undefined) return error(401, 'Invalid access token');
    const path = decodeURIComponent(url.pathname.slice('/rest'.length));
    const action = url.searchParams.get('action');

    if (method === 'GET' && path === '/organizationAcls') {
      const start = Number(url.searchParams.get('start') ?? '0');
      const role = login.login.flags.has('contentadmin')
        ? 'CONTENT_ADMINISTRATOR'
        : 'ADMINISTRATOR';
      const elements = login.login.flags.has('nopages')
        ? []
        : MOCK_LINKEDIN_PAGES.slice(start).map((page) => ({
            role,
            state: 'APPROVED',
            roleAssignee: 'urn:li:person:mock',
            organization: `urn:li:organization:${page.id}`,
          }));
      return json(200, { elements, paging: { start, count: elements.length, links: [] } });
    }
    const organization = /^\/organizations\/(\d+)$/.exec(path);
    if (method === 'GET' && organization !== null) {
      const page = MOCK_LINKEDIN_PAGES.find((item) => item.id === organization[1]);
      if (page === undefined) return error(404, 'Organization not found');
      if (login.login.flags.has('contentadmin')) {
        return error(
          403,
          `Viewer don't have permission to the ADMIN_ONLY VisibilityReduction for urn:li:organization:${page.id}`,
        );
      }
      return json(200, {
        id: Number(page.id),
        localizedName: page.name,
        vanityName: page.vanityName,
        primaryOrganizationType: page.type,
      });
    }
    if (method === 'GET' && path === '/organizationsLookup') {
      const ids =
        /^List\(([\d,]*)\)$/.exec(url.searchParams.get('ids') ?? '')?.[1]?.split(',') ?? [];
      const results: Record<string, unknown> = {};
      for (const id of ids) {
        const page = MOCK_LINKEDIN_PAGES.find((item) => item.id === id);
        if (page !== undefined) {
          results[id] = {
            id: Number(page.id),
            localizedName: page.name,
            vanityName: page.vanityName,
            primaryOrganizationType: page.type,
          };
        }
      }
      return json(200, { results, statuses: {}, errors: {} });
    }

    if (
      method === 'POST' &&
      (path === '/images' || path === '/videos') &&
      action === 'initializeUpload'
    ) {
      const request = bodyOf(init)['initializeUploadRequest'];
      const fields =
        typeof request === 'object' && request !== null ? (request as Record<string, unknown>) : {};
      if (pageOf(fields['owner']) === undefined)
        return error(403, 'Accessing this resource is forbidden');
      if (login.login.flags.has('noscope'))
        return error(403, 'Not enough permissions to access: images');
      const id = `C4E10AQmock${next()}`;
      if (path === '/images') {
        const urn = `urn:li:image:${id}`;
        media.set(urn, {
          urn,
          owner: String(fields['owner']),
          kind: 'image',
          size: 0,
          received: 0,
          etags: [],
          finalized: true,
          looks: 0,
          slow: behaviour.slow,
          fails: behaviour.fails,
        });
        const uploadPath = `/dms-uploads/${id}/uploaded-image/0`;
        uploads.set(uploadPath, { urn, part: 0 });
        return json(200, {
          value: {
            uploadUrlExpiresAt: clock + DAY_MS,
            uploadUrl: `https://www.linkedin.com${uploadPath}?ca=vector_ads&cn=uploads&ut=mock`,
            image: urn,
          },
        });
      }
      const size = Number(fields['fileSizeBytes']);
      if (!Number.isInteger(size) || size <= 0) return error(400, 'fileSizeBytes is required');
      const urn = `urn:li:video:${id}`;
      media.set(urn, {
        urn,
        owner: String(fields['owner']),
        kind: 'video',
        size,
        received: 0,
        etags: [],
        finalized: false,
        looks: 0,
        slow: behaviour.slow,
        fails: behaviour.fails,
      });
      const uploadInstructions = [];
      for (let first = 0, part = 0; first < size; first += PART_BYTES, part += 1) {
        const uploadPath = `/dms-uploads/${id}/uploadedVideo/${part}`;
        uploads.set(uploadPath, { urn, part });
        uploadInstructions.push({
          uploadUrl: `https://www.linkedin.com${uploadPath}?sau=mock`,
          firstByte: first,
          lastByte: Math.min(first + PART_BYTES, size) - 1,
        });
      }
      return json(200, {
        value: {
          uploadUrlsExpireAt: clock + 30 * DAY_MS,
          video: urn,
          uploadInstructions,
          uploadToken: '',
        },
      });
    }
    if (method === 'POST' && path === '/videos' && action === 'finalizeUpload') {
      const request = bodyOf(init)['finalizeUploadRequest'];
      const fields =
        typeof request === 'object' && request !== null ? (request as Record<string, unknown>) : {};
      const record = media.get(String(fields['video']));
      if (record === undefined) return error(400, 'INVALID_VIDEO_ID');
      const ids = fields['uploadedPartIds'];
      if (
        !Array.isArray(ids) ||
        JSON.stringify(ids) !== JSON.stringify(record.etags) ||
        record.received !== record.size
      ) {
        return error(400, 'The uploaded parts do not match');
      }
      record.finalized = true;
      return json(200, {});
    }
    const asset = /^\/(images|videos)\/(urn:li:(?:image|video):[\w-]+)$/.exec(path);
    if (method === 'GET' && asset !== null) {
      const record = media.get(asset[2] ?? '');
      if (record === undefined) return error(404, 'Could not find entity');
      const status = statusOf(record);
      return json(200, {
        id: record.urn,
        owner: record.owner,
        status,
        ...(status === 'PROCESSING_FAILED'
          ? { processingFailureReason: 'The mock was told to fail this video' }
          : {}),
      });
    }

    if (method === 'POST' && path === '/posts') {
      creates += 1;
      const body = bodyOf(init);
      const author = body['author'];
      if (pageOf(author) === undefined)
        return error(403, 'ACCESS_DENIED: not an admin of the author');
      if (login.login.flags.has('noscope')) return error(403, 'ACCESS_DENIED');
      const commentary = typeof body['commentary'] === 'string' ? body['commentary'] : '';
      // The text as typed: LinkedIn's reserved characters arrive escaped with a backslash.
      const typed = commentary.replace(/\\([\s\S])/g, '$1');
      if (typed.includes('[li-reject]'))
        return error(422, 'UNPROCESSABLE_ENTITY: the mock was told to refuse this post');
      const content = body['content'];
      const urns: string[] = [];
      if (typeof content === 'object' && content !== null) {
        const record = content as Record<string, unknown>;
        const single = record['media'];
        const multi = record['multiImage'];
        if (typeof single === 'object' && single !== null)
          urns.push(String((single as Record<string, unknown>)['id']));
        if (typeof multi === 'object' && multi !== null) {
          const images = (multi as Record<string, unknown>)['images'];
          if (Array.isArray(images)) {
            for (const image of images as unknown[]) {
              if (typeof image === 'object' && image !== null)
                urns.push(String((image as Record<string, unknown>)['id']));
            }
          }
          if (urns.length < 2 || urns.length > 20)
            return error(400, 'A MultiImage post needs 2 to 20 images');
        }
      }
      for (const urn of urns) {
        const record = media.get(urn);
        if (record === undefined) return error(400, `INVALID_URN_ID ${urn}`);
        if (record.looks === 0 || statusOf(record) !== 'AVAILABLE')
          return error(400, 'MEDIA_ASSET_WAITING_UPLOAD');
      }
      const post: MockLinkedinPost = {
        id: `urn:li:share:7${String(next()).padStart(18, '0')}`,
        author: String(author),
        commentary,
        content,
        mediaUrns: urns,
        createdAt: clock,
        deleted: false,
      };
      posts.push(post);
      if (typed.includes('[li-lost]')) return error(503, 'SERVICE_UNAVAILABLE');
      return new Response(null, { status: 201, headers: { 'x-restli-id': post.id } });
    }
    if (method === 'GET' && path === '/posts' && url.searchParams.get('q') === 'author') {
      const author = url.searchParams.get('author');
      const count = Number(url.searchParams.get('count') ?? '10');
      const elements = posts
        .filter((post) => post.author === author && !post.deleted)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, count)
        .map(postJson);
      return json(200, { elements, paging: { start: 0, count, links: [] } });
    }
    const postPath = /^\/posts\/(urn:li:(?:share|ugcPost):\d+)$/.exec(path);
    if (postPath !== null) {
      const post = posts.find((item) => item.id === postPath[1]);
      if (method === 'GET') {
        return post === undefined || post.deleted
          ? error(404, 'NOT_FOUND')
          : json(200, postJson(post));
      }
      if (method === 'DELETE') {
        if (deleteStatus !== null)
          return error(deleteStatus, 'The mock was told to refuse deleting');
        if (post !== undefined) post.deleted = true;
        // "Post deletions are idempotent."
        return new Response(null, { status: 204 });
      }
    }
    return error(404, `The mock LinkedIn does not answer ${method} ${path}`);
  };

  return {
    fetch,
    posts: () => posts,
    partsReceived: () => parts,
    createCalls: () => creates,
    failNextPart: (status) => {
      failPart = status;
    },
    invalidateAccessTokens: () => tokens.clear(),
    setDeleteStatus: (status) => {
      deleteStatus = status;
    },
    deleteOnLinkedin: (postId) => {
      const post = posts.find((item) => item.id === postId);
      if (post !== undefined) post.deleted = true;
    },
    setMediaBehaviour: (next) => {
      behaviour = { slow: next.slow ?? false, fails: next.fails ?? false };
    },
    advance: (ms) => {
      clock += ms;
    },
  };
}
