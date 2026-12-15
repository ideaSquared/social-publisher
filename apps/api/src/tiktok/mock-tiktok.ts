/**
 * A stand-in TikTok, for MOCK_PUBLISHING and for tests. It answers the same addresses as TikTok
 * (login token, refresh, revoke, user info, creator info, init, the upload URL, status) through an
 * injected `fetch`, so the real client, access and provider code runs against it.
 *
 * It keeps everything in memory and never contacts TikTok. Nothing here is a real token.
 *
 * Choosing what the "login" gives. The login code is `mock-code` followed by options:
 *
 *   mock-code                  a sandbox-like account: "Only me" is the only visibility
 *   mock-code+public           an account offered every visibility (an audited app)
 *   mock-code+shorttoken       an access token that lasts 60 seconds, so every use refreshes it
 *   mock-code+refreshfails     a refresh token TikTok will refuse (the account then needs to be connected again)
 *   mock-code+nopost           a login without the video.publish permission
 *   mock-code+badcode          a code TikTok refuses
 *   mock-code+nocomments       an account with comments switched off
 *   mock-code+maxdur30         an account that can post 30 seconds at most
 *   mock-code+noprivate        an account that is not offered "Only me" (only everyone and followers)
 *   mock-code+private          creator info says nothing can be posted now (the daily cap)
 *   mock-code@bob              a different TikTok person (the default is "u1")
 *
 * Choosing what a post does, by words in its caption (which TikTok receives as the title):
 *
 *   [tiktok-processing]        takes three looks at the status instead of one
 *   [tiktok-stall]             never finishes processing
 *   [tiktok-fail:<reason>]     processing ends FAILED with that fail_reason (for example file_format_check_failed)
 *   [tiktok-init:<code>]       the init call is refused with that error code (spam_risk_too_many_posts ...)
 */
import type { FetchLike } from '../meta/graph.js';
import { TIKTOK_API_ORIGIN } from './client.js';

interface Login {
  readonly user: string;
  readonly flags: ReadonlySet<string>;
  readonly openId: string;
}

interface TokenRecord {
  readonly login: Login;
  readonly expiresAt: number;
}

interface PostRecord {
  readonly publishId: string;
  readonly login: Login;
  readonly title: string;
  readonly privacyLevel: string;
  readonly videoSize: number;
  readonly chunkSize: number;
  readonly chunkCount: number;
  readonly uploadUrl: string;
  received: number;
  chunks: number;
  looks: number;
  done: boolean;
  /** The ranges the mock was sent, for tests. */
  readonly ranges: string[];
}

export interface MockTiktokPost {
  readonly publishId: string;
  readonly title: string;
  readonly privacyLevel: string;
  readonly videoSize: number;
  readonly chunks: number;
  readonly received: number;
  readonly done: boolean;
  /** The byte ranges the mock accepted, in order, such as "0-10485759". */
  readonly ranges: readonly string[];
}

