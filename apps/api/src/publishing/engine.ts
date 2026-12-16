import { and, eq, inArray, isNull, lt, lte, not, or, sql } from 'drizzle-orm';
import type { Logger } from '../logger.js';
import { TIKTOK_SCHEDULE_WINDOW_DAYS, tiktokScheduleLimit } from '@sp/contracts';
import type { FailureKind } from '@sp/contracts';
import { variantIsAutomatic, variantIsManual } from '../accounts/publish-mode.js';
import type { Database, MediaAsset, PublicationVariant } from '../db/index.js';
import { loadPostContent } from '../media/post-media.js';
import { schema } from '../db/index.js';
import type {
  Checkpoint,
  ProviderRegistry,
  PublishOutcome,
  PublishRequest,
  RecoveryOutcome,
} from './provider.js';

const { publicationVariants, socialAccounts, posts } = schema;

/**
 * The publishing engine. The database is the source of truth: a variant's status row decides
 * what happens, and every change of status is a guarded update, so overlapping runs, a
 * restart or a repeated wake-up can never publish the same variant twice.
 *
 *   scheduled --claim--> publishing --> published
 *                             |-------> scheduled   (temporary error: wait, then try again)
 *                             |-------> failed      (rejected, not connected, gave up, uncertain)
 *
 * The one thing the engine never does is retry an attempt whose result is unknown.
 *
 * Variants that are posted by hand (every account on a manual platform, a Facebook account that
 * is not linked to a Page, and any account of a video post, a carousel with no images, or a post with several images on a platform the app cannot send them to) never reach a provider. When one is due, it
 * simply becomes "ready to post" and waits for a person to post it by hand and tick it off:
 *
 *   scheduled --due--> ready_to_post --marked posted--> published
 *
 * It is never retried, never fails and never counts as missed, however late it is.
 *
 * Trend posts never reach a provider either: every variant of one is by hand in
 * `variantIsAutomatic`, so it is never due, never claimed and never missed. The app never gives
 * one a time; should one have a time anyway, `releaseTrendVariants` puts it back to a draft
 * before anything else runs, so it does not show as ready to post.
 */

/** Total attempts before giving up on temporary errors. */
export const MAX_ATTEMPTS = 5;
/** Wait after the first, second, third and fourth temporary error. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000] as const;
/** A variant found this long after its time, never having been tried, is not published late. */
export const MISSED_AFTER_MS = 6 * 60 * 60 * 1000;
/** An attempt still "publishing" after this long is taken to have been interrupted. */
export const STALE_ATTEMPT_MS = 10 * 60 * 1000;
/**
 * The longest a platform may take to process a video once it has been handed over (the `in_progress`
 * outcome), counted from the first time it was still processing. Then the variant fails: as
 * `gave_up` when nothing can have been published, as `uncertain` when the platform may still
 * publish it by itself. Meta documents no typical time; 30 minutes is generous for a reel of up
 * to 15 minutes, and short enough that nothing waits for a day.
 */
export const MAX_PROCESSING_MS = 30 * 60 * 1000;
/** The shortest wait between two checks of a video being processed, whatever the adapter says. */
export const MIN_PROCESSING_WAIT_MS = 15_000;

/**
 * Variants the engine publishes: the account is published to by the app (Instagram always, a
 * Facebook Page or Discord channel once linked) and the post's format is one the app can send.
 */
const forAutomaticVariants = variantIsAutomatic;

/** Variants posted by hand: a manual account, or a carousel or video on any account. */
const forManualVariants = variantIsManual;

export interface EngineDeps {
  readonly db: Database;
  readonly providers: ProviderRegistry;
  readonly logger: Logger;
  /** Turns an image's storage key into its address, and says whether a platform can fetch it. */
  readonly media: {
    readonly publicUrl: (storageKey: string) => string;
    readonly publiclyReachable: boolean;
  };
  readonly now?: () => Date;
}

const clock = (deps: EngineDeps): Date => deps.now?.() ?? new Date();

