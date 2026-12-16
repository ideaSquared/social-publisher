/**
 * A stand-in Postiz, for MOCK_PUBLISHING and for tests. It answers the same addresses as Postiz's
 * public API (integrations, upload, create post, list posts) through an injected `fetch`, so the
 * real client and provider code runs against it. It keeps everything in memory and never contacts
 * Postiz or TikTok.
 *
 * Its channels: three TikTok channels (one switched off) and one X channel, which the app must
 * leave out of the TikTok list.
 *
 * Choosing what a post does, by words in its content (the caption):
 *
 *   [postiz-processing]        stays QUEUE for three looks at the list instead of one
 *   [postiz-stall]             stays QUEUE for ever
 *   [postiz-error:<text>]      ends ERROR with that text as the error
 *   [postiz-create:<status>]   creating the post is refused with that HTTP status
 *   [postiz-norelease]         ends PUBLISHED without a releaseURL
 *
 * A post sent with `content_posting_method: "UPLOAD"` is PUBLISHED at once, with no address, as
 * Postiz reports it: the video is only in the TikTok inbox.
 */
import type { FetchLike } from '../meta/graph.js';
import { MOCK_POSTIZ_API_KEY } from './config.js';

export const MOCK_POSTIZ_CHANNELS = [
  {
    id: 'mock-postiz-tiktok-1',
    name: 'TikTok channel one',
    identifier: 'tiktok',
    profile: 'tiktok_one',
    picture: 'https://uploads.postiz.test/one.png',
    disabled: false,
  },
  {
    id: 'mock-postiz-tiktok-2',
    name: 'TikTok channel two',
    identifier: 'tiktok',
    profile: 'tiktok_two',
    picture: null,
    disabled: false,
  },
  {
    id: 'mock-postiz-tiktok-off',
    name: 'TikTok channel switched off',
    identifier: 'tiktok',
    profile: 'tiktok_off',
    picture: null,
    disabled: true,
  },
  {
    id: 'mock-postiz-x-1',
    name: 'An X channel',
    identifier: 'x',
    profile: 'x_one',
    picture: null,
    disabled: false,
  },
] as const;

export interface MockPostizUpload {
  readonly id: string;
  readonly path: string;
  readonly filename: string;
  readonly contentType: string;
  /** The bytes of the file part, counted from the multipart body. */
  readonly size: number;
}

export interface MockPostizPost {
  readonly id: string;
  readonly integrationId: string;
  readonly content: string;
  readonly mediaPath: string;
  /** The whole `settings` object the app sent. */
  readonly settings: Readonly<Record<string, unknown>>;
  /** The `type` the app sent: `now`, `schedule` or `draft`. */
  readonly type: string;
  readonly publishDate: string;
  state: 'QUEUE' | 'PUBLISHED' | 'ERROR' | 'DRAFT';
  looks: number;
}

export interface MockPostiz {
  readonly fetch: FetchLike;
  uploads(): readonly MockPostizUpload[];
  posts(): readonly MockPostizPost[];
  /** How many create-post calls reached the mock (refused ones included). */
  readonly createCalls: () => number;
  /** The next request to this path (such as `/upload`) answers this status instead. */
  failNext(path: string, status: number, body?: unknown): void;
  /** The next request to this path never answers (a network error). */
  dropNext(path: string): void;
  /** Sets a post's state, as if Postiz moved it. */
  setState(postId: string, state: MockPostizPost['state']): void;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const nestError = (status: number, message: string): Response =>
  json(status, { statusCode: status, message, error: 'Error' });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** The file part's name, type and length in a multipart body. */
function readMultipart(
  bytes: Uint8Array,
  contentType: string,
): { filename: string; type: string; size: number } | undefined {
  const boundary = /boundary=(.+)$/.exec(contentType)?.[1];
  if (boundary === undefined) return undefined;
  const text = new TextDecoder('latin1').decode(bytes);
  const start = text.indexOf(`--${boundary}\r\n`);
  const headersEnd = text.indexOf('\r\n\r\n', start);
  const end = text.lastIndexOf(`\r\n--${boundary}--`);
  if (start === -1 || headersEnd === -1 || end === -1) return undefined;
  const headers = text.slice(start, headersEnd);
  if (!headers.includes('name="file"')) return undefined;
  return {
    filename: /filename="([^"]*)"/.exec(headers)?.[1] ?? '',
    type: /Content-Type: ([^\r\n]+)/i.exec(headers)?.[1] ?? '',
    size: end - (headersEnd + 4),
  };
}

