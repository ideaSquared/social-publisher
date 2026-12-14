/** Campaigns: a named group of posts for one brand. */
import { z } from 'zod';
import type { Platform, PostDto } from './index.js';

/** Where a campaign sits in the buyer's path. */
export const CAMPAIGN_STAGES = ['awareness', 'consideration', 'conversion'] as const;
export type CampaignStage = (typeof CAMPAIGN_STAGES)[number];

export const CAMPAIGN_STAGE_LABELS: Readonly<Record<CampaignStage, string>> = {
  awareness: 'Awareness',
  consideration: 'Consideration',
  conversion: 'Conversion',
};

/**
 * Where a campaign is in its life.
 *
 * - `planned`: not started. The default.
 * - `active`: running now.
 * - `paused`: stopped for a while, and will carry on.
 * - `finished`: over.
 *
 * The status is a note for the owner. It does not stop or start any post.
 */
export const CAMPAIGN_STATUSES = ['planned', 'active', 'paused', 'finished'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_STATUS_LABELS: Readonly<Record<CampaignStatus, string>> = {
  planned: 'Planned',
  active: 'Active',
  paused: 'Paused',
  finished: 'Finished',
};

const text = (max: number) => z.string().trim().max(max);

const campaignFields = {
  name: text(100).min(1, 'Enter a name.'),
  stage: z.enum(CAMPAIGN_STAGES).nullable(),
  /** Free text, such as "Always-on" or "Direct ask". */
  type: text(60),
  status: z.enum(CAMPAIGN_STATUSES),
  goal: text(1000),
  audience: text(1000),
  callToAction: text(500),
  watchFor: text(1000),
};

export const createCampaignRequestSchema = z.object({
  brandId: z.uuid(),
  name: campaignFields.name,
  stage: campaignFields.stage.optional(),
  type: campaignFields.type.optional(),
  status: campaignFields.status.optional(),
  goal: campaignFields.goal.optional(),
  audience: campaignFields.audience.optional(),
  callToAction: campaignFields.callToAction.optional(),
  watchFor: campaignFields.watchFor.optional(),
});
export type CreateCampaignRequest = z.infer<typeof createCampaignRequestSchema>;

/** The brand of a campaign cannot change. Every other field may. */
export const updateCampaignRequestSchema = z
  .object(campaignFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Send at least one field to change.');
export type UpdateCampaignRequest = z.infer<typeof updateCampaignRequestSchema>;

export interface CampaignCountsDto {
  /** Every post in the campaign. */
  readonly total: number;
  /** Posts waiting for approval. */
  readonly awaitingApproval: number;
  /** Posts with at least one account scheduled, ready to post or publishing. */
  readonly scheduled: number;
  /** Posts with at least one account published. */
  readonly published: number;
}

export interface CampaignDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly name: string;
  readonly stage: CampaignStage | null;
  readonly type: string;
  readonly status: CampaignStatus;
  readonly goal: string;
  readonly audience: string;
  readonly callToAction: string;
  readonly watchFor: string;
  readonly counts: CampaignCountsDto;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** What deleting the campaign would reach, for the warning in front of the button. */
export interface CampaignDeletionPreviewDto {
  readonly posts: number;
  /** Posts with at least one account published or deleted from a platform. */
  readonly publishedPosts: number;
  /** The platforms those posts are published on, with how many accounts on each. */
  readonly publishedOn: ReadonlyArray<{ readonly platform: Platform; readonly accounts: number }>;
}

export interface CampaignDetailDto extends CampaignDto {
  /** The campaign's posts in schedule order, soonest first. Posts with no time come last. */
  readonly posts: readonly PostDto[];
  readonly deletion: CampaignDeletionPreviewDto;
}

/** Deleting a campaign and its posts needs the campaign's name typed exactly. */
export const deleteCampaignRequestSchema = z.object({ confirmName: z.string().max(100) });
export type DeleteCampaignRequest = z.infer<typeof deleteCampaignRequestSchema>;

export interface DeleteCampaignPostResultDto {
  readonly postId: string;
  readonly title: string;
  readonly postCode: string | null;
  readonly outcome: 'deleted' | 'kept';
  /** Why a post was kept. Null when it was deleted. */
  readonly message: string | null;
}

export interface DeleteCampaignResponse {
  /** True when no posts remained and the campaign itself was removed. */
  readonly campaignDeleted: boolean;
  readonly results: readonly DeleteCampaignPostResultDto[];
}

export interface DeleteCampaignKeepPostsResponse {
  /** How many posts are now outside any campaign. */
  readonly postsKept: number;
}
