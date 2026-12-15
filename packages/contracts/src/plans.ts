/**
 * Plans: a preview of the times the app proposes for posts, which the owner accepts in whole, row by
 * row, or discards. Nothing here is stored until a row is applied.
 */
import { z } from 'zod';
import type { ApprovalState, Platform } from './index.js';
import { CAMPAIGN_PACINGS } from './campaigns.js';
import type { CampaignPhase } from './recommend.js';

export interface PlanRowAlternativeDto {
  /** ISO instant. */
  readonly at: string;
  readonly reason: string;
}

/** One account of one post, with the time it has now and the time the plan proposes. */
export interface PlanRowDto {
  readonly postId: string;
  readonly postTitle: string;
  readonly postCode: string | null;
  /** Null for an account of a post that is not saved yet. */
  readonly variantId: string | null;
  readonly socialAccountId: string;
  readonly platform: Platform;
  readonly accountLabel: string;
  readonly approvalState: ApprovalState;
  /** What accepting this row does: set the planned time, or schedule the account at that time. */
  readonly onAccept: 'set_planned_time' | 'schedule';
  /** The time it has now, as an ISO instant, or null. */
  readonly currentAt: string | null;
  readonly currentSource: 'calculated' | 'manual' | null;
  /** Null when nothing fits. */
  readonly proposedAt: string | null;
  readonly reason: string | null;
  readonly alternatives: readonly PlanRowAlternativeDto[];
  readonly inWindow: boolean;
  readonly phase: CampaignPhase | null;
  /** Problems: why nothing fits, cadence warnings, or "outside the campaign period" for a kept day. */
  readonly conflicts: readonly string[];
  /** True when `proposedAt` differs from `currentAt`. */
  readonly changed: boolean;
}

export interface PlanLeftAloneDto {
  /** Times typed by hand. */
  readonly manual: number;
  /** Accounts already scheduled, ready to post or publishing. */
  readonly scheduled: number;
  readonly published: number;
}

export interface PlanDto {
  readonly rows: readonly PlanRowDto[];
  readonly timeZone: string;
  /** Rows not offered, as counts. */
  readonly leftAlone: PlanLeftAloneDto;
}

/** A plan for one campaign. `pacing` overrides the campaign's own for this preview only. */
export const campaignPlanRequestSchema = z.object({
  pacing: z.enum(CAMPAIGN_PACINGS).optional(),
  /** Also propose new times for variants whose time was worked out by the app. */
  recalculate: z.boolean().optional(),
});
export type CampaignPlanRequest = z.infer<typeof campaignPlanRequestSchema>;

/** A plan for every post in the workspace. */
export const workspacePlanRequestSchema = z.object({
  recalculate: z.boolean().optional(),
});
export type WorkspacePlanRequest = z.infer<typeof workspacePlanRequestSchema>;

export const MAX_PLAN_APPLY_ROWS = 500;

const applyRowSchema = z.object({
  variantId: z.uuid(),
  at: z.iso.datetime({ offset: true, error: 'Enter a date and a time.' }),
  /** True when the owner changed the proposed time, which makes the time manual. */
  edited: z.boolean(),
});

export const applyPlanRequestSchema = z.object({
  rows: z
    .array(applyRowSchema)
    .min(1, 'Choose at least one row.')
    .max(MAX_PLAN_APPLY_ROWS, `Apply at most ${MAX_PLAN_APPLY_ROWS} rows at a time.`),
});
export type ApplyPlanRequest = z.infer<typeof applyPlanRequestSchema>;

export interface ApplyPlanResultDto {
  readonly variantId: string;
  /** `planned`: the planned time was set. `scheduled`: the account was scheduled. */
  readonly outcome: 'planned' | 'scheduled' | 'refused';
  /** Why a row was refused. Null otherwise. */
  readonly message: string | null;
}

export interface ApplyPlanResponse {
  readonly results: readonly ApplyPlanResultDto[];
}

export const MAX_RECOMMENDED_ACCOUNTS = 20;

/** The times for a post in the composer or on the approval page, saved or not. */
export const recommendedTimesRequestSchema = z.object({
  postId: z.uuid().optional(),
  campaignId: z.uuid().nullable(),
  plannedWeek: z.number().int().min(1).nullable().optional(),
  plannedWeekday: z.number().int().min(1).max(7).nullable().optional(),
  plannedDate: z.iso.date().nullable().optional(),
  socialAccountIds: z
    .array(z.uuid())
    .min(1, 'Choose at least one account.')
    .max(MAX_RECOMMENDED_ACCOUNTS, `Choose at most ${MAX_RECOMMENDED_ACCOUNTS} accounts.`),
});
export type RecommendedTimesRequest = z.infer<typeof recommendedTimesRequestSchema>;

export interface RecommendedTimeSlotDto {
  /** ISO instant. */
  readonly at: string;
  readonly reason: string;
  readonly inWindow: boolean;
  readonly warnings: readonly string[];
}

export interface RecommendedTimesAccountDto {
  readonly socialAccountId: string;
  readonly platform: Platform;
  /** Best first. Empty when nothing fits. */
  readonly slots: readonly RecommendedTimeSlotDto[];
  readonly noFit: string | null;
}

export interface RecommendedTimesDto {
  readonly accounts: readonly RecommendedTimesAccountDto[];
  readonly period: { readonly startDate: string; readonly endDate: string } | null;
}
