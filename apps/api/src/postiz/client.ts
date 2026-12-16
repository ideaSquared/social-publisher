/**
 * The one place that talks to Postiz's public API. `fetch` is injected, so tests and
 * MOCK_PUBLISHING use a stand-in Postiz (see `mock-postiz.ts`). The API key travels only in the
 * `Authorization` header and is never logged, put in an error message or put in an address.
 *
 * Every address, field and value here comes from Postiz's documentation, read on 2026-12-16:
 * - authentication and limits: https://docs.postiz.com/public-api ("Authorization: your-api-key",
 *   no "Bearer"; 100 create-post requests per hour on the cloud, other endpoints not limited)
 * - GET /integrations: https://docs.postiz.com/public-api/integrations/list
 * - POST /upload (multipart, field `file`): https://docs.postiz.com/public-api/uploads/upload-file
 * - POST /posts: https://docs.postiz.com/public-api/posts/create
 * - GET /posts?startDate&endDate: https://docs.postiz.com/public-api/posts/list
 * - DELETE /posts/{id}: https://docs.postiz.com/public-api/posts/delete
 * - TikTok settings: https://docs.postiz.com/public-api/providers/tiktok
 * Anything the pages did not say is marked UNVERIFIED.
 */
import { z } from 'zod';
import type { FetchLike } from '../meta/graph.js';
import type { ConfiguredPostiz } from './config.js';

export const DEFAULT_TIMEOUT_MS = 20_000;
/** Sending a video of up to 500 MB takes longer than a JSON call. */
export const UPLOAD_TIMEOUT_MS = 10 * 60_000;

/** Why a call to Postiz did not give an answer to use. */
export type PostizFailure =
  /** Postiz answered with an error status. `message` is Postiz's own text, shortened. */
  | {
      readonly kind: 'api';
      readonly httpStatus: number;
      readonly message: string;
      /** From `Retry-After`, when Postiz sent one with a 429. */
      readonly retryAfterMs?: number | undefined;
    }
  /** Postiz answered 2xx with something this app does not understand. */
  | { readonly kind: 'unexpected'; readonly httpStatus: number }
  /** No answer: a network error or a timeout. The request may or may not have been processed. */
  | { readonly kind: 'unreachable' };

export type PostizReply<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly failure: PostizFailure };

/** A channel connected in Postiz. */
export interface PostizIntegration {
  readonly id: string;
  readonly name: string;
  /** The provider, such as `tiktok` or `x`. */
  readonly identifier: string;
  readonly picture: string | null;
  readonly profile: string | null;
  readonly disabled: boolean;
}

/** A file stored by Postiz. Posts name media by both. */
export interface PostizMedia {
  readonly id: string;
  /** Postiz's own address for the file. TikTok is given this, never another address. */
  readonly path: string;
}

/** A file to upload. It is streamed: it is never held in memory whole. */
export interface PostizUploadFile {
  readonly filename: string;
  readonly contentType: string;
  /** The exact length in bytes. The request needs it before the first byte is sent. */
  readonly size: number;
  /** Opens the file's bytes. Null when the file is gone. Called once. */
  open(): Promise<ReadableStream<Uint8Array> | null>;
}

/**
 * `DIRECT_POST` publishes. `UPLOAD` does not: it puts the video in the account's TikTok inbox as a
 * draft that the person finishes in the TikTok app within 24 hours, and Postiz still reports the
 * post as published. https://docs.postiz.com/public-api/providers/tiktok
 */
export type TiktokPostingMethod = 'DIRECT_POST' | 'UPLOAD';

export type TiktokPrivacy =
  'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'FOLLOWER_OF_CREATOR' | 'SELF_ONLY';

/** The TikTok settings of one post. Postiz requires every one of these, also for `UPLOAD`. */
export interface TiktokPostOptions {
  readonly method: TiktokPostingMethod;
  readonly privacy: TiktokPrivacy;
  readonly allowComment: boolean;
  readonly allowDuet: boolean;
  readonly allowStitch: boolean;
  /** "Your brand": `brand_organic_toggle`. */
  readonly brandOrganic: boolean;
  /** "Branded content": `brand_content_toggle`. */
  readonly brandContent: boolean;
}

export interface TiktokPostInput {
  readonly integrationId: string;
  readonly content: string;
  readonly media: PostizMedia;
  readonly options: TiktokPostOptions;
  /** Ignored by Postiz for `type: "now"`, but the field is required. */
  readonly date: Date;
}

export const POSTIZ_POST_STATES = ['QUEUE', 'PUBLISHED', 'ERROR', 'DRAFT'] as const;
export type PostizPostState = (typeof POSTIZ_POST_STATES)[number];

