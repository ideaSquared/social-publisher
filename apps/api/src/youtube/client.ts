/**
 * The one place that talks to Google and YouTube. `fetch` is injected, so tests and
 * MOCK_PUBLISHING use a stand-in (see `mock-youtube.ts`). Tokens, the client secret and upload
 * session addresses travel in a header, the form body or the request address they belong in, and
 * are never logged or put in an error message.
 *
 * Every address and field here comes from Google's documentation, read on 2026-12-15 (the page
 * is named beside each). Anything the pages did not say is marked UNVERIFIED.
 */
import { z } from 'zod';
import type { FetchLike } from '../meta/graph.js';
import type { ConfiguredYoutube } from './config.js';

/** https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps */
export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/youtube/v3';
/** https://developers.google.com/youtube/v3/docs/channels/list (`mine=true`) */
export const YOUTUBE_CHANNELS_URL = `${API}/channels`;
/** https://developers.google.com/youtube/v3/docs/videos/list, /delete */
export const YOUTUBE_VIDEOS_URL = `${API}/videos`;
/** https://developers.google.com/youtube/v3/docs/playlistItems/list (the uploads playlist) */
export const YOUTUBE_PLAYLIST_ITEMS_URL = `${API}/playlistItems`;
/** https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol */
export const YOUTUBE_UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos';
/** https://developers.google.com/youtube/v3/docs/thumbnails/set */
export const YOUTUBE_THUMBNAIL_URL = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';

/** https://developers.google.com/youtube/analytics/reference/reports/query (read 2026-12-29) */
export const YOUTUBE_ANALYTICS_URL = 'https://youtubeanalytics.googleapis.com/v2/reports';
/** The most rows a report per video gives, so the most videos to ask for at once. */
export const MAX_ANALYTICS_VIDEOS = 200;

export const DEFAULT_TIMEOUT_MS = 15_000;
/** Sending one chunk of 8 MiB takes longer than a JSON call. */
export const CHUNK_TIMEOUT_MS = 120_000;

/** Why a call to Google did not give an answer to use. */
export type YoutubeFailure =
  /**
   * Google answered with an error. `code` is Google's own: the `reason` of an API error
   * (`quotaExceeded`, `forbidden`...) or the `error` of an OAuth error (`invalid_grant`...).
   */
  | {
      readonly kind: 'api';
      readonly httpStatus: number;
      readonly code: string;
      /** Google's own text. It never contains a token. */
      readonly message: string;
    }
  /** No answer: a network error or a timeout. The request may or may not have been processed. */
  | { readonly kind: 'unreachable' };

export type YoutubeReply<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly failure: YoutubeFailure };

export interface TokenSet {
  readonly accessToken: string;
  /** Null when Google sent none (it sends one only when consent was asked for). */
  readonly refreshToken: string | null;
  /** Space separated, as Google sent it. */
  readonly scope: string;
  readonly accessExpiresAt: Date;
}

export interface ChannelInfo {
  readonly id: string;
  readonly title: string;
  /** The @handle without the @, when the channel has one. */
  readonly handle: string | null;
}

export interface UploadMetadata {
  readonly title: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly categoryId: string;
  readonly privacyStatus: string;
  readonly madeForKids: boolean;
}

/** What videos.list says about a video. */
export interface VideoInfo {
  readonly id: string;
  /** `public`, `unlisted`, `private`, or whatever Google said. */
  readonly privacyStatus: string | null;
  /** `uploaded`, `processed`, `failed`, `rejected`, `deleted`. */
  readonly uploadStatus: string | null;
  readonly failureReason: string | null;
  readonly rejectionReason: string | null;
  /** `processing`, `succeeded`, `failed`, `terminated`. */
  readonly processingStatus: string | null;
}

/** One entry of the channel's uploads. */
export interface RecentUpload {
  readonly videoId: string;
  readonly title: string;
  readonly publishedAt: Date | null;
}

/** What YouTube Analytics says about one video. */
export interface VideoResults {
  readonly videoId: string;
  readonly views: number;
  /** "The average percentage of a video watched during a video playback." */
  readonly averageViewPercentage: number;
}

/** What YouTube said to one upload request. */
export type UploadReply =
  /** More is wanted. `received` is how many bytes YouTube has, from the start. */
  | { readonly kind: 'more'; readonly received: number }
  /** Every byte arrived and the video exists. */
  | { readonly kind: 'done'; readonly videoId: string };

