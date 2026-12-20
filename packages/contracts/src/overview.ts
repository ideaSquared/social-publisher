/**
 * Reads that span every workspace the signed-in user can see: what needs attention, search,
 * and the lists of posts and accounts. Each takes an optional `workspaceId` that narrows the
 * answer to one workspace. None of them changes anything.
 */
import { z } from 'zod';
import type {
  ConnectionStatus,
  FailureKind,
  Platform,
  PostDto,
  SocialAccountDto,
  VariantStatus,
} from './index.js';

/** Narrows a read to one workspace. Left out, the read covers every workspace the user can see. */
export const workspaceScopeQuerySchema = z.object({
  workspaceId: z.uuid().optional(),
});
export type WorkspaceScopeQuery = z.infer<typeof workspaceScopeQuerySchema>;

// ---------- Attention ----------

/**
 * How many things need the person, per kind.
 *
 * - `failed`: accounts of posts (variants) whose status is `failed` and whose failure kind is
 *   anything except `uncertain`.
 * - `unknownResult`: variants whose status is `failed` with the failure kind `uncertain`: the
 *   platform did not say whether the post went out.
 * - `accountsNeedingReconnection`: social accounts whose connection status is `needs_attention`.
 * - `readyToPost`: variants waiting to be posted by hand (the "Ready to post" list).
 * - `awaitingApproval`: posts (not accounts) waiting for approval.
 * - `deletionRequests`: posts the generator asked to delete, waiting for a person to confirm.
 * - `testPostsLeftLive`: connection tests whose test post may still be on the platform.
 */
export interface AttentionCountsDto {
  readonly failed: number;
  readonly unknownResult: number;
  readonly accountsNeedingReconnection: number;
  readonly readyToPost: number;
  readonly awaitingApproval: number;
  /** Optional in the type only because older fixtures omit it; the API always sends it. */
  readonly deletionRequests?: number;
  /** Test posts that may still be on a platform because deleting them failed. */
  readonly testPostsLeftLive: number;
  /**
   * Trend posts not yet marked as posted on every account (the Trends page). Not part of "Needs
   * you". Optional in the type only because older fixtures omit it; the API always sends it.
   */
  readonly openTrends?: number;
}

/** One account of one post that failed, or whose result is unknown. */
export interface AttentionVariantDto {
  readonly variantId: string;
  readonly postId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly brandName: string;
  readonly platform: Platform;
  readonly handle: string;
  /** The post's internal title. May be empty. */
  readonly title: string;
  /** The start of the caption, at most 140 characters. */
  readonly captionPreview: string;
  readonly failureKind: FailureKind | null;
  readonly failureReason: string | null;
  /** When it was due, as a UTC instant. Null when it had no time. */
  readonly scheduledAt: string | null;
}

/** One account that needs reconnecting. */
export interface AttentionAccountDto {
  readonly accountId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly brandName: string;
  readonly platform: Platform;
  readonly handle: string;
  readonly connectionStatus: ConnectionStatus;
}

/** A connection test whose post may still be live. */
export interface AttentionTestDto {
  readonly testId: string;
  readonly accountId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly platform: Platform;
  readonly handle: string;
  /** The test post's address, when known. */
  readonly address: string | null;
  readonly message: string;
}

/** The most items of one kind returned with the counts. The counts are never capped. */
export const ATTENTION_LIST_LIMIT = 20;

export interface AttentionDto {
  readonly counts: AttentionCountsDto;
  /** Newest due time first, at most `ATTENTION_LIST_LIMIT`. */
  readonly failed: readonly AttentionVariantDto[];
  /** Newest due time first, at most `ATTENTION_LIST_LIMIT`. */
  readonly unknownResult: readonly AttentionVariantDto[];
  /** By workspace name, then platform, then handle, at most `ATTENTION_LIST_LIMIT`. */
  readonly accountsNeedingReconnection: readonly AttentionAccountDto[];
  /** Newest first, at most `ATTENTION_LIST_LIMIT`. */
  readonly testPostsLeftLive: readonly AttentionTestDto[];
  /** When the oldest "Ready to post" item was due. Null when there is none. */
  readonly oldestReadyToPostAt: string | null;
  /**
   * When the organisation's LinkedIn login stops working, when that is within
   * `LINKEDIN_WARN_BEFORE_MS` and it has not yet ended (LinkedIn gives no refresh token to most
   * apps, so the owner reconnects every 60 days). Null otherwise. An ended login shows as accounts
   * needing reconnection instead.
   */
  readonly linkedinLoginEndsAt: string | null;
}