/** A post as GET /posts lists it. */
export interface PostizPost {
  readonly id: string;
  /** `QUEUE`, `PUBLISHED`, `ERROR` or `DRAFT`. Anything else is kept as `other`. */
  readonly state: PostizPostState | 'other';
  /** The published post's address, once there is one. */
  readonly releaseUrl: string | null;
  /** For `ERROR`: what the platform said. Null when Postiz has no message. */
  readonly error: string | null;
  readonly integrationId: string | null;
}

export interface PostizClient {
  listIntegrations(postiz: ConfiguredPostiz): Promise<PostizReply<readonly PostizIntegration[]>>;
  upload(postiz: ConfiguredPostiz, file: PostizUploadFile): Promise<PostizReply<PostizMedia>>;
  /** `POST /posts` with `type: "now"` and one TikTok video. Returns Postiz's ID for the post. */
  createTiktokPost(
    postiz: ConfiguredPostiz,
    post: TiktokPostInput,
  ): Promise<PostizReply<{ readonly postId: string }>>;
  /** `GET /posts` for posts dated between the two times. */
  listPosts(
    postiz: ConfiguredPostiz,
    range: { readonly start: Date; readonly end: Date },
  ): Promise<PostizReply<readonly PostizPost[]>>;
}

export interface PostizClientOptions {
  readonly fetch: FetchLike;
  readonly timeoutMs?: number;
  readonly uploadTimeoutMs?: number;
}

const integrationSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  identifier: z.string().default(''),
  picture: z.string().nullish(),
  profile: z.string().nullish(),
  disabled: z.boolean().default(false),
});

const mediaSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
});

const createdSchema = z.union([
  z.array(z.object({ postId: z.string().min(1), integration: z.string().optional() })).min(1),
  z.object({ postId: z.string().min(1), integration: z.string().optional() }),
]);

const postSchema = z.object({
  id: z.string().min(1),
  state: z.string().default(''),
  releaseURL: z.string().nullish(),
  error: z.string().nullish(),
  integration: z.object({ id: z.string().optional() }).nullish(),
});