export interface MockTiktok {
  readonly fetch: FetchLike;
  /** Posts the mock holds, in the order they were started. Two with one caption are a duplicate. */
  posts(): readonly MockTiktokPost[];
  /** How many init calls were made. */
  readonly initCalls: () => number;
  /**
   * A chunk upload answers this status instead of storing the chunk: the next one, or the one
   * after `skip` more chunks have been accepted.
   */
  failNextChunk(status: number, skip?: number): void;
  /** The next status call answers this HTTP status. */
  failNextStatus(status: number): void;
  /** Makes every access token the mock gave out invalid (as if TikTok revoked them). */
  invalidateAccessTokens(): void;
  /** The number of refresh calls that were made. */
  readonly refreshCalls: () => number;
  /** Tokens the mock holds that were revoked. */
  readonly revokedCount: () => number;
  /** Moves the mock's clock, in milliseconds. */
  advance(ms: number): void;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const apiError = (status: number, code: string, message: string): Response =>
  json(status, { data: {}, error: { code, message, log_id: 'mock-log' } });

const ALL_VISIBILITIES = [
  'PUBLIC_TO_EVERYONE',
  'MUTUAL_FOLLOW_FRIENDS',
  'FOLLOWER_OF_CREATOR',
  'SELF_ONLY',
];

/** The visibilities this login is offered. */
function offeredTo(login: Login): string[] {
  if (login.flags.has('noprivate')) return ['PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR'];
  return login.flags.has('public') ? ALL_VISIBILITIES : ['SELF_ONLY'];
}

function parseLogin(code: string): Login | undefined {
  const match = /^mock-code((?:\+[a-z0-9]+)*)(?:@([a-z0-9]+))?$/.exec(code);
  if (match === null) return undefined;
  const flags = new Set((match[1] ?? '').split('+').filter((flag) => flag !== ''));
  const user = match[2] ?? 'u1';
  return { user, flags, openId: `mock-open-${user}` };
}

/** The 64-bit ID TikTok gives a public post: larger than JavaScript can hold exactly. */
const publicPostId = (index: number): string =>
  `7${String(index).padStart(2, '0')}4000000000000123`;

export function createMockTiktok(options: { readonly now?: () => number } = {}): MockTiktok {
  let skew = 0;
  const now = (): number => (options.now?.() ?? Date.now()) + skew;
  const accessTokens = new Map<string, TokenRecord>();
  const refreshTokens = new Map<string, Login>();
  const posts: PostRecord[] = [];
  let counter = 0;
  let inits = 0;
  let refreshes = 0;
  let revoked = 0;
  let nextChunkFailure: { status: number; skip: number } | undefined;
  let nextStatusFailure: number | undefined;

  function issue(login: Login): Response {
    counter += 1;
    const access = `mock-access-${counter}`;
    const refresh = `mock-refresh-${counter}`;
    const seconds = login.flags.has('shorttoken') ? 60 : 7200;
    accessTokens.set(access, { login, expiresAt: now() + seconds * 1000 });
    refreshTokens.set(refresh, login);
    return json(200, {
      access_token: access,
      expires_in: seconds,
      open_id: login.openId,
      refresh_expires_in: 15_552_000,
      refresh_token: refresh,
      scope: login.flags.has('nopost') ? 'user.info.basic' : 'user.info.basic,video.publish',
      token_type: 'Bearer',
    });
  }

  function loginFor(init: RequestInit | undefined): Login | undefined {
    const headers = new Headers(init?.headers);
    const token = /^Bearer (.+)$/.exec(headers.get('Authorization') ?? '')?.[1];
    if (token === undefined) return undefined;
    const record = accessTokens.get(token);
    if (record === undefined || record.expiresAt <= now()) return undefined;
    return record.login;
  }

  function oauth(url: URL, init: RequestInit | undefined): Response {
    const form = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    if (form.get('client_key') === '' || form.get('client_secret') === '') {
      return json(400, {
        error: 'invalid_request',
        error_description: 'Missing client key or secret.',
        log_id: 'mock-log',
      });
    }
    if (url.pathname === '/v2/oauth/revoke/') {
      revoked += 1;
      accessTokens.delete(form.get('token') ?? '');
      return new Response('', { status: 200 });
    }
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') {
      const login = parseLogin(form.get('code') ?? '');
      if (login === undefined || login.flags.has('badcode')) {
        return json(400, {
          error: 'invalid_grant',
          error_description: 'Authorization code is expired or invalid.',
          log_id: 'mock-log',
        });
      }
      return issue(login);
    }
    if (grant === 'refresh_token') {
      refreshes += 1;
      const old = form.get('refresh_token') ?? '';
      const login = refreshTokens.get(old);
      if (login === undefined || login.flags.has('refreshfails')) {
        return json(400, {
          error: 'invalid_grant',
          error_description: 'Refresh token is invalid or expired.',
          log_id: 'mock-log',
        });
      }
      // A refresh gives a different refresh token, and the one sent stops working.
      refreshTokens.delete(old);
      return issue(login);
    }
    return json(400, {
      error: 'unsupported_grant_type',
      error_description: 'Unknown grant.',
      log_id: 'mock-log',
    });
  }

