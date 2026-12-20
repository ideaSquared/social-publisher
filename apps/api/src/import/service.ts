import { and, asc, eq, exists, gt, gte, inArray, notExists, or, sql } from 'drizzle-orm';
import {
  CAROUSEL_MIN_IMAGES,
  PLATFORM_RULES,
  describePlannedSlot,
  formatDay,
  plannedSlotOf,
  utcToZonedDate,
  byHandFormatNotice,
  schedulingProblems,
  TIKTOK_BY_HAND_MESSAGE,
  videoByHandNotice,
  formatAccountName,
  formatIsByHand,
  isHeldForApproval,
  multiImageByHandNotice,
} from '@sp/contracts';
import type { ApprovalState, Platform, PostKind, SavePostRequest } from '@sp/contracts';
import type { Database, MediaAsset, Post, PublicationVariant } from '../db/index.js';
import { accountGoneOut } from '../posts/deletion-requests.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, invalid, isUniqueViolation, notFound } from '../http/errors.js';
import { assetProblem, findWorkspaceAssets } from '../media/post-media.js';
import { variantModeOf } from '../accounts/publish-mode.js';
import { videoFactsOf } from '../posts/problems.js';
import { FRESH_ATTEMPT, isPostedByHand, savePostIn } from '../posts/service.js';
import { loadPlanCalendar, plannedDayOf, recalculatePostTimes } from '../schedule/service.js';
import { contentHashOf } from './content-hash.js';
import type { HashedContent } from './content-hash.js';
import { resolveHandledOutside } from './handled.js';
import { assertNotExternalKey } from './external-posts.js';
import { findOrCreateCampaign, matchVariants, resolveBrand } from './matching.js';
import type { VariantMatch } from './matching.js';
import type { ImportPostListQuery, ImportPostRequest } from './schema.js';

const { brands, drafts, posts, publicationVariants, socialAccounts } = schema;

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
  /**
   * When the account was, or will be, posted on the platform itself (UTC, ISO 8601), if it is
   * recorded as handled outside the app. The app never posts it. Null otherwise.
   */
  readonly handledOutsideAt: string | null;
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
  /** `trend` for a post that is posted by hand from the Trends page. */
  readonly kind: PostKind;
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

/**
 * The push as it is meant when it is the post built from a trend draft: a post's key is its
 * draft's key, so a push for the key of a draft whose kind is `trend` is a trend. Only when the
 * push leaves `kind` out (a builder from before trend drafts); the sound and the use-by date it
 * leaves out come from the draft too. A push that sends `kind` is taken as it is, and a standard
 * draft changes nothing, so the owner's own switch of a post to a trend is never undone here.
 * A builder that sends the draft's fields itself gives the same request, and so the same hash.
 */
