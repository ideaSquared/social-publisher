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

  on(method: 'GET' | 'POST', path: string, reply: Responder): this {
    this.routes.set(`${method} ${path}`, reply);
    return this;
  }

  callsTo(method: string, path: string): FakeCall[] {
    return this.calls.filter((call) => call.method === method && call.path === path);
  }

  readonly fetch: FetchLike = (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const params =
      method === 'GET'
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