  function creatorInfo(login: Login): Response {
    if (login.flags.has('private')) {
      return apiError(200, 'spam_risk_too_many_posts', 'The daily posting cap was reached (mock).');
    }
    return json(200, {
      data: {
        creator_avatar_url: 'https://mock.invalid/avatar.jpg',
        creator_username: `mock_${login.user}`,
        creator_nickname: `Mock creator ${login.user}`,
        privacy_level_options: offeredTo(login),
        comment_disabled: login.flags.has('nocomments'),
        duet_disabled: !login.flags.has('public'),
        stitch_disabled: !login.flags.has('public'),
        max_video_post_duration_sec: login.flags.has('maxdur30') ? 30 : 600,
      },
      error: { code: 'ok', message: '', log_id: 'mock-log' },
    });
  }

  function startPost(login: Login, request: RequestInit | undefined): Response {
    inits += 1;
    let body: unknown;
    try {
      body = JSON.parse(typeof request?.body === 'string' ? request.body : '');
    } catch {
      return apiError(400, 'invalid_param', 'The body is not JSON.');
    }
    const record =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const info = (record['post_info'] ?? {}) as Record<string, unknown>;
    const source = (record['source_info'] ?? {}) as Record<string, unknown>;
    const title = typeof info['title'] === 'string' ? info['title'] : '';
    const forced = /\[tiktok-init:([a-z_]+)\]/.exec(title)?.[1];
    if (forced !== undefined) return apiError(403, forced, 'Refused on purpose by the mock.');
    const privacy = typeof info['privacy_level'] === 'string' ? info['privacy_level'] : '';
    const offered = offeredTo(login);
    if (!offered.includes(privacy)) {
      return apiError(
        403,
        'privacy_level_option_mismatch',
        'The privacy level is not one of the options.',
      );
    }
    if (
      typeof info['brand_content_toggle'] !== 'boolean' ||
      typeof info['brand_organic_toggle'] !== 'boolean'
    ) {
      return apiError(400, 'invalid_param', 'Both brand toggles are required.');
    }
    const size = Number(source['video_size']);
    const chunk = Number(source['chunk_size']);
    const count = Number(source['total_chunk_count']);
    if (
      source['source'] !== 'FILE_UPLOAD' ||
      !(size > 0) ||
      !(chunk > 0) ||
      count !== Math.floor(size / chunk) ||
      (count > 1 && chunk < 5 * 1024 * 1024)
    ) {
      return apiError(400, 'invalid_param', 'The chunk sizes are not valid.');
    }
    counter += 1;
    const publishId = `v_pub_file~v2.mock${counter}`;
    posts.push({
      publishId,
      login,
      title,
      privacyLevel: privacy,
      videoSize: size,
      chunkSize: chunk,
      chunkCount: count,
      uploadUrl: `https://mock-upload.tiktok.invalid/upload/${publishId}`,
      received: 0,
      chunks: 0,
      looks: 0,
      done: false,
      ranges: [],
    });
    return json(200, {
      data: {
        publish_id: publishId,
        upload_url: `https://mock-upload.tiktok.invalid/upload/${publishId}`,
      },
      error: { code: 'ok', message: '', log_id: 'mock-log' },
    });
  }