export type PublishResult =
  /** Another worker has it, or it is no longer due: nothing was done. */
  | { readonly kind: 'skipped' }
  | { readonly kind: 'published'; readonly externalPostId: string }
  | { readonly kind: 'retry_scheduled'; readonly nextAttemptAt: Date }
  /** The platform is still processing a video. It will be asked again; no attempt was used. */
  | { readonly kind: 'processing'; readonly nextAttemptAt: Date }
  | { readonly kind: 'failed'; readonly failureKind: FailureKind };

/**
 * Variants the engine should publish: their time has come and they are not waiting out a
 * retry delay. Accounts posted to by hand are left out, see `markManualVariantsReady`.
 */
export function findDueVariantIds(db: Database, now: Date, limit = 100): string[] {
  return db
    .select({ id: publicationVariants.id })
    .from(publicationVariants)
    .where(
      and(
        eq(publicationVariants.status, 'scheduled'),
        lte(publicationVariants.scheduledAt, now),
        or(isNull(publicationVariants.nextAttemptAt), lte(publicationVariants.nextAttemptAt, now)),
        forAutomaticVariants(db),
      ),
    )
    .orderBy(publicationVariants.scheduledAt)
    .limit(limit)
    .all()
    .map((row) => row.id);
}

/**
 * Fails variants whose time passed long ago without a single attempt, which happens when
 * the app was not running. A post written for Monday morning should not go out on Wednesday
 * without anyone deciding that.
 */
export function failMissedVariants(deps: EngineDeps): number {
  const now = clock(deps);
  const missed = deps.db
    .update(publicationVariants)
    .set({
      status: 'failed',
      failureKind: 'missed',
      failureReason:
        'The scheduled time passed while the app was not running, so this was not published. Choose a new time or publish it now.',
      updatedAt: now,
    })
    .where(
      and(
        eq(publicationVariants.status, 'scheduled'),
        eq(publicationVariants.attemptCount, 0),
        // A video the platform is processing has been handed over: it is not "never tried".
        isNull(publicationVariants.processingStartedAt),
        lt(publicationVariants.scheduledAt, new Date(now.getTime() - MISSED_AFTER_MS)),
        // A post made by hand is never missed: it waits as "ready to post" however late.
        forAutomaticVariants(deps.db),
      ),
    )
    .returning({ id: publicationVariants.id })
    .all();
  for (const { id } of missed) deps.logger.warn('Variant missed its time', { variantId: id });
  return missed.length;
}

/** Variants of trend posts. Written with `inArray` on a sub-select: no list of ids is bound. */
function ofTrendPosts(db: Database) {
  return inArray(
    publicationVariants.postId,
    db.select({ id: posts.id }).from(posts).where(eq(posts.kind, 'trend')),
  );
}

/**
 * Trend posts are never scheduled: they are posted by hand from the Trends page. Should a variant
 * of one ever hold a time (nothing in the app gives it one), it is put back to a draft with no
 * time, so it is neither published nor listed as ready to post. Nothing is sent anywhere.
 */
export function releaseTrendVariants(deps: EngineDeps): number {
  const now = clock(deps);
  const released = deps.db
    .update(publicationVariants)
    .set({ status: 'draft', scheduledAt: null, nextAttemptAt: null, updatedAt: now })
    .where(
      and(
        or(
          eq(publicationVariants.status, 'scheduled'),
          eq(publicationVariants.status, 'ready_to_post'),
        ),
        ofTrendPosts(deps.db),
      ),
    )
    .returning({ id: publicationVariants.id })
    .all();
  for (const { id } of released) {
    deps.logger.warn('A trend post had a time; it was put back to a draft', { variantId: id });
  }
  return released.length;
}

/**
 * Schedules the TikTok accounts of approved posts that were approved too far ahead for TikTok
 * (`awaitingWindow`), as soon as their planned time is inside the window. One whose time has
 * already passed is not scheduled: it stays a draft for a person to decide, and stops waiting.
 */
