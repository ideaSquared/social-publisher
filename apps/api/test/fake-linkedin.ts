import type { FetchLike } from '../src/linkedin/client.js';

export interface FakeLinkedInCall {
  readonly method: string;
  readonly host: string;
  /** Decoded. For api.linkedin.com without the `/rest` prefix, for example `/posts`. */
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Headers;
  /** Parsed JSON for a JSON request, the raw bytes for a binary one, otherwise undefined. */
  readonly body: unknown;
}

export type FakeLinkedInReply =
  | {
      readonly status?: number;
      readonly body?: unknown;
      readonly bytes?: Uint8Array;
      readonly headers?: Readonly<Record<string, string>>;
    }
  /** The request fails before any answer. */
  | { readonly throws: 'network' | 'timeout' };

type Responder = FakeLinkedInReply | ((call: FakeLinkedInCall) => FakeLinkedInReply);

/**
 * A stand-in for LinkedIn's REST API and upload addresses, and for the app's own image address.
 * Unmatched requests fail the test loudly. A route may be given several replies, used in turn,
 * with the last one repeating.
 */
export class FakeLinkedIn {
  readonly calls: FakeLinkedInCall[] = [];
  private readonly routes = new Map<string, Responder[]>();
  private readonly used = new Map<string, number>();

  on(method: string, path: string, ...replies: Responder[]): this {
    this.routes.set(`${method} ${path}`, replies);
    return this;
  }

  callsTo(method: string, path: string): FakeLinkedInCall[] {
    return this.calls.filter((call) => call.method === method && call.path === path);
  }

  readonly fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const path =
      url.hostname === 'api.linkedin.com' && url.pathname.startsWith('/rest')
        ? decodeURIComponent(url.pathname.replace(/^\/rest/, ''))
        : decodeURIComponent(url.pathname);
    const raw = init?.body;
    let body: unknown;
    const contentType = new Headers(init?.headers).get('content-type') ?? '';
    if (typeof raw === 'string') {
      body = contentType.includes('x-www-form-urlencoded')
        ? Object.fromEntries(new URLSearchParams(raw))
        : JSON.parse(raw);
    } else if (raw instanceof ArrayBuffer) body = new Uint8Array(raw);
    else if (raw instanceof Uint8Array) body = new Uint8Array(raw);
    const call: FakeLinkedInCall = {
      method,
      host: url.hostname,
      path,
      query: url.searchParams,
      headers: new Headers(init?.headers),
      body,
    };
    this.calls.push(call);
    const key = `${method} ${path}`;
    const list = this.routes.get(key);
    if (list === undefined || list.length === 0) {
      throw new Error(`Unexpected LinkedIn call: ${key}`);
    }
    const index = Math.min(this.used.get(key) ?? 0, list.length - 1);
    this.used.set(key, (this.used.get(key) ?? 0) + 1);
    const route = list[index];
    if (route === undefined) throw new Error(`No reply for ${key}`);
    const reply = typeof route === 'function' ? route(call) : route;
    if ('throws' in reply) {
      const error = new Error('fake failure');
      error.name = reply.throws === 'timeout' ? 'TimeoutError' : 'TypeError';
      throw error;
    }
    const status = reply.status ?? 200;
    const headers = new Headers(reply.headers);
    let payload: BodyInit | null = null;
    if (reply.bytes !== undefined) payload = reply.bytes as unknown as BodyInit;
    else if (reply.body !== undefined) {
      payload = JSON.stringify(reply.body);
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    }
    return new Response(status === 204 ? null : payload, { status, headers });
  };
}

export function linkedInError(status: number, message: string): FakeLinkedInReply {
  return { status, body: { message, status } };
}

export const ORG_URN = 'urn:li:organization:5515715';
export const IMAGE_URN = 'urn:li:image:C4E10AQFoyyAjHPMQuQ';
export const UPLOAD_URL =
  'https://www.linkedin.com/dms-uploads/C4E10AQFoyyAjHPMQuQ/uploaded-image/0?ca=vector_ads&ut=SECRETUPLOAD';

export const VIDEO_URN = 'urn:li:video:C5505AQH-oV1qvnFtKA';
export const videoPartUrl = (part: number): string =>
  `https://www.linkedin.com/dms-uploads/C5505AQH-oV1qvnFtKA/uploadedVideo/${part}?sau=SECRETPART`;
