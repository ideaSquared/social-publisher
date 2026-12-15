import { exports } from 'cloudflare:workers';
import { ORIGIN } from './helpers.js';
import type { TestResponse } from './helpers.js';

export const IMPORT_BASE = '/api/v1/import';

/**
 * A call to the import API as the generator makes it: no cookie, only a key. Anything can be
 * overridden, so tests can send the wrong things on purpose.
 */
export async function importCall(
  method: string,
  path: string,
  options: {
    key?: string | undefined;
    /** Sent as JSON. */
    body?: unknown;
    /** Sent as is, with `contentType`. */
    raw?: BodyInit;
    contentType?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<TestResponse> {
  const headers = new Headers(options.headers);
  if (options.key !== undefined && !headers.has('authorization')) {
    headers.set('Authorization', `Bearer ${options.key}`);
  }
  let body: BodyInit | undefined = options.raw;
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(options.body);
  } else if (options.contentType !== undefined) {
    headers.set('Content-Type', options.contentType);
  }
  const response = await exports.default.fetch(
    new Request(`${ORIGIN}${IMPORT_BASE}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
    }),
  );
  const text = await response.text();
  const parsed: unknown = (response.headers.get('content-type') ?? '').includes('application/json')
    ? JSON.parse(text)
    : text;
  return { status: response.status, body: parsed, headers: response.headers };
}
