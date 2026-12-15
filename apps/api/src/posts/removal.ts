import { and, eq } from 'drizzle-orm';
import { PLATFORM_RULES, formatAccountName, variantRemoval } from '@sp/contracts';
import type {
  CheckPresenceResponse,
  ConnectionStatus,
  DeleteFromAccountsAccountDto,
  DeleteFromPlatformResponse,
  MarkDeletedResponse,
  Platform,
} from '@sp/contracts';
import { linkSelection, variantModeOf } from '../accounts/publish-mode.js';
import type { Database, Post, PublicationVariant } from '../db/index.js';
import { loadPostMedia } from '../media/post-media.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, invalid, notFound } from '../http/errors.js';
import type { Logger } from '../logger.js';
import type {
  ExistsOutcome,
  PostReference,
  ProviderRegistry,
  RemoveOutcome,
} from '../publishing/provider.js';

/** A 409 that says this one post has to be deleted on the platform by the person. */
class DeleteByHand extends HttpError {
  constructor(message: string) {
    super(409, 'conflict', message);
  }
}

const { posts, publicationVariants, socialAccounts } = schema;

/**
 * Deleting published posts. Everything here is safe to repeat: a post the platform no longer
 * has counts as deleted, and every status change is a guarded update.
 *
 * The platform calls are awaited, so other requests may run between them. Nothing is assumed
 * across an await: each change of status says what it expects to find.
 */
export interface RemovalDeps {
  readonly db: Database;
  readonly providers: ProviderRegistry;
  readonly logger: Logger;
  readonly now?: () => Date;
}

interface Row {
  readonly variant: PublicationVariant;
  readonly platform: Platform;
  readonly handle: string;
  readonly connectionStatus: ConnectionStatus;
  readonly removal: ReturnType<typeof variantRemoval>;
}

const clock = (deps: RemovalDeps): Date => deps.now?.() ?? new Date();
const labelOf = (platform: Platform): string => PLATFORM_RULES[platform].label;

