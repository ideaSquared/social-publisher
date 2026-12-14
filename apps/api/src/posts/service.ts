import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  LOCKED_VARIANT_STATUSES,
  MANUAL_PLATFORMS,
  PUBLISHABLE_NOW_STATUSES,
  canPostByHand,
  platformUrlProblem,
  schedulingProblems,
  variantRemoval,
} from '@sp/contracts';
import type {
  ErrorBody,
  Platform,
  PostDto,
  PublishPostNowAccountDto,
  ReadyToPostItemDto,
  SavePostRequest,
  VariantDto,
} from '@sp/contracts';
import { publishModeOf } from '../accounts/publish-mode.js';
import type { Database, MediaAsset, Post, PublicationVariant } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, invalid } from '../http/errors.js';
import { toMediaDto } from '../media/routes.js';
import type { MediaStorage } from '../media/storage.js';

const { posts, publicationVariants, socialAccounts, brands, mediaAssets, workspaces } = schema;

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
      metaConnectionId: socialAccounts.metaConnectionId,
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
  for (const { variant, platform, handle, metaConnectionId } of variantRows) {
    const list = variants.get(variant.postId) ?? [];
    list.push({
      id: variant.id,
      socialAccountId: variant.socialAccountId,
      platform,
      handle,
      publishMode: publishModeOf({ platform, metaConnectionId }),
      caption: variant.caption,
      status: variant.status,
      scheduledAt: variant.scheduledAt?.toISOString() ?? null,
      publishedAt: variant.publishedAt?.toISOString() ?? null,
      deletedAt: variant.deletedAt?.toISOString() ?? null,
      externalPostId: variant.externalPostId,
      externalUrl: variant.externalUrl,
      removal: variantRemoval(
        platform,
        publishModeOf({ platform, metaConnectionId }),
        variant.externalPostId,
      ),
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
      /** Saved again with the same time: it stays ready to post instead of waiting a turn. */
      readonly keepReady: boolean;
      /**
       * The last attempt may have reached the platform. A save must not turn that into a fresh
       * schedule, which would publish again without anyone checking. Only the caption is saved;
       * the way forward is "Try again" with its confirmation.
       */
      readonly keepUncertain: boolean;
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
      // A deleted variant is a record of what was published. It is not rescheduled: remove it
      // from the post, save, and add the account again to post to it anew.
      if (before?.status === 'deleted') {
        if (variant.caption !== before.caption || !sameTime) {
          throw conflict(
            'A deleted post cannot be changed. Remove the account from this post, save, then add it again to post to it anew.',
          );
        }
        return;
      }

      const keepUncertain = before?.status === 'failed' && before.failureKind === 'uncertain';
      if (keepUncertain) {
        writes.push({
          socialAccountId: variant.socialAccountId,
          caption: variant.caption,
          scheduledAt: before.scheduledAt,
          currentId: before.id,
          keepReady: false,
          keepUncertain: true,
        });
        return;
      }

      if (scheduledAt !== null) {
        // A variant already scheduled for a time that has just passed is left alone;
        // any newly chosen time must be ahead.
        const unchangedSchedule =
          (before?.status === 'scheduled' || before?.status === 'ready_to_post') && sameTime;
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
        keepReady: before?.status === 'ready_to_post' && sameTime && scheduledAt !== null,
        keepUncertain: false,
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

    // Deleted variants are not locked, so leaving one out of the save removes it.
    const removed = current
      .filter((variant) => !isLocked(variant) && !requested.has(variant.socialAccountId))
      .map((variant) => variant.id);
    if (removed.length > 0) {
      tx.delete(publicationVariants).where(inArray(publicationVariants.id, removed)).run();
    }

    for (const write of writes) {
      if (write.keepUncertain && write.currentId !== undefined) {
        tx.update(publicationVariants)
          .set({ caption: write.caption, updatedAt: now })
          .where(eq(publicationVariants.id, write.currentId))
          .run();
        continue;
      }
      const values = {
        caption: write.caption,
        scheduledAt: write.scheduledAt,
        status: write.keepReady
          ? ('ready_to_post' as const)
          : write.scheduledAt === null
            ? ('draft' as const)
            : ('scheduled' as const),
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
          : variant.status === 'deleted'
            ? 'This has been deleted from the platform. Remove the account from the post and add it again to post to it anew.'
            : variant.status === 'ready_to_post'
              ? 'This is ready to be posted by hand.'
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

/**
 * Posts to every account of a post that can be posted now, in one transaction.
 *
 * - Automatic platforms: scheduled for now, as `publishNow` does. The scheduler publishes them.
 * - Platforms posted by hand: `ready_to_post` straight away. Their time is set to now.
 * - Left alone, with a reason: variants that are published, publishing, ready to post, already
 *   due, or whose last attempt was `uncertain` (those need the per-account confirmation), and
 *   variants with scheduling problems. One account being skipped never stops the others.
 *
 * Calling it again changes nothing, because everything it started is now skipped.
 */
export function publishPostNow(
  db: Database,
  postId: string,
  options: { readonly uncertainAccountIds?: readonly string[]; readonly now?: Date } = {},
): PublishPostNowAccountDto[] {
  const now = options.now ?? new Date();
  const uncertainBeforeSave = new Set(options.uncertainAccountIds ?? []);
  return db.transaction((tx) => {
    const rows = tx
      .select({
        variant: publicationVariants,
        platform: socialAccounts.platform,
        handle: socialAccounts.handle,
        metaConnectionId: socialAccounts.metaConnectionId,
        media: mediaAssets,
      })
      .from(publicationVariants)
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .innerJoin(posts, eq(posts.id, publicationVariants.postId))
      .leftJoin(mediaAssets, eq(mediaAssets.id, posts.mediaAssetId))
      .where(eq(publicationVariants.postId, postId))
      .orderBy(socialAccounts.platform, socialAccounts.handle)
      .all();

    return rows.map(
      ({ variant, platform, handle, metaConnectionId, media }): PublishPostNowAccountDto => {
        const base = {
          variantId: variant.id,
          socialAccountId: variant.socialAccountId,
          platform,
          handle,
        };
        const skip = (...reasons: string[]): PublishPostNowAccountDto => ({
          ...base,
          outcome: 'skipped',
          reasons,
        });

        switch (variant.status) {
          case 'published':
            return skip('This has already been published.');
          case 'publishing':
            return skip('This is being published now.');
          case 'deleted':
            return skip('This has been deleted from the platform.');
          case 'ready_to_post':
            return skip('This is already ready to be posted by hand.');
          default:
            break;
        }
        if (
          variant.failureKind === 'uncertain' ||
          uncertainBeforeSave.has(variant.socialAccountId)
        ) {
          return skip(
            'The last attempt may have been published. Check the account, then use Publish now for this account and confirm.',
          );
        }
        if (
          variant.status === 'scheduled' &&
          variant.scheduledAt !== null &&
          variant.scheduledAt.getTime() <= now.getTime()
        ) {
          return skip('This is already due and is being handled.');
        }
        const problems = schedulingProblems(platform, variant, media);
        if (problems.length > 0) return skip(...problems);

        const manual = publishModeOf({ platform, metaConnectionId }) === 'manual';
        tx.update(publicationVariants)
          .set({
            status: manual ? 'ready_to_post' : 'scheduled',
            scheduledAt: now,
            ...FRESH_ATTEMPT,
            updatedAt: now,
          })
          .where(eq(publicationVariants.id, variant.id))
          .run();
        return { ...base, outcome: manual ? 'ready_to_post' : 'publishing', reasons: [] };
      },
    );
  });
}

/**
 * Stops a scheduled variant from being published, or takes a post that was to be made by
 * hand off the ready list. Only works while it has not started.
 */
export function cancelVariant(db: Database, variantId: string, now = new Date()): void {
  const cancelled = db
    .update(publicationVariants)
    .set({ status: 'cancelled', nextAttemptAt: null, updatedAt: now })
    .where(
      and(
        eq(publicationVariants.id, variantId),
        inArray(publicationVariants.status, ['scheduled', 'ready_to_post']),
      ),
    )
    .returning({ id: publicationVariants.id })
    .all();
  if (cancelled.length === 0) {
    throw conflict('Only a scheduled post can be cancelled. This one is no longer scheduled.');
  }
}

// ---------- Posts made by hand ----------

/** The platform of a variant's account, or a 404 if the variant is gone. */
function platformOf(db: Database, variantId: string): Platform {
  const row = db
    .select({ platform: socialAccounts.platform })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .where(eq(publicationVariants.id, variantId))
    .get();
  if (row === undefined) throw new HttpError(404, 'not_found', 'Post not found.');
  return row.platform;
}

/**
 * Records that a person has posted a ready-to-post variant on the platform by hand. The
 * address of the post is optional. One guarded update, so a second click changes nothing.
 */
export function markPosted(
  db: Database,
  variantId: string,
  options: { readonly postUrl: string | null; readonly now?: Date },
): void {
  const now = options.now ?? new Date();
  const platform = platformOf(db, variantId);
  // Instagram is never posted by hand. A Facebook account can be, even if it has been linked
  // to a Page since the post became ready.
  if (!canPostByHand(platform)) {
    throw conflict('This account is published to by the app, not by hand.');
  }
  if (options.postUrl !== null) {
    const problem = platformUrlProblem(platform, options.postUrl);
    if (problem !== null) throw invalid([{ path: 'postUrl', message: problem }]);
  }
  const changed = db
    .update(publicationVariants)
    .set({
      status: 'published',
      publishedAt: now,
      externalUrl: options.postUrl,
      externalPostId: null,
      failureKind: null,
      failureReason: null,
      updatedAt: now,
    })
    .where(
      and(eq(publicationVariants.id, variantId), eq(publicationVariants.status, 'ready_to_post')),
    )
    .returning({ id: publicationVariants.id })
    .all();
  if (changed.length === 0) {
    throw conflict('This is not waiting to be posted. It may already be marked as posted.');
  }
}

/** Puts a variant marked as posted by mistake back on the ready-to-post list. */
export function undoPosted(db: Database, variantId: string, now = new Date()): void {
  if (!canPostByHand(platformOf(db, variantId))) {
    throw conflict('This account is published to by the app, not by hand.');
  }
  const changed = db
    .update(publicationVariants)
    .set({
      status: 'ready_to_post',
      publishedAt: null,
      externalUrl: null,
      externalPostId: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(publicationVariants.id, variantId),
        eq(publicationVariants.status, 'published'),
        // A post the app published itself has the platform's ID. It was not posted by hand.
        isNull(publicationVariants.externalPostId),
      ),
    )
    .returning({ id: publicationVariants.id })
    .all();
  if (changed.length === 0) throw conflict('This has not been marked as posted.');
}

/** What is waiting to be posted by hand in the given workspaces, oldest first. */
export function listReadyToPost(
  db: Database,
  storage: MediaStorage,
  workspaceIds: readonly string[],
): ReadyToPostItemDto[] {
  if (workspaceIds.length === 0) return [];
  return db
    .select({
      variantId: publicationVariants.id,
      postId: posts.id,
      workspaceId: publicationVariants.workspaceId,
      workspaceName: workspaces.name,
      workspaceTimezone: workspaces.timezone,
      brandId: brands.id,
      brandName: brands.name,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
      profileUrl: socialAccounts.profileUrl,
      title: posts.title,
      caption: publicationVariants.caption,
      scheduledAt: publicationVariants.scheduledAt,
      media: mediaAssets,
    })
    .from(publicationVariants)
    .innerJoin(posts, eq(posts.id, publicationVariants.postId))
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .innerJoin(brands, eq(brands.id, posts.brandId))
    .innerJoin(workspaces, eq(workspaces.id, publicationVariants.workspaceId))
    .leftJoin(mediaAssets, eq(mediaAssets.id, posts.mediaAssetId))
    .where(
      and(
        inArray(publicationVariants.workspaceId, [...workspaceIds]),
        eq(publicationVariants.status, 'ready_to_post'),
        inArray(socialAccounts.platform, [...MANUAL_PLATFORMS]),
      ),
    )
    .orderBy(asc(publicationVariants.scheduledAt), asc(publicationVariants.id))
    .all()
    .map((row) => ({
      variantId: row.variantId,
      postId: row.postId,
      workspaceId: row.workspaceId,
      workspaceName: row.workspaceName,
      workspaceTimezone: row.workspaceTimezone,
      brandId: row.brandId,
      brandName: row.brandName,
      platform: row.platform,
      handle: row.handle,
      profileUrl: row.profileUrl,
      title: row.title,
      caption: row.caption,
      // A variant only becomes ready from a scheduled time, so this is always set.
      scheduledAt: (row.scheduledAt ?? new Date(0)).toISOString(),
      image:
        row.media === null
          ? null
          : {
              url: storage.publicUrl(row.media.storageKey),
              filename: row.media.filename,
              width: row.media.width,
              height: row.media.height,
            },
    }));
}
