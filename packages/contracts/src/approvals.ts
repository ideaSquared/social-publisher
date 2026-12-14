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
 */
export const approvePostRequestSchema = z.object({
  variantIds: z.array(z.uuid()).max(20).optional(),
  times: z.record(z.uuid(), z.iso.datetime()).optional(),
  useNextFreeSlot: z.boolean().optional(),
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
}

export interface ApproveManyResultDto {
  readonly postId: string;
  readonly outcome: 'approved' | 'refused';
  readonly scheduledAccounts: number;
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

export type ApprovalFilter = Extract<ApprovalState, 'awaiting_approval' | 'rejected'>;

export interface ApprovalListDto {
  readonly items: readonly ApprovalItemDto[];
}
