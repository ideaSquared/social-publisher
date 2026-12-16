import { and, inArray, isNotNull, not, or, sql } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import {
  ALWAYS_AUTOMATIC_PLATFORMS,
  ALWAYS_MANUAL_PLATFORMS,
  CAROUSEL_MIN_IMAGES,
  EITHER_PLATFORMS,
  PLATFORMS,
  PLATFORM_RULES,
  accountPublishMode,
  variantPublishMode,
} from '@sp/contracts';
import type { AccountPublishMode, PostFormat } from '@sp/contracts';
import { schema } from '../db/index.js';
import type { Database, SocialAccount } from '../db/index.js';

const { socialAccounts, publicationVariants, posts, postMedia } = schema;

/** The columns that say whether an account is linked. Select these to resolve its mode. */
export interface LinkColumns {
  readonly metaConnectionId: string | null;
  readonly discordWebhookCiphertext: string | null;
  readonly tiktokConnectionId: string | null;
  readonly youtubeConnectionId: string | null;
  readonly linkedinConnectionId: string | null;
  readonly postizIntegrationId: string | null;
}

/** The same columns, for a `select`. */
export const linkSelection = {
  metaConnectionId: socialAccounts.metaConnectionId,
  discordWebhookCiphertext: socialAccounts.discordWebhookCiphertext,
  tiktokConnectionId: socialAccounts.tiktokConnectionId,
  youtubeConnectionId: socialAccounts.youtubeConnectionId,
  linkedinConnectionId: socialAccounts.linkedinConnectionId,
  postizIntegrationId: socialAccounts.postizIntegrationId,
};

/**
 * An account is "linked" when it has what its platform's `linkVia` asks for: it is assigned to a
 * Meta account (Instagram, Facebook) through the organisation's login, or it has a stored
 * Discord webhook, or it has its own TikTok or YouTube login, or it is linked to a page of the
 * organisation's LinkedIn login, or (TikTok) it is linked to a TikTok channel in Postiz. An
 * expired login does not unlink it:
 * it stays linked and its posts fail as "not connected" instead of falling back to being posted
 * by hand. Only "Do not use" (Meta), removing the webhook (Discord) or disconnecting (TikTok, YouTube)
 * unlinks, as does unlinking a LinkedIn page or disconnecting LinkedIn, or unlinking Postiz. A
 * Postiz link whose API key has been removed stays linked too, and its posts fail as "not
 * connected".
 */
export function isLinked(account: LinkColumns): boolean {
  return (
    account.metaConnectionId !== null ||
    account.discordWebhookCiphertext !== null ||
    account.tiktokConnectionId !== null ||
    account.youtubeConnectionId !== null ||
    account.linkedinConnectionId !== null ||
    account.postizIntegrationId !== null
  );
}

/** How one account's posts go out. The one place the per-account rule is applied in code. */
export function publishModeOf(
  account: Pick<SocialAccount, 'platform'> & LinkColumns,
): AccountPublishMode {
  return accountPublishMode(account.platform, isLinked(account));
}

/** The same test as `isLinked`, as a database condition on `social_accounts`. */
function linked() {
  return sql`(${isNotNull(socialAccounts.metaConnectionId)} or ${isNotNull(socialAccounts.discordWebhookCiphertext)} or ${isNotNull(socialAccounts.tiktokConnectionId)} or ${isNotNull(socialAccounts.youtubeConnectionId)} or ${isNotNull(socialAccounts.linkedinConnectionId)} or ${isNotNull(socialAccounts.postizIntegrationId)})`;
}

/**
 * The same rule as `publishModeOf`, as a database condition on `social_accounts`: the platform
 * always publishes automatically, or it decides per account and the account is linked.
 */
export function accountIsAutomatic() {
  return or(
    inList(socialAccounts.platform, [...ALWAYS_AUTOMATIC_PLATFORMS]),
    and(inList(socialAccounts.platform, [...EITHER_PLATFORMS]), linked()),
  );
}

/** The opposite condition: the platform is always manual, or it decides per account and the account is not linked. */
export function accountIsManual() {
  return or(
    inList(socialAccounts.platform, [...ALWAYS_MANUAL_PLATFORMS]),
    and(inList(socialAccounts.platform, [...EITHER_PLATFORMS]), not(linked())),
  );
}

