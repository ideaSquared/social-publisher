import type { ErrorRequestHandler, Request } from 'express';
import type { ErrorBody, ErrorCode } from '@sp/contracts';
import type { Logger } from '@sp/config';
import type { z } from 'zod';

type ErrorFields = NonNullable<ErrorBody['error']['fields']>;

/** An error the client is meant to see. Anything else becomes a generic 500. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly fields?: ErrorFields,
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

/** Parses a request body against a schema, or throws a 400 that names each rejected field. */
export function parseBody<T extends z.ZodType>(schema: T, req: Request): z.infer<T> {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    throw new HttpError(
      400,
      'validation_failed',
      'Some fields are not valid.',
      result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    );
  }
  return result.data;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads a UUID route parameter. A malformed ID cannot match any record, so it is a 404,
 * and it never reaches the database, where it would raise a type error.
 */
export function uuidParam(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw notFound();
  return value.toLowerCase();
}

/** PostgreSQL unique-violation, wherever the driver or ORM nests it. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    if ('code' in current && current.code === '23505') return true;
    current = 'cause' in current ? current.cause : undefined;
  }
  return false;
}

/** PostgreSQL foreign-key violation, wherever the driver or ORM nests it. */
export function isForeignKeyViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    if ('code' in current && current.code === '23503') return true;
    current = 'cause' in current ? current.cause : undefined;
  }
  return false;
}

function isBodyParserError(error: unknown): error is { status: number; type: string } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'type' in error &&
    typeof error.type === 'string' &&
    'status' in error &&
    typeof error.status === 'number'
  );
}

/**
 * An error from serving a static file: missing, malformed or outside the served directory.
 * All of them mean there is nothing at that address.
 */
function isStaticFileError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    !(error instanceof HttpError) &&
    !isBodyParserError(error) &&
    'status' in error &&
    typeof error.status === 'number' &&
    error.status >= 400 &&
    error.status < 500
  );
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error, _req, res, _next) => {
    if (error instanceof HttpError) {
      res.status(error.status).json(error.toBody());
      return;
    }
    if (isBodyParserError(error) && error.status === 413) {
      const body: ErrorBody = {
        error: { code: 'payload_too_large', message: 'That is too large to upload.' },
      };
      res.status(413).json(body);
      return;
    }
    if (isStaticFileError(error)) {
      res
        .status(404)
        .json({ error: { code: 'not_found', message: 'Not found.' } } satisfies ErrorBody);
      return;
    }
    if (isBodyParserError(error) && error.status >= 400 && error.status < 500) {
      const body: ErrorBody = {
        error: { code: 'validation_failed', message: 'The request body could not be read.' },
      };
      res.status(error.status).json(body);
      return;
    }
    logger.error('Unhandled request error', { error });
    const body: ErrorBody = {
      error: { code: 'internal_error', message: 'Something went wrong.' },
    };
    res.status(500).json(body);
  };
}