  function upload(url: URL, init: RequestInit | undefined): Response {
    const post = posts.find((candidate) => candidate.uploadUrl === url.href);
    if (post === undefined) return new Response('', { status: 404 });
    if (nextChunkFailure !== undefined) {
      if (nextChunkFailure.skip > 0) {
        nextChunkFailure.skip -= 1;
      } else {
        const { status } = nextChunkFailure;
        nextChunkFailure = undefined;
        return new Response('', { status });
      }
    }
    const headers = new Headers(init?.headers);
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers.get('Content-Range') ?? '');
    const body = init?.body;
    const length = body instanceof Uint8Array ? body.byteLength : -1;
    if (range === null || Number(headers.get('Content-Length')) !== length) {
      return new Response('', { status: 400 });
    }
    const first = Number(range[1]);
    const last = Number(range[2]);
    if (Number(range[3]) !== post.videoSize || last - first + 1 !== length) {
      return new Response('', { status: 400 });
    }
    if (first !== post.received) return new Response('', { status: 416 });
    const expectedLast =
      post.chunks === post.chunkCount - 1 ? post.videoSize - 1 : first + post.chunkSize - 1;
    if (last !== expectedLast) return new Response('', { status: 400 });
    post.received = last + 1;
    post.chunks += 1;
    post.ranges.push(`${first}-${last}`);
    return new Response('', { status: post.received >= post.videoSize ? 201 : 206 });
  }

  function status(login: Login, init: RequestInit | undefined): Response {
    if (nextStatusFailure !== undefined) {
      const failure = nextStatusFailure;
      nextStatusFailure = undefined;
      return new Response('', { status: failure });
    }
    let publishId = '';
    try {
      publishId = String(
        (JSON.parse(typeof init?.body === 'string' ? init.body : '') as Record<string, unknown>)[
          'publish_id'
        ],
      );
    } catch {
      return apiError(400, 'invalid_publish_id', 'No publish_id.');
    }
    const post = posts.find((candidate) => candidate.publishId === publishId);
    if (post === undefined) return apiError(400, 'invalid_publish_id', 'No such post.');
    if (post.login.openId !== login.openId) {
      return apiError(400, 'token_not_authorized_for_specified_publish_id', 'Not your post.');
    }
    const ok = { code: 'ok', message: '', log_id: 'mock-log' };
    if (post.received < post.videoSize) {
      return json(200, {
        data: { status: 'PROCESSING_UPLOAD', uploaded_bytes: post.received },
        error: ok,
      });
    }
    post.looks += 1;
    const reason = /\[tiktok-fail:([a-z_]+)\]/.exec(post.title)?.[1];
    if (reason !== undefined) {
      return json(200, {
        data: { status: 'FAILED', fail_reason: reason, uploaded_bytes: post.received },
        error: ok,
      });
    }
    if (post.title.includes('[tiktok-stall]')) {
      return json(200, {
        data: { status: 'PROCESSING_UPLOAD', uploaded_bytes: post.received },
        error: ok,
      });
    }
    const looksNeeded = post.title.includes('[tiktok-processing]') ? 3 : 1;
    if (post.looks < looksNeeded) {
      return json(200, {
        data: { status: 'PROCESSING_UPLOAD', uploaded_bytes: post.received },
        error: ok,
      });
    }
    post.done = true;
    // The ID is written as a bare 64-bit number, as TikTok does.
    const index = posts.indexOf(post);
    return new Response(
      `{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[${publicPostId(index)}],"uploaded_bytes":${post.received}},"error":{"code":"ok","message":"","log_id":"mock-log"}}`,
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const mockFetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    if (url.host === 'mock-upload.tiktok.invalid') return upload(url, init);
    if (url.origin !== TIKTOK_API_ORIGIN)
      return new Response('Not a TikTok address.', { status: 404 });
    if (url.pathname.startsWith('/v2/oauth/')) return oauth(url, init);
    const login = loginFor(init);
    if (login === undefined) {
      return apiError(401, 'access_token_invalid', 'The access token is invalid or has expired.');
    }
    switch (url.pathname) {
      case '/v2/user/info/':
        return json(200, {
          data: { user: { open_id: login.openId, display_name: `Mock creator ${login.user}` } },
          error: { code: 'ok', message: '', log_id: 'mock-log' },
        });
      case '/v2/post/publish/creator_info/query/':
        return creatorInfo(login);
      case '/v2/post/publish/video/init/':
        return startPost(login, init);
      case '/v2/post/publish/status/fetch/':
        return status(login, init);
      default:
        return new Response('', { status: 404 });
    }
  };

  return {
    fetch: mockFetch,
    posts: () =>
      posts.map((post) => ({
        publishId: post.publishId,
        title: post.title,
        privacyLevel: post.privacyLevel,
        videoSize: post.videoSize,
        chunks: post.chunks,
        received: post.received,
        done: post.done,
        ranges: [...post.ranges],
      })),
    initCalls: () => inits,
    failNextChunk(statusCode, skip = 0) {
      nextChunkFailure = { status: statusCode, skip };
    },
    failNextStatus(statusCode) {
      nextStatusFailure = statusCode;
    },
    invalidateAccessTokens() {
      accessTokens.clear();
    },
    refreshCalls: () => refreshes,
    revokedCount: () => revoked,
    advance(ms) {
      skew += ms;
    },
  };
}