export function scheduleAwaitingTiktok(deps: EngineDeps): number {
  const now = clock(deps);
  const waiting = and(
    eq(publicationVariants.awaitingWindow, true),
    eq(publicationVariants.status, 'draft'),
    inArray(
      publicationVariants.postId,
      deps.db.select({ id: posts.id }).from(posts).where(eq(posts.approvalState, 'approved')),
    ),
  );
  deps.db
    .update(publicationVariants)
    .set({ awaitingWindow: false, updatedAt: now })
    .where(
      and(
        eq(publicationVariants.awaitingWindow, true),
        or(isNull(publicationVariants.plannedAt), lte(publicationVariants.plannedAt, now)),
      ),
    )
    .run();
  const scheduled = deps.db
    .update(publicationVariants)
    .set({
      status: 'scheduled',
      scheduledAt: sql`${publicationVariants.plannedAt}`,
      awaitingWindow: false,
      updatedAt: now,
    })
    .where(and(waiting, lte(publicationVariants.plannedAt, tiktokScheduleLimit(now))))
    .returning({ id: publicationVariants.id })
    .all();
  for (const { id } of scheduled) {
    deps.logger.info('A TikTok account is inside the schedule window and was scheduled', {
      variantId: id,
      windowDays: TIKTOK_SCHEDULE_WINDOW_DAYS,
    });
  }
  return scheduled.length;
}

/**
 * Moves due variants of accounts posted by hand from "scheduled" to "ready to post". Nothing is
 * sent anywhere. One guarded update, so a repeated run finds nothing left to change.
 */
export function markManualVariantsReady(deps: EngineDeps): number {
  const now = clock(deps);
  const ready = deps.db
    .update(publicationVariants)
    .set({
      status: 'ready_to_post',
      failureKind: null,
      failureReason: null,
      nextAttemptAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(publicationVariants.status, 'scheduled'),
        lte(publicationVariants.scheduledAt, now),
        forManualVariants(deps.db),
        // A trend is posted from the Trends page, never from Ready to post.
        not(ofTrendPosts(deps.db)),
      ),
    )
    .returning({ id: publicationVariants.id })
    .all();
  for (const { id } of ready)
    deps.logger.info('Variant is ready to post by hand', { variantId: id });
  return ready.length;
}

/** Everything about a variant that an adapter needs. */
function loadRequest(deps: EngineDeps, variant: PublicationVariant) {
  const account = deps.db
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.id, variant.socialAccountId))
    .get();
  if (account === undefined) return undefined;
  const content = loadPostContent(deps.db, [variant.postId]).get(variant.postId);
  // Where each file is stored travels with it, for a provider that sends the bytes itself
  // (LinkedIn uploads images; a YouTube cover).
  const toImage = (media: MediaAsset) => ({
    id: media.id,
    url: deps.media.publicUrl(media.storageKey),
    publiclyReachable: deps.media.publiclyReachable,
    width: media.width,
    height: media.height,
    storageKey: media.storageKey,
    fileSize: media.fileSize,
  });
  const images = (content?.images ?? []).map(toImage);
  const stored = content?.video ?? null;
  const video =
    stored === null
      ? null
      : {
          id: stored.video.id,
          url: deps.media.publicUrl(stored.video.storageKey),
          publiclyReachable: deps.media.publiclyReachable,
          storageKey: stored.video.storageKey,
          filename: stored.video.filename,
          mimeType: stored.video.mimeType,
          fileSize: stored.video.fileSize,
          width: stored.video.width,
          height: stored.video.height,
          durationMs: stored.video.durationMs ?? 0,
          cover: stored.cover === null ? null : toImage(stored.cover),
        };
  const request: Omit<PublishRequest, 'saveCheckpoint'> = {
    variantId: variant.id,
    account: {
      id: account.id,
      platform: account.platform,
      handle: account.handle,
      connectionStatus: account.connectionStatus,
    },
    caption: variant.caption,
    image: images[0] ?? null,
    images,
    video,
    tiktok: variant.tiktokSettings ?? null,
    youtube: variant.youtubeSettings ?? null,
    checkpoint: variant.providerCheckpoint,
  };
  return request;
}

