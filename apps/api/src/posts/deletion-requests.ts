import { and, eq, isNotNull } from 'drizzle-orm';
import type { DeletionDecisionRequest } from '@sp/contracts';
import type { Database, PublicationVariant } from '../db/index.js';
import { schema } from '../db/index.js';
import { conflict } from '../http/errors.js';

const { posts, publicationVariants } = schema;

/** Nothing has gone out, or may have gone out, for an account in one of these states. */
const NOT_OUT: ReadonlySet<string> = new Set(['draft', 'cancelled', 'scheduled', 'ready_to_post']);

/**
 * The first account that keeps a post from being deleted this way. An account recorded as handled
 * outside the app does not: it is only a record, and the app has done nothing for it.
 */
export const accountGoneOut = (
  variants: readonly PublicationVariant[],
): PublicationVariant | undefined =>
  variants.find((variant) => !variant.handledOutside && !NOT_OUT.has(variant.status));

/**
 * A signed-in person's decision on a post an import key asked to delete (decision 315). The key can
 * only ask and only a person can decide, so neither can remove an approved post alone.
 *
 * Everything is checked again here, in one transaction: the request may have been dropped by new
 * content, and the post may have gone out since it was made.
 */
export function decideDeletion(
  db: Database,
  postId: string,
  decision: DeletionDecisionRequest['decision'],
): void {
  db.transaction((tx) => {
    const requested = and(eq(posts.id, postId), isNotNull(posts.deletionRequestedAt));
    const post = tx.select({ id: posts.id }).from(posts).where(requested).get();
    if (post === undefined) {
      throw conflict('Nobody is asking to delete this post any more. Reload the page.');
    }
    if (decision === 'keep') {
      tx.update(posts).set({ deletionRequestedAt: null }).where(requested).run();
      return;
    }
    const variants = tx
      .select()
      .from(publicationVariants)
      .where(eq(publicationVariants.postId, postId))
      .all();
    if (accountGoneOut(variants) !== undefined) {
      throw conflict(
        'Part of this post has gone out since, so it was not deleted. Open the post to delete it.',
      );
    }
    tx.delete(posts).where(requested).run();
  });
}
