/**
 * The one place that talks to TikTok. `fetch` is injected, so tests and MOCK_PUBLISHING use a
 * stand-in TikTok (see `mock-tiktok.ts`). Tokens and the client secret travel in the request
 * (a header or the form body) and are never logged, put in an error message or put in an address.
 *
 * Every address, field and error code here comes from TikTok's developer documentation, read on
 * 2026-12-15 (the page is named beside each). Anything the pages did not say is marked UNVERIFIED.
 */
import { z } from 'zod';
import type { FetchLike } from '../meta/graph.js';
import type { ConfiguredTiktok } from './config.js';

export const TIKTOK_API_ORIGIN = 'https://open.tiktokapis.com';
/** https://developers.tiktok.com/doc/oauth-get-a-user-access-token (also used to refresh). */
export const TIKTOK_TOKEN_URL = `${TIKTOK_API_ORIGIN}/v2/oauth/token/`;
/** https://developers.tiktok.com/doc/oauth-revoke-a-user-access-token */
export const TIKTOK_REVOKE_URL = `${TIKTOK_API_ORIGIN}/v2/oauth/revoke/`;
/** https://developers.tiktok.com/doc/login-kit-web */
export const TIKTOK_AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
/** https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info (`display_name` needs user.info.basic) */
export const TIKTOK_USER_INFO_URL = `${TIKTOK_API_ORIGIN}/v2/user/info/`;
/** https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info */
export const TIKTOK_CREATOR_INFO_URL = `${TIKTOK_API_ORIGIN}/v2/post/publish/creator_info/query/`;
/** https://developers.tiktok.com/doc/content-posting-api-reference-direct-post */
export const TIKTOK_VIDEO_INIT_URL = `${TIKTOK_API_ORIGIN}/v2/post/publish/video/init/`;
/** https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status */
export const TIKTOK_STATUS_URL = `${TIKTOK_API_ORIGIN}/v2/post/publish/status/fetch/`;

export const DEFAULT_TIMEOUT_MS = 15_000;
/** Sending one chunk of up to 20 MiB takes longer than a JSON call. */
export const CHUNK_TIMEOUT_MS = 120_000;

/** Why a call to TikTok did not give an answer to use. */
export type TiktokFailure =
  /** TikTok answered with an error. `code` is its own (`access_token_invalid`, `invalid_grant`...). */
  | {
      readonly kind: 'api';
      readonly httpStatus: number;
      readonly code: string;
      /** TikTok's own text. It never contains a token. */
      readonly message: string;
    }
  /** No answer: a network error or a timeout. The request may or may not have been processed. */
  | { readonly kind: 'unreachable' };

export type TiktokReply<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly failure: TiktokFailure };

export interface TokenSet {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly openId: string;
  /** Comma separated, as TikTok sent it. */
  readonly scope: string;
  readonly accessExpiresAt: Date;
  readonly refreshExpiresAt: Date;
}

export interface CreatorInfo {
  readonly username: string;
  readonly nickname: string;
  /** As TikTok sent them, which may include values this app does not know. */
  readonly privacyLevelOptions: readonly string[];
  readonly commentDisabled: boolean;
  readonly duetDisabled: boolean;
  readonly stitchDisabled: boolean;
  readonly maxVideoPostDurationSec: number;
}

export interface VideoPostInfo {
  readonly title: string;
  readonly privacyLevel: string;
  readonly disableComment: boolean;
  readonly disableDuet: boolean;
  readonly disableStitch: boolean;
  /** "Your brand" (self promotion). */
  readonly brandOrganic: boolean;
  /** "Branded content" (paid partnership). */
  readonly brandContent: boolean;
}

export type VideoSource =
  | {
      readonly kind: 'file_upload';
      readonly videoSize: number;
      readonly chunkSize: number;
      readonly totalChunkCount: number;
    }
  | { readonly kind: 'pull_from_url'; readonly videoUrl: string };

export interface InitResult {
  readonly publishId: string;
  /** Only for `FILE_UPLOAD`. Valid for one hour. A secret: it is never logged. */
  readonly uploadUrl: string | null;
}