export function createMockPostiz(
  options: {
    readonly apiKey?: string;
    /** Postiz's clock: a post of type "now" is dated when Postiz receives it. */
    readonly now?: () => Date;
  } = {},
): MockPostiz {
  const apiKey = options.apiKey ?? MOCK_POSTIZ_API_KEY;
  const clock = (): Date => options.now?.() ?? new Date();
  const uploads: MockPostizUpload[] = [];
  const posts: MockPostizPost[] = [];
  const failures = new Map<string, Array<{ status: number; body?: unknown } | 'drop'>>();
  let createCalls = 0;
  let counter = 0;

  function nextFailure(path: string): { status: number; body?: unknown } | 'drop' | undefined {
    const queue = failures.get(path);
    const next = queue?.shift();
    if (queue !== undefined && queue.length === 0) failures.delete(path);
    return next;
  }

  /** Moves a post on by one look at the list. */
  function look(post: MockPostizPost): void {
    post.looks += 1;
    if (post.state !== 'QUEUE') return;
    if (post.content.includes('[postiz-stall]')) return;
    const needed = post.content.includes('[postiz-processing]') ? 3 : 1;
    if (post.looks < needed) return;
    post.state = /\[postiz-error:[^\]]*\]/.test(post.content) ? 'ERROR' : 'PUBLISHED';
  }

  function toListed(post: MockPostizPost): Record<string, unknown> {
    const channel = MOCK_POSTIZ_CHANNELS.find((item) => item.id === post.integrationId);
    const inbox = post.settings['content_posting_method'] === 'UPLOAD';
    const release =
      post.state === 'PUBLISHED' && !inbox && !post.content.includes('[postiz-norelease]')
        ? `https://www.tiktok.com/@${channel?.profile ?? 'someone'}/video/7${post.id.replace(/\D/g, '').padStart(18, '0')}`
        : undefined;
    const error = /\[postiz-error:([^\]]*)\]/.exec(post.content)?.[1];
    return {
      id: post.id,
      content: post.content,
      settings: post.settings,
      publishDate: post.publishDate,
      state: post.state,
      ...(release === undefined ? {} : { releaseURL: release }),
      error: post.state === 'ERROR' ? (error ?? null) : null,
      integration: {
        id: post.integrationId,
        providerIdentifier: channel?.identifier ?? 'tiktok',
        name: channel?.name ?? '',
        picture: channel?.picture ?? null,
      },
    };
  }

  const fetch: FetchLike = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const path = url.pathname.replace(/^.*\/public\/v1/, '');
    const failure = nextFailure(path);
    if (failure === 'drop') throw new TypeError('Network connection lost.');
    if (request.headers.get('Authorization') !== apiKey) {
      return nestError(401, 'Invalid API key');
    }
    if (failure !== undefined) {
      return json(failure.status, failure.body ?? { statusCode: failure.status, message: 'Mock' });
    }

    if (request.method === 'GET' && path === '/integrations') {
      return json(200, MOCK_POSTIZ_CHANNELS);
    }

    if (request.method === 'POST' && path === '/upload') {
      const bytes = new Uint8Array(await request.arrayBuffer());
      const part = readMultipart(bytes, request.headers.get('Content-Type') ?? '');
      if (part === undefined) return nestError(400, 'No file was sent');
      if (part.type !== 'video/mp4' && !part.type.startsWith('image/')) {
        return nestError(400, 'File type not allowed');
      }
      counter += 1;
      const id = `mock-media-${counter}`;
      const upload: MockPostizUpload = {
        id,
        path: `https://uploads.postiz.test/${id}.mp4`,
        filename: part.filename,
        contentType: part.type,
        size: part.size,
      };
      uploads.push(upload);
      return json(200, {
        id,
        name: part.filename,
        path: upload.path,
        organizationId: 'mock-org',
        createdAt: clock().toISOString(),
        updatedAt: clock().toISOString(),
        status: 'ready',
      });
    }

    if (request.method === 'POST' && path === '/posts') {
      createCalls += 1;
      const body: unknown = await request.json().catch(() => undefined);
      if (!isRecord(body) || !Array.isArray(body['posts'])) return nestError(400, 'Bad body');
      const item: unknown = body['posts'][0];
      if (!isRecord(item) || !isRecord(item['integration']) || !Array.isArray(item['value'])) {
        return nestError(400, 'Bad post');
      }
      const integrationId = String(item['integration']['id'] ?? '');
      const channel = MOCK_POSTIZ_CHANNELS.find((entry) => entry.id === integrationId);
      if (channel === undefined) return nestError(404, 'Integration not found');
      const value: unknown = item['value'][0];
      const content = isRecord(value) ? String(value['content'] ?? '') : '';
      const refused = /\[postiz-create:(\d{3})\]/.exec(content)?.[1];
      if (refused !== undefined) return nestError(Number(refused), 'Refused by the mock');
      const image = isRecord(value) && Array.isArray(value['image']) ? value['image'][0] : null;
      const mediaPath = isRecord(image) ? String(image['path'] ?? '') : '';
      if (!uploads.some((upload) => upload.path === mediaPath)) {
        return nestError(400, 'Media must be uploaded to Postiz first');
      }
      const settings = isRecord(item['settings']) ? item['settings'] : {};
      if (settings['__type'] !== 'tiktok') return nestError(400, 'settings.__type must be tiktok');
      const required = [
        'privacy_level',
        'duet',
        'stitch',
        'comment',
        'autoAddMusic',
        'brand_content_toggle',
        'brand_organic_toggle',
        'content_posting_method',
      ];
      const missing = required.filter((key) => !(key in settings));
      if (missing.length > 0) return nestError(400, `Missing ${missing.join(', ')}`);
      counter += 1;
      const post: MockPostizPost = {
        id: `mock-post-${counter}`,
        integrationId,
        content,
        mediaPath,
        settings: { ...settings },
        type: String(body['type'] ?? ''),
        publishDate: clock().toISOString(),
        state: settings['content_posting_method'] === 'UPLOAD' ? 'PUBLISHED' : 'QUEUE',
        looks: 0,
      };
      posts.push(post);
      return json(200, [{ postId: post.id, integration: integrationId }]);
    }

    if (request.method === 'GET' && path === '/posts') {
      const start = Date.parse(url.searchParams.get('startDate') ?? '');
      const end = Date.parse(url.searchParams.get('endDate') ?? '');
      if (Number.isNaN(start) || Number.isNaN(end)) {
        return nestError(400, 'startDate and endDate are required');
      }
      const listed = posts.filter((post) => {
        const at = Date.parse(post.publishDate);
        return at >= start && at <= end;
      });
      for (const post of listed) look(post);
      return json(200, { posts: listed.map(toListed) });
    }

    return nestError(404, 'Cannot find that route');
  };

  return {
    fetch,
    uploads: () => [...uploads],
    posts: () => [...posts],
    createCalls: () => createCalls,
    failNext(path, status, body) {
      const queue = failures.get(path) ?? [];
      queue.push(body === undefined ? { status } : { status, body });
      failures.set(path, queue);
    },
    dropNext(path) {
      const queue = failures.get(path) ?? [];
      queue.push('drop');
      failures.set(path, queue);
    },
    setState(postId, state) {
      const post = posts.find((item) => item.id === postId);
      if (post !== undefined) post.state = state;
    },
  };
}
