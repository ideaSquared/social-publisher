import { and, asc, eq } from 'drizzle-orm';
import type { ConnectionStatus, FacebookPagesState, InstagramDeleteState } from '@sp/contracts';
import type { Database, MetaConnection, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';
import type { DiscoveredAccount, DiscoveredPage } from './discovery.js';

const { metaConnections, metaInstagramAccounts, metaFacebookPages, socialAccounts } = schema;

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
    .select({ id: socialAccounts.id, platformAccountId: socialAccounts.platformAccountId })
    .from(socialAccounts)
    .where(
      and(
        eq(socialAccounts.metaConnectionId, connection.id),
        eq(socialAccounts.platform, 'instagram'),
      ),
    )
    .all();
  for (const account of assigned) {
    if (account.platformAccountId === null) continue;
    db.update(socialAccounts)
      .set({
        connectionStatus: returned.has(account.platformAccountId) ? 'connected' : 'needs_attention',
        updatedAt: now,
      })
      .where(eq(socialAccounts.id, account.id))
      .run();
  }
}

/**
 * Records the Facebook Pages Meta returned for a login, inside the caller's transaction. Works
 * like `applyDiscovery`: Pages are added or updated, one Meta no longer returns is marked
 * unavailable and never deleted, and the account assigned to a Page follows (connected when
 * the Page is returned, "reconnect needed" when it is not).
 */
export function applyPagesDiscovery(
  db: Db,
  connection: Pick<MetaConnection, 'id'>,
  pages: readonly DiscoveredPage[],
  now: Date,
): void {
  const returned = new Set(pages.map((page) => page.pageId));
  const known = db
    .select()
    .from(metaFacebookPages)
    .where(eq(metaFacebookPages.connectionId, connection.id))
    .all();
  const knownIds = new Set(known.map((row) => row.pageId));

  for (const page of pages) {
    if (knownIds.has(page.pageId)) {
      db.update(metaFacebookPages)
        .set({
          name: page.name,
          link: page.link,
          username: page.username,
          lastSeenAt: now,
          unavailableSince: null,
        })
        .where(
          and(
            eq(metaFacebookPages.connectionId, connection.id),
            eq(metaFacebookPages.pageId, page.pageId),
          ),
        )
        .run();
    } else {
      db.insert(metaFacebookPages)
        .values({
          connectionId: connection.id,
          pageId: page.pageId,
          name: page.name,
          link: page.link,
          username: page.username,
          firstSeenAt: now,
          lastSeenAt: now,
        })
        .run();
    }
  }
  for (const row of known) {
    if (returned.has(row.pageId) || row.unavailableSince !== null) continue;
    db.update(metaFacebookPages)
      .set({ unavailableSince: now })
      .where(eq(metaFacebookPages.id, row.id))
      .run();
  }

  const assigned = db
    .select({ id: socialAccounts.id, platformAccountId: socialAccounts.platformAccountId })
    .from(socialAccounts)
    .where(
      and(
        eq(socialAccounts.metaConnectionId, connection.id),
        eq(socialAccounts.platform, 'facebook'),
      ),
    )
    .all();
  for (const account of assigned) {
    if (account.platformAccountId === null) continue;
    db.update(socialAccounts)
      .set({
        connectionStatus: returned.has(account.platformAccountId) ? 'connected' : 'needs_attention',
        updatedAt: now,
      })
      .where(eq(socialAccounts.id, account.id))
      .run();
  }
  recordPagesState(db, connection.id, 'available', null, now);
}

/**
 * Records what the attempt to list Facebook Pages found. When the login lacks the Page
 * permissions, the accounts assigned to a Page need a new login, so they show "reconnect
 * needed": they stay linked, and their posts fail as "not connected" instead of being
 * posted by hand. A failure of another kind changes no account, because it says nothing about
 * the login.
 */
export function recordPagesState(
  db: Db,
  connectionId: string,
  state: FacebookPagesState,
  message: string | null,
  now: Date,
): void {
  db.update(metaConnections)
    .set({
      facebookPagesState: state,
      facebookPagesMessage: message,
      facebookPagesCheckedAt: now,
      updatedAt: now,
    })
    .where(eq(metaConnections.id, connectionId))
    .run();
  if (state === 'permission_missing') {
    db.update(socialAccounts)
      .set({ connectionStatus: 'needs_attention', updatedAt: now })
      .where(
        and(
          eq(socialAccounts.metaConnectionId, connectionId),
          eq(socialAccounts.platform, 'facebook'),
          eq(socialAccounts.connectionStatus, 'connected'),
        ),
      )
      .run();
  }
}

/**
 * Records what the latest attempt to delete an Instagram post learned, so the app can say
 * before a test starts whether it can delete posts itself. `refused` does not touch the
 * login's status: the login works, it only lacks a permission.
 */
export function recordInstagramDeleteState(
  db: Db,
  connectionId: string,
  state: InstagramDeleteState,
  now: Date,
): void {
  db.update(metaConnections)
    .set({ instagramDeleteState: state, instagramDeleteCheckedAt: now, updatedAt: now })
    .where(eq(metaConnections.id, connectionId))
    .run();
}
