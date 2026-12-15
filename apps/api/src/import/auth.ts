import { eq } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { ImportKeyScope } from '@sp/contracts';
import { HttpError } from '../http/errors.js';
import type { Logger } from '../logger.js';
import type { AttemptLimiter } from '../auth/rate-limit.js';
import { findActiveImportKey } from './keys.js';

/** The key a request was made with. Everything the import routes know about the caller. */
export interface ImportKeyContext {
  readonly id: string;
  readonly organisationId: string;
  readonly name: string;
  /** What the key may do. Checked by `importScope`. */
  readonly scope: ImportKeyScope;
}

export type ImportEnv = { Variables: { importKey: ImportKeyContext } };

/** `lastUsedAt` is written at most this often per key, so reading is not a write each time. */
const LAST_USED_GRANULARITY_MS = 60_000;

export interface ImportAuthDeps {
  readonly db: Database;
  readonly logger: Logger;
  /** Counts failed attempts per address, as the sign-in does. */
  readonly limiter: AttemptLimiter;
}

/** One answer for a missing, wrong, revoked or malformed key, so nothing says which it was. */
const unauthorised = (): HttpError =>
  new HttpError(401, 'unauthenticated', 'A valid import key is needed.', undefined, {
    'WWW-Authenticate': 'Bearer',
  });

/**
 * Authenticates the import API. Only `Authorization: Bearer <import key>` counts. The session
 * cookie is never read here, so a browser signed in to the app cannot reach these routes, and
 * these routes are not subject to the same-origin check: they are called by a script with no
 * browser and no cookie, so there is no ambient credential for another site to borrow.
 *
 * The key is found by the hash of its value, so no secret is compared in code. Failed attempts
 * are counted per address, and an address that keeps failing is refused (429) before any lookup.
 */
export function importAuth({ db, logger, limiter }: ImportAuthDeps): MiddlewareHandler<ImportEnv> {
  return async (c, next) => {
    const address = c.req.header('cf-connecting-ip') ?? 'unknown';
    const limiterKey = `import-ip:${address}`;
    const retryAfter = limiter.retryAfterSeconds(limiterKey);
    if (retryAfter > 0) {
      throw new HttpError(
        429,
        'too_many_attempts',
        `Too many failed attempts. Try again in ${Math.ceil(retryAfter / 60)} minutes.`,
        undefined,
        { 'Retry-After': String(retryAfter) },
      );
    }

    const header = c.req.header('authorization') ?? '';
    const match = /^Bearer ([^\s]+)$/i.exec(header);
    const row = match?.[1] === undefined ? undefined : findActiveImportKey(db, match[1]);
    if (row === undefined) {
      limiter.recordFailure(limiterKey);
      // The address is useful to whoever reads the log; the key given never is.
      logger.warn('Import request refused: no valid key', { address });
      throw unauthorised();
    }

    const now = Date.now();
    if (row.lastUsedAt === null || now - row.lastUsedAt.getTime() > LAST_USED_GRANULARITY_MS) {
      db.update(schema.importKeys)
        .set({ lastUsedAt: new Date(now) })
        .where(eq(schema.importKeys.id, row.id))
        .run();
    }
    c.set('importKey', {
      id: row.id,
      organisationId: row.organisationId,
      name: row.name,
      scope: row.scope,
    });
    // Responses are about one organisation's posts and must not be kept by any cache.
    c.header('Cache-Control', 'no-store');
    await next();
  };
}
