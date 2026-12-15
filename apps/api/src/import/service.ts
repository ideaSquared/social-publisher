import { and, eq, sql } from 'drizzle-orm';
import {
  CAROUSEL_MIN_IMAGES,
  PLATFORM_RULES,
  byHandFormatNotice,
  schedulingProblems,
  TIKTOK_BY_HAND_MESSAGE,
  videoByHandNotice,
  formatAccountName,
  formatIsByHand,
  isHeldForApproval,
  multiImageByHandNotice,
} from '@sp/contracts';
import type { ApprovalState, Platform, SavePostRequest } from '@sp/contracts';
import type { Database, MediaAsset, Post, PublicationVariant } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, invalid, isUniqueViolation, notFound } from '../http/errors.js';
import { assetProblem, findWorkspaceAssets } from '../media/post-media.js';
import { variantModeOf } from '../accounts/publish-mode.js';
import { videoFactsOf } from '../posts/problems.js';
import { savePostIn } from '../posts/service.js';
import { loadSlotSettings } from '../schedule/service.js';
import { contentHashOf } from './content-hash.js';
import { assertNotExternalKey } from './external-posts.js';
import { findOrCreateCampaign, matchVariants, resolveBrand } from './matching.js';
import type { VariantMatch } from './matching.js';
import type { ImportPostRequest } from './schema.js';

const { posts, publicationVariants, socialAccounts } = schema;

export type ImportOutcome = 'created' | 'updated' | 'unchanged' | 'reopened_for_approval';

export interface ImportVariantResult {
  readonly platform: Platform;
  /** The account chosen, as the app shows it ("@alpha", "Adopt Dont Shop"). Null when skipped. */
  readonly account: string | null;
  readonly status: 'imported' | 'skipped';
  /** Why it was skipped, such as "no TikTok account for Example". Null when imported. */
  readonly skipReason: string | null;
  /** The time worked out for it from the schedule settings (UTC, ISO 8601), or null. */
  readonly plannedAt: string | null;
  /** Problems with the caption or image against the platform's rules. They do not stop the import. */
  readonly warnings: readonly string[];
}

export interface ImportPostResponse {
  readonly outcome: ImportOutcome;
  /** The key from the path. */
  readonly key: string;
  readonly postId: string;
  /** Where to review the post in the web app. */
  readonly webPath: string;
  readonly approvalState: ApprovalState;
  /** True when the post was rejected and has now received new content. It stays rejected. */
  readonly newContentSinceRejection: boolean;
  /** One plain sentence saying what happened. */
  readonly message: string;
  readonly variants: readonly ImportVariantResult[];
  readonly warnings: readonly string[];
}

/** What the import API needs from the rest of the app. */
export interface ImportContext {
  readonly db: Database;
  readonly organisationId: string;
  readonly now: Date;
}

export const webPathOf = (post: { id: string }): string => `/posts/${post.id}`;

/** The imported post with this key in the organisation. Posts made in the composer have no key. */
export function findImportedPost(
  db: Database,
  organisationId: string,
  key: string,
): Post | undefined {
  return db
    .select()
    .from(posts)
    .where(
      and(eq(posts.organisationId, organisationId), sql`lower(${posts.importRef}) = lower(${key})`),
    )
    .get();
}

/** A variant in one of these states has reached, or may have reached, a platform. */
export function reachedPlatform(variant: PublicationVariant): string | null {
  switch (variant.status) {
    case 'published':
      return 'has already been published';
    case 'publishing':
      return 'is being published now';
    case 'deleted':
      return 'was published and then deleted from its platform';
    case 'failed':
      return variant.failureKind === 'uncertain'
        ? 'may have been published (the last attempt could not be confirmed)'
        : null;
    default:
      return null;
  }
}

function describeState(state: ApprovalState): string {
  return state === 'awaiting_approval'
    ? 'waiting for approval'
    : state === 'rejected'
      ? 'rejected'
      : state === 'approved'
        ? 'approved'
        : 'not held for approval';
}

/**
 * Creates or updates the post an import describes. See docs/IMPORT-API.md for the rules; in
 * short, by what the post with this key is now:
 *
 * - none: created, waiting for approval.
 * - same fingerprint as last time: nothing changes, whatever state it is in.
 * - waiting for approval, or rejected: updated in place (a rejected post stays rejected).
 * - approved, or scheduled without approval: updated and sent back to approval, its times cleared.
 * - any account published, publishing, uncertain or deleted from its platform: refused (409).
 * - made in the composer, with the same code: refused (409), and left alone.
 *
 * Everything is one transaction, so a refusal part-way leaves nothing behind.
 */
