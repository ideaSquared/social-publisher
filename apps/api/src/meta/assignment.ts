import { and, count, eq, inArray } from 'drizzle-orm';
import { PLATFORM_RULES, formatAccountName } from '@sp/contracts';
import type {
  Database,
  MetaConnection,
  MetaInstagramAccount,
  SocialAccount,
  Transaction,
} from '../db/index.js';
import { schema } from '../db/index.js';

const { socialAccounts, publicationVariants, workspaces, brands } = schema;

/** An Instagram handle as shown in messages. */
const instagramName = (handle: string): string => formatAccountName('instagram', handle);

/** A change was refused for a reason the user can act on. The message is shown as it is. */
export class AssignmentRefused extends Error {}

/** Posts in these states are waiting to go out, so the account cannot be moved from under them. */
const ACTIVE_VARIANT_STATUSES = ['scheduled', 'publishing'] as const;

type Db = Database | Transaction;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function variantCounts(db: Db, accountId: string): { active: number; all: number } {
  const all = db
    .select({ value: count() })
    .from(publicationVariants)
    .where(eq(publicationVariants.socialAccountId, accountId))
    .get()?.value;
  const active = db
    .select({ value: count() })
    .from(publicationVariants)
    .where(
      and(
        eq(publicationVariants.socialAccountId, accountId),
        inArray(publicationVariants.status, ACTIVE_VARIANT_STATUSES),
      ),
    )
    .get()?.value;
  return { active: active ?? 0, all: all ?? 0 };
}

function refuseWhileActive(db: Db, account: SocialAccount, action: string): void {
  const { active } = variantCounts(db, account.id);
  if (active > 0) {
    throw new AssignmentRefused(
      `${instagramName(account.handle)} has ${plural(active, 'post', 'posts')} scheduled or publishing. ` +
        `Cancel ${active === 1 ? 'it' : 'them'} or wait until ${active === 1 ? 'it has' : 'they have'} been published before you ${action} this account.`,
    );
  }
}

export interface AssignRequest {
  readonly organisationId: string;
  readonly workspaceId: string;
  readonly brandId: string;
  readonly now: Date;
}

/**
 * Assigns an Instagram account Meta returned to a brand, and so to that brand's workspace.
 *
 * What "assigned" means is a `social_accounts` row whose `instagram_user_id` is the account's
 * Instagram ID, linked to the organisation's login. Handles are unique per platform, so there
 * is at most one row for an Instagram account:
 *
 * - no row yet: one is created in the brand;
 * - a hand-made row with the same handle in that brand: it is linked, not duplicated;
 * - a row in another brand or workspace: it is moved, but only if nothing refers to it. A
 *   scheduled or publishing post is the reason given first; any other post (a draft, or one that
 *   has failed or been published) also stops a move, because it would end up in a different
 *   brand from the account it targets. To free the account, remove those posts from it.
 *
 * Runs in one transaction. Refusals roll everything back.
 */
export function assignInstagramAccount(
  db: Database,
  connection: MetaConnection,
  discovered: MetaInstagramAccount,
  request: AssignRequest,
): SocialAccount {
  if (discovered.unavailableSince !== null) {
    throw new AssignmentRefused(
      `${instagramName(discovered.username)} is no longer available from Meta. Refresh the accounts, or connect again and share it.`,
    );
  }
  if (!PLATFORM_RULES.instagram.namePattern.test(discovered.username)) {
    throw new AssignmentRefused(
      `${instagramName(discovered.username)} is not a handle this app can store.`,
    );
  }

  return db.transaction((tx) => {
    const brand = tx
      .select({
        id: brands.id,
        workspaceId: brands.workspaceId,
        organisationId: workspaces.organisationId,
      })
      .from(brands)
      .innerJoin(workspaces, eq(workspaces.id, brands.workspaceId))
      .where(and(eq(brands.id, request.brandId), eq(brands.workspaceId, request.workspaceId)))
      .get();
    if (brand === undefined || brand.organisationId !== request.organisationId) {
      throw new AssignmentRefused('That brand does not belong to that workspace.');
    }

    const byId = tx
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.instagramUserId, discovered.instagramUserId))
      .get();
    const byHandle = tx
      .select()
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.platform, 'instagram'),
          eq(socialAccounts.handle, discovered.username),
        ),
      )
      .get();
    if (byId !== undefined && byHandle !== undefined && byId.id !== byHandle.id) {
      throw new AssignmentRefused(
        `Another account already uses the handle ${instagramName(discovered.username)}. Delete it from its workspace first.`,
      );
    }
    const existing = byId ?? byHandle;
    const status = connection.status;

    if (existing === undefined) {
      return tx
        .insert(socialAccounts)
        .values({
          workspaceId: request.workspaceId,
          brandId: request.brandId,
          platform: 'instagram',
          handle: discovered.username,
          connectionStatus: status,
          instagramUserId: discovered.instagramUserId,
          metaConnectionId: connection.id,
        })
        .returning()
        .get();
    }

    if (
      existing.instagramUserId !== null &&
      existing.instagramUserId !== discovered.instagramUserId
    ) {
      throw new AssignmentRefused(
        `${instagramName(existing.handle)} is already connected to a different Instagram account.`,
      );
    }
    const home = tx
      .select({ organisationId: workspaces.organisationId, name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, existing.workspaceId))
      .get();
    if (home?.organisationId !== request.organisationId) {
      throw new AssignmentRefused(
        `The handle ${instagramName(existing.handle)} is already in use.`,
      );
    }

    const inPlace =
      existing.workspaceId === request.workspaceId && existing.brandId === request.brandId;
    if (!inPlace) {
      refuseWhileActive(tx, existing, 'move');
      const { all } = variantCounts(tx, existing.id);
      if (all > 0) {
        throw new AssignmentRefused(
          `${instagramName(existing.handle)} is used by ${plural(all, 'post', 'posts')} in ${home.name}, so it cannot move to another brand. ` +
            'Remove it from those posts first.',
        );
      }
    }

    return tx
      .update(socialAccounts)
      .set({
        workspaceId: request.workspaceId,
        brandId: request.brandId,
        instagramUserId: discovered.instagramUserId,
        metaConnectionId: connection.id,
        connectionStatus: status,
        updatedAt: request.now,
      })
      .where(eq(socialAccounts.id, existing.id))
      .returning()
      .get();
  });
}

/**
 * Stops an Instagram account being used by a workspace ("Do not use").
 *
 * The account row stays where it is, as "not connected", with its posts and history. It cannot
 * publish. Refused while any post for it is scheduled or publishing, because those would fail.
 * Does nothing when the account is not assigned.
 */
export function unassignInstagramAccount(
  db: Database,
  discovered: MetaInstagramAccount,
  now: Date,
): void {
  db.transaction((tx) => {
    const account = tx
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.instagramUserId, discovered.instagramUserId))
      .get();
    if (account === undefined) return;
    refuseWhileActive(tx, account, 'stop using');
    tx.update(socialAccounts)
      .set({
        instagramUserId: null,
        metaConnectionId: null,
        connectionStatus: 'not_connected',
        updatedAt: now,
      })
      .where(eq(socialAccounts.id, account.id))
      .run();
  });
}
