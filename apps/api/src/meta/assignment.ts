import { and, count, eq, sql } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import {
  PLATFORM_RULES,
  formatAccountName,
  isPlatformUrl,
  normaliseAccountName,
} from '@sp/contracts';
import type { Platform } from '@sp/contracts';
import type {
  Database,
  MetaConnection,
  MetaFacebookPage,
  MetaInstagramAccount,
  SocialAccount,
  Transaction,
} from '../db/index.js';
import { schema } from '../db/index.js';

const { socialAccounts, publicationVariants, workspaces, brands } = schema;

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
        inList(publicationVariants.status, ACTIVE_VARIANT_STATUSES),
      ),
    )
    .get()?.value;
  return { active: active ?? 0, all: all ?? 0 };
}

export function refuseWhileActive(db: Db, account: SocialAccount, action: string): void {
  const { active } = variantCounts(db, account.id);
  if (active > 0) {
    throw new AssignmentRefused(
      `${formatAccountName(account.platform, account.handle)} has ${plural(active, 'post', 'posts')} scheduled or publishing. ` +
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

/** A Meta account ready to be assigned: what the `social_accounts` row is made from. */
interface AssignTarget {
  readonly platform: Extract<Platform, 'instagram' | 'facebook'>;
  /** Instagram's user ID, or the Facebook Page ID. */
  readonly platformAccountId: string;
  /** What the account is called: the Instagram handle, or the Page name. */
  readonly name: string;
  /** Set as the account's profile address when given. */
  readonly profileUrl: string | null;
  /** What to call it in messages: "Instagram account", "Facebook Page". */
  readonly kind: string;
  /** What its name is called in messages: "handle" or "name". */
  readonly nameWord: 'handle' | 'name';
}

/**
 * Assigns a Meta account to a brand, and so to that brand's workspace.
 *
 * What "assigned" means is a `social_accounts` row of the right platform whose
 * `platform_account_id` is the account's own ID, linked to the organisation's login. Names are
 * unique per platform ignoring case, so there is at most one row for an account:
 *
 * - no row yet: one is created in the brand;
 * - a hand-made row with the same name (ignoring case) in that brand: it is linked, not duplicated;
 * - a row in another brand or workspace: it is moved, but only if nothing refers to it. A
 *   scheduled or publishing post is the reason given first; any other post (a draft, or one that
 *   has failed or been published) also stops a move, because it would end up in a different
 *   brand from the account it targets. To free the account, remove those posts from it.
 *
 * Runs in one transaction. Refusals roll everything back.
 */
function assignMetaAccount(
  db: Database,
  connection: MetaConnection,
  target: AssignTarget,
  request: AssignRequest,
): SocialAccount {
  const label = formatAccountName(target.platform, target.name);
  return db.transaction((tx) => {
    const brand = tx
      .select({
        id: brands.id,
        workspaceId: brands.workspaceId,
        organisationId: workspaces.organisationId,
      })
      .from(brands)
      .innerJoin(workspaces, eq(workspaces.id, brands.workspaceId))
      .where(
        and(
          eq(brands.id, request.brandId),
          eq(brands.workspaceId, request.workspaceId),
          eq(workspaces.isInternal, false),
        ),
      )
      .get();
    if (brand === undefined || brand.organisationId !== request.organisationId) {
      throw new AssignmentRefused('That brand does not belong to that workspace.');
    }

    const byId = tx
      .select()
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.platform, target.platform),
          eq(socialAccounts.platformAccountId, target.platformAccountId),
        ),
      )
      .get();
    const byName = tx
      .select()
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.platform, target.platform),
          sql`lower(${socialAccounts.handle}) = lower(${target.name})`,
        ),
      )
      .get();
    if (byId !== undefined && byName !== undefined && byId.id !== byName.id) {
      throw new AssignmentRefused(
        `Another account already uses the ${target.nameWord} ${label}. Delete it from its workspace first.`,
      );
    }
    const existing = byId ?? byName;
    const status = connection.status;
    const profileUrl =
      target.profileUrl !== null && isPlatformUrl(target.platform, target.profileUrl)
        ? target.profileUrl
        : null;

    if (existing === undefined) {
      return tx
        .insert(socialAccounts)
        .values({
          workspaceId: request.workspaceId,
          brandId: request.brandId,
          platform: target.platform,
          handle: target.name,
          profileUrl,
          connectionStatus: status,
          platformAccountId: target.platformAccountId,
          metaConnectionId: connection.id,
        })
        .returning()
        .get();
    }

    if (
      existing.platformAccountId !== null &&
      existing.platformAccountId !== target.platformAccountId
    ) {
      throw new AssignmentRefused(
        `${formatAccountName(target.platform, existing.handle)} is already connected to a different ${target.kind}.`,
      );
    }
    const home = tx
      .select({ organisationId: workspaces.organisationId, name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, existing.workspaceId))
      .get();
    if (home?.organisationId !== request.organisationId) {
      throw new AssignmentRefused(
        `The ${target.nameWord} ${formatAccountName(target.platform, existing.handle)} is already in use.`,
      );
    }

    const inPlace =
      existing.workspaceId === request.workspaceId && existing.brandId === request.brandId;
    if (!inPlace) {
      refuseWhileActive(tx, existing, 'move');
      const { all } = variantCounts(tx, existing.id);
      if (all > 0) {
        throw new AssignmentRefused(
          `${formatAccountName(target.platform, existing.handle)} is used by ${plural(all, 'post', 'posts')} in ${home.name}, so it cannot move to another brand. ` +
            'Remove it from those posts first.',
        );
      }
    }

    return tx
      .update(socialAccounts)
      .set({
        workspaceId: request.workspaceId,
        brandId: request.brandId,
        platformAccountId: target.platformAccountId,
        metaConnectionId: connection.id,
        connectionStatus: status,
        // Only a Page's own address replaces what was typed; an Instagram account keeps its address.
        ...(profileUrl === null ? {} : { profileUrl }),
        updatedAt: request.now,
      })
      .where(eq(socialAccounts.id, existing.id))
      .returning()
      .get();
  });
}