export function importPost(
  ctx: ImportContext,
  key: string,
  request: ImportPostRequest,
): { readonly status: 200 | 201; readonly response: ImportPostResponse } {
  const { db, organisationId, now } = ctx;
  const { brand, workspace } = resolveBrand(db, organisationId, request);
  const matches = matchVariants(db, brand, request.variants);
  const chosen = matches.filter((match) => match.account !== undefined);
  if (chosen.length === 0) {
    throw new HttpError(
      422,
      'validation_failed',
      'None of the variants has an account to go to, so nothing was imported.',
      matches.map((match) => ({
        path: `variants.${match.index}`,
        message: `skipped: ${match.skipReason ?? 'no account'}`,
      })),
    );
  }

  const requestedIds =
    request.mediaAssetIds !== undefined
      ? request.mediaAssetIds
      : request.mediaAssetId == null
        ? []
        : [request.mediaAssetId];
  const videoId = request.videoAssetId ?? null;
  const found = findWorkspaceAssets(db, workspace.id, [
    ...requestedIds,
    ...(videoId === null ? [] : [videoId]),
    ...(request.coverMediaAssetId == null ? [] : [request.coverMediaAssetId]),
  ]);
  const media: MediaAsset[] = [];
  requestedIds.forEach((assetId, index) => {
    const asset = found.get(assetId);
    const path = request.mediaAssetIds === undefined ? 'mediaAssetId' : `mediaAssetIds.${index}`;
    if (asset === undefined) {
      throw invalid([
        {
          path,
          message: `That image is not in the ${workspace.name} workspace. Upload it with this brand.`,
        },
      ]);
    }
    // The image fields never take a video (decision 206).
    const problem = assetProblem(asset, 'image');
    if (problem !== null) throw invalid([{ path, message: problem }]);
    media.push(asset);
  });
  let video: MediaAsset | null = null;
  let cover: MediaAsset | null = null;
  if (videoId !== null) {
    video = found.get(videoId) ?? null;
    if (video === null) {
      throw invalid([
        {
          path: 'videoAssetId',
          message: `That video is not in the ${workspace.name} workspace. Upload it with this brand.`,
        },
      ]);
    }
    const videoProblem = assetProblem(video, 'video');
    if (videoProblem !== null) throw invalid([{ path: 'videoAssetId', message: videoProblem }]);
    const coverId =
      request.coverMediaAssetId === undefined ? video.coverMediaAssetId : request.coverMediaAssetId;
    if (coverId !== null) {
      cover =
        found.get(coverId) ?? findWorkspaceAssets(db, workspace.id, [coverId]).get(coverId) ?? null;
      const coverProblem = assetProblem(cover ?? undefined, 'image');
      if (cover === null || coverProblem !== null) {
        throw invalid([
          {
            path: 'coverMediaAssetId',
            message: coverProblem ?? `That cover is not in the ${workspace.name} workspace.`,
          },
        ]);
      }
    }
  }

  const format = request.format ?? null;
  const hash = contentHashOf({
    brandId: brand.id,
    campaign: request.campaign ?? null,
    title: request.title,
    format,
    pillar: request.pillar ?? '',
    checkNotes: request.checkNotes ?? '',
    link: request.link ?? null,
    plannedWeek: request.plannedWeek ?? null,
    plannedWeekday: request.plannedWeekday ?? null,
    plannedDate: request.plannedDate ?? null,
    images: media.map((asset) => asset.sha256 ?? `id:${asset.id}`),
    video:
      video === null
        ? null
        : {
            sha256: video.sha256 ?? `id:${video.id}`,
            cover: cover === null ? null : (cover.sha256 ?? `id:${cover.id}`),
          },
    variants: matches.map((match) => ({
      platform: match.platform,
      accountId: match.account?.id ?? null,
      caption: match.caption,
    })),
  });

  const existing = findImportedPost(db, organisationId, key);
  if (existing === undefined) {
    assertNotExternalKey(db, organisationId, key);
    const clash = db
      .select({ id: posts.id })
      .from(posts)
      .where(
        and(
          eq(posts.organisationId, organisationId),
          sql`lower(${posts.postCode}) = lower(${key})`,
        ),
      )
      .get();
    if (clash !== undefined) {
      throw conflict(
        `A post that was not imported already uses the code ${key}, so it was left alone. Use a different key, or change the code on that post.`,
      );
    }
  }

  let outcome: ImportOutcome;
  let before: ApprovalState = 'awaiting_approval';
  let previousVariants: PublicationVariant[] = [];
  if (existing === undefined) {
    outcome = 'created';
  } else {
    before = existing.approvalState;
    if (existing.brandId !== brand.id) {
      throw conflict(
        `The post ${key} belongs to a different brand. Delete it first if the brand has changed.`,
      );
    }
    previousVariants = db
      .select()
      .from(publicationVariants)
      .where(eq(publicationVariants.postId, existing.id))
      .all();
    if (existing.contentHash === hash) {
      outcome = 'unchanged';
    } else {
      for (const variant of previousVariants) {
        const reason = reachedPlatform(variant);
        if (reason !== null) {
          throw conflict(
            `The post ${key} was not changed, because one of its accounts ${reason}. Changes to a post that has gone out must be made by hand.`,
          );
        }
      }
      outcome =
        before === 'awaiting_approval' || before === 'rejected'
          ? 'updated'
          : 'reopened_for_approval';
    }
  }

  let post: Post;
  if (existing !== undefined && outcome === 'unchanged') {
    post = existing;
  } else {
    const keepTimes = outcome === 'updated';
    const manualTimes = new Map(
      previousVariants
        .filter((variant) => variant.plannedAtSource === 'manual' && variant.plannedAt !== null)
        .map((variant) => [variant.socialAccountId, variant.plannedAt?.toISOString() ?? null]),
    );
    const saveBody: SavePostRequest = {
      brandId: brand.id,
      title: request.title,
      ...(video === null
        ? { mediaAssetIds: media.map((asset) => asset.id) }
        : { videoAssetId: video.id, coverMediaAssetId: cover?.id ?? null }),
      variants: chosen.flatMap((match) =>
        match.account === undefined
          ? []
          : [
              {
                socialAccountId: match.account.id,
                caption: match.caption,
                // A time typed by hand in the approval page is kept when only the words change.
                scheduledAt: keepTimes ? (manualTimes.get(match.account.id) ?? null) : null,
              },
            ],
      ),
      postCode: existing === undefined ? key : undefined,
      pillar: request.pillar ?? '',
      format,
      checkNotes: request.checkNotes ?? '',
      link: request.link ?? null,
      plannedWeek: request.plannedWeek ?? null,
      plannedWeekday: request.plannedWeekday ?? null,
      plannedDate: request.plannedDate ?? null,
      // A rejected post stays rejected: leaving this out keeps its state and its reason.
      holdForApproval: before === 'rejected' && outcome === 'updated' ? undefined : true,
    };
    try {
      post = db.transaction((tx) => {
        const campaign =
          request.campaign == null ? null : findOrCreateCampaign(tx, brand, request.campaign);
        const saved = savePostIn(
          tx,
          { ...saveBody, campaignId: campaign?.id ?? null },
          { workspaceId: workspace.id, userId: null, existing, now },
        );
        return tx
          .update(posts)
          .set({
            source: 'import',
            importRef: existing?.importRef ?? key,
            contentHash: hash,
            lastImportedAt: now,
          })
          .where(eq(posts.id, saved.id))
          .returning()
          .get();
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflict(`The key ${key} could not be used, because another post already has it.`);
      }
      throw error;
    }
  }

  // ----- What happened, for the caller -----
  const stored = db
    .select({ variant: publicationVariants, platform: socialAccounts.platform })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .where(eq(publicationVariants.postId, post.id))
    .all();
  const plannedBy = new Map(stored.map((row) => [row.variant.socialAccountId, row.variant]));

  const variants = matches.map((match: VariantMatch): ImportVariantResult => {
    const account = match.account;
    if (account === undefined) {
      return {
        platform: match.platform,
        account: null,
        status: 'skipped',
        skipReason: match.skipReason,
        plannedAt: null,
        warnings: [],
      };
    }
    return {
      platform: match.platform,
      account: formatAccountName(match.platform, account.handle),
      status: 'imported',
      skipReason: null,
      plannedAt: plannedBy.get(account.id)?.plannedAt?.toISOString() ?? null,
      warnings: [
        ...schedulingProblems(match.platform, { caption: match.caption }, media, format, {
          video: video === null ? null : videoFactsOf(video),
          publishMode: variantModeOf(account, format, media.length, null, video !== null),
        }),
        ...(video !== null && !PLATFORM_RULES[match.platform].videoPublishing
          ? [videoByHandNotice(match.platform)]
          : []),
        ...(video !== null &&
        match.platform === 'tiktok' &&
        variantModeOf(account, format, media.length, null, true) === 'manual'
          ? [TIKTOK_BY_HAND_MESSAGE]
          : []),
        ...(media.length >= CAROUSEL_MIN_IMAGES &&
        !PLATFORM_RULES[match.platform].multiImagePublishing
          ? [multiImageByHandNotice(match.platform)]
          : []),
      ],
    };
  });

  const warnings: string[] = [];
  const settings = loadSlotSettings(db, workspace.id);
  if (settings === null) {
    warnings.push(
      `No schedule settings are saved for the ${workspace.name} workspace, so no times were worked out. Save the settings for that workspace in the app.`,
    );
  } else if (
    (post.plannedWeek === null || post.plannedWeekday === null) &&
    post.plannedDate === null
  ) {
    warnings.push(
      'No planned slot (week and weekday, or date) was sent, so no times were worked out.',
    );
  }
  if (video === null && formatIsByHand(format, media.length)) {
    warnings.push(
      `The format is ${format}. ${byHandFormatNotice(format)} The caption and time are only a reminder.`,
    );
  }

  const newContent =
    post.approvalState === 'rejected' && (outcome === 'updated' || outcome === 'unchanged')
      ? post.lastImportedAt !== null &&
        post.approvalDecidedAt !== null &&
        post.lastImportedAt.getTime() > post.approvalDecidedAt.getTime()
      : false;

  const message = ((): string => {
    const state = describeState(post.approvalState);
    switch (outcome) {
      case 'created':
        return `Created. The post is ${state}.`;
      case 'unchanged':
        return `Nothing changed. The post is ${state}.`;
      case 'updated':
        return post.approvalState === 'rejected'
          ? 'Updated with the new content. The post is still rejected: the owner has to reopen it for approval.'
          : 'Updated. The post is still waiting for approval.';
      case 'reopened_for_approval':
        return `The content changed after the post was ${describeState(before)}. It is waiting for approval again, and its times were cleared.`;
    }
  })();

  return {
    status: outcome === 'created' ? 201 : 200,
    response: {
      outcome,
      key,
      postId: post.id,
      webPath: webPathOf(post),
      approvalState: post.approvalState,
      newContentSinceRejection: newContent,
      message,
      variants,
      warnings,
    },
  };
}

export interface ImportedVariantState {
  readonly platform: Platform;
  readonly account: string;
  readonly status: PublicationVariant['status'];
  readonly plannedAt: string | null;
  readonly scheduledAt: string | null;
  readonly publishedAt: string | null;
  /** The post's address on its platform, once published and when the platform gave one. */
  readonly publishedUrl: string | null;
}

export interface ImportedPostState {
  readonly key: string;
  readonly postId: string;
  readonly webPath: string;
  readonly approvalState: ApprovalState;
  readonly lastImportedAt: string | null;
  readonly newContentSinceRejection: boolean;
  readonly variants: readonly ImportedVariantState[];
}

/** What the generator may read back about a post it imported. */
export function readImportedPost(db: Database, post: Post, key: string): ImportedPostState {
  const rows = db
    .select({
      variant: publicationVariants,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .where(eq(publicationVariants.postId, post.id))
    .orderBy(socialAccounts.platform, socialAccounts.handle)
    .all();
  return {
    key,
    postId: post.id,
    webPath: webPathOf(post),
    approvalState: post.approvalState,
    lastImportedAt: post.lastImportedAt?.toISOString() ?? null,
    newContentSinceRejection:
      post.approvalState === 'rejected' &&
      post.lastImportedAt !== null &&
      post.approvalDecidedAt !== null &&
      post.lastImportedAt.getTime() > post.approvalDecidedAt.getTime(),
    variants: rows.map(({ variant, platform, handle }) => ({
      platform,
      account: formatAccountName(platform, handle),
      status: variant.status,
      plannedAt: variant.plannedAt?.toISOString() ?? null,
      scheduledAt: variant.scheduledAt?.toISOString() ?? null,
      publishedAt: variant.publishedAt?.toISOString() ?? null,
      publishedUrl: variant.status === 'published' ? variant.externalUrl : null,
    })),
  };
}

/**
 * Removes an imported post the owner has not approved and nothing has been scheduled for.
 * Anything else is a 409 with the reason: withdrawing a post that is scheduled or published is
 * the owner's decision, made in the app.
 */
export function deleteImportedPost(db: Database, post: Post, key: string): void {
  if (post.approvalState === 'approved') {
    throw conflict(`The post ${key} has been approved, so it can only be removed in the app.`);
  }
  const variants = db
    .select()
    .from(publicationVariants)
    .where(eq(publicationVariants.postId, post.id))
    .all();
  const inUse = variants.find((variant) => !['draft', 'cancelled'].includes(variant.status));
  if (inUse !== undefined) {
    throw conflict(
      `The post ${key} has an account that is ${inUse.status.replace('_', ' ')}, so it can only be removed in the app.`,
    );
  }
  if (!isHeldForApproval(post.approvalState) && variants.some((v) => v.scheduledAt !== null)) {
    throw conflict(`The post ${key} has a scheduled time, so it can only be removed in the app.`);
  }
  const removed = db.delete(posts).where(eq(posts.id, post.id)).returning({ id: posts.id }).all();
  if (removed.length === 0) throw notFound('No post has that key.');
}
