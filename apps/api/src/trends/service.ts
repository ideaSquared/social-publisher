import { and, desc, eq, sql } from 'drizzle-orm';
import { isPastUseBy, sortTrends, utcToZonedDate } from '@sp/contracts';
import type { TrendAccountDto, TrendItemDto, TrendListDto } from '@sp/contracts';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { inList } from '../db/in-list.js';
import type { MediaStorage } from '../media/storage.js';
import type { WorkspaceScope } from '../overview/scope.js';
import { loadDownloads } from '../posts/service.js';

const { posts, publicationVariants, socialAccounts, brands } = schema;

/** The most trend posts the Trends page lists. Far above real use; a guard, not a page size. */
export const TRENDS_LIST_LIMIT = 300;

/**
 * Statuses that count as "posted" for a trend's account: marked as posted (or recorded as handled
 * outside the app), and one marked posted and later marked deleted from the platform.
 */
const POSTED_STATUSES = ['published', 'deleted'] as const;
const isPosted = (status: string): boolean =>
  (POSTED_STATUSES as readonly string[]).includes(status);

/** A trend post is done when it has accounts and every one is posted. As SQL on `posts`. */
function trendIsDone() {
  const own = sql`${publicationVariants.postId} = ${posts.id}`;
  return sql`(exists (select 1 from ${publicationVariants} where ${own})
    and not exists (select 1 from ${publicationVariants} where ${own}
      and ${publicationVariants.status} not in ('published', 'deleted')))`;
}

/** Trend posts in the given workspaces that are not done: the number beside Trends. */
export function countOpenTrends(db: Database, workspaceIds: readonly string[]): number {
  if (workspaceIds.length === 0) return 0;
  return (
    db
      .select({ count: sql<number>`count(*)` })
      .from(posts)
      .where(
        and(
          inList(posts.workspaceId, [...workspaceIds]),
          eq(posts.kind, 'trend'),
          sql`not ${trendIsDone()}`,
        ),
      )
      .get()?.count ?? 0
  );
}

/**
 * The Trends page: every trend post in the scope with what is needed to post it by hand (its
 * video or images to download, the caption for each account, the sound to add), in the order of
 * `sortTrends`. `today` is worked out in each venture's own time zone.
 */
export function listTrends(
  db: Database,
  storage: MediaStorage,
  scope: WorkspaceScope,
  now: Date = new Date(),
  /** True when Postiz is set up on the server, so a linked TikTok account can "Send to TikTok". */
  postizConfigured = false,
): TrendListDto {
  if (scope.ids.length === 0) return { items: [], openCount: 0 };
  const rows = db
    .select({ post: posts, brandName: brands.name })
    .from(posts)
    .innerJoin(brands, eq(brands.id, posts.brandId))
    .where(and(inList(posts.workspaceId, [...scope.ids]), eq(posts.kind, 'trend')))
    .orderBy(desc(posts.createdAt), desc(posts.id))
    .limit(TRENDS_LIST_LIMIT)
    .all();
  const postIds = rows.map((row) => row.post.id);
  const variantRows =
    postIds.length === 0
      ? []
      : db
          .select({
            variant: publicationVariants,
            platform: socialAccounts.platform,
            handle: socialAccounts.handle,
            profileUrl: socialAccounts.profileUrl,
            postizChannel: socialAccounts.postizChannelName,
            postizIntegrationId: socialAccounts.postizIntegrationId,
          })
          .from(publicationVariants)
          .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
          .where(inList(publicationVariants.postId, postIds))
          .orderBy(socialAccounts.platform, socialAccounts.handle)
          .all();
  const accountsByPost = new Map<string, TrendAccountDto[]>();
  for (const {
    variant,
    platform,
    handle,
    profileUrl,
    postizChannel,
    postizIntegrationId,
  } of variantRows) {
    const list = accountsByPost.get(variant.postId) ?? [];
    const posted = isPosted(variant.status);
    list.push({
      variantId: variant.id,
      socialAccountId: variant.socialAccountId,
      platform,
      handle,
      profileUrl,
      caption: variant.caption,
      posted,
      postedAt: posted ? (variant.publishedAt?.toISOString() ?? null) : null,
      postUrl: posted ? variant.externalUrl : null,
      postizChannel:
        postizConfigured && platform === 'tiktok' && postizIntegrationId !== null
          ? (postizChannel ?? '')
          : null,
      sentToInboxAt: variant.inboxSentAt?.toISOString() ?? null,
    });
    accountsByPost.set(variant.postId, list);
  }
  const downloads = loadDownloads(db, storage, postIds);
  const zones = new Map(scope.workspaces.map((workspace) => [workspace.id, workspace.timezone]));

  const items: TrendItemDto[] = rows.map(({ post, brandName }) => {
    const timezone = zones.get(post.workspaceId) ?? 'Europe/London';
    const accounts = accountsByPost.get(post.id) ?? [];
    const { images, video } = downloads(post.id);
    return {
      postId: post.id,
      workspaceId: post.workspaceId,
      workspaceName: scope.names.get(post.workspaceId) ?? '',
      workspaceTimezone: timezone,
      brandId: post.brandId,
      brandName,
      title: post.title,
      postCode: post.postCode,
      trendSound: post.trendSound,
      trendUseBy: post.trendUseBy,
      pastUseBy: isPastUseBy(post.trendUseBy, utcToZonedDate(now, timezone)),
      done: accounts.length > 0 && accounts.every((account) => account.posted),
      checkNotes: post.checkNotes,
      image: images[0] ?? null,
      images,
      video,
      accounts,
      createdAt: post.createdAt.toISOString(),
    };
  });
  return {
    items: sortTrends(items),
    openCount: countOpenTrends(db, scope.ids),
  };
}