// ---------- Posts across workspaces ----------

/**
 * Which posts to list.
 *
 * - `failed`: posts with at least one account that failed (failure kind not `uncertain`).
 * - `unknown_result`: posts with at least one account that failed with the kind `uncertain`.
 * - any variant status: posts with at least one account in that status.
 */
export const POST_LIST_FILTERS = [
  'failed',
  'unknown_result',
  'draft',
  'scheduled',
  'ready_to_post',
  'publishing',
  'published',
  'cancelled',
  'deleted',
] as const;
export type PostListFilter = (typeof POST_LIST_FILTERS)[number];

/** The variant status a filter looks for. `unknown_result` is a kind of `failed`. */
export function postListFilterStatus(filter: PostListFilter): VariantStatus {
  return filter === 'unknown_result' ? 'failed' : filter;
}

export const postListQuerySchema = z.object({
  workspaceId: z.uuid().optional(),
  filter: z.enum(POST_LIST_FILTERS).optional(),
  /**
   * `true` also lists past posts: posts whose every account was handled outside the app (see
   * `HANDLED_OUTSIDE_POSTED_LABEL`) and whose last time is before today. Left out, they are
   * not listed, so a long history does not push the posts being worked on off the list.
   */
  includePast: z.enum(['true', 'false']).optional(),
});
export type PostListQuery = z.infer<typeof postListQuerySchema>;

/** A post with the name of its workspace, for lists that cover several workspaces. */
export interface PostListItemDto extends PostDto {
  readonly workspaceName: string;
  /** The zone the workspace shows times in. */
  readonly workspaceTimezone: string;
}

export interface PostListDto {
  /** Newest created first. */
  readonly posts: readonly PostListItemDto[];
  /** How many past posts were left out because `includePast` was not set. */
  readonly hiddenPast: number;
}

// ---------- Accounts across workspaces ----------

/** A social account with the name of its workspace. */
export interface AccountListItemDto extends SocialAccountDto {
  readonly workspaceName: string;
}

export interface AccountListDto {
  /** By workspace name, then brand name, then platform, then handle. */
  readonly accounts: readonly AccountListItemDto[];
}

// ---------- Search ----------

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 100;
/** The most results of one kind. */
export const SEARCH_GROUP_LIMIT = 8;

export const searchQuerySchema = z.object({
  /** The text to look for. Matching ignores case and treats every character literally. */
  q: z.string().trim().min(SEARCH_MIN_LENGTH).max(SEARCH_MAX_LENGTH),
  workspaceId: z.uuid().optional(),
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;

/** A post whose title, code or a caption contains the text. */
export interface SearchPostDto {
  readonly postId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly brandName: string;
  /** May be empty. */
  readonly title: string;
  readonly postCode: string | null;
  /** The start of the caption that matched, or of the first caption, at most 140 characters. */
  readonly captionPreview: string;
  readonly platforms: readonly Platform[];
}

/** A campaign whose name contains the text. */
export interface SearchCampaignDto {
  readonly campaignId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly brandName: string;
  readonly name: string;
}

/** A social account whose handle or display name contains the text. */
export interface SearchAccountDto {
  readonly accountId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly brandName: string;
  readonly platform: Platform;
  readonly handle: string;
  readonly displayName: string;
}

export interface SearchResultsDto {
  /** Newest created first, at most `SEARCH_GROUP_LIMIT`. */
  readonly posts: readonly SearchPostDto[];
  /** By name, at most `SEARCH_GROUP_LIMIT`. */
  readonly campaigns: readonly SearchCampaignDto[];
  /** By workspace name, then platform, then handle, at most `SEARCH_GROUP_LIMIT`. */
  readonly accounts: readonly SearchAccountDto[];
}
