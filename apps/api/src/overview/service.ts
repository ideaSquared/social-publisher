import { and, asc, desc, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import type { SQLWrapper } from 'drizzle-orm';
import {
  ATTENTION_LIST_LIMIT,
  PLATFORMS,
  SEARCH_GROUP_LIMIT,
  linkedinLoginState,
} from '@sp/contracts';
import type {
  AttentionAccountDto,
  AttentionDto,
  AttentionVariantDto,
  Platform,
  SearchAccountDto,
  SearchCampaignDto,
  SearchPostDto,
  SearchResultsDto,
} from '@sp/contracts';
import { unresolvedTests } from '../account-tests/service.js';
import { effectiveConnectionStatus } from '../accounts/routes.js';
import type { Database } from '../db/index.js';
import { loginEndsAt } from '../linkedin/access.js';
import { schema } from '../db/index.js';
import { summarisePublishing } from '../posts/routes.js';
import { captionPreview } from '../text.js';
import { countOpenTrends } from '../trends/service.js';
import type { WorkspaceScope } from './scope.js';

const {
  publicationVariants,
  posts,
  socialAccounts,
  brands,
  workspaces,
  campaigns,
  metaConnections,
  linkedinConnections,
} = schema;

// ---------- Attention ----------

/** Failed and not an unknown result. A failure with no kind counts as failed. */
const failedCondition = and(
  eq(publicationVariants.status, 'failed'),
  or(isNull(publicationVariants.failureKind), ne(publicationVariants.failureKind, 'uncertain')),
);
const unknownResultCondition = and(
  eq(publicationVariants.status, 'failed'),
  eq(publicationVariants.failureKind, 'uncertain'),
);

function countVariants(
  db: Database,
  workspaceIds: readonly string[],
  condition: ReturnType<typeof and>,
): number {
  return (
    db
      .select({ count: sql<number>`count(*)` })
      .from(publicationVariants)
      .where(and(inList(publicationVariants.workspaceId, [...workspaceIds]), condition))
      .get()?.count ?? 0
  );
}

/** The newest-due variants matching a condition, up to the list limit. */
function listAttentionVariants(
  db: Database,
  workspaceIds: readonly string[],
  condition: ReturnType<typeof and>,
  names: ReadonlyMap<string, string>,
): AttentionVariantDto[] {
  return (
    db
      .select({
        variantId: publicationVariants.id,
        postId: posts.id,
        workspaceId: publicationVariants.workspaceId,
        brandName: brands.name,
        platform: socialAccounts.platform,
        handle: socialAccounts.handle,
        title: posts.title,
        caption: publicationVariants.caption,
        failureKind: publicationVariants.failureKind,
        failureReason: publicationVariants.failureReason,
        scheduledAt: publicationVariants.scheduledAt,
      })
      .from(publicationVariants)
      .innerJoin(posts, eq(posts.id, publicationVariants.postId))
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .innerJoin(brands, eq(brands.id, posts.brandId))
      .where(and(inList(publicationVariants.workspaceId, [...workspaceIds]), condition))
      // A variant with no time sorts last.
      .orderBy(desc(publicationVariants.scheduledAt), desc(publicationVariants.id))
      .limit(ATTENTION_LIST_LIMIT)
      .all()
      .map((row) => ({
        variantId: row.variantId,
        postId: row.postId,
        workspaceId: row.workspaceId,
        workspaceName: names.get(row.workspaceId) ?? '',
        brandName: row.brandName,
        platform: row.platform,
        handle: row.handle,
        title: row.title,
        captionPreview: captionPreview(row.caption),
        failureKind: row.failureKind,
        failureReason: row.failureReason,
        scheduledAt: row.scheduledAt?.toISOString() ?? null,
      }))
  );
}

/**
 * Accounts that need reconnecting, worked out the way the accounts list shows them: a stored
 * `needs_attention`, or a login that has passed its expiry. That cannot be done in SQL, so the
 * connected accounts are read and checked in code.
 */
function accountsNeedingReconnection(db: Database, scope: WorkspaceScope): AttentionAccountDto[] {
  return db
    .select({
      account: socialAccounts,
      brandName: brands.name,
      workspaceName: workspaces.name,
      expiresAt: metaConnections.expiresAt,
      linkedin: linkedinConnections,
    })
    .from(socialAccounts)
    .innerJoin(brands, eq(brands.id, socialAccounts.brandId))
    .innerJoin(workspaces, eq(workspaces.id, socialAccounts.workspaceId))
    .leftJoin(metaConnections, eq(metaConnections.id, socialAccounts.metaConnectionId))
    .leftJoin(linkedinConnections, eq(linkedinConnections.id, socialAccounts.linkedinConnectionId))
    .where(
      and(
        inList(socialAccounts.workspaceId, [...scope.ids]),
        ne(socialAccounts.connectionStatus, 'not_connected'),
      ),
    )
    .all()
    .flatMap((row) => {
      const expiresAt = row.expiresAt ?? (row.linkedin === null ? null : loginEndsAt(row.linkedin));
      const status = effectiveConnectionStatus(row.account.connectionStatus, expiresAt);
      if (status !== 'needs_attention') return [];
      return [
        {
          accountId: row.account.id,
          workspaceId: row.account.workspaceId,
          workspaceName: row.workspaceName,
          brandName: row.brandName,
          platform: row.account.platform,
          handle: row.account.handle,
          connectionStatus: status,
        },
      ];
    })
    .sort(
      (a, b) =>
        a.workspaceName.localeCompare(b.workspaceName, 'en') ||
        a.platform.localeCompare(b.platform, 'en') ||
        a.handle.localeCompare(b.handle, 'en'),
    );
}

/**
 * When the LinkedIn login of the scope's organisation ends, if that is within the warning
 * window and has not yet passed. The earliest, should there be several organisations.
 */
function linkedinLoginEnding(db: Database, scope: WorkspaceScope, now: Date): string | null {
  const organisationIds = [
    ...new Set(scope.workspaces.map((workspace) => workspace.organisationId)),
  ];
  if (organisationIds.length === 0) return null;
  const ends = db
    .select()
    .from(linkedinConnections)
    .where(
      and(
        inList(linkedinConnections.organisationId, organisationIds),
        eq(linkedinConnections.status, 'connected'),
      ),
    )
    .all()
    .map((connection) => loginEndsAt(connection).toISOString())
    .filter((end) => linkedinLoginState(end, now) === 'soon')
    .sort();
  return ends[0] ?? null;
}

function countDeletionRequests(db: Database, workspaceIds: readonly string[]): number {
  return (
    db
      .select({ count: sql<number>`count(*)` })
      .from(posts)
      .where(
        and(inList(posts.workspaceId, [...workspaceIds]), isNotNull(posts.deletionRequestedAt)),
      )
      .get()?.count ?? 0
  );
}

/** What needs the person in the given workspaces. Counts are exact; the lists are capped. */
export function getAttention(db: Database, scope: WorkspaceScope): AttentionDto {
  if (scope.ids.length === 0) {
    return {
      counts: {
        failed: 0,
        unknownResult: 0,
        accountsNeedingReconnection: 0,
        readyToPost: 0,
        awaitingApproval: 0,
        deletionRequests: 0,
        testPostsLeftLive: 0,
        openTrends: 0,
      },
      failed: [],
      unknownResult: [],
      accountsNeedingReconnection: [],
      testPostsLeftLive: [],
      oldestReadyToPostAt: null,
      linkedinLoginEndsAt: null,
    };
  }
  // The same function as the publishing summary, so the two can never disagree.
  const summary = summarisePublishing(db, scope.ids);
  const reconnect = accountsNeedingReconnection(db, scope);
  const leftLive = unresolvedTests(db, scope.ids, new Date());
  // Raw SQL returns the stored integer, in milliseconds.
  const oldest = db
    .select({ at: sql<number | null>`min(${publicationVariants.scheduledAt})` })
    .from(publicationVariants)
    .where(
      and(
        inList(publicationVariants.workspaceId, [...scope.ids]),
        eq(publicationVariants.status, 'ready_to_post'),
      ),
    )
    .get()?.at;
  return {
    counts: {
      failed: countVariants(db, scope.ids, failedCondition),
      unknownResult: countVariants(db, scope.ids, unknownResultCondition),
      accountsNeedingReconnection: reconnect.length,
      readyToPost: summary.readyToPost,
      awaitingApproval: summary.awaitingApproval,
      deletionRequests: countDeletionRequests(db, scope.ids),
      testPostsLeftLive: leftLive.length,
      openTrends: countOpenTrends(db, scope.ids),
    },
    failed: listAttentionVariants(db, scope.ids, failedCondition, scope.names),
    unknownResult: listAttentionVariants(db, scope.ids, unknownResultCondition, scope.names),
    accountsNeedingReconnection: reconnect.slice(0, ATTENTION_LIST_LIMIT),
    testPostsLeftLive: leftLive.slice(0, ATTENTION_LIST_LIMIT).map((test) => ({
      testId: test.id,
      accountId: test.socialAccountId,
      workspaceId: test.workspaceId,
      workspaceName: scope.names.get(test.workspaceId) ?? '',
      platform: test.platform,
      handle: test.handle,
      address: test.address,
      message: test.message ?? '',
    })),
    oldestReadyToPostAt:
      oldest === null || oldest === undefined ? null : new Date(oldest).toISOString(),
    linkedinLoginEndsAt: linkedinLoginEnding(db, scope, new Date()),
  };
}

// ---------- Search ----------

/** The escape character used in every `LIKE` below. */
const LIKE_ESCAPE = '!';

/** A `LIKE` pattern that finds the text anywhere, with every character taken literally. */
export function containsPattern(text: string): string {
  return `%${text.replace(/[!%_]/g, (character) => `${LIKE_ESCAPE}${character}`)}%`;
}

const like = (column: SQLWrapper, pattern: string) =>
  sql`${column} like ${pattern} escape ${LIKE_ESCAPE}`;

function searchPosts(db: Database, scope: WorkspaceScope, query: string): SearchPostDto[] {
  const pattern = containsPattern(query);
  const rows = db
    .select({
      id: posts.id,
      workspaceId: posts.workspaceId,
      brandName: brands.name,
      title: posts.title,
      postCode: posts.postCode,
    })
    .from(posts)
    .innerJoin(brands, eq(brands.id, posts.brandId))
    .where(
      and(
        inList(posts.workspaceId, [...scope.ids]),
        or(
          like(posts.title, pattern),
          like(posts.postCode, pattern),
          sql`exists (select 1 from ${publicationVariants}
            where ${publicationVariants.postId} = ${posts.id}
            and ${like(publicationVariants.caption, pattern)})`,
        ),
      ),
    )
    .orderBy(desc(posts.createdAt), desc(posts.id))
    .limit(SEARCH_GROUP_LIMIT)
    .all();
  if (rows.length === 0) return [];

  const variantRows = db
    .select({
      postId: publicationVariants.postId,
      caption: publicationVariants.caption,
      platform: socialAccounts.platform,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .where(
      inList(
        publicationVariants.postId,
        rows.map((row) => row.id),
      ),
    )
    // Variants of one post share a creation time, so order by account to make "first" stable.
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.handle))
    .all();
  const needle = query.toLowerCase();

  return rows.map((row) => {
    const variants = variantRows.filter((variant) => variant.postId === row.id);
    // The caption that matched, so the person sees why the post was found.
    const shown =
      variants.find((variant) => variant.caption.toLowerCase().includes(needle)) ?? variants[0];
    const platforms = new Set<Platform>(variants.map((variant) => variant.platform));
    return {
      postId: row.id,
      workspaceId: row.workspaceId,
      workspaceName: scope.names.get(row.workspaceId) ?? '',
      brandName: row.brandName,
      title: row.title,
      postCode: row.postCode,
      captionPreview: captionPreview(shown?.caption ?? ''),
      platforms: PLATFORMS.filter((platform) => platforms.has(platform)),
    };
  });
}

function searchCampaigns(db: Database, scope: WorkspaceScope, query: string): SearchCampaignDto[] {
  return db
    .select({
      id: campaigns.id,
      workspaceId: campaigns.workspaceId,
      brandName: brands.name,
      name: campaigns.name,
    })
    .from(campaigns)
    .innerJoin(brands, eq(brands.id, campaigns.brandId))
    .where(
      and(
        inList(campaigns.workspaceId, [...scope.ids]),
        like(campaigns.name, containsPattern(query)),
      ),
    )
    .orderBy(sql`${campaigns.name} collate nocase`, asc(campaigns.id))
    .limit(SEARCH_GROUP_LIMIT)
    .all()
    .map((row) => ({
      campaignId: row.id,
      workspaceId: row.workspaceId,
      workspaceName: scope.names.get(row.workspaceId) ?? '',
      brandName: row.brandName,
      name: row.name,
    }));
}

function searchAccounts(db: Database, scope: WorkspaceScope, query: string): SearchAccountDto[] {
  // Handles are stored without the @, so one typed by the person is not part of the match.
  const handleText = query.startsWith('@') ? query.slice(1) : query;
  return db
    .select({
      id: socialAccounts.id,
      workspaceId: socialAccounts.workspaceId,
      workspaceName: workspaces.name,
      brandName: brands.name,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
      displayName: socialAccounts.displayName,
    })
    .from(socialAccounts)
    .innerJoin(brands, eq(brands.id, socialAccounts.brandId))
    .innerJoin(workspaces, eq(workspaces.id, socialAccounts.workspaceId))
    .where(
      and(
        inList(socialAccounts.workspaceId, [...scope.ids]),
        or(
          like(socialAccounts.handle, containsPattern(handleText)),
          like(socialAccounts.displayName, containsPattern(query)),
        ),
      ),
    )
    .orderBy(sql`${workspaces.name} collate nocase`, socialAccounts.platform, socialAccounts.handle)
    .limit(SEARCH_GROUP_LIMIT)
    .all()
    .map((row) => ({
      accountId: row.id,
      workspaceId: row.workspaceId,
      workspaceName: row.workspaceName,
      brandName: row.brandName,
      platform: row.platform,
      handle: row.handle,
      displayName: row.displayName,
    }));
}

/** Posts, campaigns and accounts whose text contains the query, in the given workspaces. */
export function search(db: Database, scope: WorkspaceScope, query: string): SearchResultsDto {
  if (scope.ids.length === 0) return { posts: [], campaigns: [], accounts: [] };
  return {
    posts: searchPosts(db, scope, query),
    campaigns: searchCampaigns(db, scope, query),
    accounts: searchAccounts(db, scope, query),
  };
}