export interface YoutubeClient {
  exchangeCode(
    youtube: ConfiguredYoutube,
    code: string,
    redirectUri: string,
  ): Promise<YoutubeReply<TokenSet>>;
  refresh(youtube: ConfiguredYoutube, refreshToken: string): Promise<YoutubeReply<TokenSet>>;
  revoke(token: string): Promise<YoutubeReply<null>>;
  /** `channels.list?mine=true`: the channels of the login, as Google lists them. */
  channels(accessToken: string): Promise<YoutubeReply<readonly ChannelInfo[]>>;
  /** Starts a resumable upload. The returned session address is a secret: never log it. */
  initUpload(
    accessToken: string,
    metadata: UploadMetadata,
    file: { readonly size: number; readonly mimeType: string },
    notifySubscribers: boolean,
  ): Promise<YoutubeReply<{ readonly sessionUri: string }>>;
  uploadChunk(
    accessToken: string,
    sessionUri: string,
    chunk: {
      readonly bytes: Uint8Array;
      readonly first: number;
      readonly total: number;
      readonly mimeType: string;
    },
  ): Promise<YoutubeReply<UploadReply>>;
  /** Asks where an upload session is: how many bytes it has, or that it is complete. */
  uploadStatus(
    accessToken: string,
    sessionUri: string,
    total: number,
  ): Promise<YoutubeReply<UploadReply>>;
  /** `videos.list`: null when YouTube does not list the video. */
  getVideo(accessToken: string, videoId: string): Promise<YoutubeReply<VideoInfo | null>>;
  /** `videos.delete`. A video that is not there is `not_found`. */
  deleteVideo(accessToken: string, videoId: string): Promise<YoutubeReply<'deleted' | 'not_found'>>;
  setThumbnail(
    accessToken: string,
    videoId: string,
    image: { readonly bytes: Uint8Array; readonly mimeType: string },
  ): Promise<YoutubeReply<null>>;
  /** The most recent uploads of the channel (uploads playlist), newest first. Two calls of 1 unit. */
  recentUploads(accessToken: string): Promise<YoutubeReply<readonly RecentUpload[]>>;
  /** Views and average share watched, in all between two dates. Videos with no data are left out. */
  videoResults(
    accessToken: string,
    query: {
      /** At most `MAX_ANALYTICS_VIDEOS`. */
      readonly videoIds: readonly string[];
      /** `YYYY-MM-DD`. */
      readonly startDate: string;
      readonly endDate: string;
    },
  ): Promise<YoutubeReply<readonly VideoResults[]>>;
}

export interface YoutubeClientOptions {
  readonly fetch: FetchLike;
  readonly timeoutMs?: number;
  readonly chunkTimeoutMs?: number;
}

const tokenBodySchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().default(''),
  expires_in: z.number().positive(),
});

const channelsBodySchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        snippet: z
          .object({ title: z.string().optional(), customUrl: z.string().optional() })
          .optional(),
        contentDetails: z
          .object({ relatedPlaylists: z.object({ uploads: z.string().optional() }).optional() })
          .optional(),
      }),
    )
    .default([]),
});

const videosBodySchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        status: z
          .object({
            privacyStatus: z.string().optional(),
            uploadStatus: z.string().optional(),
            failureReason: z.string().optional(),
            rejectionReason: z.string().optional(),
          })
          .optional(),
        processingDetails: z.object({ processingStatus: z.string().optional() }).optional(),
      }),
    )
    .default([]),
});

const playlistBodySchema = z.object({
  items: z
    .array(
      z.object({
        snippet: z
          .object({
            title: z.string().optional(),
            publishedAt: z.string().optional(),
            resourceId: z.object({ videoId: z.string().optional() }).optional(),
          })
          .optional(),
      }),
    )
    .default([]),
});

/** `rows` is left out when there is no data. The headers say which column is which. */
const reportBodySchema = z.object({
  columnHeaders: z.array(z.object({ name: z.string() })).default([]),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))).default([]),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const MAX_MESSAGE = 300;
