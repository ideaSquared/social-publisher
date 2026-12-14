import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ErrorBody, ErrorCode } from '@sp/contracts';
import type { z } from 'zod';

type ErrorFields = NonNullable<ErrorBody['error']['fields']>;

/** An error the client is meant to see. Anything else becomes a generic 500. */
export class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: ErrorCode,
    message: string,
    readonly fields?: ErrorFields,
    readonly headers?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.name = 'HttpError';
  }

  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.fields === undefined ? {} : { fields: this.fields }),
      },
    };
  }
}

export const notFound = (message = 'Not found.'): HttpError =>
  new HttpError(404, 'not_found', message);
export const forbidden = (message = 'You are not allowed to do that.'): HttpError =>
  new HttpError(403, 'forbidden', message);
export const conflict = (message: string): HttpError => new HttpError(409, 'conflict', message);
export const invalid = (fields: ErrorFields): HttpError =>
  new HttpError(400, 'validation_failed', 'Some fields are not valid.', fields);

/** Checks a value against a schema, or throws a 400 that names each rejected field. */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw invalid(
      result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    );
  }
  return result.data;
}

/** Reads and checks a JSON request body. Unreadable JSON is a 400, not a 500. */
export async function parseBody<T extends z.ZodType>(schema: T, c: Context): Promise<z.infer<T>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HttpError(400, 'validation_failed', 'The request body could not be read.');
  }
  return parse(schema, body);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads a UUID route parameter. A malformed ID cannot match any record, so it is a 404.
 */
export function uuidParam(c: Context, name: string): string {
  const value = c.req.param(name);
  if (value === undefined || !UUID_PATTERN.test(value)) throw notFound();
  return value.toLowerCase();
}

function messageChain(error: unknown): string {
  let text = '';
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    if ('message' in current && typeof current.message === 'string') text += ` ${current.message}`;
    current = 'cause' in current ? current.cause : undefined;
  }
  return text;
}

/** SQLite refused a write because it would duplicate a unique value. */
export function isUniqueViolation(error: unknown): boolean {
  return messageChain(error).includes('UNIQUE constraint failed');
}

/** SQLite refused a write because another row still refers to this one, or the target is missing. */
export function isForeignKeyViolation(error: unknown): boolean {
  return messageChain(error).includes('FOREIGN KEY constraint failed');
}

export interface ErrorLogger {
  error(message: string, fields?: Record<string, unknown>): void;
}

/** Turns anything thrown by a route into the API's error shape. */
export function toErrorResponse(error: unknown, c: Context, logger: ErrorLogger): Response {
  if (error instanceof HttpError) {
    for (const [name, value] of Object.entries(error.headers ?? {})) c.header(name, value);
    return c.json(error.toBody(), error.status);
  }
  logger.error('Unhandled request error', { error });
  const body: ErrorBody = { error: { code: 'internal_error', message: 'Something went wrong.' } };
  return c.json(body, 500);
}
