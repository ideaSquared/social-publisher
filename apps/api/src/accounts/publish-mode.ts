import { and, inArray, isNotNull, not, or, sql } from 'drizzle-orm';
import {
  ALWAYS_AUTOMATIC_PLATFORMS,
  ALWAYS_MANUAL_PLATFORMS,
  EITHER_PLATFORMS,
  accountPublishMode,
} from '@sp/contracts';
import type { AccountPublishMode } from '@sp/contracts';
import { schema } from '../db/index.js';
import type { SocialAccount } from '../db/index.js';

const { socialAccounts } = schema;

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
