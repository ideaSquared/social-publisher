import { and, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { Logger } from '@sp/config';
import type { FailureKind, PublishingSummaryDto } from '@sp/contracts';
import type { Database, PublicationVariant } from '@sp/database';
import { schema } from '@sp/database';
import type { Checkpoint, ProviderRegistry, PublishOutcome, RecoveryOutcome } from './provider.js';

const { publicationVariants, socialAccounts, posts, mediaAssets } = schema;

/**
 * The publishing engine. PostgreSQL is the source of truth: a variant's status row decides
 * what happens, and every change of status is a guarded update, so two workers, a restart
 * or a repeated job can never publish the same variant twice.
 *
 *   scheduled --claim--> publishing --> published
 *                             |-------> scheduled   (temporary error: wait, then try again)
 *                             |-------> failed      (rejected, not connected, gave up, uncertain)
 *
 * The one thing the engine never does is retry an attempt whose result is unknown.
 */

/** Total attempts before giving up on temporary errors. */
export const MAX_ATTEMPTS = 5;
/** Wait after the first, second, third and fourth temporary error. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000] as const;
/** A variant found this long after its time, never having been tried, is not published late. */
export const MISSED_AFTER_MS = 6 * 60 * 60 * 1000;
/** An attempt still "publishing" after this long is taken to have been interrupted. */
export const STALE_ATTEMPT_MS = 10 * 60 * 1000;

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

/** Variants whose time has come and which are not waiting out a retry delay. */
export async function findDueVariantIds(db: Database, now: Date, limit = 100): Promise<string[]> {
  const rows = await db
    .select({ id: publicationVariants.id })
    .from(publicationVariants)
    .where(
      and(
        eq(publicationVariants.status, 'scheduled'),
        lte(publicationVariants.scheduledAt, now),
        or(isNull(publicationVariants.nextAttemptAt), lte(publicationVariants.nextAttemptAt, now)),
      ),
    )
    .orderBy(publicationVariants.scheduledAt)
    .limit(limit);
  return rows.map((row) => row.id);
}

/**
 * Fails variants whose time passed long ago without a single attempt, which happens when
 * the app was not running. A post written for Monday morning should not go out on Wednesday
 * without anyone deciding that.
 */
export async function failMissedVariants(deps: EngineDeps): Promise<number> {
  const now = clock(deps);
  const missed = await deps.db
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
      ),
    )
    .returning({ id: publicationVariants.id });
  for (const { id } of missed) deps.logger.warn('Variant missed its time', { variantId: id });
  return missed.length;
}

/** Everything about a variant that an adapter needs. */
async function loadRequest(deps: EngineDeps, variant: PublicationVariant) {
  const rows = await deps.db
    .select({ account: socialAccounts, media: mediaAssets })
    .from(socialAccounts)
    .innerJoin(posts, eq(posts.id, variant.postId))
    .leftJoin(mediaAssets, eq(mediaAssets.id, posts.mediaAssetId))
    .where(eq(socialAccounts.id, variant.socialAccountId))
    .limit(1);
  const row = rows[0];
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
async function settle(
  deps: EngineDeps,
  variant: PublicationVariant,
  outcome: PublishOutcome,
): Promise<PublishResult> {
  const now = clock(deps);
  const stillPublishing = and(
    eq(publicationVariants.id, variant.id),
    eq(publicationVariants.status, 'publishing'),
  );
  const log = { variantId: variant.id, attempt: variant.attemptCount };

  if (outcome.kind === 'published') {
    await deps.db
      .update(publicationVariants)
      .set({
        status: 'published',
        publishedAt: now,
        externalPostId: outcome.externalPostId,
        failureKind: null,
        failureReason: null,
        nextAttemptAt: null,
        publishStartedAt: null,
        updatedAt: now,
      })
      .where(stillPublishing);
    deps.logger.info('Variant published', { ...log, externalPostId: outcome.externalPostId });
    return { kind: 'published', externalPostId: outcome.externalPostId };
  }

  if (outcome.kind === 'retry' && variant.attemptCount < MAX_ATTEMPTS) {
    const delay =
      RETRY_DELAYS_MS[Math.min(variant.attemptCount, RETRY_DELAYS_MS.length) - 1] ??
      RETRY_DELAYS_MS[0];
    const nextAttemptAt = new Date(now.getTime() + delay);
    await deps.db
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
      .where(stillPublishing);
    deps.logger.warn('Variant will be retried', { ...log, nextAttemptAt, reason: outcome.message });
    return { kind: 'retry_scheduled', nextAttemptAt };
  }

  const failureKind: FailureKind = outcome.kind === 'retry' ? 'gave_up' : outcome.kind;
  const failureReason =
    outcome.kind === 'retry'
      ? `Gave up after ${variant.attemptCount} attempts. The last error was: ${outcome.message}`
      : outcome.message;
  await deps.db
    .update(publicationVariants)
    .set({
      status: 'failed',
      failureKind,
      failureReason,
      nextAttemptAt: null,
      publishStartedAt: null,
      updatedAt: now,
    })
    .where(stillPublishing);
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
  const claimed = await deps.db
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
      ),
    )
    .returning();
  const variant = claimed[0];
  if (variant === undefined) return { kind: 'skipped' };

  const request = await loadRequest(deps, variant);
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
      saveCheckpoint: async (checkpoint: Checkpoint) => {
        await deps.db
          .update(publicationVariants)
          .set({ providerCheckpoint: { ...checkpoint } })
          .where(
            and(
              eq(publicationVariants.id, variant.id),
              eq(publicationVariants.status, 'publishing'),
            ),
          );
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
  const stale = await deps.db
    .select()
    .from(publicationVariants)
    .where(
      and(
        eq(publicationVariants.status, 'publishing'),
        lt(publicationVariants.publishStartedAt, new Date(now.getTime() - STALE_ATTEMPT_MS)),
      ),
    )
    .limit(50);

  for (const variant of stale) {
    const request = await loadRequest(deps, variant);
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
      await settle(deps, variant, recovery);
    } else if (recovery.kind === 'not_published') {
      await settle(deps, variant, {
        kind: 'retry',
        message: 'Publishing was interrupted before anything was sent.',
      });
    } else {
      await settle(deps, variant, {
        kind: 'uncertain',
        message: `${recovery.message} Check the account to see whether the post is there before trying again.`,
      });
    }
  }
  return stale.length;
}

/** Counts of variants by where they are in publishing, for a set of workspaces. */
export async function summarisePublishing(
  db: Database,
  workspaceIds: readonly string[],
): Promise<PublishingSummaryDto> {
  const summary = { scheduled: 0, publishing: 0, published: 0, failed: 0 };
  if (workspaceIds.length === 0) return summary;
  const rows = await db
    .select({ status: publicationVariants.status, count: sql<number>`count(*)::int` })
    .from(publicationVariants)
    .where(inArray(publicationVariants.workspaceId, [...workspaceIds]))
    .groupBy(publicationVariants.status);
  for (const row of rows) {
    if (row.status in summary) summary[row.status as keyof typeof summary] = row.count;
  }
  return summary;
}
