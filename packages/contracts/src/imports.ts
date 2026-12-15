/**
 * Import keys and imported posts. The import API itself (`/api/v1/import/*`) is for the
 * generator tool and has its own request schemas in the API; this file holds what the web app
 * needs: managing keys, and the fields an imported post carries.
 *
 * Nothing here uses a value from `index.ts` while the module loads (the two files import each
 * other); it only holds plain values and types.
 */
import { z } from 'zod';

/** Where a post came from: made in the composer, or pushed in by the generator. */
export const POST_SOURCES = ['composer', 'import'] as const;
export type PostSource = (typeof POST_SOURCES)[number];

export const IMPORT_KEY_NAME_MAX_LENGTH = 80;
/** Keys that have not been revoked, per organisation. */
export const IMPORT_KEY_LIMIT = 20;

/**
 * What an import key may do. `full` is every import route, including any added later. `build`
 * is the routes that build posts (posts, media and video, and the build steps for drafts).
 * `drafts` is the routes for writing drafts and reading what is needed to write them.
 * Which routes each scope may call is one table in the API: `apps/api/src/import/scopes.ts`.
 */
export const IMPORT_KEY_SCOPES = ['drafts', 'build', 'full'] as const;
export type ImportKeyScope = (typeof IMPORT_KEY_SCOPES)[number];

/** One plain line for each scope, shown where a key is made. */
export const IMPORT_KEY_SCOPE_DESCRIPTIONS: Readonly<Record<ImportKeyScope, string>> = {
  drafts: 'Can only write drafts and read what it needs to write them. It cannot create posts.',
  build:
    'Can create and change posts, images and videos, and build drafts. It cannot write drafts.',
  full: 'Can do everything an import key can do. Use this only for a generator you fully trust.',
};

export const createImportKeyRequestSchema = z
  .object({
    name: z.string().trim().min(1, 'Enter a name.').max(IMPORT_KEY_NAME_MAX_LENGTH),
    scope: z.enum(IMPORT_KEY_SCOPES, { message: 'Choose what the key may do.' }),
  })
  .strict();
export type CreateImportKeyRequest = z.infer<typeof createImportKeyRequestSchema>;

/** An import key as the app lists it. The key itself is never in here. */
export interface ImportKeyDto {
  readonly id: string;
  readonly organisationId: string;
  readonly name: string;
  /** The first characters of the key, so a key can be told apart. Not enough to use it. */
  readonly prefix: string;
  /** What the key may do. See `IMPORT_KEY_SCOPES`. */
  readonly scope: ImportKeyScope;
  readonly createdAt: string;
  readonly createdByName: string | null;
  readonly lastUsedAt: string | null;
  /** Set once the key is revoked. A revoked key stops working at once and cannot be restored. */
  readonly revokedAt: string | null;
}

export interface ImportKeyListDto {
  readonly keys: readonly ImportKeyDto[];
}

/** Returned once, when a key is made. `secret` is the whole key and is not stored. */
export interface CreatedImportKeyDto {
  readonly key: ImportKeyDto;
  readonly secret: string;
}
