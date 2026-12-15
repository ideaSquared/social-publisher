/**
 * Campaign suggestions: a campaign the weekly drafting task thinks would help, written down for
 * the owner to look at. A suggestion is not a campaign. It becomes one only when the owner
 * approves it on the Campaigns screen, and drafts cannot name one.
 */
import { z } from 'zod';
import {
  CAMPAIGN_NAME_MAX_LENGTH,
  createCampaignRequestSchema,
  periodProblems,
} from './campaigns.js';
import type { CampaignDto } from './campaigns.js';
import { draftSourceSchema, DRAFT_SOURCES_MAX } from './drafts.js';
import type { DraftSource } from './drafts.js';
import { isCalendarDate } from './time.js';

export const CAMPAIGN_SUGGESTION_STATES = ['suggested', 'approved', 'dismissed'] as const;
export type CampaignSuggestionState = (typeof CAMPAIGN_SUGGESTION_STATES)[number];

export const CAMPAIGN_SUGGESTION_REASON_MAX_LENGTH = 1000;
/** New suggestions one key may make in any rolling 24 hours. */
export const CAMPAIGN_SUGGESTION_CREATE_LIMIT = 2;
export const CAMPAIGN_SUGGESTION_CREATE_WINDOW_MS = 24 * 60 * 60 * 1000;

const text = (max: number) => z.string().trim().max(max);
const date = z.string().refine((value) => isCalendarDate(value), 'Enter a date as YYYY-MM-DD.');

/**
 * What the drafting task sends to `PUT /import/campaign-suggestions/:key`. Unknown fields are
 * refused. The brand is a name or an id. A period needs both dates.
 */
export const importCampaignSuggestionRequestSchema = z
  .object({
    brand: z.string().trim().min(1).max(200).optional(),
    brandId: z.uuid().optional(),
    name: text(CAMPAIGN_NAME_MAX_LENGTH).min(1),
    goal: text(1000).optional(),
    audience: text(1000).optional(),
    callToAction: text(500).optional(),
    startDate: date.nullable().optional(),
    endDate: date.nullable().optional(),
    reason: text(CAMPAIGN_SUGGESTION_REASON_MAX_LENGTH).min(1),
    sources: z.array(draftSourceSchema).max(DRAFT_SOURCES_MAX).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.brand === undefined) === (value.brandId === undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['brand'],
        message: 'Send either brand (a name) or brandId, not both and not neither.',
      });
    }
    const start = value.startDate ?? null;
    const end = value.endDate ?? null;
    if (start === null && end !== null) {
      context.addIssue({ code: 'custom', path: ['startDate'], message: 'Enter a start date.' });
    } else if (start !== null && end === null) {
      context.addIssue({ code: 'custom', path: ['endDate'], message: 'Enter an end date.' });
    } else if (start !== null && end !== null) {
      const problem = periodProblems(start, end);
      if (problem !== null) {
        context.addIssue({ code: 'custom', path: ['endDate'], message: problem });
      }
    }
  });
export type ImportCampaignSuggestionRequest = z.infer<typeof importCampaignSuggestionRequestSchema>;

/**
 * What the owner may send when approving: any campaign field except the brand, to override what
 * was suggested. The merged result is checked as a new campaign, so a campaign still needs a
 * period when it is made.
 */
export const approveCampaignSuggestionRequestSchema = z
  .object({
    name: createCampaignRequestSchema.shape.name.optional(),
    stage: createCampaignRequestSchema.shape.stage,
    type: createCampaignRequestSchema.shape.type,
    status: createCampaignRequestSchema.shape.status,
    goal: createCampaignRequestSchema.shape.goal,
    audience: createCampaignRequestSchema.shape.audience,
    callToAction: createCampaignRequestSchema.shape.callToAction,
    watchFor: createCampaignRequestSchema.shape.watchFor,
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    pacing: createCampaignRequestSchema.shape.pacing,
  })
  .strict();
export type ApproveCampaignSuggestionRequest = z.infer<
  typeof approveCampaignSuggestionRequestSchema
>;

export const campaignSuggestionListQuerySchema = z.object({
  state: z.enum(CAMPAIGN_SUGGESTION_STATES).optional(),
});

export type CampaignSuggestionOutcome =
  'created' | 'updated' | 'unchanged' | 'exists' | 'dismissed' | 'approved';

/** The answer to `PUT /import/campaign-suggestions/:key`. */
export interface PutCampaignSuggestionResponse {
  readonly outcome: CampaignSuggestionOutcome;
  readonly key: string;
  /** The suggestion's state, or null when nothing was stored (`exists`). */
  readonly state: CampaignSuggestionState | null;
  /** Where the owner sees it: `/campaigns`. Null when nothing was stored. */
  readonly webPath: string | null;
  readonly message: string;
}

/** `GET /import/campaign-suggestions/:key`. */
export interface ImportCampaignSuggestionDto {
  readonly key: string;
  readonly state: CampaignSuggestionState;
  readonly brand: string;
  readonly brandId: string;
  readonly name: string;
  readonly goal: string;
  readonly audience: string;
  readonly callToAction: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly reason: string;
  readonly sources: readonly DraftSource[];
  /** The campaign it became, once approved. */
  readonly campaign: string | null;
  readonly webPath: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A suggestion as the owner's API returns it. */
export interface CampaignSuggestionDto {
  readonly id: string;
  readonly key: string;
  readonly state: CampaignSuggestionState;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly name: string;
  readonly goal: string;
  readonly audience: string;
  readonly callToAction: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly reason: string;
  readonly sources: readonly DraftSource[];
  readonly campaignId: string | null;
  /** True when the user may approve or dismiss it. */
  readonly canManage: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CampaignSuggestionListDto {
  readonly suggestions: readonly CampaignSuggestionDto[];
}
export interface DismissCampaignSuggestionResponse {
  readonly suggestion: CampaignSuggestionDto;
}
export interface ApproveCampaignSuggestionResponse {
  readonly suggestion: CampaignSuggestionDto;
  readonly campaign: CampaignDto;
}

/** One suggestion in `GET /import/context`, so the task does not suggest it again. */
export interface ImportContextSuggestion {
  readonly key: string;
  readonly name: string;
  readonly state: 'suggested' | 'dismissed';
}