// ---------- Per variant: the account's mode, the post's format and its images together ----------
//
// A video format with no video stored, a stored video sent to a platform whose provider cannot
// send one, a carousel with fewer than two images, and a post with several images sent to a
// platform whose provider cannot send them, are posted by hand whatever the account's own mode.
// These are the only functions that combine the account and the post. The engine's queries,
// "Save and post now", the ready list and the post DTOs all go through them.

/**
 * How one variant goes out: the account's mode, overridden by the post's format and images.
 *
 * A variant the app itself published (it holds the platform's ID for it) follows the account
 * alone: it was sent, so what it can be asked or told afterwards must not change when its
 * images are cleaned up 30 days later.
 */
export function variantModeOf(
  account: Pick<SocialAccount, 'platform'> & LinkColumns,
  format: PostFormat | null,
  imageCount: number,
  externalPostId: string | null = null,
  hasVideo = false,
  handledOutside = false,
  trend = false,
): AccountPublishMode {
  // Recorded as posted on the platform itself, or a trend post (it needs the platform's own
  // trending sound): by hand, whatever the account is.
  if (handledOutside || trend) return 'manual';
  if (externalPostId !== null) return publishModeOf(account);
  return variantPublishMode(publishModeOf(account), format, account.platform, imageCount, hasVideo);
}

/**
 * The same rule as `variantPublishMode`'s override, as a database condition on
 * `publication_variants`: the post is a trend, or its format or images mean the app has nothing
 * it can send to this variant's platform. Written as correlated sub-selects, so it can be used in any query
 * on `publication_variants`, including an `update`.
 */
function postIsByHandForVariant() {
  const imageCount = sql`(select count(*) from ${postMedia} where ${postMedia.postId} = ${publicationVariants.postId} and ${postMedia.role} = 'image')`;
  const hasVideo = sql`exists (select 1 from ${postMedia} where ${postMedia.postId} = ${publicationVariants.postId} and ${postMedia.role} = 'video')`;
  const format = sql`coalesce((select ${posts.format} from ${posts} where ${posts.id} = ${publicationVariants.postId}), '')`;
  const platform = sql`(select ${socialAccounts.platform} from ${socialAccounts} where ${socialAccounts.id} = ${publicationVariants.socialAccountId})`;
  const multiPlatforms = PLATFORMS.filter((name) => PLATFORM_RULES[name].multiImagePublishing);
  const multi = sql.join(
    multiPlatforms.map((name) => sql`${name}`),
    sql`, `,
  );
  const videoPlatforms = PLATFORMS.filter((name) => PLATFORM_RULES[name].videoPublishing);
  const videoOk = sql.join(
    videoPlatforms.map((name) => sql`${name}`),
    sql`, `,
  );
  // A platform that is sent videos only (TikTok, YouTube) is by hand for any post without a video.
  const videoOnlyPlatforms = PLATFORMS.filter((name) => PLATFORM_RULES[name].videoOnly);
  const videoOnly = sql.join(
    videoOnlyPlatforms.map((name) => sql`${name}`),
    sql`, `,
  );
  const trend = sql`exists (select 1 from ${posts} where ${posts.id} = ${publicationVariants.postId} and ${posts.kind} = 'trend')`;
  // The same rules as `variantModeOf`, in the same order: a variant recorded as handled outside
  // the app, or of a trend post, is by hand; a stored video is by hand unless the platform can
  // send one, and only then do the video-only, format and image rules apply.
  return sql`(${publicationVariants.handledOutside} = 1 or ${trend} or (case
    when ${hasVideo} then ${platform} not in (${videoOk})
    else (${platform} in (${videoOnly})
      or ${format} = 'video'
      or (${format} = 'carousel' and ${imageCount} < ${CAROUSEL_MIN_IMAGES})
      or (${imageCount} >= ${CAROUSEL_MIN_IMAGES} and ${platform} not in (${multi})))
    end))`;
}

/**
 * The same rule as `variantModeOf`, as a database condition on `publication_variants`: the
 * account is published to by the app, and the post is one the app can send there.
 */
export function variantIsAutomatic(db: Database) {
  return and(
    inArray(
      publicationVariants.socialAccountId,
      db.select({ id: socialAccounts.id }).from(socialAccounts).where(accountIsAutomatic()),
    ),
    not(postIsByHandForVariant()),
  );
}

/** The opposite condition: the account is posted by hand, or the post is by hand on this platform. */
export function variantIsManual(db: Database) {
  return or(
    inArray(
      publicationVariants.socialAccountId,
      db.select({ id: socialAccounts.id }).from(socialAccounts).where(accountIsManual()),
    ),
    postIsByHandForVariant(),
  );
}
