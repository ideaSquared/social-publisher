import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  LOCKED_VARIANT_STATUSES,
  PUBLISHABLE_NOW_STATUSES,
  schedulingProblems,
} from '@sp/contracts';
import type { ErrorBody, PostDto, SavePostRequest, VariantDto } from '@sp/contracts';
import type { Database, MediaAsset, Post, PublicationVariant } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, invalid } from '../http/errors.js';
import { toMediaDto } from '../media/routes.js';
import type { MediaStorage } from '../media/storage.js';

const { posts, publicationVariants, socialAccounts, brands, mediaAssets } = schema;

type Fields = NonNullable<ErrorBody['error']['fields']>;
type FieldList = Array<Fields[number]>;

const isLocked = (variant: PublicationVariant): boolean =>
  LOCKED_VARIANT_STATUSES.includes(variant.status);

/** Values that forget everything about earlier publishing attempts. */
const FRESH_ATTEMPT = {
  failureReason: null,
  failureKind: null,
  attemptCount: 0,
  nextAttemptAt: null,
  publishStartedAt: null,
  providerCheckpoint: null,
} as const;

// ---------- Reading ----------

/** Builds full post DTOs, in the order the posts are given. */
function toPostDtos(db: Database, storage: MediaStorage, rows: readonly Post[]): PostDto[] {
  if (rows.length === 0) return [];
  const postIds = rows.map((post) => post.id);
  const brandIds = [...new Set(rows.map((post) => post.brandId))];
  const mediaIds = [
    ...new Set(rows.map((post) => post.mediaAssetId).filter((id): id is string => id !== null)),
  ];

  const variantRows = db
    .select({
      variant: publicationVariants,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .where(inArray(publicationVariants.postId, postIds))
    .orderBy(socialAccounts.platform, socialAccounts.handle)
    .all();
  const brandRows = db
    .select({ id: brands.id, name: brands.name })
    .from(brands)
    .where(inArray(brands.id, brandIds))
    .all();
  const mediaRows: MediaAsset[] =
    mediaIds.length === 0
      ? []
      : db.select().from(mediaAssets).where(inArray(mediaAssets.id, mediaIds)).all();

  const brandNames = new Map(brandRows.map((brand) => [brand.id, brand.name]));
  const media = new Map(mediaRows.map((asset) => [asset.id, asset]));
  const variants = new Map<string, VariantDto[]>();
  for (const { variant, platform, handle } of variantRows) {
    const list = variants.get(variant.postId) ?? [];
    list.push({
      id: variant.id,
      socialAccountId: variant.socialAccountId,
      platform,
      handle,
      caption: variant.caption,
      status: variant.status,
      scheduledAt: variant.scheduledAt?.toISOString() ?? null,
      publishedAt: variant.publishedAt?.toISOString() ?? null,
      externalPostId: variant.externalPostId,
      externalUrl: variant.externalUrl,
      failureReason: variant.failureReason,
      failureKind: variant.failureKind,
    });
    variants.set(variant.postId, list);
  }

  return rows.map((post) => {
    const asset = post.mediaAssetId === null ? undefined : media.get(post.mediaAssetId);
    return {
      id: post.id,
      workspaceId: post.workspaceId,
      brandId: post.brandId,
      brandName: brandNames.get(post.brandId) ?? '',
      title: post.title,
      media: asset === undefined ? null : toMediaDto(asset, storage),
      variants: variants.get(post.id) ?? [],
      createdAt: post.createdAt.toISOString(),
      updatedAt: post.updatedAt.toISOString(),
    };
  });
}

const LIST_LIMIT = 200;

export function listPosts(db: Database, storage: MediaStorage, workspaceId: string): PostDto[] {
  const rows = db
    .select()
    .from(posts)
    .where(eq(posts.workspaceId, workspaceId))
    .orderBy(desc(posts.createdAt), desc(posts.id))
    .limit(LIST_LIMIT)
    .all();
  return toPostDtos(db, storage, rows);
}

export function findPost(db: Database, postId: string): Post | undefined {
  return db.select().from(posts).where(eq(posts.id, postId)).get();
}

export function getPostDto(db: Database, storage: MediaStorage, post: Post): PostDto {
  const dto = toPostDtos(db, storage, [post])[0];
  if (dto === undefined) throw new Error('Post vanished while being read');
  return dto;
}

// ---------- Writing ----------

export interface SaveContext {
  readonly workspaceId: string;
  readonly userId: string;
  /** The post being replaced, or undefined to create one. */
  readonly existing?: Post | undefined;
  readonly now?: Date;
}

/**
 * Creates a post, or replaces an existing one and its list of variants.
 *
 * Everything the request refers to (brand, image, accounts) must belong to the workspace
 * the caller was checked against, so a request cannot reach into another workspace by ID.
 * A variant with a time is scheduled and must be publishable; one without is a draft.
 * A post may have no variants at all: that is a draft not yet aimed at any account.
 * Variants that are being published, or have been, cannot be changed or removed.
 *
 * The transaction is synchronous, and the Durable Object runs one piece of synchronous
 * code at a time, so nothing else can change a variant between the checks and the writes.
 */
export function savePost(db: Database, body: SavePostRequest, context: SaveContext): Post {
  const { workspaceId, existing } = context;
  const now = context.now ?? new Date();

  return db.transaction((tx) => {
    // --- The brand ---
    if (existing !== undefined && body.brandId !== existing.brandId) {
      throw invalid([{ path: 'brandId', message: 'The brand of a post cannot be changed.' }]);
    }
    const brandRow = tx
      .select({ id: brands.id })
      .from(brands)
      .where(and(eq(brands.id, body.brandId), eq(brands.workspaceId, workspaceId)))
      .get();
    if (brandRow === undefined) {
      throw invalid([{ path: 'brandId', message: 'That brand is not in this workspace.' }]);
    }

    // --- The image ---
    let media: MediaAsset | null = null;
    if (body.mediaAssetId !== null) {
      media =
        tx
          .select()
          .from(mediaAssets)
          .where(
            and(eq(mediaAssets.id, body.mediaAssetId), eq(mediaAssets.workspaceId, workspaceId)),
          )
          .get() ?? null;
      if (media === null) {
        throw invalid([{ path: 'mediaAssetId', message: 'That image is not in this workspace.' }]);
      }
    }

    // --- The accounts ---
    // A post with no variants is a valid draft, so there may be no accounts to look up.
    const accountRows =
      body.variants.length === 0
        ? []
        : tx
            .select()
            .from(socialAccounts)
            .where(
              and(
                inArray(
                  socialAccounts.id,
                  body.variants.map((variant) => variant.socialAccountId),
                ),
                eq(socialAccounts.workspaceId, workspaceId),
                eq(socialAccounts.brandId, body.brandId),
              ),
            )
            .all();
    const accounts = new Map(accountRows.map((account) => [account.id, account]));
    const unknownAccounts: FieldList = [];
    body.variants.forEach((variant, index) => {
      if (!accounts.has(variant.socialAccountId)) {
        unknownAccounts.push({
          path: `variants.${index}.socialAccountId`,
          message: 'That account does not belong to this brand.',
        });
      }
    });
    if (unknownAccounts.length > 0) throw invalid(unknownAccounts);

    // --- What is there now ---
    const current =
      existing === undefined
        ? []
        : tx
            .select()
            .from(publicationVariants)
            .where(eq(publicationVariants.postId, existing.id))
            .all();
    const currentByAccount = new Map(current.map((variant) => [variant.socialAccountId, variant]));
    const requested = new Set(body.variants.map((variant) => variant.socialAccountId));

    const hasLocked = current.some(isLocked);
    if (hasLocked && existing !== undefined && body.mediaAssetId !== existing.mediaAssetId) {
      throw conflict('The image cannot be changed once the post has been published anywhere.');
    }
    for (const variant of current) {
      if (isLocked(variant) && !requested.has(variant.socialAccountId)) {
        throw conflict('A published variant cannot be removed from its post.');
      }
    }

    // --- Check every variant before writing any ---
    const problems: FieldList = [];
    const writes: Array<{
      readonly socialAccountId: string;
      readonly caption: string;
      readonly scheduledAt: Date | null;
      readonly currentId: string | undefined;
    }> = [];

    body.variants.forEach((variant, index) => {
      const account = accounts.get(variant.socialAccountId);
      if (account === undefined) return;
      const before = currentByAccount.get(variant.socialAccountId);
      const scheduledAt = variant.scheduledAt === null ? null : new Date(variant.scheduledAt);
      const sameTime =
        (before?.scheduledAt?.getTime() ?? null) === (scheduledAt?.getTime() ?? null);

      if (before !== undefined && isLocked(before)) {
        if (variant.caption !== before.caption || !sameTime) {
          throw conflict('A variant that is publishing or published cannot be changed.');
        }
        return;
      }

      if (scheduledAt !== null) {
        // A variant already scheduled for a time that has just passed is left alone;
        // any newly chosen time must be ahead.
        const unchangedSchedule = before?.status === 'scheduled' && sameTime;
        if (!unchangedSchedule && scheduledAt.getTime() <= now.getTime()) {
          problems.push({ path: `variants.${index}`, message: 'The time is in the past.' });
        }
        for (const message of schedulingProblems(account.platform, variant, media)) {
          problems.push({ path: `variants.${index}`, message });
        }
      }
      writes.push({
        socialAccountId: variant.socialAccountId,
        caption: variant.caption,
        scheduledAt,
        currentId: before?.id,
      });
    });
    if (problems.length > 0) {
      throw new HttpError(
        422,
        'cannot_schedule',
        'Some variants cannot be scheduled yet. Fix them, or clear their time to save as drafts.',
        problems,
      );
    }

    // --- Write ---
    let post: Post | undefined;
    if (existing === undefined) {
      post = tx
        .insert(posts)
        .values({
          workspaceId,
          brandId: body.brandId,
          createdBy: context.userId,
          title: body.title,
          mediaAssetId: body.mediaAssetId,
        })
        .returning()
        .get();
    } else {
      post = tx
        .update(posts)
        .set({ title: body.title, mediaAssetId: body.mediaAssetId, updatedAt: now })
        .where(and(eq(posts.id, existing.id), eq(posts.workspaceId, workspaceId)))
        .returning()
        .get();
    }
    if (post === undefined) throw new Error('Post write returned no row');

    const removed = current
      .filter((variant) => !isLocked(variant) && !requested.has(variant.socialAccountId))
      .map((variant) => variant.id);
    if (removed.length > 0) {
      tx.delete(publicationVariants).where(inArray(publicationVariants.id, removed)).run();
    }

    for (const write of writes) {
      const values = {
        caption: write.caption,
        scheduledAt: write.scheduledAt,
        status: write.scheduledAt === null ? ('draft' as const) : ('scheduled' as const),
        // Saving again clears an earlier failure: the variant is a fresh draft or schedule.
        ...FRESH_ATTEMPT,
        updatedAt: now,
      };
      if (write.currentId === undefined) {
        tx.insert(publicationVariants)
          .values({
            workspaceId,
            postId: post.id,
            socialAccountId: write.socialAccountId,
            ...values,
          })
          .run();
      } else {
        tx.update(publicationVariants)
          .set(values)
          .where(eq(publicationVariants.id, write.currentId))
          .run();
      }
    }
    return post;
  });
}

/** Deletes a post and its variants, unless any of them has reached a platform. */
export function deletePost(db: Database, post: Post): void {
  db.transaction((tx) => {
    const current = tx
      .select()
      .from(publicationVariants)
      .where(eq(publicationVariants.postId, post.id))
      .all();
    if (current.some(isLocked)) {
      throw conflict('This post has been published, or is being published, and cannot be deleted.');
    }
    tx.delete(posts)
      .where(and(eq(posts.id, post.id), eq(posts.workspaceId, post.workspaceId)))
      .run();
  });
}

// ---------- Publishing actions ----------

export function findVariant(db: Database, variantId: string): PublicationVariant | undefined {
  return db.select().from(publicationVariants).where(eq(publicationVariants.id, variantId)).get();
}

/**
 * Makes a variant due immediately. The scheduler publishes it; this only changes its state.
 *
 * A variant whose last attempt ended "uncertain" may already be on the platform, so it is
 * only sent again when the caller confirms they have checked that it is not.
 */
export function publishNow(
  db: Database,
  variantId: string,
  options: { readonly confirmNotPublished: boolean; readonly now?: Date },
): void {
  const now = options.now ?? new Date();
  db.transaction((tx) => {
    const row = tx
      .select({
        variant: publicationVariants,
        platform: socialAccounts.platform,
        media: mediaAssets,
      })
      .from(publicationVariants)
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .innerJoin(posts, eq(posts.id, publicationVariants.postId))
      .leftJoin(mediaAssets, eq(mediaAssets.id, posts.mediaAssetId))
      .where(eq(publicationVariants.id, variantId))
      .get();
    if (row === undefined) throw new HttpError(404, 'not_found', 'Post not found.');
    const { variant } = row;

    if (!PUBLISHABLE_NOW_STATUSES.includes(variant.status)) {
      throw conflict(
        variant.status === 'published'
          ? 'This has already been published.'
          : 'This is being published now.',
      );
    }
    if (variant.failureKind === 'uncertain' && !options.confirmNotPublished) {
      throw new HttpError(
        409,
        'confirmation_required',
        'The last attempt may have been published. Check the account first. If the post is not there, confirm that and try again.',
      );
    }
    const problems = schedulingProblems(row.platform, variant, row.media);
    if (problems.length > 0) {
      throw new HttpError(
        422,
        'cannot_schedule',
        'This cannot be published yet.',
        problems.map((message) => ({ path: 'variant', message })),
      );
    }
    tx.update(publicationVariants)
      .set({ status: 'scheduled', scheduledAt: now, ...FRESH_ATTEMPT, updatedAt: now })
      .where(eq(publicationVariants.id, variant.id))
      .run();
  });
}

/** Stops a scheduled variant from being published. Only works while it has not started. */
export function cancelVariant(db: Database, variantId: string, now = new Date()): void {
  const cancelled = db
    .update(publicationVariants)
    .set({ status: 'cancelled', nextAttemptAt: null, updatedAt: now })
    .where(and(eq(publicationVariants.id, variantId), eq(publicationVariants.status, 'scheduled')))
    .returning({ id: publicationVariants.id })
    .all();
  if (cancelled.length === 0) {
    throw conflict('Only a scheduled post can be cancelled. This one is no longer scheduled.');
  }
}
