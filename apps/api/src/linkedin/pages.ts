/**
 * The pages a LinkedIn login administers, and which LinkedIn account in the app uses each.
 *
 * Linked means a `social_accounts` row of platform `linkedin` with `linkedin_connection_id` set
 * to the login and `platform_account_id` set to the page's organization ID. A page is used by at
 * most one account (the platform and ID are unique together).
 */
import { and, eq, isNull } from 'drizzle-orm';
import {
  LINKEDIN_PAGE_REFUSED_MESSAGE,
  formatAccountName,
  linkedinPageAddress,
  linkedinVanityFromUrl,
} from '@sp/contracts';
import type {
  LinkedinAccountDto,
  LinkedinAccountOptionDto,
  LinkedinConnectionDto,
  LinkedinPageDto,
} from '@sp/contracts';
import type { Database, LinkedinConnection, LinkedinPage, SocialAccount } from '../db/index.js';
import { schema } from '../db/index.js';
import { inList } from '../db/in-list.js';
import { AssignmentRefused, refuseWhileActive } from '../meta/assignment.js';
import type { LinkedInPage } from './client.js';
import { linkedinAccountProblem, loginEndsAt } from './access.js';

const { linkedinPages, socialAccounts, workspaces, brands } = schema;

/** Records the pages LinkedIn listed. Pages it no longer lists are kept, marked unavailable. */
export function syncPages(
  db: Database,
  connectionId: string,
  listed: readonly LinkedInPage[],
  now: Date,
): void {
  db.transaction((tx) => {
    const existing = tx
      .select()
      .from(linkedinPages)
      .where(eq(linkedinPages.connectionId, connectionId))
      .all();
    const seen = new Set<string>();
    for (const page of listed) {
      seen.add(page.organizationId);
      const values = {
        name: page.name ?? `LinkedIn page ${page.organizationId}`,
        vanityName: page.vanityName === undefined ? null : page.vanityName.toLowerCase(),
        kind: page.primaryType === 'BRAND' ? ('showcase' as const) : ('company' as const),
        role: page.role,
        lastSeenAt: now,
        unavailableSince: null,
      };
      const row = existing.find((item) => item.organizationId === page.organizationId);
      if (row === undefined) {
        tx.insert(linkedinPages)
          .values({
            connectionId,
            organizationId: page.organizationId,
            firstSeenAt: now,
            ...values,
          })
          .run();
      } else {
        tx.update(linkedinPages).set(values).where(eq(linkedinPages.id, row.id)).run();
      }
    }
    for (const row of existing) {
      if (!seen.has(row.organizationId) && row.unavailableSince === null) {
        tx.update(linkedinPages)
          .set({ unavailableSince: now })
          .where(eq(linkedinPages.id, row.id))
          .run();
      }
    }
  });
}

/** Every LinkedIn account in the organisation's own (not internal) workspaces. */
function organisationLinkedinAccounts(
  db: Database,
  organisationId: string,
): Array<{ account: SocialAccount; workspaceName: string; brandName: string }> {
  return db
    .select({ account: socialAccounts, workspaceName: workspaces.name, brandName: brands.name })
    .from(socialAccounts)
    .innerJoin(workspaces, eq(workspaces.id, socialAccounts.workspaceId))
    .innerJoin(brands, eq(brands.id, socialAccounts.brandId))
    .where(
      and(
        eq(socialAccounts.platform, 'linkedin'),
        eq(workspaces.organisationId, organisationId),
        eq(workspaces.isInternal, false),
      ),
    )
    .orderBy(workspaces.name, socialAccounts.handle)
    .all();
}

/** The vanity name an account is known by: from its page address, else its handle. */
export function vanityOf(account: Pick<SocialAccount, 'handle' | 'profileUrl'>): string {
  return linkedinVanityFromUrl(account.profileUrl) ?? account.handle.toLowerCase();
}

/**
 * Links each unlinked LinkedIn account to the page whose vanity name is its own
 * (`linkedin.com/showcase/creatrgrid` or the handle `creatrgrid`), when exactly one available page
 * matches and no other account uses it. Returns how many were linked.
 */
