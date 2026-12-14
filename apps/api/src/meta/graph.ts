/**
 * The one place that talks to Meta's Graph API. `fetch` is injected so tests use a fake Meta.
 * Tokens travel in the request and are never logged or put in an error message.
 */

export const GRAPH_VERSION = 'v27.0';
export const GRAPH_ORIGIN = 'https://graph.facebook.com';
export const DEFAULT_TIMEOUT_MS = 15_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface GraphClientOptions {
  readonly fetch: FetchLike;
  readonly timeoutMs?: number;
}

export type GraphErrorKind =
  /** Meta answered with an error body. */
  | 'api'
  /** The request did not get an answer in time. */
  | 'timeout'
  /** The request failed before any answer, or the answer was not JSON. */
  | 'network';

/** A failed Graph call. The message is Meta's own text and contains no token. */
export class GraphError extends Error {
  constructor(
    readonly kind: GraphErrorKind,
    message: string,
    readonly httpStatus: number | undefined = undefined,
    readonly code: number | undefined = undefined,
    readonly subcode: number | undefined = undefined,
    readonly isTransient: boolean = false,
    /** Meta's text meant for the person using the app, when it gave one. */
    readonly userMessage: string | undefined = undefined,
  ) {
    super(message);
    this.name = 'GraphError';
  }
}

export type Params = Readonly<Record<string, string | undefined>>;

export interface GraphClient {
  get(path: string, params: Params, token?: string): Promise<unknown>;
  post(path: string, params: Params, token?: string): Promise<unknown>;
  /** `DELETE /<path>`. The parameters travel in the query string, as Meta documents. */
  delete(path: string, params: Params, token?: string): Promise<unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

/** Strips anything that looks like an access token from text Meta sent back. */
function scrub(text: string): string {
  return text.replace(/access_token=[^&\s"]+/g, 'access_token=[removed]');
}

export function createGraphClient(options: GraphClientOptions): GraphClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    params: Params,
    token: string | undefined,
  ): Promise<unknown> {
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined) search.set(name, value);
    }
    if (token !== undefined) search.set('access_token', token);
    const base = `${GRAPH_ORIGIN}/${GRAPH_VERSION}/${path.replace(/^\/+/, '')}`;
    const init: RequestInit = { method, signal: AbortSignal.timeout(timeoutMs) };
    let url = base;
    if (method === 'GET' || method === 'DELETE') {
      url = `${base}?${search.toString()}`;
    } else {
      init.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
      init.body = search.toString();
    }

    let response: Response;
    let text: string;
    try {
      response = await options.fetch(url, init);
      text = await response.text();
    } catch (error) {
      const timedOut =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new GraphError(
        timedOut ? 'timeout' : 'network',
        timedOut ? 'Meta did not answer in time.' : 'Could not reach Meta.',
      );
    }

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    const error = isRecord(body) ? body['error'] : undefined;
    if (isRecord(error)) {
      const message =
        typeof error['message'] === 'string' ? scrub(error['message']) : 'Meta reported an error.';
      throw new GraphError(
        'api',
        message,
        response.status,
        numberOf(error['code']),
        numberOf(error['error_subcode']),
        error['is_transient'] === true,
        typeof error['error_user_msg'] === 'string' ? scrub(error['error_user_msg']) : undefined,
      );
    }
    if (!response.ok || body === undefined) {
      throw new GraphError('api', `Meta answered with status ${response.status}.`, response.status);
    }
    return body;
  }

  return {
    get: (path, params, token) => call('GET', path, params, token),
    post: (path, params, token) => call('POST', path, params, token),
    delete: (path, params, token) => call('DELETE', path, params, token),
  };
}

export type GraphFailure =
  /** The token is invalid, expired or revoked. The account needs to be connected again. */
  | 'token'
  /** The token is valid but lacks a permission or access to this account. */
  | 'permission'
  /** Too many calls. Try again later. */
  | 'rate_limit'
  /** Meta had a problem, or the network did. Worth trying again. */
  | 'transient'
  /** Meta refused this request itself, such as a bad image or caption. Retrying will not help. */
  | 'rejected';

const TOKEN_CODES = new Set([190, 102]);
const RATE_LIMIT_CODES = new Set([
  4, 17, 32, 341, 613, 80001, 80002, 80003, 80004, 80005, 80006, 80008, 80009, 80014,
]);
const PERMISSION_CODES = new Set([10, 200, 299]);
const TRANSIENT_CODES = new Set([1, 2]);

export function classifyGraphError(error: GraphError): GraphFailure {
  if (error.kind !== 'api') return 'transient';
  const { code, httpStatus } = error;
  if (code !== undefined && TOKEN_CODES.has(code)) return 'token';
  if (httpStatus === 401) return 'token';
  if (code !== undefined && RATE_LIMIT_CODES.has(code)) return 'rate_limit';
  if (httpStatus === 429) return 'rate_limit';
  if (code !== undefined && (PERMISSION_CODES.has(code) || (code >= 200 && code < 300))) {
    return 'permission';
  }
  if (error.isTransient) return 'transient';
  if (code !== undefined && TRANSIENT_CODES.has(code)) return 'transient';
  if (httpStatus !== undefined && httpStatus >= 500) return 'transient';
  return 'rejected';
}

/**
 * True when Meta says the object no longer exists: error 100 with subcode 33 ("Unsupported get
 * request. Object with ID ... does not exist, cannot be loaded due to missing permissions, or does
 * not support this operation"). Meta does not document this pair as "deleted", and it is also
 * what a missing permission can look like, so it is UNVERIFIED. See docs/setup/meta-app.md.
 */
export function isObjectGone(error: unknown): boolean {
  return (
    error instanceof GraphError &&
    error.kind === 'api' &&
    error.code === 100 &&
    error.subcode === 33
  );
}
