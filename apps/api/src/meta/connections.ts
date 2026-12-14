import { and, eq, isNotNull, lt, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';

const { metaConnections, socialAccounts } = schema;

/** A Meta login that was never used to link an account is removed after this long. */
export const PENDING_LIFETIME_MS = 24 * 60 * 60 * 1000;

type Db = Database | Transaction;

/**
 * Deletes a connection once no account uses it and no account choice is waiting on it.
 * Returns true when it was deleted.
 */
export function removeConnectionIfUnused(db: Db, connectionId: string): boolean {
  const waiting = db
    .select({ id: metaConnections.id })
    .from(metaConnections)
    .where(and(eq(metaConnections.id, connectionId), isNotNull(metaConnections.discovered)))
    .get();
  if (waiting !== undefined) return false;
  const used = db
    .select({ id: socialAccounts.id })
    .from(socialAccounts)
    .where(eq(socialAccounts.metaConnectionId, connectionId))
    .limit(1)
    .get();
  if (used !== undefined) return false;
  db.delete(metaConnections).where(eq(metaConnections.id, connectionId)).run();
  return true;
}

/** Removes logins whose accounts were never chosen, so stored tokens do not pile up. */
export function removeStalePendingConnections(db: Db, now: Date): void {
  const cutoff = new Date(now.getTime() - PENDING_LIFETIME_MS);
  db.delete(metaConnections)
    .where(
      and(
        lt(metaConnections.createdAt, cutoff),
        sql`not exists (select 1 from ${socialAccounts} where ${socialAccounts.metaConnectionId} = ${metaConnections.id})`,
      ),
    )
    .run();
}

/**
 * Marks every account on a connection as needing to be connected again, because Meta
 * rejected its token.
 */
export function markConnectionNeedsAttention(db: Db, connectionId: string, now: Date): void {
  db.update(socialAccounts)
    .set({ connectionStatus: 'needs_attention', updatedAt: now })
    .where(
      and(
        eq(socialAccounts.metaConnectionId, connectionId),
        eq(socialAccounts.connectionStatus, 'connected'),
      ),
    )
    .run();
}
