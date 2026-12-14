import { and, asc, eq } from 'drizzle-orm';
import type { ConnectionStatus } from '@sp/contracts';
import type { Database, MetaConnection, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';
import type { DiscoveredAccount } from './discovery.js';

const { metaConnections, metaInstagramAccounts, socialAccounts } = schema;

type Db = Database | Transaction;

/**
 * The organisation's Meta login. The app uses one per organisation: if more than one row
 * exists (the schema allows it), the oldest is the one the Instagram accounts page manages.
 */
export function getOrganisationConnection(
  db: Db,
  organisationId: string,
): MetaConnection | undefined {
  return db
    .select()
    .from(metaConnections)
    .where(eq(metaConnections.organisationId, organisationId))
    .orderBy(asc(metaConnections.createdAt), asc(metaConnections.id))
    .limit(1)
    .get();
}

/**
 * Where a login stands now. A login past its expiry is "reconnect needed" even though nothing
 * has had to change it yet, the same as for an account.
 */
export function connectionState(connection: MetaConnection, now: Date): ConnectionStatus {
  if (connection.tokenCiphertext === null) return 'not_connected';
  if (connection.status !== 'connected') return connection.status;
  if (connection.expiresAt !== null && connection.expiresAt.getTime() <= now.getTime()) {
    return 'needs_attention';
  }
  return 'connected';
}

/**
 * Marks a login, and every account on it, as needing to be connected again because Meta
 * rejected its token.
 */
export function markConnectionNeedsAttention(db: Db, connectionId: string, now: Date): void {
  db.update(metaConnections)
    .set({ status: 'needs_attention', updatedAt: now })
    .where(and(eq(metaConnections.id, connectionId), eq(metaConnections.status, 'connected')))
    .run();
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

/**
 * Records what Meta returned for a login, inside the caller's transaction.
 *
 * - An account Meta returned is added, or has its username and last-seen time updated, and is
 *   available again if it had been missing.
 * - An account Meta no longer returns is marked unavailable. It is never deleted, so its
 *   assignment and history stay.
 * - An account assigned to a workspace follows: it is connected when its Instagram account is
 *   returned and the login works, and needs to be connected again when it is not.
 *
 * Only call this with a list Meta has just returned, so the login is known to work.
 */
export function applyDiscovery(
  db: Db,
  connection: Pick<MetaConnection, 'id'>,
  accounts: readonly DiscoveredAccount[],
  now: Date,
): void {
  const returned = new Set(accounts.map((account) => account.instagramUserId));
  const known = db
    .select()
    .from(metaInstagramAccounts)
    .where(eq(metaInstagramAccounts.connectionId, connection.id))
    .all();
  const knownIds = new Set(known.map((row) => row.instagramUserId));

  for (const account of accounts) {
    if (knownIds.has(account.instagramUserId)) {
      db.update(metaInstagramAccounts)
        .set({ username: account.username, lastSeenAt: now, unavailableSince: null })
        .where(
          and(
            eq(metaInstagramAccounts.connectionId, connection.id),
            eq(metaInstagramAccounts.instagramUserId, account.instagramUserId),
          ),
        )
        .run();
    } else {
      db.insert(metaInstagramAccounts)
        .values({
          connectionId: connection.id,
          instagramUserId: account.instagramUserId,
          username: account.username,
          firstSeenAt: now,
          lastSeenAt: now,
        })
        .run();
    }
  }

  for (const row of known) {
    if (returned.has(row.instagramUserId) || row.unavailableSince !== null) continue;
    db.update(metaInstagramAccounts)
      .set({ unavailableSince: now })
      .where(eq(metaInstagramAccounts.id, row.id))
      .run();
  }

  // One statement per account: a login can return up to 100, and a query may bind few values.
  const assigned = db
    .select({ id: socialAccounts.id, instagramUserId: socialAccounts.instagramUserId })
    .from(socialAccounts)
    .where(eq(socialAccounts.metaConnectionId, connection.id))
    .all();
  for (const account of assigned) {
    if (account.instagramUserId === null) continue;
    db.update(socialAccounts)
      .set({
        connectionStatus: returned.has(account.instagramUserId) ? 'connected' : 'needs_attention',
        updatedAt: now,
      })
      .where(eq(socialAccounts.id, account.id))
      .run();
  }
}
