import type { FetchLike } from '../src/meta/graph.js';

export interface FakeCall {
  readonly method: string;
  /** Without the Graph version, for example `123/media`. */
  readonly path: string;
  readonly params: URLSearchParams;
}

export type FakeReply =
  | { readonly status?: number; readonly body: unknown }
  /** The request fails before any answer. */
  | { readonly throws: 'network' | 'timeout' };

type Responder = FakeReply | ((call: FakeCall) => FakeReply);

/** A stand-in for Meta's Graph API. Unmatched requests fail the test loudly. */
export class FakeMeta {
  readonly calls: FakeCall[] = [];
  private readonly routes = new Map<string, Responder>();

  on(method: 'GET' | 'POST' | 'DELETE', path: string, reply: Responder): this {
    this.routes.set(`${method} ${path}`, reply);
    return this;
  }

  /**
   * Answers `GET <path>` the way Meta pages a list: `perPage` rows at a time, with a `paging`
   * object holding the `after` cursor and, while more remain, a `next` address (which in real
   * Meta carries the access token, so the app must not follow it).
   */
  onPaged(path: string, rows: readonly unknown[], perPage: number): this {
    return this.on('GET', path, (call) => {
      const start = Number(call.params.get('after') ?? '0');
      const slice = rows.slice(start, start + perPage);
      const end = start + slice.length;
      return {
        body: {
          data: slice,
          paging: {
            cursors: { before: String(start), after: String(end) },
            ...(end < rows.length
              ? { next: `https://graph.facebook.com/v27.0/${path}?access_token=LEAK&after=${end}` }
              : {}),
          },
        },
      };
    });
  }

  /**
   * Answers an Instagram carousel publish: each child container is `child-1`, `child-2` ...,
   * the parent (`media_type=CAROUSEL`) is `parent-1`, and publishing gives `media-1`. Every
   * container reads as FINISHED unless `statusOf` says otherwise for it.
   */
  onCarouselPublishing(
    igId: string,
    options: { readonly statusOf?: (containerId: string) => FakeReply } = {},
  ): this {
    let children = 0;
    this.on('GET', `${igId}/content_publishing_limit`, {
      body: { data: [{ quota_usage: 1, config: { quota_total: 50 } }] },
    })
      .on('POST', `${igId}/media`, (call) => {
        if (call.params.get('media_type') === 'CAROUSEL') return { body: { id: 'parent-1' } };
        children += 1;
        return { body: { id: `child-${children}` } };
      })
      .on('POST', `${igId}/media_publish`, { body: { id: 'media-1' } })
      .on('GET', 'media-1', { body: { permalink: 'https://www.instagram.com/p/carousel/' } });
    for (const id of ['child-1', 'child-2', 'child-3', 'child-4', 'parent-1']) {
      this.on('GET', id, () => options.statusOf?.(id) ?? { body: { status_code: 'FINISHED' } });
    }
    return this;
  }

  /**
   * Answers a Facebook multi-photo post: the Page's own token, unpublished photos `photo-1`,
   * `photo-2` ... (`photoReply` may answer one of them differently, by its number), one feed
   * post `<page>_900`, and every photo readable.
   */
  onMultiPhotoPost(
    pageId: string,
    pageToken: string,
    photoReply?: (photoNumber: number) => FakeReply | undefined,
  ): this {
    let photos = 0;
    this.on('GET', pageId, { body: { access_token: pageToken, id: pageId } })
      .on('POST', `${pageId}/photos`, () => {
        photos += 1;
        return photoReply?.(photos) ?? { body: { id: `photo-${photos}` } };
      })
      .on('POST', `${pageId}/feed`, { body: { id: `${pageId}_900` } })
      .on('GET', `${pageId}_900`, {
        body: { permalink_url: 'https://www.facebook.com/somepage/posts/900' },
      });
    for (const id of ['photo-1', 'photo-2', 'photo-3', 'photo-4']) {
      this.on('GET', id, { body: { id } });
    }
    return this;
  }

  /**
   * Answers the first request with the first reply, the second with the second, and so on. The
   * last reply is repeated once the list is used up. Used for something that changes over time,
   * such as a video being processed.
   */
  onSequence(method: 'GET' | 'POST' | 'DELETE', path: string, replies: readonly FakeReply[]): this {
    let next = 0;
    return this.on(method, path, () => {
      const reply = replies[Math.min(next, replies.length - 1)];
      next += 1;
      if (reply === undefined) throw new Error('onSequence needs at least one reply');
      return reply;
    });
  }

  callsTo(method: string, path: string): FakeCall[] {
    return this.calls.filter((call) => call.method === method && call.path === path);
  }

  readonly fetch: FetchLike = (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const params =
      method === 'GET' || method === 'DELETE'
        ? url.searchParams
        : new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    const path = url.pathname.replace(/^\/v[\d.]+\//, '');
    const call: FakeCall = { method, path, params };
    this.calls.push(call);
    const route = this.routes.get(`${method} ${path}`);
    if (route === undefined)
      return Promise.reject(new Error(`Unexpected Meta call: ${method} ${path}`));
    const reply = typeof route === 'function' ? route(call) : route;
    if ('throws' in reply) {
      const error = new Error('fake failure');
      error.name = reply.throws === 'timeout' ? 'TimeoutError' : 'TypeError';
      return Promise.reject(error);
    }
    return Promise.resolve(
      new Response(JSON.stringify(reply.body), {
        status: reply.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };
}

/** Meta's error body. */
export function graphError(
  code: number,
  message: string,
  extra: { status?: number; subcode?: number; transient?: boolean; userMessage?: string } = {},
): FakeReply {
  return {
    status: extra.status ?? 400,
    body: {
      error: {
        message,
        type: 'OAuthException',
        code,
        ...(extra.subcode === undefined ? {} : { error_subcode: extra.subcode }),
        ...(extra.transient === true ? { is_transient: true } : {}),
        ...(extra.userMessage === undefined ? {} : { error_user_msg: extra.userMessage }),
        fbtrace_id: 'trace',
      },
    },
  };
}

/** What was sent to the stand-in for `rupload.facebook.com`. */
export interface FakeUploadCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
}

/** A stand-in for Meta's upload host, which is not the Graph API. */
export class FakeRupload {
  readonly calls: FakeUploadCall[] = [];
  /** What to answer. Replace it in a test to make the upload fail. */
  reply: FakeReply = { body: { success: true } };

  readonly fetch: FetchLike = (input, init) => {
    this.calls.push({
      url: input,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
    });
    if ('throws' in this.reply) {
      const error = new Error('fake failure');
      error.name = this.reply.throws === 'timeout' ? 'TimeoutError' : 'TypeError';
      return Promise.reject(error);
    }
    return Promise.resolve(
      new Response(JSON.stringify(this.reply.body), {
        status: this.reply.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };
}
