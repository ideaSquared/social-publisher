import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  LOCKED_VARIANT_STATUSES,
  PUBLISHABLE_NOW_STATUSES,
  schedulingProblems,
} from '@sp/contracts';
import type { ErrorBody, PostDto, SavePostRequest, VariantDto } from '@sp/contracts';
import type { Database, MediaAsset, Post, PublicationVariant } from '@sp/database';
import { schema } from '@sp/database';
import { HttpError, conflict } from '../http/errors.js';
import { toMediaDto } from '../media/routes.js';
import type { MediaStorage } from '../media/storage.js';

const { posts, publicationVariants, socialAccounts, brands, mediaAssets } = schema;

type Fields = NonNullable<ErrorBody['error']['fields']>;
type FieldList = Array<Fields[number]>;

const isLocked = (variant: PublicationVariant): boolean =>
  LOCKED_VARIANT_STATUSES.includes(variant.status);

const invalid = (fields: Fields): HttpError =>
  new HttpError(400, 'validation_failed', 'Some fields are not valid.', fields);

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
async function toPostDtos(
  db: Database,
  storage: MediaStorage,
  rows: readonly Post[],
): Promise<PostDto[]> {
  if (rows.length === 0) return [];
  const postIds = rows.map((post) => post.id);
  const brandIds = [...new Set(rows.map((post) => post.brandId))];
  const mediaIds = [
    ...new Set(rows.map((post) => post.mediaAssetId).filter((id): id is string => id !== null)),
  ];

  const [variantRows, brandRows, mediaRows] = await Promise.all([
    db
      .select({
        variant: publicationVariants,
        platform: socialAccounts.platform,
        handle: socialAccounts.handle,
      })
      .from(publicationVariants)
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .where(inArray(publicationVariants.postId, postIds))
      .orderBy(socialAccounts.platform, socialAccounts.handle),
    db
      .select({ id: brands.id, name: brands.name })
      .from(brands)
      .where(inArray(brands.id, brandIds)),
    mediaIds.length === 0
      ? Promise.resolve<MediaAsset[]>([])
      : db.select().from(mediaAssets).where(inArray(mediaAssets.id, mediaIds)),
  ]);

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

export async function listPosts(
  db: Database,
  storage: MediaStorage,
  workspaceId: string,
): Promise<PostDto[]> {
  const rows = await db
    .select()
    .from(posts)
    .where(eq(posts.workspaceId, workspaceId))
    .orderBy(desc(posts.createdAt), desc(posts.id))
    .limit(LIST_LIMIT);
  return toPostDtos(db, storage, rows);
}

export async function findPost(db: Database, postId: string): Promise<Post | undefined> {
  const rows = await db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  return rows[0];
}

export async function getPostDto(
  db: Database,
  storage: MediaStorage,
  post: Post,
): Promise<PostDto> {
  const dto = (await toPostDtos(db, storage, [post]))[0];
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
 * Variants that are being published, or have been, cannot be changed or removed.
 */
export async function savePost(
  db: Database,
  body: SavePostRequest,
  context: SaveContext,
): Promise<Post> {
  const { workspaceId, existing } = context;
  const now = context.now ?? new Date();

  return db.transaction(async (tx) => {
    // --- The brand ---
    if (existing !== undefined && body.brandId !== existing.brandId) {
      throw invalid([{ path: 'brandId', message: 'The brand of a post cannot be changed.' }]);
    }
    const brandRows = await tx
      .select({ id: brands.id })
      .from(brands)
      .where(and(eq(brands.id, body.brandId), eq(brands.workspaceId, workspaceId)))
      .limit(1);
    if (brandRows[0] === undefined) {
      throw invalid([{ path: 'brandId', message: 'That brand is not in this workspace.' }]);
    }

    // --- The image ---
    let media: MediaAsset | null = null;
    if (body.mediaAssetId !== null) {
      const mediaRows = await tx
        .select()
        .from(mediaAssets)
        .where(and(eq(mediaAssets.id, body.mediaAssetId), eq(mediaAssets.workspaceId, workspaceId)))
        .limit(1);
      media = mediaRows[0] ?? null;
      if (media === null) {
        throw invalid([{ path: 'mediaAssetId', message: 'That image is not in this workspace.' }]);
      }
    }

    // --- The accounts ---
    const accountRows = await tx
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
      );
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

    // --- What is there now. Locked for the transaction, so the worker cannot start
    // publishing a variant between this check and the write below. ---
    const current =
      existing === undefined
        ? []
        : await tx
            .select()
            .from(publicationVariants)
            .where(eq(publicationVariants.postId, existing.id))
            .for('update');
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
      const inserted = await tx
        .insert(posts)
        .values({
          workspaceId,
          brandId: body.brandId,
          createdBy: context.userId,
          title: body.title,
          mediaAssetId: body.mediaAssetId,
        })
        .returning();
      post = inserted[0];
    } else {
      const updated = await tx
        .update(posts)
        .set({ title: body.title, mediaAssetId: body.mediaAssetId, updatedAt: now })
        .where(and(eq(posts.id, existing.id), eq(posts.workspaceId, workspaceId)))
        .returning();
      post = updated[0];
    }
    if (post === undefined) throw new Error('Post write returned no row');

    const removed = current
      .filter((variant) => !isLocked(variant) && !requested.has(variant.socialAccountId))
      .map((variant) => variant.id);
    if (removed.length > 0) {
      await tx.delete(publicationVariants).where(inArray(publicationVariants.id, removed));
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
        await tx.insert(publicationVariants).values({
          workspaceId,
          postId: post.id,
          socialAccountId: write.socialAccountId,
          ...values,
        });
      } else {
        await tx
          .update(publicationVariants)
          .set(values)
          .where(eq(publicationVariants.id, write.currentId));
      }
    }
    return post;
  });
}