/** Writes how an attempt ended. Only ever changes a variant that is still "publishing". */
function settle(
  deps: EngineDeps,
  variant: PublicationVariant,
  outcome: PublishOutcome,
): PublishResult {
  const now = clock(deps);
  const stillPublishing = and(
    eq(publicationVariants.id, variant.id),
    eq(publicationVariants.status, 'publishing'),
  );
  const log = { variantId: variant.id, attempt: variant.attemptCount };

  if (outcome.kind === 'published') {
    deps.db
      .update(publicationVariants)
      .set({
        status: 'published',
        publishedAt: now,
        externalPostId: outcome.externalPostId,
        externalUrl: outcome.permalink ?? null,
        publishNote: outcome.note ?? null,
        failureKind: null,
        failureReason: null,
        nextAttemptAt: null,
        publishStartedAt: null,
        processingStartedAt: null,
        updatedAt: now,
      })
      .where(stillPublishing)
      .run();
    deps.logger.info('Variant published', { ...log, externalPostId: outcome.externalPostId });
    return { kind: 'published', externalPostId: outcome.externalPostId };
  }

  if (outcome.kind === 'in_progress') {
    // The platform has the video and is processing it. The checkpoint stays, because it names
    // what the platform holds (nothing is sent again), and the wait is not an attempt. The wait
    // is bounded in total: past `MAX_PROCESSING_MS` the variant fails, clearly.
    const startedAt = variant.processingStartedAt ?? now;
    if (now.getTime() - startedAt.getTime() >= MAX_PROCESSING_MS) {
      const minutes = Math.round(MAX_PROCESSING_MS / 60_000);
      const message = outcome.mayPublish
        ? `The platform was still processing the video after ${minutes} minutes and has not said that it is published. It may still appear. Check the account to see whether the post is there before trying again. (${outcome.message})`
        : `The platform was still processing the video after ${minutes} minutes, so the app stopped waiting. Nothing was published. Try again later. (${outcome.message})`;
      return failWith(deps, variant, outcome.mayPublish ? 'uncertain' : 'gave_up', message);
    }
    const nextAttemptAt = new Date(
      now.getTime() + Math.max(outcome.retryAfterMs, MIN_PROCESSING_WAIT_MS),
    );
    deps.db
      .update(publicationVariants)
      .set({
        status: 'scheduled',
        nextAttemptAt,
        failureReason: outcome.message,
        publishStartedAt: null,
        processingStartedAt: startedAt,
        // The claim counted an attempt. Waiting for the platform is not one.
        attemptCount: sql`max(${publicationVariants.attemptCount} - 1, 0)`,
        updatedAt: now,
      })
      .where(stillPublishing)
      .run();
    deps.logger.info('Variant is still being processed', { ...log, nextAttemptAt });
    return { kind: 'processing', nextAttemptAt };
  }

  if (outcome.kind === 'retry' && variant.attemptCount < MAX_ATTEMPTS) {
    const delay =
      RETRY_DELAYS_MS[Math.min(variant.attemptCount, RETRY_DELAYS_MS.length) - 1] ??
      RETRY_DELAYS_MS[0];
    // A platform that says how long to wait is obeyed when that is longer than the usual wait.
    const wait = Math.max(delay, outcome.retryAfterMs ?? 0);
    const nextAttemptAt = new Date(now.getTime() + wait);
    deps.db
      .update(publicationVariants)
      .set({
        status: 'scheduled',
        nextAttemptAt,
        failureReason: outcome.message,
        publishStartedAt: null,
        processingStartedAt: null,
        // A retry means nothing was sent, so there is nothing to check next time. A provider
        // may keep what it made that is still valid (carousel uploads), which is not public.
        providerCheckpoint:
          outcome.keepCheckpoint === undefined ? null : { ...outcome.keepCheckpoint },
        updatedAt: now,
      })
      .where(stillPublishing)
      .run();
    deps.logger.warn('Variant will be retried', { ...log, nextAttemptAt, reason: outcome.message });
    return { kind: 'retry_scheduled', nextAttemptAt };
  }

  const failureKind: FailureKind = outcome.kind === 'retry' ? 'gave_up' : outcome.kind;
  const failureReason =
    outcome.kind === 'retry'
      ? `Gave up after ${variant.attemptCount} attempts. The last error was: ${outcome.message}`
      : outcome.message;
  return failWith(deps, variant, failureKind, failureReason);
}

