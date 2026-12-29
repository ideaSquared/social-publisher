/**
 * A stand-in Google and YouTube, for MOCK_PUBLISHING and for tests. It answers the same
 * addresses as Google (token, revoke, channels.list, the resumable upload, videos.list,
 * videos.delete, thumbnails.set, playlistItems.list) through an injected `fetch`, so the real
 * client, access and provider code runs against it. It keeps everything in memory and never
 * contacts Google. Nothing here is a real token.
 *
 * Choosing what the "login" gives. The login code is `mock-code` followed by options:
 *
 *   mock-code                  one channel, "Mock Channel" (@mockchannel)
 *   mock-code+shorttoken       an access token that lasts 60 seconds, so every use refreshes it
 *   mock-code+refreshfails     a refresh token Google will refuse (`invalid_grant`)
 *   mock-code+noscope          a login that did not grant the YouTube permission
 *   mock-code+noresults        a login that may post but not read results
 *   mock-code+norefresh        a login Google sends no refresh token for
 *   mock-code+nochannel        a Google account with no YouTube channel
 *   mock-code+twochannels      a login with two channels (@mockchannel and @mockother)
 *   mock-code+badcode          a code Google refuses
 *   mock-code@bob              a different channel (the default is "u1")
 *
 * Choosing what a video does, by words in its title or description:
 *
 *   [yt-private]               YouTube reports the video private whatever was asked (a channel setting or restriction)
 *   [yt-processing]            takes three looks at videos.list instead of one before it is processed
 *   [yt-stall]                 never finishes processing
 *   [yt-fail:<reason>]         ends with uploadStatus `failed` and that failureReason (for example codec)
 *   [yt-reject:<reason>]       ends with uploadStatus `rejected` and that rejectionReason (for example duplicate)
 *   [yt-quota]                 the upload is refused with quotaExceeded
 *   [yt-nothumb]               thumbnails.set is refused (forbidden)
 */
import { YOUTUBE_SCOPE, YOUTUBE_SCOPES } from '@sp/contracts';
import type { FetchLike } from '../meta/graph.js';
import {
  GOOGLE_REVOKE_URL,
  GOOGLE_TOKEN_URL,
  YOUTUBE_ANALYTICS_URL,
  YOUTUBE_UPLOAD_URL,
} from './client.js';

const SESSION_ORIGIN = 'https://mock-upload.youtube.invalid/session/';
const CHUNK_UNIT = 256 * 1024;

interface Login {
  readonly user: string;
  readonly flags: ReadonlySet<string>;
}

interface TokenRecord {
  readonly login: Login;
  readonly expiresAt: number;
}

interface VideoRecord {
  readonly id: string;
  readonly login: Login;
  readonly title: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly categoryId: string;
  readonly requestedPrivacy: string;
  readonly madeForKids: boolean;
  readonly notifySubscribers: boolean;
  readonly size: number;
  readonly createdAt: number;
  looks: number;
  deleted: boolean;
  thumbnailBytes: number | null;
}

interface SessionRecord {
  readonly id: string;
  readonly login: Login;
  readonly meta: {
    readonly title: string;
    readonly description: string;
    readonly tags: readonly string[];
    readonly categoryId: string;
    readonly privacyStatus: string;
    readonly madeForKids: boolean;
  };
  readonly notifySubscribers: boolean;
  readonly total: number;
  received: number;
  videoId: string | null;
  gone: boolean;
  readonly ranges: string[];
}

export interface MockYoutubeVideo {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly categoryId: string;
  /** What the person asked for. */
  readonly requestedPrivacy: string;
  /** What YouTube would report: `private` for a forced video. */
  readonly privacyStatus: string;
  readonly madeForKids: boolean;
  readonly notifySubscribers: boolean;
  readonly size: number;
  readonly deleted: boolean;
  readonly hasThumbnail: boolean;
}

export interface MockYoutubeSession {
  readonly total: number;
  readonly received: number;
  readonly videoId: string | null;
  /** The byte ranges accepted, in order, such as "0-8388607". */
  readonly ranges: readonly string[];
}

