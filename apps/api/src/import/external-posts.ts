import { and, eq, sql } from 'drizzle-orm';
import type {
  ExternalPostDto,
  ExternalPostOutcome,
  PutExternalPostRequest,
  PutExternalPostResponse,
} from '@sp/contracts';
import type { Database, ExternalPost } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError } from '../http/errors.js';
import { resolveBrand } from './matching.js';

const { externalPosts, posts, drafts, campaigns, brands } = schema;

/** The answer when a key belongs to something else: 409 `code_taken`. */
export function codeTaken(key: string, holder: string): HttpError {
  return new HttpError(
    409,
    'code_taken',
    `The code ${key} is used by ${holder}. Nothing was saved. Use a different key.`,
  );
}

export function findExternalPost(
  db: Database,
  organisationId: string,
  key: string,
): ExternalPost | undefined {
  return db
    .select()
    .from(externalPosts)
    .where(
      and(
        eq(externalPosts.organisationId, organisationId),
        sql`lower(${externalPosts.key}) = lower(${key})`,
      ),
    )
    .get();
}

/**
 * Refuses (409 `code_taken`) when an external post already has this key. Called before a post or
 * a draft is made with the key, so a code is never in use twice.
 */
export function assertNotExternalKey(db: Database, organisationId: string, key: string): void {
  if (findExternalPost(db, organisationId, key) !== undefined) {
    throw codeTaken(key, 'an external post (one handled outside the app)');
  }
}

/** Refuses (409 `code_taken`) when a post or a draft already has this key. */
function assertNotPostOrDraftKey(db: Database, organisationId: string, key: string): void {
  const post = db
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        eq(posts.organisationId, organisationId),
        sql`(lower(${posts.postCode}) = lower(${key}) or lower(${posts.importRef}) = lower(${key}))`,
      ),
    )
    .get();
  if (post !== undefined) throw codeTaken(key, 'a post');
  const draft = db
    .select({ id: drafts.id })
    .from(drafts)
    .where(
      and(eq(drafts.organisationId, organisationId), sql`lower(${drafts.key}) = lower(${key})`),
    )
    .get();
  if (draft !== undefined) throw codeTaken(key, 'a draft');
}

export interface SaveExternalPostResult {
  readonly status: 200 | 201;
  readonly response: PutExternalPostResponse;
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/**
 * Writes one external post. It describes the whole record: a field that is left out is empty.
 * A campaign that does not exist for the brand is not made: the record is stored with no
 * campaign and a warning says so (the same warning comes back each time it is sent).
 */
export function saveExternalPost(
  db: Database,
  ctx: { readonly organisationId: string; readonly now: Date },
  key: string,
  request: PutExternalPostRequest,
): SaveExternalPostResult {
  const { organisationId, now } = ctx;
  const { brand } = resolveBrand(db, organisationId, request);
  const existing = findExternalPost(db, organisationId, key);
  if (existing === undefined) assertNotPostOrDraftKey(db, organisationId, key);

  const warnings: string[] = [];
  let campaignId: string | null = null;
  let campaignName: string | null = null;
  if (request.campaign != null) {
    const campaign = db
      .select()
      .from(campaigns)
      .where(
        and(
          eq(campaigns.brandId, brand.id),
          sql`lower(${campaigns.name}) = lower(${request.campaign})`,
        ),
      )
      .get();
    if (campaign === undefined) {
      warnings.push(
        `${brand.name} has no campaign called "${request.campaign}", so the record was stored without one. Create the campaign and send this again to link it.`,
      );
    } else {
      campaignId = campaign.id;
      campaignName = campaign.name;
    }
  }

  const fields = {
    brandId: brand.id,
    title: request.title,
    format: request.format,
    platforms: [...new Set(request.platforms)],
    campaignId,
    pillar: request.pillar ?? '',
    plannedDate: request.plannedDate ?? null,
    note: request.note ?? '',
  };

  if (existing === undefined) {
    db.insert(externalPosts)
      .values({ organisationId, key, ...fields, createdAt: now, updatedAt: now })
      .run();
    return {
      status: 201,
      response: { outcome: 'created', key, campaign: campaignName, warnings },
    };
  }

  const unchanged =
    existing.brandId === fields.brandId &&
    existing.title === fields.title &&
    existing.format === fields.format &&
    sameSet(existing.platforms, fields.platforms) &&
    existing.campaignId === fields.campaignId &&
    existing.pillar === fields.pillar &&
    existing.plannedDate === fields.plannedDate &&
    existing.note === fields.note;
  const outcome: ExternalPostOutcome = unchanged ? 'unchanged' : 'updated';
  if (!unchanged) {
    db.update(externalPosts)
      .set({ ...fields, updatedAt: now })
      .where(eq(externalPosts.id, existing.id))
      .run();
  }
  return {
    status: 200,
    // The key is answered as it is stored, whatever case it was sent in.
    response: { outcome, key: existing.key, campaign: campaignName, warnings },
  };
}

/** Deletes the record only. Returns the stored key, or undefined when there is none. */
export function deleteExternalPost(
  db: Database,
  organisationId: string,
  key: string,
): string | undefined {
  const existing = findExternalPost(db, organisationId, key);
  if (existing === undefined) return undefined;
  db.delete(externalPosts).where(eq(externalPosts.id, existing.id)).run();
  return existing.key;
}

/** The organisation's external posts, optionally of one brand, by brand then key. */
export function listExternalPosts(
  db: Database,
  organisationId: string,
  brand: { readonly brand?: string | undefined; readonly brandId?: string | undefined },
): ExternalPostDto[] {
  const brandId =
    brand.brand === undefined && brand.brandId === undefined
      ? undefined
      : resolveBrand(db, organisationId, brand).brand.id;
  const rows = db
    .select({ post: externalPosts, brandName: brands.name, campaignName: campaigns.name })
    .from(externalPosts)
    .innerJoin(brands, eq(brands.id, externalPosts.brandId))
    .leftJoin(campaigns, eq(campaigns.id, externalPosts.campaignId))
    .where(
      and(
        eq(externalPosts.organisationId, organisationId),
        brandId === undefined ? undefined : eq(externalPosts.brandId, brandId),
      ),
    )
    .orderBy(brands.name, externalPosts.key)
    .all();
  return rows.map(({ post, brandName, campaignName }) => ({
    key: post.key,
    brand: brandName,
    brandId: post.brandId,
    title: post.title,
    format: post.format,
    platforms: post.platforms,
    campaign: campaignName,
    pillar: post.pillar,
    plannedDate: post.plannedDate,
    note: post.note,
    createdAt: post.createdAt.toISOString(),
    updatedAt: post.updatedAt.toISOString(),
  }));
}