const postsSchema = z.object({ posts: z.array(z.unknown()) });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const MAX_MESSAGE = 300;
const clip = (text: string): string =>
  text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}...` : text;

/**
 * Postiz's own words from an error body. UNVERIFIED: the documentation does not show an error
 * body; Postiz is a NestJS app, whose errors are `{ statusCode, message, error }` with `message`
 * a string or a list of strings.
 */
export function postizErrorText(body: unknown): string | undefined {
  if (typeof body === 'string') return body.trim() === '' ? undefined : clip(body.trim());
  if (!isRecord(body)) return undefined;
  const message = body['message'];
  if (typeof message === 'string' && message.trim() !== '') return clip(message.trim());
  if (Array.isArray(message)) {
    const parts = message.filter((part): part is string => typeof part === 'string');
    if (parts.length > 0) return clip(parts.join('; '));
  }
  const error = body['error'];
  if (typeof error === 'string' && error.trim() !== '') return clip(error.trim());
  return undefined;
}

function retryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(at - Date.now(), 0);
}

const isPostState = (value: string): value is PostizPostState =>
  (POSTIZ_POST_STATES as readonly string[]).includes(value);

/** The `settings` of a TikTok post, exactly as Postiz's TikTok page lists them. */
export function tiktokSettingsBody(options: TiktokPostOptions): Record<string, unknown> {
  return {
    __type: 'tiktok',
    privacy_level: options.privacy,
    duet: options.allowDuet,
    stitch: options.allowStitch,
    comment: options.allowComment,
    // Photo posts only; the app sends only videos.
    autoAddMusic: 'no',
    brand_content_toggle: options.brandContent,
    brand_organic_toggle: options.brandOrganic,
    content_posting_method: options.method,
  };
}

/** The whole body of `POST /posts` for one TikTok video. */
export function createPostBody(post: TiktokPostInput): Record<string, unknown> {
  return {
    type: 'now',
    date: post.date.toISOString(),
    shortLink: false,
    tags: [],
    posts: [
      {
        integration: { id: post.integrationId },
        value: [{ content: post.content, image: [{ id: post.media.id, path: post.media.path }] }],
        settings: tiktokSettingsBody(post.options),
      },
    ],
  };
}

/** A filename safe to put in a multipart header. */
function safeFilename(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 100);
  return cleaned === '' ? 'video.mp4' : cleaned;
}

export function createPostizClient(options: PostizClientOptions): PostizClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? UPLOAD_TIMEOUT_MS;

  async function call(
    postiz: ConfiguredPostiz,
    path: string,
    init: RequestInit & { readonly headers?: Record<string, string> },
    timeout = timeoutMs,
  ): Promise<PostizReply<unknown>> {
    let response: Response;
    let text: string;
    try {
      response = await options.fetch(`${postiz.apiUrl}${path}`, {
        ...init,
        headers: { ...init.headers, Authorization: postiz.apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeout),
      });
      text = await response.text();
    } catch {
      return { ok: false, failure: { kind: 'unreachable' } };
    }
    let body: unknown;
    try {
      body = text === '' ? undefined : (JSON.parse(text) as unknown);
    } catch {
      body = text;
    }
    if (response.status >= 400) {
      return {
        ok: false,
        failure: {
          kind: 'api',
          httpStatus: response.status,
          message: postizErrorText(body) ?? `HTTP ${response.status}`,
          ...(response.status === 429
            ? { retryAfterMs: retryAfter(response.headers.get('Retry-After')) }
            : {}),
        },
      };
    }
    return { ok: true, data: body };
  }

  const unexpected = (httpStatus = 200): { ok: false; failure: PostizFailure } => ({
    ok: false,
    failure: { kind: 'unexpected', httpStatus },
  });

  return {
    async listIntegrations(postiz) {
      const reply = await call(postiz, '/integrations', { method: 'GET' });
      if (!reply.ok) return reply;
      if (!Array.isArray(reply.data)) return unexpected();
      const integrations: PostizIntegration[] = [];
      for (const item of reply.data) {
        const parsed = integrationSchema.safeParse(item);
        // One channel this app cannot read does not hide the others.
        if (!parsed.success) continue;
        integrations.push({
          id: parsed.data.id,
          name: parsed.data.name,
          identifier: parsed.data.identifier,
          picture: parsed.data.picture ?? null,
          profile: parsed.data.profile ?? null,
          disabled: parsed.data.disabled,
        });
      }
      return { ok: true, data: integrations };
    },

    async upload(postiz, file) {
      const bytes = await file.open().catch(() => null);
      if (bytes === null) return { ok: false, failure: { kind: 'unreachable' } };
      // The form is written by hand around the file: the part before it, the file's own bytes,
      // then the closing line. Its length is known, so the request is sent as it is read and the
      // file is never in memory whole (as for Discord, see discord/client.ts).
      const boundary = `----sp${crypto.randomUUID().replaceAll('-', '')}`;
      const encoder = new TextEncoder();
      const head = encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeFilename(file.filename)}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      );
      const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
      const total = head.length + file.size + tail.length;
      const reader = bytes.getReader();
      let stage: 'head' | 'file' | 'tail' | 'done' = 'head';
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (stage === 'head') {
            controller.enqueue(head);
            stage = 'file';
          } else if (stage === 'file') {
            const next = await reader.read();
            if (next.done) stage = 'tail';
            else controller.enqueue(next.value);
          }
          if (stage === 'tail') {
            controller.enqueue(tail);
            stage = 'done';
          } else if (stage === 'done') {
            controller.close();
          }
        },
        cancel: () => reader.cancel(),
      });
      // A request body of known length: fixed, so the request is not sent chunked.
      const fixed = new FixedLengthStream(total);
      void body.pipeTo(fixed.writable).catch(() => undefined);
      const reply = await call(
        postiz,
        '/upload',
        {
          method: 'POST',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': String(total),
          },
          body: fixed.readable,
        },
        uploadTimeoutMs,
      );
      if (!reply.ok) return reply;
      const parsed = mediaSchema.safeParse(reply.data);
      if (!parsed.success) return unexpected();
      return { ok: true, data: { id: parsed.data.id, path: parsed.data.path } };
    },

    async createTiktokPost(postiz, post) {
      const reply = await call(postiz, '/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(createPostBody(post)),
      });
      if (!reply.ok) return reply;
      const parsed = createdSchema.safeParse(reply.data);
      if (!parsed.success) return unexpected();
      const created = Array.isArray(parsed.data)
        ? (parsed.data.find((item) => item.integration === post.integrationId) ?? parsed.data[0])
        : parsed.data;
      if (created === undefined) return unexpected();
      return { ok: true, data: { postId: created.postId } };
    },

    async listPosts(postiz, range) {
      const query = new URLSearchParams({
        startDate: range.start.toISOString(),
        endDate: range.end.toISOString(),
      });
      const reply = await call(postiz, `/posts?${query.toString()}`, { method: 'GET' });
      if (!reply.ok) return reply;
      const list = postsSchema.safeParse(reply.data);
      if (!list.success) return unexpected();
      const posts: PostizPost[] = [];
      for (const item of list.data.posts) {
        const parsed = postSchema.safeParse(item);
        if (!parsed.success) continue;
        const state = parsed.data.state.toUpperCase();
        posts.push({
          id: parsed.data.id,
          state: isPostState(state) ? state : 'other',
          releaseUrl:
            parsed.data.releaseURL === undefined ||
            parsed.data.releaseURL === null ||
            parsed.data.releaseURL === ''
              ? null
              : parsed.data.releaseURL,
          error:
            parsed.data.error === undefined ||
            parsed.data.error === null ||
            parsed.data.error === ''
              ? null
              : clip(parsed.data.error),
          integrationId: parsed.data.integration?.id ?? null,
        });
      }
      return { ok: true, data: posts };
    },
  };
}