const clip = (text: string): string =>
  text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}...` : text;

/** `@name` or `name` from a channel's `customUrl`, without the @. */
function handleOf(customUrl: string | undefined): string | null {
  if (customUrl === undefined) return null;
  const handle = customUrl.replace(/^@/, '').trim();
  return handle === '' ? null : handle;
}

/** The last byte YouTube has, from a `Range: bytes=0-N` header, as a count. No header: none. */
export function receivedFromRange(header: string | null): number {
  if (header === null) return 0;
  const match = /bytes=0-(\d+)/.exec(header);
  return match?.[1] === undefined ? 0 : Number(match[1]) + 1;
}

export function createYoutubeClient(options: YoutubeClientOptions): YoutubeClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const chunkTimeoutMs = options.chunkTimeoutMs ?? CHUNK_TIMEOUT_MS;

  interface Raw {
    readonly status: number;
    readonly text: string;
    readonly headers: Headers;
  }

  async function send(url: string, init: RequestInit): Promise<Raw | undefined> {
    try {
      const response = await options.fetch(url, init);
      return { status: response.status, text: await response.text(), headers: response.headers };
    } catch {
      return undefined;
    }
  }

  const parse = (text: string): unknown => {
    try {
      return text === '' ? undefined : (JSON.parse(text) as unknown);
    } catch {
      return undefined;
    }
  };

  const unexpected = (httpStatus: number): YoutubeFailure => ({
    kind: 'api',
    httpStatus,
    code: 'unexpected_response',
    message: 'Google sent an answer this app does not understand.',
  });

  /** The failure in an error response: an API error (`error.errors[0].reason`) or an OAuth one (`error`). */
  function failureOf(status: number, body: unknown): YoutubeFailure {
    if (isRecord(body)) {
      const error = body['error'];
      if (typeof error === 'string') {
        const description = body['error_description'];
        return {
          kind: 'api',
          httpStatus: status,
          code: error,
          message: clip(
            typeof description === 'string' ? description : 'Google refused the request.',
          ),
        };
      }
      if (isRecord(error)) {
        const errors = error['errors'];
        const first = Array.isArray(errors) ? (errors[0] as unknown) : undefined;
        const reason =
          isRecord(first) && typeof first['reason'] === 'string' ? first['reason'] : undefined;
        const message = typeof error['message'] === 'string' ? error['message'] : undefined;
        return {
          kind: 'api',
          httpStatus: status,
          code: reason ?? (status >= 500 ? 'server_error' : 'error'),
          message: clip(message ?? 'Google refused the request.'),
        };
      }
    }
    return {
      kind: 'api',
      httpStatus: status,
      code: status >= 500 ? 'server_error' : 'error',
      message: 'Google refused the request.',
    };
  }

  /** A JSON call with the bearer token. Success is any 2xx. */
  async function call(
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    accessToken: string,
    body?: unknown,
  ): Promise<{ readonly raw: Raw | undefined; readonly parsed: unknown }> {
    const raw = await send(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=UTF-8' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { raw, parsed: raw === undefined ? undefined : parse(raw.text) };
  }

  const failed = (
    raw: Raw | undefined,
    parsed: unknown,
  ): { readonly ok: false; readonly failure: YoutubeFailure } =>
    raw === undefined
      ? { ok: false, failure: { kind: 'unreachable' } }
      : { ok: false, failure: failureOf(raw.status, parsed) };

  async function oauth(url: string, form: Record<string, string>): Promise<YoutubeReply<unknown>> {
    const raw = await send(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (raw === undefined) return { ok: false, failure: { kind: 'unreachable' } };
    const parsed = parse(raw.text);
    if (raw.status >= 400) return { ok: false, failure: failureOf(raw.status, parsed) };
    return { ok: true, data: parsed ?? null };
  }

  function toTokens(body: unknown, now: Date): YoutubeReply<TokenSet> {
    const parsed = tokenBodySchema.safeParse(body);
    if (!parsed.success) return { ok: false, failure: unexpected(200) };
    const token = parsed.data;
    return {
      ok: true,
      data: {
        accessToken: token.access_token,
        refreshToken: token.refresh_token ?? null,
        scope: token.scope,
        accessExpiresAt: new Date(now.getTime() + token.expires_in * 1000),
      },
    };
  }

  /** Reads an upload answer: 308 (more wanted), 200 or 201 (done), anything else a failure. */
  function toUploadReply(raw: Raw | undefined): YoutubeReply<UploadReply> {
    if (raw === undefined) return { ok: false, failure: { kind: 'unreachable' } };
    if (raw.status === 308) {
      return {
        ok: true,
        data: { kind: 'more', received: receivedFromRange(raw.headers.get('Range')) },
      };
    }
    const parsed = parse(raw.text);
    if (raw.status === 200 || raw.status === 201) {
      const id = isRecord(parsed) && typeof parsed['id'] === 'string' ? parsed['id'] : undefined;
      return id === undefined
        ? { ok: false, failure: unexpected(raw.status) }
        : { ok: true, data: { kind: 'done', videoId: id } };
    }
    if (raw.status === 404 || raw.status === 410) {
      return {
        ok: false,
        failure: {
          kind: 'api',
          httpStatus: raw.status,
          code: 'session_gone',
          message: 'YouTube no longer has this upload session.',
        },
      };
    }
    return { ok: false, failure: failureOf(raw.status, parsed) };
  }

  return {
    async exchangeCode(youtube, code, redirectUri) {
      const reply = await oauth(GOOGLE_TOKEN_URL, {
        client_id: youtube.clientId,
        client_secret: youtube.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      });
      return reply.ok ? toTokens(reply.data, new Date()) : reply;
    },

    async refresh(youtube, refreshToken) {
      const reply = await oauth(GOOGLE_TOKEN_URL, {
        client_id: youtube.clientId,
        client_secret: youtube.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      return reply.ok ? toTokens(reply.data, new Date()) : reply;
    },

    async revoke(token) {
      // https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps (Revoking a token)
      const reply = await oauth(GOOGLE_REVOKE_URL, { token });
      return reply.ok ? { ok: true, data: null } : reply;
    },

    async channels(accessToken) {
      const { raw, parsed } = await call(
        'GET',
        `${YOUTUBE_CHANNELS_URL}?part=snippet&mine=true&maxResults=50`,
        accessToken,
      );
      if (raw === undefined || raw.status >= 400) return failed(raw, parsed);
      const body = channelsBodySchema.safeParse(parsed);
      if (!body.success) return { ok: false, failure: unexpected(raw.status) };
      return {
        ok: true,
        data: body.data.items.map((item) => ({
          id: item.id,
          title: item.snippet?.title ?? '',
          handle: handleOf(item.snippet?.customUrl),
        })),
      };
    },

    async initUpload(accessToken, metadata, file, notifySubscribers) {
      const query = new URLSearchParams({
        uploadType: 'resumable',
        part: 'snippet,status',
        notifySubscribers: String(notifySubscribers),
      });
      const raw = await send(`${YOUTUBE_UPLOAD_URL}?${query.toString()}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(file.size),
          'X-Upload-Content-Type': file.mimeType,
        },
        body: JSON.stringify({
          snippet: {
            title: metadata.title,
            description: metadata.description,
            tags: metadata.tags,
            categoryId: metadata.categoryId,
          },
          status: {
            privacyStatus: metadata.privacyStatus,
            selfDeclaredMadeForKids: metadata.madeForKids,
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (raw === undefined) return { ok: false, failure: { kind: 'unreachable' } };
      if (raw.status !== 200) return failed(raw, parse(raw.text));
      const location = raw.headers.get('Location');
      return location === null || location === ''
        ? { ok: false, failure: unexpected(raw.status) }
        : { ok: true, data: { sessionUri: location } };
    },

    async uploadChunk(accessToken, sessionUri, chunk) {
      const last = chunk.first + chunk.bytes.byteLength - 1;
      const raw = await send(sessionUri, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': chunk.mimeType,
          'Content-Length': String(chunk.bytes.byteLength),
          'Content-Range': `bytes ${chunk.first}-${last}/${chunk.total}`,
        },
        body: chunk.bytes,
        signal: AbortSignal.timeout(chunkTimeoutMs),
      });
      return toUploadReply(raw);
    },

    async uploadStatus(accessToken, sessionUri, total) {
      const raw = await send(sessionUri, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Length': '0',
          'Content-Range': `bytes */${total}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      return toUploadReply(raw);
    },

    async getVideo(accessToken, videoId) {
      const query = new URLSearchParams({ part: 'status,processingDetails', id: videoId });
      const { raw, parsed } = await call(
        'GET',
        `${YOUTUBE_VIDEOS_URL}?${query.toString()}`,
        accessToken,
      );
      if (raw === undefined || raw.status >= 400) return failed(raw, parsed);
      const body = videosBodySchema.safeParse(parsed);
      if (!body.success) return { ok: false, failure: unexpected(raw.status) };
      const item = body.data.items.find((entry) => entry.id === videoId);
      if (item === undefined) return { ok: true, data: null };
      return {
        ok: true,
        data: {
          id: item.id,
          privacyStatus: item.status?.privacyStatus ?? null,
          uploadStatus: item.status?.uploadStatus ?? null,
          failureReason: item.status?.failureReason ?? null,
          rejectionReason: item.status?.rejectionReason ?? null,
          processingStatus: item.processingDetails?.processingStatus ?? null,
        },
      };
    },

    async deleteVideo(accessToken, videoId) {
      const { raw, parsed } = await call(
        'DELETE',
        `${YOUTUBE_VIDEOS_URL}?${new URLSearchParams({ id: videoId }).toString()}`,
        accessToken,
      );
      if (raw === undefined) return { ok: false, failure: { kind: 'unreachable' } };
      if (raw.status === 204 || raw.status === 200) return { ok: true, data: 'deleted' };
      const failure = failureOf(raw.status, parsed);
      if (failure.kind === 'api' && (raw.status === 404 || failure.code === 'videoNotFound')) {
        return { ok: true, data: 'not_found' };
      }
      return { ok: false, failure };
    },

    async videoResults(accessToken, query) {
      const parameters = new URLSearchParams({
        ids: 'channel==MINE',
        startDate: query.startDate,
        endDate: query.endDate,
        dimensions: 'video',
        metrics: 'views,averageViewPercentage',
        filters: `video==${query.videoIds.join(',')}`,
        sort: '-views',
        maxResults: String(MAX_ANALYTICS_VIDEOS),
      });
      const { raw, parsed } = await call(
        'GET',
        `${YOUTUBE_ANALYTICS_URL}?${parameters.toString()}`,
        accessToken,
      );
      if (raw === undefined || raw.status >= 400) return failed(raw, parsed);
      const body = reportBodySchema.safeParse(parsed);
      if (!body.success) return { ok: false, failure: unexpected(raw.status) };
      const column = (name: string): number =>
        body.data.columnHeaders.findIndex((header) => header.name === name);
      const [video, views, watched] = [
        column('video'),
        column('views'),
        column('averageViewPercentage'),
      ];
      return {
        ok: true,
        data: body.data.rows.flatMap((row) => {
          const [videoId, count, share] = [row[video], row[views], row[watched]];
          return typeof videoId === 'string' &&
            typeof count === 'number' &&
            typeof share === 'number'
            ? [{ videoId, views: count, averageViewPercentage: share }]
            : [];
        }),
      };
    },

    async setThumbnail(accessToken, videoId, image) {
      const raw = await send(
        `${YOUTUBE_THUMBNAIL_URL}?${new URLSearchParams({ videoId, uploadType: 'media' }).toString()}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': image.mimeType,
            'Content-Length': String(image.bytes.byteLength),
          },
          body: image.bytes,
          signal: AbortSignal.timeout(chunkTimeoutMs),
        },
      );
      if (raw === undefined) return { ok: false, failure: { kind: 'unreachable' } };
      return raw.status >= 400 ? failed(raw, parse(raw.text)) : { ok: true, data: null };
    },

    async recentUploads(accessToken) {
      const channel = await call(
        'GET',
        `${YOUTUBE_CHANNELS_URL}?part=contentDetails&mine=true`,
        accessToken,
      );
      if (channel.raw === undefined || channel.raw.status >= 400) {
        return failed(channel.raw, channel.parsed);
      }
      const channels = channelsBodySchema.safeParse(channel.parsed);
      const uploads = channels.success
        ? channels.data.items[0]?.contentDetails?.relatedPlaylists?.uploads
        : undefined;
      if (uploads === undefined) return { ok: false, failure: unexpected(channel.raw.status) };
      const items = await call(
        'GET',
        `${YOUTUBE_PLAYLIST_ITEMS_URL}?${new URLSearchParams({ part: 'snippet', playlistId: uploads, maxResults: '10' }).toString()}`,
        accessToken,
      );
      if (items.raw === undefined || items.raw.status >= 400)
        return failed(items.raw, items.parsed);
      const body = playlistBodySchema.safeParse(items.parsed);
      if (!body.success) return { ok: false, failure: unexpected(items.raw.status) };
      const uploadsList: RecentUpload[] = [];
      for (const item of body.data.items) {
        const videoId = item.snippet?.resourceId?.videoId;
        if (videoId === undefined) continue;
        const published = item.snippet?.publishedAt;
        uploadsList.push({
          videoId,
          title: item.snippet?.title ?? '',
          publishedAt: published === undefined ? null : new Date(published),
        });
      }
      return { ok: true, data: uploadsList };
    },
  };
}
