import { and, isNotNull, isNull, or, inArray } from 'drizzle-orm';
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

/**
 * An account is "linked" when it is assigned to a Meta account (an Instagram account or a
 * Facebook Page) through the organisation's login. Disconnecting or an expired login does not
 * unlink it: it stays linked and its posts fail as "not connected" instead of falling back to
 * being posted by hand. Only "Do not use" unlinks.
 */
export function isLinked(account: Pick<SocialAccount, 'metaConnectionId'>): boolean {
  return account.metaConnectionId !== null;
}

/** How one account's posts go out. The one place the per-account rule is applied in code. */
export function publishModeOf(
  account: Pick<SocialAccount, 'platform' | 'metaConnectionId'>,
): AccountPublishMode {
  return accountPublishMode(account.platform, isLinked(account));
}

/**
 * The same rule as `publishModeOf`, as a database condition on `social_accounts`: the platform
 * always publishes automatically, or it decides per account and the account is linked.
 */
export function accountIsAutomatic() {
  return or(
    inArray(socialAccounts.platform, [...ALWAYS_AUTOMATIC_PLATFORMS]),
    and(
      inArray(socialAccounts.platform, [...EITHER_PLATFORMS]),
      isNotNull(socialAccounts.metaConnectionId),
    ),
  );
}

/** The opposite condition: the platform is always manual, or it decides per account and the account is not linked. */
export function accountIsManual() {
  return or(
    inArray(socialAccounts.platform, [...ALWAYS_MANUAL_PLATFORMS]),
    and(
      inArray(socialAccounts.platform, [...EITHER_PLATFORMS]),
      isNull(socialAccounts.metaConnectionId),
    ),
  );
}
