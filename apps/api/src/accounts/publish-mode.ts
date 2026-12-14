import { and, inArray, isNotNull, not, notInArray, or, sql } from 'drizzle-orm';
import {
  ALWAYS_AUTOMATIC_PLATFORMS,
  ALWAYS_MANUAL_PLATFORMS,
  BY_HAND_FORMATS,
  EITHER_PLATFORMS,
  accountPublishMode,
  variantPublishMode,
} from '@sp/contracts';
import type { AccountPublishMode, PostFormat } from '@sp/contracts';
import { schema } from '../db/index.js';
import type { Database, SocialAccount } from '../db/index.js';

const { socialAccounts, publicationVariants, posts } = schema;

/** The columns that say whether an account is linked. Select these to resolve its mode. */
export interface LinkColumns {
  readonly metaConnectionId: string | null;
  readonly discordWebhookCiphertext: string | null;
}

/** The same columns, for a `select`. */
export const linkSelection = {
  metaConnectionId: socialAccounts.metaConnectionId,
  discordWebhookCiphertext: socialAccounts.discordWebhookCiphertext,
};

/**
 * An account is "linked" when it has what its platform's `linkVia` asks for: it is assigned to a
 * Meta account (Instagram, Facebook) through the organisation's login, or it has a stored
 * Discord webhook. Disconnecting or an expired login does not unlink it: it stays linked and its
 * posts fail as "not connected" instead of falling back to being posted by hand. Only "Do not
 * use" (Meta) or removing the webhook (Discord) unlinks.
 */
export function isLinked(account: LinkColumns): boolean {
  return account.metaConnectionId !== null || account.discordWebhookCiphertext !== null;
}

/** How one account's posts go out. The one place the per-account rule is applied in code. */
export function publishModeOf(
  account: Pick<SocialAccount, 'platform'> & LinkColumns,
): AccountPublishMode {
  return accountPublishMode(account.platform, isLinked(account));
}

/** The same test as `isLinked`, as a database condition on `social_accounts`. */
function linked() {
  return sql`(${isNotNull(socialAccounts.metaConnectionId)} or ${isNotNull(socialAccounts.discordWebhookCiphertext)})`;
}

/**
 * The same rule as `publishModeOf`, as a database condition on `social_accounts`: the platform
 * always publishes automatically, or it decides per account and the account is linked.
 */
export function accountIsAutomatic() {
  return or(
    inArray(socialAccounts.platform, [...ALWAYS_AUTOMATIC_PLATFORMS]),
    and(inArray(socialAccounts.platform, [...EITHER_PLATFORMS]), linked()),
  );
}

/** The opposite condition: the platform is always manual, or it decides per account and the account is not linked. */
export function accountIsManual() {
  return or(
    inArray(socialAccounts.platform, [...ALWAYS_MANUAL_PLATFORMS]),
    and(inArray(socialAccounts.platform, [...EITHER_PLATFORMS]), not(linked())),
  );
}

// ---------- Per variant: the account's mode and the post's format together ----------
//
// A carousel or video cannot be stored by the app, so its variants are posted by hand whatever
// the account's own mode. These are the only functions that combine the two. The engine's
// queries, "Save and post now", the ready list and the post DTOs all go through them.

/** How one variant goes out: the account's mode, overridden by the post's format. */
export function variantModeOf(
  account: Pick<SocialAccount, 'platform'> & LinkColumns,
  format: PostFormat | null,
): AccountPublishMode {
  return variantPublishMode(publishModeOf(account), format);
}

/** The posts whose format is a carousel or video. */
function byHandPosts(db: Database) {
  return db
    .select({ id: posts.id })
    .from(posts)
    .where(inArray(posts.format, [...BY_HAND_FORMATS]));
}

/**
 * The same rule as `variantModeOf`, as a database condition on `publication_variants`: the
 * account is published to by the app, and the post's format is one the app can send.
 */
export function variantIsAutomatic(db: Database) {
  return and(
    inArray(
      publicationVariants.socialAccountId,
      db.select({ id: socialAccounts.id }).from(socialAccounts).where(accountIsAutomatic()),
    ),
    notInArray(publicationVariants.postId, byHandPosts(db)),
  );
}

/** The post's format is a carousel or video, as a condition on `publication_variants`. */
export function variantHasByHandFormat(db: Database) {
  return inArray(publicationVariants.postId, byHandPosts(db));
}

/** The opposite condition: the account is posted by hand, or the post's format is by hand. */
export function variantIsManual(db: Database) {
  return or(
    inArray(
      publicationVariants.socialAccountId,
      db.select({ id: socialAccounts.id }).from(socialAccounts).where(accountIsManual()),
    ),
    inArray(publicationVariants.postId, byHandPosts(db)),
  );
}