/** https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status */
export const PUBLISH_STATUSES = [
  'PROCESSING_UPLOAD',
  'PROCESSING_DOWNLOAD',
  'SEND_TO_USER_INBOX',
  'PUBLISH_COMPLETE',
  'FAILED',
] as const;
export type PublishStatus = (typeof PUBLISH_STATUSES)[number];

export interface PostStatus {
  readonly status: PublishStatus;
  readonly failReason: string | null;
  /** TikTok's IDs of the public posts. They are 64-bit numbers, so they are kept as text. */
  readonly postIds: readonly string[];
  readonly uploadedBytes: number | null;
}

/** What TikTok said to one chunk. */
export interface ChunkReply {
  /** 206 for a chunk with more to come, 201 for the last. Anything else is a failure. */
  readonly status: number;
}

export interface TiktokClient {
  exchangeCode(
    tiktok: ConfiguredTiktok,
    code: string,
    redirectUri: string,
  ): Promise<TiktokReply<TokenSet>>;
  refresh(tiktok: ConfiguredTiktok, refreshToken: string): Promise<TiktokReply<TokenSet>>;
  revoke(tiktok: ConfiguredTiktok, token: string): Promise<TiktokReply<null>>;
  userInfo(accessToken: string): Promise<TiktokReply<{ readonly displayName: string | null }>>;
  creatorInfo(accessToken: string): Promise<TiktokReply<CreatorInfo>>;
  initVideo(
    accessToken: string,
    post: VideoPostInfo,
    source: VideoSource,
  ): Promise<TiktokReply<InitResult>>;
  /** `PUT <upload_url>` with one chunk. A failure carries the HTTP status as `httpStatus`. */
  uploadChunk(
    uploadUrl: string,
    chunk: {
      readonly bytes: Uint8Array;
      readonly contentType: string;
      readonly first: number;
      readonly total: number;
    },
  ): Promise<TiktokReply<ChunkReply>>;
  fetchStatus(accessToken: string, publishId: string): Promise<TiktokReply<PostStatus>>;
}

export interface TiktokClientOptions {
  readonly fetch: FetchLike;
  readonly timeoutMs?: number;
  readonly chunkTimeoutMs?: number;
}

const tokenBodySchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  open_id: z.string().min(1),
  scope: z.string().default(''),
  expires_in: z.number().positive(),
  refresh_expires_in: z.number().positive(),
});

const errorStructSchema = z.object({
  code: z.string(),
  message: z.string().optional(),
});

const creatorBodySchema = z.object({
  creator_username: z.string().default(''),
  creator_nickname: z.string().default(''),
  privacy_level_options: z.array(z.string()).default([]),
  comment_disabled: z.boolean().default(false),
  duet_disabled: z.boolean().default(false),
  stitch_disabled: z.boolean().default(false),
  max_video_post_duration_sec: z.number().default(0),
});

const initBodySchema = z.object({
  publish_id: z.string().min(1),
  upload_url: z.string().optional(),
});

const statusBodySchema = z.object({
  status: z.string(),
  fail_reason: z.string().optional(),
  uploaded_bytes: z.number().optional(),
});