function loadRows(db: Database, where: ReturnType<typeof eq>): Row[] {
  const found = db
    .select({
      variant: publicationVariants,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
      ...linkSelection,
      connectionStatus: socialAccounts.connectionStatus,
      format: posts.format,
      kind: posts.kind,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .innerJoin(posts, eq(posts.id, publicationVariants.postId))
    .where(where)
    .orderBy(socialAccounts.platform, socialAccounts.handle)
    .all();
  const mediaByPost = loadPostMedia(db, [...new Set(found.map((row) => row.variant.postId))]);
  return found.map(({ variant, platform, handle, connectionStatus, format, kind, ...link }) => ({
    variant,
    platform,
    handle,
    connectionStatus,
    // The same per-variant rule as publishing: a linked account (a Meta account assigned, or a
    // Discord webhook stored) publishes automatically, so the app can see and act on its posts.
    // A carousel or video is by hand whatever the account.
    removal: variantRemoval(
      platform,
      variantModeOf(
        { platform, ...link },
        format,
        mediaByPost.get(variant.postId)?.length ?? 0,
        variant.externalPostId,
        false,
        false,
        kind === 'trend',
      ),
      variant.externalPostId,
    ),
  }));
}

function loadRow(db: Database, variantId: string): Row {
  const row = loadRows(db, eq(publicationVariants.id, variantId))[0];
  if (row === undefined) throw notFound('Post not found.');
  return row;
}

function referenceOf(row: Row): PostReference | undefined {
  if (row.removal === 'by_hand' || row.variant.externalPostId === null) return undefined;
  return {
    variantId: row.variant.id,
    account: {
      id: row.variant.socialAccountId,
      platform: row.platform,
      handle: row.handle,
      connectionStatus: row.connectionStatus,
    },
    externalPostId: row.variant.externalPostId,
    checkpoint: row.variant.providerCheckpoint,
  };
}

/** Asks the platform. A platform that cannot be asked, or an adapter that throws, is "unknown". */
async function askExists(deps: RemovalDeps, row: Row): Promise<ExistsOutcome> {
  const reference = referenceOf(row);
  const provider = deps.providers.get(row.platform);
  if (reference === undefined || provider?.exists === undefined) {
    return { kind: 'unknown', message: `${labelOf(row.platform)} cannot be asked.` };
  }
  try {
    return await provider.exists(reference);
  } catch (error) {
    deps.logger.warn('Checking whether a post still exists failed', {
      variantId: row.variant.id,
      error,
    });
    return {
      kind: 'unknown',
      message: `${labelOf(row.platform)} could not be asked whether the post is still there.`,
    };
  }
}

/** Asks the platform to delete. An adapter that throws is a temporary failure. */
async function askRemove(deps: RemovalDeps, row: Row): Promise<RemoveOutcome> {
  const reference = referenceOf(row);
  const provider = deps.providers.get(row.platform);
  if (reference === undefined || provider?.remove === undefined) return { kind: 'not_supported' };
  try {
    return await provider.remove(reference);
  } catch (error) {
    deps.logger.warn('Deleting a post from its platform failed', {
      variantId: row.variant.id,
      error,
    });
    return {
      kind: 'retry',
      message: `${labelOf(row.platform)} could not be reached. Try again later.`,
    };
  }
}

/**
 * Published becomes deleted, once. Returns false when the variant was not published (already
 * deleted, or something else changed it), which callers treat as nothing left to do.
 */
function markDeletedRow(db: Database, variantId: string, now: Date): boolean {
  return (
    db
      .update(publicationVariants)
      .set({ status: 'deleted', deletedAt: now, updatedAt: now })
      .where(
        and(eq(publicationVariants.id, variantId), eq(publicationVariants.status, 'published')),
      )
      .returning({ id: publicationVariants.id })
      .all().length > 0
  );
}

function requirePublished(row: Row): void {
  if (row.variant.status !== 'published') {
    throw conflict(
      row.variant.status === 'deleted'
        ? 'This has already been deleted.'
        : 'Only a published post can be deleted from a platform.',
    );
  }
}

/** "Facebook" for one account, or a list of accounts when the caller needs to be specific. */
const nameOf = (row: Row): string => formatAccountName(row.platform, row.handle);

/** Asks the platform whether a published post is still there. Changes nothing. */
export async function checkPresence(
  deps: RemovalDeps,
  variantId: string,
): Promise<Omit<CheckPresenceResponse, 'post'>> {
  const row = loadRow(deps.db, variantId);
  requirePublished(row);
  if (row.removal === 'by_hand') {
    throw conflict(
      `The app cannot see ${labelOf(row.platform)}, so it cannot check whether this post is still there.`,
    );
  }
  const answer = await askExists(deps, row);
  return {
    presence: answer.kind,
    message: answer.kind === 'unknown' ? answer.message : null,
  };
}

/** Deletes a published post on its platform, then records it as deleted. */
export async function deleteFromPlatform(
  deps: RemovalDeps,
  variantId: string,
): Promise<Omit<DeleteFromPlatformResponse, 'post'>> {
  const row = loadRow(deps.db, variantId);
  if (row.variant.status === 'deleted') return { outcome: 'already_gone' };
  requirePublished(row);
  const label = labelOf(row.platform);
  const notByApp = `This app cannot delete posts on ${label}. Delete it there, then use Mark as deleted.`;
  if (row.removal !== 'api') throw conflict(notByApp);

  const result = await askRemove(deps, row);
  switch (result.kind) {
    case 'not_supported':
      throw conflict(notByApp);
    case 'delete_by_hand':
      throw new DeleteByHand(result.message);
    case 'permission_refused':
      // The login works but may not delete: the person deletes it there and marks it deleted.
      throw new DeleteByHand(
        `${result.message} Delete it on ${label} yourself, then use Mark as deleted.`,
      );
    case 'not_connected':
    case 'retry':
    case 'failed':
      throw conflict(result.message);
    case 'removed':
    case 'already_gone':
      markDeletedRow(deps.db, variantId, clock(deps));
      return { outcome: result.kind };
  }
}

/**
 * Records that the person has deleted a published post on its platform. Where the app can ask
 * the platform, it does, and refuses while the post is still there. Where it cannot ask, or the
 * platform could not be reached, the person's word is taken.
 */
export async function markDeleted(
  deps: RemovalDeps,
  variantId: string,
): Promise<Omit<MarkDeletedResponse, 'post'>> {
  const row = loadRow(deps.db, variantId);
  if (row.variant.status === 'deleted') return { checked: 'not_checked' };
  requirePublished(row);

  let checked: MarkDeletedResponse['checked'] = 'not_checked';
  if (row.removal !== 'by_hand') {
    const answer = await askExists(deps, row);
    if (answer.kind === 'exists') {
      throw new HttpError(
        409,
        'still_on_platform',
        `This post is still on ${labelOf(row.platform)}. Delete it there first.`,
      );
    }
    checked = answer.kind === 'gone' ? 'gone' : 'unknown';
  }
  markDeletedRow(deps.db, variantId, clock(deps));
  return { checked };
}

const joinNames = (names: readonly string[]): string => {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
};

/**
 * Deletes a post and its variants, and first deletes what the app can from the platforms.
 *
 * 1. Refuse while any variant is being published.
 * 2. Ask each published post the app can see but not delete whether it is still there. If any
 *    is, refuse before anything is deleted.
 * 3. Delete what the app can delete on its platform. If any fails, refuse. Posts already
 *    deleted stay marked as deleted, and trying again carries on from there.
 * 4. In one transaction, check again that nothing started publishing, then remove the post.
 *
 * Published posts on platforms the app cannot see are removed from the app only. The person
 * is told so before they confirm.
 */
export async function deletePostEverywhere(deps: RemovalDeps, post: Post): Promise<void> {
  const { db } = deps;
  const rows = loadRows(db, eq(publicationVariants.postId, post.id));
  if (rows.some((row) => row.variant.status === 'publishing')) {
    throw conflict(
      'This post is being published now. Wait for that to finish, then delete the post.',
    );
  }

  const published = rows.filter((row) => row.variant.status === 'published');
  const toMark: Row[] = [];

  const stillThere: string[] = [];
  for (const row of published.filter((item) => item.removal === 'check_only')) {
    const answer = await askExists(deps, row);
    if (answer.kind === 'exists') stillThere.push(`${nameOf(row)} on ${labelOf(row.platform)}`);
    else toMark.push(row);
  }
  if (stillThere.length > 0) {
    throw new HttpError(
      409,
      'still_on_platform',
      `This post is still on ${joinNames(stillThere)}. Delete it there first.`,
    );
  }

  const failures: string[] = [];
  for (const row of published.filter((item) => item.removal === 'api')) {
    const result = await askRemove(deps, row);
    if (result.kind === 'removed' || result.kind === 'already_gone') toMark.push(row);
    else if (result.kind === 'delete_by_hand') failures.push(`${nameOf(row)}: ${result.message}`);
    else if (result.kind === 'permission_refused') {
      failures.push(
        `${nameOf(row)}: ${result.message} Delete it on ${labelOf(row.platform)} yourself, then use Mark as deleted.`,
      );
    } else if (result.kind === 'not_supported') {
      failures.push(`${nameOf(row)}: this app cannot delete posts on ${labelOf(row.platform)}.`);
    } else failures.push(`${nameOf(row)}: ${result.message}`);
  }
  const now = clock(deps);
  for (const row of toMark) markDeletedRow(db, row.variant.id, now);
  if (failures.length > 0) {
    throw conflict(
      `This post was not deleted, because it could not be deleted from every platform. ${failures.join(' ')}`,
    );
  }

  db.transaction((tx) => {
    const current = tx
      .select({ id: publicationVariants.id, status: publicationVariants.status })
      .from(publicationVariants)
      .where(eq(publicationVariants.postId, post.id))
      .all();
    if (current.some((variant) => variant.status === 'publishing')) {
      throw conflict(
        'This post is being published now. Wait for that to finish, then delete the post.',
      );
    }
    const seen = new Set(published.map((row) => row.variant.id));
    for (const variant of current) {
      // Published since the first look: nothing was done about it on its platform.
      if (variant.status === 'published' && !seen.has(variant.id)) {
        throw conflict('This post changed while it was being deleted. Reload it and try again.');
      }
    }
    tx.delete(posts)
      .where(and(eq(posts.id, post.id), eq(posts.workspaceId, post.workspaceId)))
      .run();
  });
}

/**
 * Deletes a post from the platforms of some or all of its accounts, in one call, and keeps the
 * post. `variantIds` names the accounts (variants of this post); leave it out for every account
 * that is published, being published or already deleted.
 *
 * Named variants must belong to the post and be published, being published or already deleted
 * (an account already deleted is reported as gone, so repeating a request is safe). Anything else
 * is refused before any platform is asked.
 *
 * Each account is handled on its own, so one failing never stops the others. The app deletes
 * where it can (`api`). Where it can only ask (`check_only`), it marks the variant deleted if the
 * platform says it is gone, and says so if it is still there. Where it cannot see the platform,
 * or could not get an answer, it takes nobody's word: the account stays published and is listed
 * for the owner to delete and mark.
 */
export async function deleteFromAccounts(
  deps: RemovalDeps,
  postId: string,
  variantIds?: readonly string[],
): Promise<DeleteFromAccountsAccountDto[]> {
  const eligible = loadRows(deps.db, eq(publicationVariants.postId, postId)).filter((row) =>
    ['published', 'publishing', 'deleted'].includes(row.variant.status),
  );
  let rows = eligible;
  if (variantIds !== undefined) {
    const wanted = new Set(variantIds);
    const known = new Set(eligible.map((row) => row.variant.id));
    const unknown = [...wanted].filter((variantId) => !known.has(variantId));
    if (unknown.length > 0) {
      throw invalid(
        unknown.map((variantId) => ({
          path: 'variantIds',
          message: `${variantId} is not a published account of this post.`,
        })),
      );
    }
    rows = eligible.filter((row) => wanted.has(row.variant.id));
  }
  const results: DeleteFromAccountsAccountDto[] = [];
  for (const row of rows) {
    const base = {
      variantId: row.variant.id,
      socialAccountId: row.variant.socialAccountId,
      platform: row.platform,
      handle: row.handle,
    };
    const done = (
      outcome: DeleteFromAccountsAccountDto['outcome'],
      message: string | null = null,
      url: string | null = null,
    ): void => {
      results.push({ ...base, outcome, message, url });
    };
    const label = labelOf(row.platform);
    try {
      if (row.variant.status === 'deleted') {
        done('already_gone', null);
      } else if (row.variant.status === 'publishing') {
        done('skipped', 'This is being published now. Try again when it has finished.');
      } else if (row.removal === 'api') {
        const result = await deleteFromPlatform(deps, row.variant.id);
        done(result.outcome);
      } else if (row.removal === 'check_only') {
        const answer = await askExists(deps, row);
        if (answer.kind === 'gone') {
          markDeletedRow(deps.db, row.variant.id, clock(deps));
          done('already_gone');
        } else if (answer.kind === 'exists') {
          done('still_on_platform', `This post is still on ${label}. Delete it there first.`);
        } else {
          done(
            'must_delete_yourself',
            `${label} could not be asked whether the post is still there. Delete it there yourself, then use Mark as deleted.`,
            row.variant.externalUrl,
          );
        }
      } else {
        done(
          'must_delete_yourself',
          `This app cannot delete posts on ${label}. Delete it there yourself, then use Mark as deleted.`,
          row.variant.externalUrl,
        );
      }
    } catch (error) {
      if (error instanceof DeleteByHand) {
        done('must_delete_yourself', error.message, row.variant.externalUrl);
        continue;
      }
      if (!(error instanceof HttpError)) {
        deps.logger.warn('Deleting from one account failed', { variantId: row.variant.id, error });
      }
      done(
        'failed',
        error instanceof HttpError
          ? error.message
          : `${label} could not be reached. Try again later.`,
      );
    }
  }
  return results;
}