export function autoLink(db: Database, connection: LinkedinConnection, now: Date): number {
  const pages = db
    .select()
    .from(linkedinPages)
    .where(
      and(eq(linkedinPages.connectionId, connection.id), isNull(linkedinPages.unavailableSince)),
    )
    .all();
  const accounts = organisationLinkedinAccounts(db, connection.organisationId).map(
    (row) => row.account,
  );
  const used = new Set(
    accounts
      .filter((account) => account.linkedinConnectionId !== null)
      .map((account) => account.platformAccountId),
  );
  let linked = 0;
  for (const account of accounts) {
    if (account.linkedinConnectionId !== null) continue;
    const vanity = vanityOf(account);
    const matches = pages.filter((page) => page.vanityName !== null && page.vanityName === vanity);
    const [page] = matches;
    if (matches.length !== 1 || page === undefined || used.has(page.organizationId)) continue;
    // Another row (in another organisation) may already hold this page's ID.
    const taken = db
      .select({ id: socialAccounts.id })
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.platform, 'linkedin'),
          eq(socialAccounts.platformAccountId, page.organizationId),
        ),
      )
      .get();
    if (taken !== undefined && taken.id !== account.id) continue;
    db.update(socialAccounts)
      .set({
        linkedinConnectionId: connection.id,
        platformAccountId: page.organizationId,
        connectionStatus: connection.status,
        ...(account.profileUrl === null && page.vanityName !== null
          ? { profileUrl: linkedinPageAddress(page.kind, page.vanityName) }
          : {}),
        updatedAt: now,
      })
      .where(eq(socialAccounts.id, account.id))
      .run();
    used.add(page.organizationId);
    linked += 1;
  }
  return linked;
}

/** Puts every account linked to the login back to connected, after a fresh login. */
export function markLinkedAccountsConnected(db: Database, connectionId: string, now: Date): void {
  db.update(socialAccounts)
    .set({ connectionStatus: 'connected', updatedAt: now })
    .where(eq(socialAccounts.linkedinConnectionId, connectionId))
    .run();
}

/**
 * Links a page to an account, or unlinks it (`accountId` null). Linking an account that used
 * another page moves it to this one. Unlinking is refused while posts to the account are
 * scheduled or publishing, because they would change from being posted by the app to by hand.
 */
export function linkPage(
  db: Database,
  connection: LinkedinConnection,
  page: LinkedinPage,
  accountId: string | null,
  now: Date,
): void {
  db.transaction((tx) => {
    const current = tx
      .select()
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.platform, 'linkedin'),
          eq(socialAccounts.platformAccountId, page.organizationId),
        ),
      )
      .get();
    if (accountId === null) {
      if (current === undefined) return;
      refuseWhileActive(tx, current, 'unlink');
      tx.update(socialAccounts)
        .set({
          linkedinConnectionId: null,
          platformAccountId: null,
          connectionStatus: 'not_connected',
          updatedAt: now,
        })
        .where(eq(socialAccounts.id, current.id))
        .run();
      return;
    }
    if (current !== undefined && current.id !== accountId) {
      throw new AssignmentRefused(
        `${page.name} is already linked to ${formatAccountName('linkedin', current.handle)}. Unlink it there first.`,
      );
    }
    if (page.unavailableSince !== null) {
      throw new AssignmentRefused(
        `LinkedIn no longer lists ${page.name} for this login. Press Refresh pages, or reconnect LinkedIn as an admin of the page.`,
      );
    }
    const account = tx
      .select({ account: socialAccounts, organisationId: workspaces.organisationId })
      .from(socialAccounts)
      .innerJoin(workspaces, eq(workspaces.id, socialAccounts.workspaceId))
      .where(and(eq(socialAccounts.id, accountId), eq(workspaces.isInternal, false)))
      .get();
    if (
      account === undefined ||
      account.account.platform !== 'linkedin' ||
      account.organisationId !== connection.organisationId
    ) {
      throw new AssignmentRefused('That LinkedIn account is not in this organisation.');
    }
    tx.update(socialAccounts)
      .set({
        linkedinConnectionId: connection.id,
        platformAccountId: page.organizationId,
        connectionStatus: connection.status,
        ...(account.account.profileUrl === null && page.vanityName !== null
          ? { profileUrl: linkedinPageAddress(page.kind, page.vanityName) }
          : {}),
        updatedAt: now,
      })
      .where(eq(socialAccounts.id, accountId))
      .run();
  });
}