/** Assigns an Instagram account Meta returned to a brand. See `assignMetaAccount`. */
export function assignInstagramAccount(
  db: Database,
  connection: MetaConnection,
  discovered: MetaInstagramAccount,
  request: AssignRequest,
): SocialAccount {
  const label = formatAccountName('instagram', discovered.username);
  if (discovered.unavailableSince !== null) {
    throw new AssignmentRefused(
      `${label} is no longer available from Meta. Refresh the accounts, or connect again and share it.`,
    );
  }
  if (!PLATFORM_RULES.instagram.namePattern.test(discovered.username)) {
    throw new AssignmentRefused(`${label} is not a handle this app can store.`);
  }
  return assignMetaAccount(
    db,
    connection,
    {
      platform: 'instagram',
      platformAccountId: discovered.instagramUserId,
      name: discovered.username,
      profileUrl: null,
      kind: 'Instagram account',
      nameWord: 'handle',
    },
    request,
  );
}

/**
 * Assigns a Facebook Page Meta returned to a brand. The account is named after the Page, and
 * its profile address becomes the Page's link when Meta gave one on facebook.com. From then on
 * posts to it are published by the app instead of being posted by hand.
 */
export function assignFacebookPage(
  db: Database,
  connection: MetaConnection,
  discovered: MetaFacebookPage,
  request: AssignRequest,
): SocialAccount {
  const name = normaliseAccountName('facebook', discovered.name);
  if (discovered.unavailableSince !== null) {
    throw new AssignmentRefused(
      `${name} is no longer available from Meta. Refresh the accounts, or connect again and share it.`,
    );
  }
  if (!PLATFORM_RULES.facebook.namePattern.test(name)) {
    throw new AssignmentRefused(`${name} is not a Page name this app can store.`);
  }
  return assignMetaAccount(
    db,
    connection,
    {
      platform: 'facebook',
      platformAccountId: discovered.pageId,
      name,
      profileUrl: discovered.link,
      kind: 'Facebook Page',
      nameWord: 'name',
    },
    request,
  );
}

/**
 * Stops a Meta account being used by a workspace ("Do not use").
 *
 * The account row stays where it is, as "not connected", with its posts and history. It cannot
 * publish. A Facebook account then goes back to being posted by hand. Refused while any post
 * for it is scheduled or publishing, because those would fail or change how they go out. Does
 * nothing when the account is not assigned.
 */
export function unassignMetaAccount(
  db: Database,
  platform: 'instagram' | 'facebook',
  platformAccountId: string,
  now: Date,
): void {
  db.transaction((tx) => {
    const account = tx
      .select()
      .from(socialAccounts)
      .where(
        and(
          eq(socialAccounts.platform, platform),
          eq(socialAccounts.platformAccountId, platformAccountId),
        ),
      )
      .get();
    if (account === undefined) return;
    refuseWhileActive(tx, account, 'stop using');
    tx.update(socialAccounts)
      .set({
        platformAccountId: null,
        metaConnectionId: null,
        connectionStatus: 'not_connected',
        updatedAt: now,
      })
      .where(eq(socialAccounts.id, account.id))
      .run();
  });
}