export interface MockYoutube {
  readonly fetch: FetchLike;
  /** Videos the mock holds, in the order they were created. Two with one title are a duplicate. */
  videos(): readonly MockYoutubeVideo[];
  /** Upload sessions started, in order. */
  sessions(): readonly MockYoutubeSession[];
  /** How many times an upload was initiated. */
  readonly initCalls: () => number;
  /** A chunk upload answers this status instead of storing the chunk: the next one, or after `skip` accepted. */
  failNextChunk(status: number, skip?: number): void;
  /** The next chunk is stored and the video made, but the answer to the last chunk is lost (503). */
  loseFinalAnswer(): void;
  /** Makes every upload session unknown (404), as if they had expired. */
  expireSessions(): void;
  /** Makes every access token the mock gave out invalid (as if Google revoked them). */
  invalidateAccessTokens(): void;
  /** Every call that costs quota answers `quotaExceeded` while this is true. */
  setQuotaExceeded(value: boolean): void;
  /** Removes the video as if it was deleted in YouTube Studio. */
  deleteInStudio(videoId: string): void;
  /** The number of refresh calls that were made. */
  readonly refreshCalls: () => number;
  /** Tokens the mock holds that were revoked. */
  readonly revokedCount: () => number;
  /** Moves the mock's clock, in milliseconds. */
  advance(ms: number): void;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const apiError = (status: number, reason: string, message: string): Response =>
  json(status, { error: { code: status, message, errors: [{ reason, message }] } });

const oauthError = (error: string, description: string): Response =>
  json(400, { error, error_description: description });

function parseLogin(code: string): Login | undefined {
  const match = /^mock-code((?:\+[a-z0-9]+)*)(?:@([a-z0-9]+))?$/.exec(code);
  if (match === null) return undefined;
  const flags = new Set((match[1] ?? '').split('+').filter((flag) => flag !== ''));
  return { user: match[2] ?? 'u1', flags };
}

function scopeOf(login: Login): string {
  if (login.flags.has('noscope')) return 'openid';
  return login.flags.has('noresults') ? YOUTUBE_SCOPE : YOUTUBE_SCOPES.join(' ');
}

const channelIdOf = (user: string, index = 0): string =>
  `UCmock${user}${index === 0 ? '' : String(index)}`;

function channelsOf(login: Login): Array<{ id: string; title: string; handle: string }> {
  if (login.flags.has('nochannel')) return [];
  const base = {
    id: channelIdOf(login.user),
    title: login.user === 'u1' ? 'Mock Channel' : `Mock Channel ${login.user}`,
    handle: login.user === 'u1' ? 'mockchannel' : `mock${login.user}`,
  };
  return login.flags.has('twochannels')
    ? [base, { id: channelIdOf(login.user, 1), title: 'Mock Other Channel', handle: 'mockother' }]
    : [base];
}

const headerOf = (init: RequestInit | undefined, name: string): string | undefined => {
  const headers = init?.headers;
  if (headers === undefined) return undefined;
  const wanted = name.toLowerCase();
  const entries =
    headers instanceof Headers
      ? [...headers.entries()]
      : Array.isArray(headers)
        ? headers
        : Object.entries(headers);
  for (const [key, value] of entries) {
    if (key.toLowerCase() === wanted) return String(value);
  }
  return undefined;
};

const textOf = (init: RequestInit | undefined): string =>
  typeof init?.body === 'string' ? init.body : '';

export function createMockYoutube(options: { readonly now?: () => number } = {}): MockYoutube {
  let skew = 0;
  const now = (): number => (options.now?.() ?? Date.now()) + skew;
  const accessTokens = new Map<string, TokenRecord>();
  const refreshTokens = new Map<string, Login>();
  const videos: VideoRecord[] = [];
  const sessions: SessionRecord[] = [];
  let counter = 0;
  let inits = 0;
  let refreshes = 0;
  let revoked = 0;
  let quotaExceeded = false;
  let nextChunkFailure: { status: number; skip: number } | undefined;
  let loseFinal = false;

  const mark = (record: { title: string; description: string }, word: string): boolean =>
    record.title.includes(`[${word}]`) || record.description.includes(`[${word}]`);
  const markValue = (
    record: { title: string; description: string },
    word: string,
  ): string | undefined =>
    new RegExp(`\\[${word}:([A-Za-z]+)\\]`).exec(`${record.title}\n${record.description}`)?.[1];

  function newToken(login: Login): { access: string; expiresIn: number } {
    counter += 1;
    const access = `mock-access-${counter}`;
    const expiresIn = login.flags.has('shorttoken') ? 60 : 3599;
    accessTokens.set(access, { login, expiresAt: now() + expiresIn * 1000 });
    return { access, expiresIn };
  }

  function authenticate(init: RequestInit | undefined): Login | Response {
    const header = headerOf(init, 'Authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const record = accessTokens.get(token);
    if (record === undefined || record.expiresAt <= now()) {
      return apiError(401, 'authError', 'Invalid Credentials');
    }
    return record.login;
  }

  function tokenEndpoint(init: RequestInit | undefined): Response {
    const form = new URLSearchParams(textOf(init));
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') {
      const login = parseLogin(form.get('code') ?? '');
      if (login === undefined || login.flags.has('badcode')) {
        return oauthError('invalid_grant', 'Bad Request');
      }
      const { access, expiresIn } = newToken(login);
      const scope = scopeOf(login);
      const body: Record<string, unknown> = {
        access_token: access,
        expires_in: expiresIn,
        scope,
        token_type: 'Bearer',
      };
      if (!login.flags.has('norefresh')) {
        counter += 1;
        const refresh = `mock-refresh-${counter}`;
        refreshTokens.set(refresh, login);
        body['refresh_token'] = refresh;
      }
      return json(200, body);
    }
    if (grant === 'refresh_token') {
      refreshes += 1;
      const login = refreshTokens.get(form.get('refresh_token') ?? '');
      if (login === undefined || login.flags.has('refreshfails')) {
        return oauthError('invalid_grant', 'Token has been expired or revoked.');
      }
      const { access, expiresIn } = newToken(login);
      return json(200, {
        access_token: access,
        expires_in: expiresIn,
        scope: scopeOf(login),
        token_type: 'Bearer',
      });
    }
    return oauthError('unsupported_grant_type', 'Unsupported grant type.');
  }

  function revokeEndpoint(init: RequestInit | undefined): Response {
    const token = new URLSearchParams(textOf(init)).get('token') ?? '';
    if (refreshTokens.delete(token)) {
      revoked += 1;
      return json(200, {});
    }
    if (accessTokens.delete(token)) {
      revoked += 1;
      return json(200, {});
    }
    return oauthError('invalid_token', 'Token expired or revoked');
  }

  const visible = (login: Login): VideoRecord[] =>
    videos.filter((video) => video.login.user === login.user && !video.deleted);

  function statusOf(video: VideoRecord): {
    uploadStatus: string;
    failureReason?: string;
    rejectionReason?: string;
    processing: string;
  } {
    const meta = { title: video.title, description: video.description };
    const failure = markValue(meta, 'yt-fail');
    if (failure !== undefined) {
      return { uploadStatus: 'failed', failureReason: failure, processing: 'failed' };
    }
    const rejection = markValue(meta, 'yt-reject');
    if (rejection !== undefined) {
      return { uploadStatus: 'rejected', rejectionReason: rejection, processing: 'terminated' };
    }
    if (mark(meta, 'yt-stall')) return { uploadStatus: 'uploaded', processing: 'processing' };
    const needed = mark(meta, 'yt-processing') ? 3 : 1;
    return video.looks >= needed
      ? { uploadStatus: 'processed', processing: 'succeeded' }
      : { uploadStatus: 'uploaded', processing: 'processing' };
  }

  const privacyOf = (video: VideoRecord): string =>
    mark(video, 'yt-private') ? 'private' : video.requestedPrivacy;

  function videosList(url: URL, init: RequestInit | undefined): Response {
    const login = authenticate(init);
    if (login instanceof Response) return login;
    if (quotaExceeded)
      return apiError(
        403,
        'quotaExceeded',
        'The request cannot be completed because you have exceeded your quota.',
      );
    const ids = (url.searchParams.get('id') ?? '').split(',');
    const items = visible(login)
      .filter((video) => ids.includes(video.id))
      .map((video) => {
        video.looks += 1;
        const status = statusOf(video);
        return {
          id: video.id,
          status: {
            privacyStatus: privacyOf(video),
            uploadStatus: status.uploadStatus,
            ...(status.failureReason === undefined ? {} : { failureReason: status.failureReason }),
            ...(status.rejectionReason === undefined
              ? {}
              : { rejectionReason: status.rejectionReason }),
          },
          processingDetails: { processingStatus: status.processing },
        };
      });
    return json(200, { items });
  }

  function upload(url: URL, init: RequestInit | undefined): Response {
    const login = authenticate(init);
    if (login instanceof Response) return login;
    inits += 1;
    const body = JSON.parse(textOf(init)) as {
      snippet: { title: string; description: string; tags: string[]; categoryId: string };
      status: { privacyStatus: string; selfDeclaredMadeForKids: boolean };
    };
    const meta = {
      title: body.snippet.title,
      description: body.snippet.description,
      tags: body.snippet.tags,
      categoryId: body.snippet.categoryId,
      privacyStatus: body.status.privacyStatus,
      madeForKids: body.status.selfDeclaredMadeForKids,
    };
    if (quotaExceeded || mark(meta, 'yt-quota')) {
      return apiError(
        403,
        'quotaExceeded',
        'The request cannot be completed because you have exceeded your quota.',
      );
    }
    counter += 1;
    const session: SessionRecord = {
      id: `s${counter}`,
      login,
      meta,
      notifySubscribers: url.searchParams.get('notifySubscribers') !== 'false',
      total: Number(headerOf(init, 'X-Upload-Content-Length') ?? '0'),
      received: 0,
      videoId: null,
      gone: false,
      ranges: [],
    };
    sessions.push(session);
    return new Response('', {
      status: 200,
      headers: { Location: `${SESSION_ORIGIN}${session.id}` },
    });
  }

  function finish(session: SessionRecord): VideoRecord {
    counter += 1;
    const video: VideoRecord = {
      id: `mockvid${String(counter).padStart(4, '0')}`,
      login: session.login,
      title: session.meta.title,
      description: session.meta.description,
      tags: session.meta.tags,
      categoryId: session.meta.categoryId,
      requestedPrivacy: session.meta.privacyStatus,
      madeForKids: session.meta.madeForKids,
      notifySubscribers: session.notifySubscribers,
      size: session.total,
      createdAt: now(),
      looks: 0,
      deleted: false,
      thumbnailBytes: null,
    };
    videos.push(video);
    session.videoId = video.id;
    return video;
  }

  function sessionPut(sessionId: string, init: RequestInit | undefined): Response {
    const login = authenticate(init);
    if (login instanceof Response) return login;
    const session = sessions.find((entry) => entry.id === sessionId);
    if (session === undefined || session.gone) return apiError(404, 'notFound', 'Not Found');
    const range = headerOf(init, 'Content-Range') ?? '';
    const resumeProgress = (): Response =>
      new Response('', {
        status: 308,
        headers: session.received === 0 ? {} : { Range: `bytes=0-${session.received - 1}` },
      });
    const completed = (): Response => json(200, { id: session.videoId, kind: 'youtube#video' });
    if (range.startsWith('bytes */')) {
      return session.videoId !== null ? completed() : resumeProgress();
    }
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
    if (match === null) return apiError(400, 'badRequest', 'Bad Content-Range');
    const first = Number(match[1]);
    const last = Number(match[2]);
    const total = Number(match[3]);
    const length = last - first + 1;
    const final = last + 1 === total;
    if (
      first !== session.received ||
      total !== session.total ||
      (!final && length % CHUNK_UNIT !== 0)
    ) {
      return apiError(400, 'badRequest', 'The chunk is not where the upload expects it.');
    }
    if (nextChunkFailure !== undefined) {
      if (nextChunkFailure.skip > 0) {
        nextChunkFailure = { ...nextChunkFailure, skip: nextChunkFailure.skip - 1 };
      } else {
        const failure = nextChunkFailure;
        nextChunkFailure = undefined;
        return apiError(failure.status, 'backendError', 'Mock failure');
      }
    }
    session.received = last + 1;
    session.ranges.push(`${first}-${last}`);
    if (!final) return resumeProgress();
    finish(session);
    if (loseFinal) {
      loseFinal = false;
      return apiError(503, 'backendError', 'Lost answer');
    }
    return json(201, { id: session.videoId, kind: 'youtube#video' });
  }

  function handle(url: URL, init: RequestInit | undefined): Response {
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.pathname;
    if (url.origin === new URL(SESSION_ORIGIN).origin && path.startsWith('/session/')) {
      return sessionPut(path.slice('/session/'.length), init);
    }
    if (url.href.startsWith(YOUTUBE_UPLOAD_URL) && method === 'POST') return upload(url, init);
    if (url.pathname === '/upload/youtube/v3/thumbnails/set') {
      const login = authenticate(init);
      if (login instanceof Response) return login;
      if (quotaExceeded) return apiError(403, 'quotaExceeded', 'Quota');
      const video = visible(login).find((entry) => entry.id === url.searchParams.get('videoId'));
      if (video === undefined)
        return apiError(404, 'videoNotFound', 'The video could not be found.');
      if (mark(video, 'yt-nothumb')) {
        return apiError(
          403,
          'forbidden',
          'The authenticated user cannot upload custom video thumbnails.',
        );
      }
      video.thumbnailBytes = Number(headerOf(init, 'Content-Length') ?? '0');
      return json(200, { items: [] });
    }
    if (url.href.startsWith(YOUTUBE_ANALYTICS_URL)) {
      const login = authenticate(init);
      if (login instanceof Response) return login;
      if (login.flags.has('noresults')) {
        return apiError(403, 'insufficientPermissions', 'Insufficient Permission');
      }
      if (quotaExceeded) return apiError(403, 'quotaExceeded', 'Quota');
      const ids = (url.searchParams.get('filters') ?? '').replace('video==', '').split(',');
      const rows = visible(login)
        .filter((video) => ids.includes(video.id))
        .map((video) => [video.id, 1200, 61.24]);
      const columnHeaders = ['video', 'views', 'averageViewPercentage'].map((name) => ({ name }));
      // Like YouTube, no `rows` at all when there is nothing to tell.
      return json(200, { columnHeaders, ...(rows.length === 0 ? {} : { rows }) });
    }
    if (path === '/youtube/v3/channels') {
      const login = authenticate(init);
      if (login instanceof Response) return login;
      if (quotaExceeded) return apiError(403, 'quotaExceeded', 'Quota');
      const channels = channelsOf(login).map((channel) => ({
        id: channel.id,
        snippet: { title: channel.title, customUrl: `@${channel.handle}` },
        contentDetails: { relatedPlaylists: { uploads: `UU${channel.id.slice(2)}` } },
      }));
      return json(200, { items: channels });
    }
    if (path === '/youtube/v3/playlistItems') {
      const login = authenticate(init);
      if (login instanceof Response) return login;
      if (quotaExceeded) return apiError(403, 'quotaExceeded', 'Quota');
      const items = [...visible(login)]
        .reverse()
        .slice(0, 10)
        .map((video) => ({
          snippet: {
            title: video.title,
            publishedAt: new Date(video.createdAt).toISOString(),
            resourceId: { videoId: video.id },
          },
        }));
      return json(200, { items });
    }
    if (path === '/youtube/v3/videos' && method === 'GET') return videosList(url, init);
    if (path === '/youtube/v3/videos' && method === 'DELETE') {
      const login = authenticate(init);
      if (login instanceof Response) return login;
      if (quotaExceeded) return apiError(403, 'quotaExceeded', 'Quota');
      const video = visible(login).find((entry) => entry.id === url.searchParams.get('id'));
      if (video === undefined)
        return apiError(404, 'videoNotFound', 'The video could not be found.');
      video.deleted = true;
      return new Response(null, { status: 204 });
    }
    return apiError(404, 'notFound', 'Not Found');
  }

  return {
    fetch: (input, init) => {
      const url = new URL(input);
      if (input.startsWith(GOOGLE_TOKEN_URL)) return Promise.resolve(tokenEndpoint(init));
      if (input.startsWith(GOOGLE_REVOKE_URL)) return Promise.resolve(revokeEndpoint(init));
      return Promise.resolve(handle(url, init));
    },
    videos: () =>
      videos.map((video) => ({
        id: video.id,
        title: video.title,
        description: video.description,
        tags: video.tags,
        categoryId: video.categoryId,
        requestedPrivacy: video.requestedPrivacy,
        privacyStatus: privacyOf(video),
        madeForKids: video.madeForKids,
        notifySubscribers: video.notifySubscribers,
        size: video.size,
        deleted: video.deleted,
        hasThumbnail: video.thumbnailBytes !== null,
      })),
    sessions: () =>
      sessions.map((session) => ({
        total: session.total,
        received: session.received,
        videoId: session.videoId,
        ranges: session.ranges,
      })),
    initCalls: () => inits,
    failNextChunk(status, skip = 0) {
      nextChunkFailure = { status, skip };
    },
    loseFinalAnswer() {
      loseFinal = true;
    },
    expireSessions() {
      for (const session of sessions) session.gone = true;
    },
    invalidateAccessTokens() {
      accessTokens.clear();
    },
    setQuotaExceeded(value) {
      quotaExceeded = value;
    },
    deleteInStudio(videoId) {
      const video = videos.find((entry) => entry.id === videoId);
      if (video !== undefined) video.deleted = true;
    },
    refreshCalls: () => refreshes,
    revokedCount: () => revoked,
    advance(ms) {
      skew += ms;
    },
  };
}