/** Deletes a post and its variants, unless any of them has reached a platform. */
export async function deletePost(db: Database, post: Post): Promise<void> {
  await db.transaction(async (tx) => {
    const current = await tx
      .select()
      .from(publicationVariants)
      .where(eq(publicationVariants.postId, post.id))
      .for('update');
    if (current.some(isLocked)) {
      throw conflict('This post has been published, or is being published, and cannot be deleted.');
    }
    await tx
      .delete(posts)
      .where(and(eq(posts.id, post.id), eq(posts.workspaceId, post.workspaceId)));
  });
}

// ---------- Publishing actions ----------

export async function findVariant(
  db: Database,
  variantId: string,
): Promise<PublicationVariant | undefined> {
  const rows = await db
    .select()
    .from(publicationVariants)
    .where(eq(publicationVariants.id, variantId))
    .limit(1);
  return rows[0];
}

/**
 * Makes a variant due immediately. The worker publishes it; this only changes its state.
 *
 * A variant whose last attempt ended "uncertain" may already be on the platform, so it is
 * only sent again when the caller confirms they have checked that it is not.
 */
export async function publishNow(
  db: Database,
  variantId: string,
  options: { readonly confirmNotPublished: boolean; readonly now?: Date },
): Promise<void> {
  const now = options.now ?? new Date();
  await db.transaction(async (tx) => {
    const rows = await tx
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
      .for('update', { of: publicationVariants })
      .limit(1);
    const row = rows[0];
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
    await tx
      .update(publicationVariants)
      .set({ status: 'scheduled', scheduledAt: now, ...FRESH_ATTEMPT, updatedAt: now })
      .where(eq(publicationVariants.id, variant.id));
  });
}

/** Stops a scheduled variant from being published. Only works while it has not started. */
export async function cancelVariant(
  db: Database,
  variantId: string,
  now = new Date(),
): Promise<void> {
  const cancelled = await db
    .update(publicationVariants)
    .set({ status: 'cancelled', nextAttemptAt: null, updatedAt: now })
    .where(and(eq(publicationVariants.id, variantId), eq(publicationVariants.status, 'scheduled')))
    .returning({ id: publicationVariants.id });
  if (cancelled.length === 0) {
    throw conflict('Only a scheduled post can be cancelled. This one is no longer scheduled.');
  }
}