function failWith(
  deps: EngineDeps,
  variant: PublicationVariant,
  failureKind: FailureKind,
  failureReason: string,
): PublishResult {
  const now = clock(deps);
  deps.db
    .update(publicationVariants)
    .set({
      status: 'failed',
      failureKind,
      failureReason,
      nextAttemptAt: null,
      publishStartedAt: null,
      processingStartedAt: null,
      updatedAt: now,
    })
    .where(
      and(eq(publicationVariants.id, variant.id), eq(publicationVariants.status, 'publishing')),
    )
    .run();
  deps.logger.error('Variant failed', {
    variantId: variant.id,
    attempt: variant.attemptCount,
    failureKind,
    reason: failureReason,
  });
  return { kind: 'failed', failureKind };
}

/**
 * Publishes one variant if it is due.
 *
 * The first step is the claim: one statement that moves the variant from "scheduled" to
 * "publishing" only if it is still scheduled and due. Whoever's statement changes the row
 * owns the attempt. Anyone else gets "skipped" and does nothing.
 */
export async function publishVariant(deps: EngineDeps, variantId: string): Promise<PublishResult> {
  const now = clock(deps);
  const variant = deps.db
    .update(publicationVariants)
    .set({
      status: 'publishing',
      publishStartedAt: now,
      attemptCount: sql`${publicationVariants.attemptCount} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(publicationVariants.id, variantId),
        eq(publicationVariants.status, 'scheduled'),
        lte(publicationVariants.scheduledAt, now),
        or(isNull(publicationVariants.nextAttemptAt), lte(publicationVariants.nextAttemptAt, now)),
        // Never claim a post that is made by hand: no provider is ever called for it.
        forAutomaticVariants(deps.db),
      ),
    )
    .returning()
    .get();
  if (variant === undefined) return { kind: 'skipped' };

  const request = loadRequest(deps, variant);
  if (request === undefined) {
    return settle(deps, variant, {
      kind: 'rejected',
      message: 'The account this was written for no longer exists.',
    });
  }
  const provider = deps.providers.get(request.account.platform);
  if (provider === undefined) {
    return settle(deps, variant, {
      kind: 'not_connected',
      message: 'Publishing to this platform is not available in this version of the app.',
    });
  }

  let outcome: PublishOutcome;
  try {
    outcome = await provider.publish({
      ...request,
      // The write is synchronous and durable before the adapter's next step.
      saveCheckpoint: async (checkpoint: Checkpoint) => {
        deps.db
          .update(publicationVariants)
          .set({ providerCheckpoint: { ...checkpoint } })
          .where(
            and(
              eq(publicationVariants.id, variant.id),
              eq(publicationVariants.status, 'publishing'),
            ),
          )
          .run();
      },
    });
  } catch (error) {
    // An adapter is meant to report every ending itself. If it throws instead, nothing is
    // known about how far it got, so this is treated as possibly published.
    deps.logger.error('Platform adapter threw', { variantId, error });
    outcome = {
      kind: 'uncertain',
      message:
        'Publishing stopped unexpectedly partway through. Check the account to see whether the post is there before trying again.',
    };
  }
  return settle(deps, variant, outcome);
}

/**
 * Deals with attempts that began but never finished, which is what a crash or a restart
 * during publishing leaves behind. The adapter is asked what happened. If it cannot tell,
 * the variant fails as "uncertain" and waits for a person: it is never sent again blindly.
 */
export async function recoverInterruptedVariants(deps: EngineDeps): Promise<number> {
  const now = clock(deps);
  const stale = deps.db
    .select()
    .from(publicationVariants)
    .where(
      and(
        eq(publicationVariants.status, 'publishing'),
        lt(publicationVariants.publishStartedAt, new Date(now.getTime() - STALE_ATTEMPT_MS)),
      ),
    )
    .limit(50)
    .all();

  for (const variant of stale) {
    const request = loadRequest(deps, variant);
    const provider =
      request === undefined ? undefined : deps.providers.get(request.account.platform);
    let recovery: RecoveryOutcome = {
      kind: 'uncertain',
      message: 'Publishing was interrupted and the platform could not be asked what happened.',
    };
    if (request !== undefined && provider !== undefined) {
      try {
        recovery = await provider.recover(request);
      } catch (error) {
        deps.logger.error('Platform adapter threw during recovery', {
          variantId: variant.id,
          error,
        });
      }
    }
    deps.logger.warn('Recovering an interrupted attempt', {
      variantId: variant.id,
      result: recovery.kind,
    });
    if (recovery.kind === 'published') {
      settle(deps, variant, recovery);
    } else if (recovery.kind === 'in_progress') {
      settle(deps, variant, recovery);
    } else if (recovery.kind === 'not_published') {
      settle(deps, variant, {
        kind: 'retry',
        message: 'Publishing was interrupted before anything was sent.',
      });
    } else {
      settle(deps, variant, {
        kind: 'uncertain',
        message: `${recovery.message} Check the account to see whether the post is there before trying again.`,
      });
    }
  }
  return stale.length;
}

/**
 * When the scheduler next has something to do, or null when nothing is waiting.
 *
 * - A scheduled variant is due at its time, or at the end of its retry wait if that is later.
 * - An attempt that is still "publishing" needs checking once it is old enough to count as
 *   interrupted.
 */
export function nextWakeTime(db: Database): Date | null {
  const row = db
    .select({
      due: sql<
        number | null
      >`min(case when ${publicationVariants.status} = 'scheduled' and ${publicationVariants.scheduledAt} is not null
        then max(${publicationVariants.scheduledAt}, coalesce(${publicationVariants.nextAttemptAt}, 0)) end)`,
      stale: sql<number | null>`min(case when ${publicationVariants.status} = 'publishing'
        then coalesce(${publicationVariants.publishStartedAt}, 0) + ${STALE_ATTEMPT_MS} end)`,
      // When a TikTok account approved too far ahead comes inside TikTok's window.
      window: sql<
        number | null
      >`min(case when ${publicationVariants.awaitingWindow} = 1 and ${publicationVariants.status} = 'draft' and ${publicationVariants.plannedAt} is not null
        then ${publicationVariants.plannedAt} - ${TIKTOK_SCHEDULE_WINDOW_DAYS * 24 * 60 * 60 * 1000} end)`,
    })
    .from(publicationVariants)
    .get();
  const times = [row?.due, row?.stale, row?.window].filter(
    (time): time is number => typeof time === 'number',
  );
  return times.length === 0 ? null : new Date(Math.min(...times));
}

export interface TickResult {
  readonly recovered: number;
  /** Posts to be made by hand that became ready to post. */
  readonly ready: number;
  readonly missed: number;
  readonly results: readonly PublishResult[];
}

/**
 * One pass of the scheduler: deal with interrupted attempts and missed times, mark due posts
 * that are made by hand as ready, then publish everything else that is due, one variant after
 * another.
 */
export async function runTick(deps: EngineDeps): Promise<TickResult> {
  const recovered = await recoverInterruptedVariants(deps);
  releaseTrendVariants(deps);
  scheduleAwaitingTiktok(deps);
  const missed = failMissedVariants(deps);
  const ready = markManualVariantsReady(deps);
  const results: PublishResult[] = [];
  for (const variantId of findDueVariantIds(deps.db, clock(deps))) {
    results.push(await publishVariant(deps, variantId));
  }
  return { recovered, ready, missed, results };
}
