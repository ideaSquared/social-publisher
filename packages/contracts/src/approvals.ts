/** Approving, rejecting and reopening posts that need the owner's decision. */
import { z } from 'zod';
import type { ApprovalState, PostDto } from './index.js';

export const REJECT_REASON_MAX_LENGTH = 500;

/**
 * Approves one post. Approving schedules every ticked account at its planned time.
 *
 * - `variantIds`: the ticked accounts (variant IDs of the post). Leave it out to tick them all.
 *   Accounts that are not ticked stay drafts.
 * - `times`: a time to use instead of an account's planned one, by variant ID (UTC, ISO 8601).
 * - `useNextFreeSlot`: an account whose time is in the past moves to the next free slot of its
 *   platform instead of refusing the whole post.
 * - `postedVariantIds`: by-hand accounts the person has already posted (or scheduled in the
 *   platform's own app). They are marked as posted, so they never come up on Ready to post. The
 *   posted time is the one in `times`, or the planned one, while that is ahead; otherwise now.
 */
export const approvePostRequestSchema = z.object({
  variantIds: z.array(z.uuid()).max(20).optional(),
  times: z.record(z.uuid(), z.iso.datetime()).optional(),
  useNextFreeSlot: z.boolean().optional(),
  postedVariantIds: z.array(z.uuid()).max(20).optional(),
});
export type ApprovePostRequest = z.infer<typeof approvePostRequestSchema>;

export const rejectPostRequestSchema = z.object({
  reason: z.string().trim().max(REJECT_REASON_MAX_LENGTH).optional(),
});
export type RejectPostRequest = z.infer<typeof rejectPostRequestSchema>;

/** Approves several posts at once. Each is decided on its own: one refusal never stops the rest. */
export const approveManyRequestSchema = z.object({
  posts: z
    .array(
      z.object({
        postId: z.uuid(),
        variantIds: z.array(z.uuid()).max(20).optional(),
        times: z.record(z.uuid(), z.iso.datetime()).optional(),
        useNextFreeSlot: z.boolean().optional(),
        postedVariantIds: z.array(z.uuid()).max(20).optional(),
      }),
    )
    .min(1)
    .max(100),
});
export type ApproveManyRequest = z.infer<typeof approveManyRequestSchema>;

export interface ApprovePostResponse {
  readonly post: PostDto;
  /** How many accounts were scheduled, and how many were left as drafts. */
  readonly scheduledAccounts: number;
  readonly draftAccounts: number;
  /**
   * TikTok accounts left as drafts because their time is more than 30 days away, which is as far
   * ahead as TikTok can be scheduled. Someone schedules them once they are inside the window.
   */
  readonly waitingForTiktok: readonly WaitingForTiktokDto[];
}

export interface WaitingForTiktokDto {
  readonly variantId: string;
  /** Planned time (UTC, ISO 8601). */
  readonly plannedAt: string;
  /** The first day it can be scheduled (workspace time zone, YYYY-MM-DD). */
  readonly canScheduleFrom: string;
}

export interface ApproveManyResultDto {
  readonly postId: string;
  readonly outcome: 'approved' | 'refused';
  readonly scheduledAccounts: number;
  /** TikTok accounts left as drafts until they are within TikTok's 30 day window. */
  readonly waitingForTiktok: number;
  /** Plain reasons when refused. */
  readonly reasons: readonly string[];
}

export interface ApproveManyResponse {
  readonly results: readonly ApproveManyResultDto[];
}

/** A post that needs a decision, with what the approval page needs to show it. */
export interface ApprovalItemDto {
  readonly post: PostDto;
  readonly workspaceName: string;
  readonly workspaceTimezone: string;
  /** Whether the signed-in user may approve, reject and edit it. */
  readonly canManage: boolean;
}

export type ApprovalFilter =
  Extract<ApprovalState, 'awaiting_approval' | 'rejected'> | 'deletion_requested';

/**
 * Decides posts the generator asked to delete: `delete` removes them from the app for good, `keep`
 * drops the request and leaves the post as it is. Each is decided on its own.
 */
export const deletionDecisionRequestSchema = z.object({
  decision: z.enum(['delete', 'keep']),
  postIds: z.array(z.uuid()).min(1).max(100),
});
export type DeletionDecisionRequest = z.infer<typeof deletionDecisionRequestSchema>;

export interface DeletionDecisionResultDto {
  readonly postId: string;
  readonly outcome: 'deleted' | 'kept' | 'refused';
  /** Why it was refused, in plain words. Null otherwise. */
  readonly reason: string | null;
}

export interface DeletionDecisionResponse {
  readonly results: readonly DeletionDecisionResultDto[];
}

export interface ApprovalListDto {
  readonly items: readonly ApprovalItemDto[];
}