export function withDraftTrend(
  db: Database,
  organisationId: string,
  key: string,
  request: ImportPostRequest,
): ImportPostRequest {
  if (request.kind !== undefined) return request;
  const draft = db
    .select({ kind: drafts.kind, trendSound: drafts.trendSound, trendUseBy: drafts.trendUseBy })
    .from(drafts)
    .where(
      and(eq(drafts.organisationId, organisationId), sql`lower(${drafts.key}) = lower(${key})`),
    )
    .get();
  if (draft === undefined || draft.kind !== 'trend') return request;
  return {
    ...request,
    kind: 'trend',
    trendSound: request.trendSound === undefined ? draft.trendSound : request.trendSound,
    trendUseBy: request.trendUseBy === undefined ? draft.trendUseBy : request.trendUseBy,
  };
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
 * True when a push differs from the last one only in how its planned slot is written, and the
 * post had no planned day in the app or the same day: a week and weekday the workspace could not
 * turn into a date (no week 1 saved) that now arrives as a date, or the date the week and weekday
 * already fell on. That gives the post its day; it is not new content, so an approved post stays
 * approved, its times are kept, and a published one is not refused.
 *
 * "Only the slot" is checked by hashing the push with the slot the post holds now: it matches the
 * fingerprint only when everything else is what was sent last time and the owner has not changed
 * the slot in the app since. Moving the post to another day is a change, as before.
 */
function onlyTheDayIsNew(
  existing: Post,
  content: HashedContent,
  calendar: ReturnType<typeof loadPlanCalendar>,
  newDay: string | null,
): boolean {
  if (newDay === null || existing.contentHash === null) return false;
  const withStoredSlot = contentHashOf({
    ...content,
    plannedWeek: existing.plannedWeek,
    plannedWeekday: existing.plannedWeekday,
    plannedDate: existing.plannedDate,
  });
  if (withStoredSlot !== existing.contentHash) return false;
  const oldDay = plannedDayOf(existing, calendar);
  return oldDay === null || oldDay === newDay;
}

/**
 * Creates or updates the post an import describes. See docs/IMPORT-API.md for the rules; in
 * short, by what the post with this key is now:
 *
 * - none: created, waiting for approval.
 * - same fingerprint as last time: nothing changes, whatever state it is in.
 * - waiting for approval, or rejected: updated in place (a rejected post stays rejected).
 * - approved, or scheduled without approval: updated and sent back to approval, its times cleared.
 * - any account published, publishing, uncertain or deleted from its platform: refused (409),
 *   except one the owner posted by hand while other accounts are still to go out.
 * - an account scheduled outside the app for a time still ahead, which the app can post itself and
 *   the push does not list: taken back, waiting for approval (decision 314).
 * - made in the composer, with the same code: refused (409), and left alone.
 *
 * A push for the key of a trend draft that leaves `kind` out is a trend (`withDraftTrend`).
 *
 * Everything is one transaction, so a refusal part-way leaves nothing behind.
 */
export function importPost(
  ctx: ImportContext,
  key: string,
  pushed: ImportPostRequest,
): { readonly status: 200 | 201; readonly response: ImportPostResponse } {
  const { db, organisationId, now } = ctx;
  const request = withDraftTrend(db, organisationId, key, pushed);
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

  const handled = resolveHandledOutside(request, matches);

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
  const slot = {
    plannedWeek: request.plannedWeek ?? null,
    plannedWeekday: request.plannedWeekday ?? null,
    plannedDate: request.plannedDate ?? null,
  };
  const hashed: HashedContent = {
    brandId: brand.id,
    campaign: request.campaign ?? null,
    title: request.title,
    format,
    pillar: request.pillar ?? '',
    checkNotes: request.checkNotes ?? '',
    link: request.link ?? null,
    ...slot,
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
      youtube: match.youtube,
    })),
    handledOutside: handled.hashEntries,
    trend: { kind: request.kind, sound: request.trendSound, useBy: request.trendUseBy },
  };
  const hash = contentHashOf(hashed);
  const calendar = loadPlanCalendar(db, workspace.id);
  const newDay = plannedDayOf(slot, calendar);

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

  // A push that leaves `kind` out keeps the post's kind, so the owner's switch is not undone.
  const trend = (request.kind ?? existing?.kind ?? 'standard') === 'trend';

  let outcome: ImportOutcome;
  /** True when the push only gives the post its planned day (decision 273): nothing else changes. */
  let dayOnly = false;
  let before: ApprovalState = 'awaiting_approval';
  let previousVariants: PublicationVariant[] = [];
  /** Accounts scheduled outside the app that this push gives back to the app (decision 314). */
  let takenBack: PublicationVariant[] = [];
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
    const publishedByApp = previousVariants.some(
      (variant) =>
        !variant.handledOutside && !isPostedByHand(variant) && reachedPlatform(variant) !== null,
    );
    if (!trend && !publishedByApp) {
      takenBack = previousVariants.filter((variant) => {
        const account = chosen.find((m) => m.account?.id === variant.socialAccountId)?.account;
        return (
          account !== undefined &&
          variant.handledOutside &&
          variant.status === 'published' &&
          variant.publishedAt !== null &&
          variant.publishedAt.getTime() > now.getTime() &&
          !handled.targets.has(account.id) &&
          variantModeOf(account, format, media.length, null, video !== null) === 'automatic'
        );
      });
    }
    if (existing.contentHash === hash && takenBack.length === 0) {
      outcome = 'unchanged';
    } else if (takenBack.length === 0 && onlyTheDayIsNew(existing, hashed, calendar, newDay)) {
      outcome = 'updated';
      dayOnly = true;
    } else {
      // An account the sender wants recorded as handled outside the app may be moved there only
      // while the app has not published it, and has not been told it may have.
      for (const target of handled.targets.values()) {
        const previous = previousVariants.find((v) => v.socialAccountId === target.accountId);
        if (previous === undefined || previous.handledOutside) continue;
        const reason = reachedPlatform(previous);
        if (reason !== null) {
          const label = PLATFORM_RULES[target.platform].label;
          throw conflict(
            `The post ${key} was not changed, because its ${label} account ${reason}, so it cannot be recorded as handled outside the app. If it was posted by hand outside the app, leave ${label} out of handledOutside.`,
          );
        }
      }
      // An account the owner posted by hand is a finished record. It does not stop new content for
      // the accounts that are still to go out; with none left, the post has gone out.
      const someStillToGo = chosen.some((match) => {
        const previous = previousVariants.find((v) => v.socialAccountId === match.account?.id);
        return (
          previous === undefined ||
          takenBack.includes(previous) ||
          reachedPlatform(previous) === null
        );
      });
      for (const variant of previousVariants) {
        // An account recorded as handled outside the app is not one the app published.
        if (variant.handledOutside) continue;
        if (!trend && someStillToGo && isPostedByHand(variant)) continue;
        const reason = reachedPlatform(variant);
        if (reason !== null) {
          throw conflict(
            `The post ${key} was not changed, because one of its accounts ${reason}. Changes to a post that has gone out must be made by hand.`,
          );
        }
      }
      outcome =
        trend || before === 'awaiting_approval' || before === 'rejected'
          ? 'updated'
          : 'reopened_for_approval';
    }
  }

  let post: Post;
  if (existing !== undefined && outcome === 'unchanged') {
    post = existing;
  } else if (existing !== undefined && dayOnly) {
    // Only the planned day is new: record it and the fingerprint. The approval, the accounts, their
    // times and lastImportedAt stay as they are; a post waiting for approval gets its times now.
    post = db.transaction((tx) => {
      const saved = tx
        .update(posts)
        .set({ ...slot, contentHash: hash })
        .where(eq(posts.id, existing.id))
        .returning()
        .get();
      recalculatePostTimes(tx, saved.id, now);
      return saved;
    });
  } else {
    const keepTimes = outcome === 'updated';
    const manualTimes = new Map(
      previousVariants
        .filter((variant) => variant.plannedAtSource === 'manual' && variant.plannedAt !== null)
        .map((variant) => [variant.socialAccountId, variant.plannedAt?.toISOString() ?? null]),
    );
    const previousByAccount = new Map(
      previousVariants.map((v) => [
        v.socialAccountId,
        takenBack.includes(v) ? { ...v, handledOutside: false, status: 'draft' as const } : v,
      ]),
    );
    /** A record of a post that is out already: the save leaves it as it is. */
    const recordOf = (accountId: string): PublicationVariant | undefined => {
      const previous = previousByAccount.get(accountId);
      return previous !== undefined && (previous.handledOutside || isPostedByHand(previous))
        ? previous
        : undefined;
    };
    const isHandled = (accountId: string): boolean =>
      handled.targets.has(accountId) || previousByAccount.get(accountId)?.handledOutside === true;
    const allHandled = chosen.every(
      (match) => match.account !== undefined && isHandled(match.account.id),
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
                // An account handled outside the app, or posted by hand, is a record, not
                // content: the save leaves it as it is (the caption of one handled outside is
                // brought up to date below).
                caption: recordOf(match.account.id)?.caption ?? match.caption,
                ...(match.youtube === undefined ? {} : { youtube: match.youtube }),
                // A time typed by hand in the approval page is kept when only the words change.
                scheduledAt:
                  recordOf(match.account.id)?.scheduledAt?.toISOString() ??
                  (keepTimes ? (manualTimes.get(match.account.id) ?? null) : null),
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
      // A post whose every account is handled outside the app has nothing to approve, and nor
      // has a trend (the save ignores this for one).
      holdForApproval: allHandled
        ? false
        : before === 'rejected' && outcome === 'updated'
          ? undefined
          : true,
      ...(request.kind === undefined ? {} : { kind: request.kind }),
      ...(request.trendSound === undefined ? {} : { trendSound: request.trendSound }),
      ...(request.trendUseBy === undefined ? {} : { trendUseBy: request.trendUseBy }),
    };
    try {
      post = db.transaction((tx) => {
        const campaign =
          request.campaign == null ? null : findOrCreateCampaign(tx, brand, request.campaign);
        for (const variant of takenBack) {
          tx.update(publicationVariants)
            .set({ status: 'draft', handledOutside: false, publishedAt: null, updatedAt: now })
            .where(eq(publicationVariants.id, variant.id))
            .run();
        }
        const saved = savePostIn(
          tx,
          { ...saveBody, campaignId: campaign?.id ?? null },
          { workspaceId: workspace.id, userId: null, existing, now, byHandIsRecord: !trend },
        );
        // Record the accounts that were handled outside the app. The app never publishes them:
        // status `published` with no platform ID is the by-hand "posted" record, and the flag
        // keeps it by hand and lets "Undo" send it back to approval.
        for (const target of handled.targets.values()) {
          const previous = previousByAccount.get(target.accountId);
          if (previous?.handledOutside === true && previous.status === 'deleted') continue;
          const caption = chosen.find((match) => match.account?.id === target.accountId)?.caption;
          tx.update(publicationVariants)
            .set({
              status: 'published',
              handledOutside: true,
              publishedAt: target.at,
              scheduledAt: null,
              plannedAt: null,
              plannedAtSource: null,
              externalPostId: null,
              externalUrl: null,
              ...(caption === undefined ? {} : { caption }),
              ...FRESH_ATTEMPT,
              updatedAt: now,
            })
            .where(
              and(
                eq(publicationVariants.postId, saved.id),
                eq(publicationVariants.socialAccountId, target.accountId),
              ),
            )
            .run();
        }
        return tx
          .update(posts)
          .set({
            source: 'import',
            importRef: existing?.importRef ?? key,
            contentHash: hash,
            lastImportedAt: now,
            // New content means the post is wanted again.
            deletionRequestedAt: null,
            ...(allHandled
              ? {
                  approvalState: 'not_needed' as const,
                  approvalDecidedBy: null,
                  approvalDecidedAt: null,
                  approvalNote: null,
                }
              : {}),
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
        handledOutsideAt: null,
        warnings: [],
      };
    }
    const row = plannedBy.get(account.id);
    if (row?.handledOutside === true) {
      return {
        platform: match.platform,
        account: formatAccountName(match.platform, account.handle),
        status: 'imported',
        skipReason: null,
        plannedAt: null,
        handledOutsideAt: row.publishedAt?.toISOString() ?? null,
        warnings: [],
      };
    }
    return {
      platform: match.platform,
      account: formatAccountName(match.platform, account.handle),
      status: 'imported',
      skipReason: null,
      plannedAt: row?.plannedAt?.toISOString() ?? null,
      handledOutsideAt: null,
      warnings: [
        ...schedulingProblems(match.platform, { caption: match.caption }, media, format, {
          video: video === null ? null : videoFactsOf(video),
          publishMode: variantModeOf(account, format, media.length, null, video !== null),
        }),
        ...(video !== null &&
        (!PLATFORM_RULES[match.platform].videoPublishing ||
          (match.platform === 'linkedin' &&
            variantModeOf(account, format, media.length, null, true) === 'manual'))
          ? [videoByHandNotice(match.platform)]
          : []),
        ...(video !== null &&
        match.platform === 'tiktok' &&
        variantModeOf(account, format, media.length, null, true) === 'manual'
          ? [TIKTOK_BY_HAND_MESSAGE]
          : []),
        ...(media.length >= CAROUSEL_MIN_IMAGES &&
        (!PLATFORM_RULES[match.platform].multiImagePublishing ||
          // LinkedIn is sent several images only once the account is linked to a page.
          (match.platform === 'linkedin' &&
            variantModeOf(account, format, media.length, null, false) === 'manual'))
          ? [multiImageByHandNotice(match.platform)]
          : []),
      ],
    };
  });

  const warnings: string[] = [...handled.warnings];
  const handledCount = stored.filter((row) => row.variant.handledOutside).length;
  const everyAccountHandled = stored.length > 0 && handledCount === stored.length;
  const plannedSlot = plannedSlotOf(post);
  const plannedDay = plannedDayOf(post, calendar);
  if (everyAccountHandled || post.kind === 'trend') {
    // Nothing is planned for a post the app will not post, so no schedule advice applies.
  } else if (plannedSlot === null) {
    warnings.push(
      'No planned slot (week and weekday, or date) was sent, so no times were worked out.',
    );
  } else if (plannedDay === null) {
    // A week and weekday have no date until week 1 is set. A date needs no settings: its times
    // come from the workspace's posting times, saved or default.
    warnings.push(
      `The post is planned for ${describePlannedSlot(plannedSlot)}, but the ${workspace.name} workspace has no week 1 saved, so no times were worked out. Send plannedDate instead, or save week 1 in the workspace's schedule settings.`,
    );
  } else if (plannedDay < utcToZonedDate(now, workspace.timezone)) {
    warnings.push(
      `The planned day, ${formatDay(plannedDay, true)}, is in the past, so no times were worked out. The owner chooses a time when approving.`,
    );
  }
  if (
    video === null &&
    !everyAccountHandled &&
    post.kind !== 'trend' &&
    formatIsByHand(format, media.length)
  ) {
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

  const takenBackNote =
    takenBack.length === 0
      ? ''
      : ` ${[
          ...new Set(
            stored
              .filter((row) => takenBack.some((variant) => variant.id === row.variant.id))
              .map((row) => PLATFORM_RULES[row.platform].label),
          ),
        ].join(
          ' and ',
        )} had been scheduled outside the app; once approved, the app posts there instead. Delete any copy still scheduled on the platform first, or it goes out twice.`;
  const outsideNote = ((): string => {
    if (handledCount === 0) return '';
    if (everyAccountHandled) {
      return handledCount === 1
        ? ' Its account is recorded as handled outside the app, so the post needs no approval and the app will not post it.'
        : ` All ${handledCount} accounts are recorded as handled outside the app, so the post needs no approval and the app will not post it.`;
    }
    return ` ${handledCount} of its ${stored.length} accounts ${handledCount === 1 ? 'is' : 'are'} recorded as handled outside the app and will not be posted by it; the rest wait for approval.`;
  })();
  const message = ((): string => {
    const state = describeState(post.approvalState);
    if (post.kind === 'trend') {
      const trendNote =
        'It is a trend: it needs no approval and the app does not post it. Someone posts it by hand from Trends.';
      return outcome === 'created'
        ? `Created. ${trendNote}`
        : outcome === 'unchanged'
          ? `Nothing changed. ${trendNote}`
          : `Updated. ${trendNote}`;
    }
    switch (outcome) {
      case 'created':
        return everyAccountHandled ? 'Created.' : `Created. The post is ${state}.`;
      case 'unchanged':
        return everyAccountHandled ? 'Nothing changed.' : `Nothing changed. The post is ${state}.`;
      case 'updated':
        if (dayOnly) {
          return `Planned for ${formatDay(plannedDay ?? '', true)}. Nothing else changed, so the post is still ${describeState(post.approvalState)} and keeps its times.`;
        }
        return post.approvalState === 'rejected'
          ? 'Updated with the new content. The post is still rejected: the owner has to reopen it for approval.'
          : post.approvalState === 'awaiting_approval'
            ? 'Updated. The post is still waiting for approval.'
            : 'Updated.';
      case 'reopened_for_approval':
        if (post.approvalState === 'not_needed') {
          return `The content changed after the post was ${describeState(before)}. Its times were cleared.`;
        }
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
      kind: post.kind,
      newContentSinceRejection: newContent,
      message: `${message}${takenBackNote}${outsideNote}`,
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
  /** True when the account is recorded as handled outside the app: `publishedAt` is its time. */
  readonly handledOutside: boolean;
}

export interface ImportedPostState {
  readonly key: string;
  readonly postId: string;
  readonly webPath: string;
  readonly approvalState: ApprovalState;
  readonly kind: PostKind;
  readonly trendSound: string | null;
  readonly trendUseBy: string | null;
  readonly lastImportedAt: string | null;
  /** Set while a deletion this key asked for waits for a person to confirm it. */
  readonly deletionRequestedAt: string | null;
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
    kind: post.kind,
    trendSound: post.trendSound,
    trendUseBy: post.trendUseBy,
    lastImportedAt: post.lastImportedAt?.toISOString() ?? null,
    deletionRequestedAt: post.deletionRequestedAt?.toISOString() ?? null,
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
      handledOutside: variant.handledOutside,
    })),
  };
}

/**
 * Withdraws an imported post.
 *
 * - Not approved and nothing scheduled: deleted.
 * - Approved, scheduled or ready to post: a key cannot undo the owner's decision by itself, so
 *   this only records the request. The post stays as it is until a person confirms the deletion on
 *   Needs approval (`decideDeletion`). Asking again keeps the first request.
 * - Any account that has gone out, may have, or failed: a 409. That is for the owner, in the app.
 */
export function withdrawImportedPost(
  db: Database,
  post: Post,
  key: string,
  now: Date,
): 'deleted' | 'deletion_requested' {
  const variants = db
    .select()
    .from(publicationVariants)
    .where(eq(publicationVariants.postId, post.id))
    .all();
  const goneOut = accountGoneOut(variants);
  if (goneOut !== undefined) {
    throw conflict(
      `The post ${key} has an account that is ${goneOut.status.replace('_', ' ')}, so it can only be removed in the app.`,
    );
  }
  const needsPerson =
    post.approvalState === 'approved' ||
    variants.some((v) => !v.handledOutside && ['scheduled', 'ready_to_post'].includes(v.status)) ||
    (!isHeldForApproval(post.approvalState) && variants.some((v) => v.scheduledAt !== null));
  if (needsPerson) {
    if (post.deletionRequestedAt === null) {
      db.update(posts).set({ deletionRequestedAt: now }).where(eq(posts.id, post.id)).run();
    }
    return 'deletion_requested';
  }
  const removed = db.delete(posts).where(eq(posts.id, post.id)).returning({ id: posts.id }).all();
  if (removed.length === 0) throw notFound('No post has that key.');
  return 'deleted';
}

export interface ImportedPostListItem extends ImportedPostState {
  readonly brand: string;
  readonly title: string;
}

export interface ImportedPostList {
  readonly posts: readonly ImportedPostListItem[];
  readonly nextCursor: string | null;
}

const encodeCursor = (createdAt: Date, key: string): string =>
  btoa(JSON.stringify([createdAt.getTime(), key]))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

function decodeCursor(cursor: string): { createdAt: Date; key: string } {
  try {
    const parsed: unknown = JSON.parse(atob(cursor.replaceAll('-', '+').replaceAll('_', '/')));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'number' &&
      Number.isFinite(parsed[0]) &&
      typeof parsed[1] === 'string'
    ) {
      return { createdAt: new Date(parsed[0]), key: parsed[1] };
    }
  } catch {
    // Falls through to the refusal below.
  }
  throw invalid([
    { path: 'cursor', message: 'That cursor is not valid. Use a nextCursor as given.' },
  ]);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The organisation's imported posts, metadata only (no caption, notes or media), by creation time
 * then key. Read only. A page is `limit` posts; `nextCursor` is set when there are more.
 */
export function listImportedPosts(
  db: Database,
  organisationId: string,
  query: ImportPostListQuery,
): ImportedPostList {
  const brandId =
    query.brand === undefined
      ? undefined
      : resolveBrand(
          db,
          organisationId,
          UUID.test(query.brand) ? { brandId: query.brand.toLowerCase() } : { brand: query.brand },
        ).brand.id;
  const variantsOf = (...conditions: (ReturnType<typeof eq> | undefined)[]) =>
    db
      .select({ one: sql`1` })
      .from(publicationVariants)
      .where(and(eq(publicationVariants.postId, posts.id), ...conditions));
  const since = query.updatedSince === undefined ? undefined : new Date(query.updatedSince);
  const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);

  const rows = db
    .select({ post: posts, brandName: brands.name })
    .from(posts)
    .innerJoin(brands, eq(brands.id, posts.brandId))
    .where(
      and(
        eq(posts.organisationId, organisationId),
        sql`${posts.importRef} is not null`,
        brandId === undefined ? undefined : eq(posts.brandId, brandId),
        query.approvalState === undefined
          ? undefined
          : eq(posts.approvalState, query.approvalState),
        query.kind === undefined ? undefined : eq(posts.kind, query.kind),
        query.status === undefined
          ? undefined
          : exists(variantsOf(eq(publicationVariants.status, query.status))),
        query.unscheduled === true
          ? notExists(variantsOf(inArray(publicationVariants.status, ['scheduled', 'published'])))
          : undefined,
        since === undefined
          ? undefined
          : or(
              gte(posts.updatedAt, since),
              exists(variantsOf(gte(publicationVariants.updatedAt, since))),
            ),
        after === undefined
          ? undefined
          : or(
              gt(posts.createdAt, after.createdAt),
              and(eq(posts.createdAt, after.createdAt), gt(posts.importRef, after.key)),
            ),
      ),
    )
    .orderBy(asc(posts.createdAt), asc(posts.importRef))
    .limit(query.limit + 1)
    .all();

  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    posts: page.map(({ post, brandName }) => ({
      ...readImportedPost(db, post, post.importRef ?? ''),
      brand: brandName,
      title: post.title,
    })),
    nextCursor:
      rows.length > query.limit && last !== undefined
        ? encodeCursor(last.post.createdAt, last.post.importRef ?? '')
        : null,
  };
}
