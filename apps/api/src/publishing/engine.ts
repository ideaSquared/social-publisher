import { and, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { Logger } from '../logger.js';
import type { FailureKind } from '@sp/contracts';
import { accountIsAutomatic, accountIsManual } from '../accounts/publish-mode.js';
import type { Database, PublicationVariant } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Checkpoint, ProviderRegistry, PublishOutcome, RecoveryOutcome } from './provider.js';

const { publicationVariants, socialAccounts, posts, mediaAssets } = schema;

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
 * Accounts that are posted by hand (every account on a manual platform, and a Facebook account that
 * is not linked to a Page) never reach a provider. When one is due, it
 * simply becomes "ready to post" and waits for a person to post it by hand and tick it off:
 *
 *   scheduled --due--> ready_to_post --marked posted--> published
 *
 * It is never retried, never fails and never counts as missed, however late it is.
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
 * Variants whose account is published to by the engine. That is decided per account: Instagram
 * always, and a Facebook account only while it is linked to a Page.
 */
function forAutomaticAccounts(db: Database) {
  return inArray(
    publicationVariants.socialAccountId,
    db.select({ id: socialAccounts.id }).from(socialAccounts).where(accountIsAutomatic()),
  );
}

/** Variants whose account is posted to by hand. */
function forManualAccounts(db: Database) {
  return inArray(
    publicationVariants.socialAccountId,
    db.select({ id: socialAccounts.id }).from(socialAccounts).where(accountIsManual()),
  );
}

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
        forAutomaticAccounts(db),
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
        lt(publicationVariants.scheduledAt, new Date(now.getTime() - MISSED_AFTER_MS)),
        // A post made by hand is never missed: it waits as "ready to post" however late.
        forAutomaticAccounts(deps.db),
      ),
    )
    .returning({ id: publicationVariants.id })
    .all();
  for (const { id } of missed) deps.logger.warn('Variant missed its time', { variantId: id });
  return missed.length;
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
        forManualAccounts(deps.db),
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
  const row = deps.db
    .select({ account: socialAccounts, media: mediaAssets })
    .from(socialAccounts)
    .innerJoin(posts, eq(posts.id, variant.postId))
    .leftJoin(mediaAssets, eq(mediaAssets.id, posts.mediaAssetId))
    .where(eq(socialAccounts.id, variant.socialAccountId))
    .get();
  if (row === undefined) return undefined;
  return {
    variantId: variant.id,
    account: {
      id: row.account.id,
      platform: row.account.platform,
      handle: row.account.handle,
      connectionStatus: row.account.connectionStatus,
    },
    caption: variant.caption,
    image:
      row.media === null
        ? null
        : {
            url: deps.media.publicUrl(row.media.storageKey),
            publiclyReachable: deps.media.publiclyReachable,
            width: row.media.width,
            height: row.media.height,
          },
    checkpoint: variant.providerCheckpoint,
  };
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
        failureKind: null,
        failureReason: null,
        nextAttemptAt: null,
        publishStartedAt: null,
        updatedAt: now,
      })
      .where(stillPublishing)
      .run();
    deps.logger.info('Variant published', { ...log, externalPostId: outcome.externalPostId });
    return { kind: 'published', externalPostId: outcome.externalPostId };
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
        // A retry means nothing was sent, so there is nothing to check next time.
        providerCheckpoint: null,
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
  deps.db
    .update(publicationVariants)
    .set({
      status: 'failed',
      failureKind,
      failureReason,
      nextAttemptAt: null,
      publishStartedAt: null,
      updatedAt: now,
    })
    .where(stillPublishing)
    .run();
  deps.logger.error('Variant failed', { ...log, failureKind, reason: failureReason });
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
        forAutomaticAccounts(deps.db),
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
    })
    .from(publicationVariants)
    .get();
  const times = [row?.due, row?.stale].filter((time): time is number => typeof time === 'number');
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
  const missed = failMissedVariants(deps);
  const ready = markManualVariantsReady(deps);
  const results: PublishResult[] = [];
  for (const variantId of findDueVariantIds(deps.db, clock(deps))) {
    results.push(await publishVariant(deps, variantId));
  }
  return { recovered, ready, missed, results };
}