const userBodySchema = z.object({
  user: z.object({ display_name: z.string().optional() }).optional(),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const MAX_MESSAGE = 300;
const clip = (text: string): string =>
  text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}...` : text;

/**
 * The 64-bit post IDs of `publicaly_available_post_id` (spelt so in TikTok's API), read from the
 * raw text because a JSON number that large loses digits in JavaScript.
 */
export function readPostIds(text: string): string[] {
  const match = /"publicaly_available_post_id"\s*:\s*\[([^\]]*)\]/.exec(text);
  if (match?.[1] === undefined) return [];
  return match[1]
    .split(',')
    .map((part) => part.trim().replace(/^"|"$/g, ''))
    .filter((part) => /^\d{1,30}$/.test(part));
}

function isPublishStatus(value: string): value is PublishStatus {
  return (PUBLISH_STATUSES as readonly string[]).includes(value);
}

export function createTiktokClient(options: TiktokClientOptions): TiktokClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const chunkTimeoutMs = options.chunkTimeoutMs ?? CHUNK_TIMEOUT_MS;

  async function send(
    url: string,
    init: RequestInit,
  ): Promise<{ readonly status: number; readonly text: string } | undefined> {
    try {
      const response = await options.fetch(url, init);
      return { status: response.status, text: await response.text() };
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

  const unexpected = (httpStatus: number): TiktokFailure => ({
    kind: 'api',
    httpStatus,
    code: 'unexpected_response',
    message: 'TikTok sent an answer this app does not understand.',
  });

  /** An OAuth call: form body, success is the token JSON, failure is `{ error, error_description }`. */
  async function oauth(url: string, form: Record<string, string>): Promise<TiktokReply<unknown>> {
    const reply = await send(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Cache-Control': 'no-cache',
      },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (reply === undefined) return { ok: false, failure: { kind: 'unreachable' } };
    const body = parse(reply.text);
    const code = isRecord(body) && typeof body['error'] === 'string' ? body['error'] : undefined;
    if (reply.status >= 400 || (code !== undefined && code !== '' && code !== 'ok')) {
      const description =
        isRecord(body) && typeof body['error_description'] === 'string'
          ? body['error_description']
          : 'TikTok refused the request.';
      return {
        ok: false,
        failure: {
          kind: 'api',
          httpStatus: reply.status,
          code: code ?? 'error',
          message: clip(description),
        },
      };
    }
    return { ok: true, data: body ?? null };
  }

  function toTokens(body: unknown, now: Date): TiktokReply<TokenSet> {
    const parsed = tokenBodySchema.safeParse(body);
    if (!parsed.success) return { ok: false, failure: unexpected(200) };
    const token = parsed.data;
    return {
      ok: true,
      data: {
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        openId: token.open_id,
        scope: token.scope,
        accessExpiresAt: new Date(now.getTime() + token.expires_in * 1000),
        refreshExpiresAt: new Date(now.getTime() + token.refresh_expires_in * 1000),
      },
    };
  }

  /** A Content Posting or user call: JSON, bearer token, `{ data, error: { code } }`. */
  async function api(
    method: 'GET' | 'POST',
    url: string,
    accessToken: string,
    body?: unknown,
  ): Promise<{ readonly reply: TiktokReply<unknown>; readonly text: string }> {
    const reply = await send(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=UTF-8' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (reply === undefined) {
      return { reply: { ok: false, failure: { kind: 'unreachable' } }, text: '' };
    }
    const parsed = parse(reply.text);
    const error = isRecord(parsed) ? errorStructSchema.safeParse(parsed['error']) : undefined;
    // Some errors come back as HTTP 200 with the code in the body, so the code is always read.
    if (error?.success === true && error.data.code !== 'ok') {
      return {
        reply: {
          ok: false,
          failure: {
            kind: 'api',
            httpStatus: reply.status,
            code: error.data.code,
            message: clip(error.data.message ?? 'TikTok refused the request.'),
          },
        },
        text: reply.text,
      };
    }
    if (reply.status >= 400 || error?.success !== true) {
      return {
        reply: {
          ok: false,
          failure:
            reply.status >= 400
              ? {
                  kind: 'api',
                  httpStatus: reply.status,
                  code: reply.status >= 500 ? 'server_error' : 'error',
                  message: 'TikTok refused the request.',
                }
              : unexpected(reply.status),
        },
        text: reply.text,
      };
    }
    return {
      reply: { ok: true, data: isRecord(parsed) ? parsed['data'] : undefined },
      text: reply.text,
    };
  }

  return {
    async exchangeCode(tiktok, code, redirectUri) {
      const reply = await oauth(TIKTOK_TOKEN_URL, {
        client_key: tiktok.clientKey,
        client_secret: tiktok.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      });
      return reply.ok ? toTokens(reply.data, new Date()) : reply;
    },

    async refresh(tiktok, refreshToken) {
      const reply = await oauth(TIKTOK_TOKEN_URL, {
        client_key: tiktok.clientKey,
        client_secret: tiktok.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      return reply.ok ? toTokens(reply.data, new Date()) : reply;
    },

    async revoke(tiktok, token) {
      const reply = await oauth(TIKTOK_REVOKE_URL, {
        client_key: tiktok.clientKey,
        client_secret: tiktok.clientSecret,
        token,
      });
      return reply.ok ? { ok: true, data: null } : reply;
    },

    async userInfo(accessToken) {
      const { reply } = await api(
        'GET',
        `${TIKTOK_USER_INFO_URL}?fields=open_id,display_name`,
        accessToken,
      );
      if (!reply.ok) return reply;
      const parsed = userBodySchema.safeParse(reply.data);
      if (!parsed.success) return { ok: false, failure: unexpected(200) };
      return { ok: true, data: { displayName: parsed.data.user?.display_name ?? null } };
    },

    async creatorInfo(accessToken) {
      const { reply } = await api('POST', TIKTOK_CREATOR_INFO_URL, accessToken, {});
      if (!reply.ok) return reply;
      const parsed = creatorBodySchema.safeParse(reply.data);
      if (!parsed.success) return { ok: false, failure: unexpected(200) };
      const creator = parsed.data;
      return {
        ok: true,
        data: {
          username: creator.creator_username,
          nickname: creator.creator_nickname,
          privacyLevelOptions: creator.privacy_level_options,
          commentDisabled: creator.comment_disabled,
          duetDisabled: creator.duet_disabled,
          stitchDisabled: creator.stitch_disabled,
          maxVideoPostDurationSec: creator.max_video_post_duration_sec,
        },
      };
    },

    async initVideo(accessToken, post, source) {
      const { reply } = await api('POST', TIKTOK_VIDEO_INIT_URL, accessToken, {
        post_info: {
          title: post.title,
          privacy_level: post.privacyLevel,
          disable_duet: post.disableDuet,
          disable_comment: post.disableComment,
          disable_stitch: post.disableStitch,
          brand_content_toggle: post.brandContent,
          brand_organic_toggle: post.brandOrganic,
        },
        source_info:
          source.kind === 'file_upload'
            ? {
                source: 'FILE_UPLOAD',
                video_size: source.videoSize,
                chunk_size: source.chunkSize,
                total_chunk_count: source.totalChunkCount,
              }
            : { source: 'PULL_FROM_URL', video_url: source.videoUrl },
      });
      if (!reply.ok) return reply;
      const parsed = initBodySchema.safeParse(reply.data);
      if (!parsed.success) return { ok: false, failure: unexpected(200) };
      return {
        ok: true,
        data: { publishId: parsed.data.publish_id, uploadUrl: parsed.data.upload_url ?? null },
      };
    },

    async uploadChunk(uploadUrl, chunk) {
      const last = chunk.first + chunk.bytes.byteLength - 1;
      const reply = await send(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': chunk.contentType,
          'Content-Length': String(chunk.bytes.byteLength),
          'Content-Range': `bytes ${chunk.first}-${last}/${chunk.total}`,
        },
        body: chunk.bytes,
        signal: AbortSignal.timeout(chunkTimeoutMs),
      });
      if (reply === undefined) return { ok: false, failure: { kind: 'unreachable' } };
      // 206: more chunks to come. 201: all received. https://developers.tiktok.com/doc/content-posting-api-reference-send-video-file
      if (reply.status === 206 || reply.status === 201) {
        return { ok: true, data: { status: reply.status } };
      }
      const names: Readonly<Record<number, string>> = {
        400: 'bad_request',
        403: 'upload_url_expired',
        404: 'upload_not_found',
        416: 'range_mismatch',
      };
      return {
        ok: false,
        failure: {
          kind: 'api',
          httpStatus: reply.status,
          code: names[reply.status] ?? (reply.status >= 500 ? 'server_error' : 'error'),
          message: 'TikTok did not accept the video data.',
        },
      };
    },

    async fetchStatus(accessToken, publishId) {
      const { reply, text } = await api('POST', TIKTOK_STATUS_URL, accessToken, {
        publish_id: publishId,
      });
      if (!reply.ok) return reply;
      const parsed = statusBodySchema.safeParse(reply.data);
      if (!parsed.success || !isPublishStatus(parsed.data.status)) {
        return { ok: false, failure: unexpected(200) };
      }
      return {
        ok: true,
        data: {
          status: parsed.data.status,
          failReason: parsed.data.fail_reason ?? null,
          postIds: readPostIds(text),
          uploadedBytes: parsed.data.uploaded_bytes ?? null,
        },
      };
    },
  };
}
