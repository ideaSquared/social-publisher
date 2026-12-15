import type { Context } from 'hono';
import { HttpError } from '../http/errors.js';

/** The message for a body that is too big, whatever the size limit is. */
const tooLarge = (maxBytes: number): HttpError =>
  new HttpError(
    413,
    'payload_too_large',
    `The request body is larger than the limit of ${maxBytes} bytes.`,
  );

/**
 * Reads a request body, refusing one larger than `maxBytes`. The declared length is checked
 * first, and the stream is counted as it is read, so a body with no length (chunked) or a
 * false one cannot make the server hold more than the limit.
 */
export async function readLimited(c: Context, maxBytes: number): Promise<Uint8Array> {
  const declared = c.req.header('content-length');
  if (declared !== undefined && Number(declared) > maxBytes) throw tooLarge(maxBytes);
  const body = c.req.raw.body;
  if (body === null) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge(maxBytes);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** The media type of the Content-Type header: lower case, without parameters. Empty when absent. */
export function mediaTypeOf(c: Context): string {
  return c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
}

/** Reads a JSON body of at most `maxBytes`. Anything that is not JSON is a 415 or 400. */
export async function readJson(c: Context, maxBytes: number): Promise<unknown> {
  if (mediaTypeOf(c) !== 'application/json') {
    throw new HttpError(415, 'unsupported_media', 'Send the body as application/json.');
  }
  const bytes = await readLimited(c, maxBytes);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw new HttpError(400, 'validation_failed', 'The request body is not valid JSON.');
  }
}