/**
 * Disconnects the login: every linked account goes back to being posted by hand, and the stored
 * tokens and page list are deleted. Refused while posts to a linked account are scheduled or
 * publishing.
 */
export function disconnect(db: Database, connection: LinkedinConnection, now: Date): void {
  db.transaction((tx) => {
    const linked = tx
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.linkedinConnectionId, connection.id))
      .all();
    for (const account of linked) refuseWhileActive(tx, account, 'disconnect');
    if (linked.length > 0) {
      tx.update(socialAccounts)
        .set({
          linkedinConnectionId: null,
          platformAccountId: null,
          connectionStatus: 'not_connected',
          updatedAt: now,
        })
        .where(
          inList(
            socialAccounts.id,
            linked.map((account) => account.id),
          ),
        )
        .run();
    }
    tx.delete(schema.linkedinConnections)
      .where(eq(schema.linkedinConnections.id, connection.id))
      .run();
  });
}

export function toConnectionDto(connection: LinkedinConnection, now: Date): LinkedinConnectionDto {
  const ends = loginEndsAt(connection);
  const ended = ends.getTime() <= now.getTime();
  return {
    state: connection.status === 'connected' && !ended ? 'connected' : 'needs_attention',
    connectedAt: connection.createdAt.toISOString(),
    loginEndsAt: ends.toISOString(),
    refreshable: connection.refreshTokenCiphertext !== null,
    message:
      connection.status === 'connected' && !ended
        ? null
        : (connection.statusMessage ??
          'The LinkedIn login has ended. Press Reconnect LinkedIn and log in as an admin of the pages.'),
    pagesCheckedAt: connection.pagesCheckedAt?.toISOString() ?? null,
  };
}

/** The pages of a login, each with the account using it, and the accounts a page can be given to. */
export function overviewOf(
  db: Database,
  organisationId: string,
  connection: LinkedinConnection | undefined,
): { pages: LinkedinPageDto[]; accounts: LinkedinAccountOptionDto[] } {
  const accounts = organisationLinkedinAccounts(db, organisationId);
  const pages =
    connection === undefined
      ? []
      : db
          .select()
          .from(linkedinPages)
          .where(eq(linkedinPages.connectionId, connection.id))
          .orderBy(linkedinPages.kind, linkedinPages.name)
          .all();
  const linkedTo = (page: LinkedinPage) =>
    accounts.find(
      (row) =>
        row.account.linkedinConnectionId === page.connectionId &&
        row.account.platformAccountId === page.organizationId,
    );
  return {
    pages: pages.map((page) => {
      const user = linkedTo(page);
      return {
        id: page.id,
        name: page.name,
        vanityName: page.vanityName,
        kind: page.kind,
        address: page.vanityName === null ? null : linkedinPageAddress(page.kind, page.vanityName),
        role: page.role,
        available: page.unavailableSince === null,
        assignment:
          user === undefined
            ? null
            : {
                accountId: user.account.id,
                handle: user.account.handle,
                workspaceName: user.workspaceName,
                brandName: user.brandName,
              },
      };
    }),
    accounts: accounts.map((row) => ({
      accountId: row.account.id,
      handle: row.account.handle,
      workspaceName: row.workspaceName,
      brandName: row.brandName,
      pageId:
        connection === undefined || row.account.linkedinConnectionId !== connection.id
          ? null
          : (pages.find((page) => page.organizationId === row.account.platformAccountId)?.id ??
            null),
    })),
  };
}

/** How one account's link to a page is shown in the accounts list. No token is in it. */
export function toLinkedinAccountDto(
  account: SocialAccount,
  connection: LinkedinConnection | undefined,
  page: LinkedinPage | undefined,
  now: Date,
): LinkedinAccountDto | null {
  if (account.platform !== 'linkedin' || connection === undefined) return null;
  const problem =
    page !== undefined && page.unavailableSince !== null
      ? LINKEDIN_PAGE_REFUSED_MESSAGE
      : linkedinAccountProblem(account, connection, now);
  return {
    state: problem === null ? 'connected' : 'needs_attention',
    pageName: page?.name ?? null,
    vanityName: page?.vanityName ?? null,
    kind: page?.kind ?? 'company',
    loginEndsAt: loginEndsAt(connection).toISOString(),
    message: problem,
  };
}
