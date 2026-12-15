import { randomBytes } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { IMPORT_KEY_LIMIT, createImportKeyRequestSchema } from '@sp/contracts';
import type { CreatedImportKeyDto, ImportKeyDto, ImportKeyListDto } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import { hashToken } from '../auth/sessions.js';
import type { Database, ImportKey } from '../db/index.js';
import { schema } from '../db/index.js';
import { conflict, forbidden, notFound, parseBody, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import { canManageOrganisation, isOrganisationMember } from '../workspaces/access.js';

const { importKeys, users } = schema;

/** Every import key starts with this, so it is recognisable in a config file or a secret scanner. */
export const IMPORT_KEY_PREFIX = 'sp_import_';
/** How much of a key is kept in the clear to tell keys apart: the prefix and four characters. */
const SHOWN_PREFIX_LENGTH = IMPORT_KEY_PREFIX.length + 4;
/** 32 random bytes, as for session tokens, is 43 characters of base64url. */
const RANDOM_BYTES = 32;
/** The longest header value that can be a key. Longer is refused without a lookup. */
export const IMPORT_KEY_MAX_LENGTH = IMPORT_KEY_PREFIX.length + 64;

export interface NewImportKey {
  /** The whole key. Shown once and never stored. */
  readonly secret: string;
  readonly prefix: string;
  /** SHA-256 of the key: what is stored and looked up. */
  readonly hash: string;
}

export function generateImportKey(): NewImportKey {
  const secret = `${IMPORT_KEY_PREFIX}${randomBytes(RANDOM_BYTES).toString('base64url')}`;
  return { secret, prefix: secret.slice(0, SHOWN_PREFIX_LENGTH), hash: hashToken(secret) };
}

/** The key's row, if the key is real and not revoked. The lookup is by hash, so nothing secret is compared in code. */
export function findActiveImportKey(db: Database, secret: string): ImportKey | undefined {
  if (!secret.startsWith(IMPORT_KEY_PREFIX) || secret.length > IMPORT_KEY_MAX_LENGTH) {
    return undefined;
  }
  return db
    .select()
    .from(importKeys)
    .where(and(eq(importKeys.keyHash, hashToken(secret)), isNull(importKeys.revokedAt)))
    .get();
}

function toDto(row: ImportKey, createdByName: string | null): ImportKeyDto {
  return {
    id: row.id,
    organisationId: row.organisationId,
    name: row.name,
    prefix: row.keyPrefix,
    scope: row.scope,
    createdAt: row.createdAt.toISOString(),
    createdByName,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

export function listImportKeys(db: Database, organisationId: string): ImportKeyDto[] {
  return db
    .select({ key: importKeys, createdByName: users.name })
    .from(importKeys)
    .leftJoin(users, eq(users.id, importKeys.createdBy))
    .where(eq(importKeys.organisationId, organisationId))
    .orderBy(sql`${importKeys.revokedAt} is not null`, importKeys.createdAt)
    .all()
    .map((row) => toDto(row.key, row.createdByName));
}

export interface ImportKeyRouteDeps {
  readonly db: Database;
  readonly logger: Logger;
}

/**
 * Creating, listing and revoking import keys. Mounted behind `requireUser`. Only an owner or
 * admin of the organisation may use these, and to anyone who is not a member of the
 * organisation it does not exist.
 */
export function importKeyRoutes({ db, logger }: ImportKeyRouteDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const manageable = (userId: string, organisationId: string): void => {
    if (canManageOrganisation(db, userId, organisationId)) return;
    if (isOrganisationMember(db, userId, organisationId)) {
      throw forbidden('Only an owner or admin can manage import keys.');
    }
    throw notFound('Organisation not found.');
  };

  router.get('/organisations/:organisationId/import-keys', (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    manageable(currentUser(c).id, organisationId);
    c.header('Cache-Control', 'no-store');
    const body: ImportKeyListDto = { keys: listImportKeys(db, organisationId) };
    return c.json(body);
  });

  router.post('/organisations/:organisationId/import-keys', async (c) => {
    const user = currentUser(c);
    const organisationId = uuidParam(c, 'organisationId');
    manageable(user.id, organisationId);
    const { name, scope } = await parseBody(createImportKeyRequestSchema, c);

    const active =
      db
        .select({ count: sql<number>`count(*)` })
        .from(importKeys)
        .where(and(eq(importKeys.organisationId, organisationId), isNull(importKeys.revokedAt)))
        .get()?.count ?? 0;
    if (active >= IMPORT_KEY_LIMIT) {
      throw conflict(
        `There are already ${IMPORT_KEY_LIMIT} import keys in use. Revoke one you no longer need first.`,
      );
    }

    const made = generateImportKey();
    const row = db
      .insert(importKeys)
      .values({
        organisationId,
        name,
        scope,
        keyPrefix: made.prefix,
        keyHash: made.hash,
        createdBy: user.id,
      })
      .returning()
      .get();
    logger.info('Import key created', { keyId: row.id, organisationId, userId: user.id, scope });
    const body: CreatedImportKeyDto = { key: toDto(row, user.name), secret: made.secret };
    // The key is in this response and nowhere else, so it must never be kept by a cache.
    c.header('Cache-Control', 'no-store');
    return c.json(body, 201);
  });

  router.post('/import-keys/:keyId/revoke', (c) => {
    const user = currentUser(c);
    const row = db
      .select()
      .from(importKeys)
      .where(eq(importKeys.id, uuidParam(c, 'keyId')))
      .get();
    if (row === undefined) throw notFound('Import key not found.');
    manageable(user.id, row.organisationId);
    const revoked =
      row.revokedAt !== null
        ? row
        : db
            .update(importKeys)
            .set({ revokedAt: new Date() })
            .where(and(eq(importKeys.id, row.id), isNull(importKeys.revokedAt)))
            .returning()
            .get();
    if (row.revokedAt === null) {
      logger.info('Import key revoked', {
        keyId: row.id,
        organisationId: row.organisationId,
        userId: user.id,
      });
    }
    const createdByName =
      db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, row.createdBy ?? ''))
        .get()?.name ?? null;
    return c.json({ key: toDto(revoked ?? row, createdByName) });
  });

  return router;
}
