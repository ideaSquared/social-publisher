/** Campaigns: a named group of posts for one brand. */
import { z } from 'zod';
import type { Platform, PostDto } from './index.js';
import { daysBetween, isCalendarDate, utcToZonedDate } from './time.js';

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

/**
 * How a campaign's posts are spread over its dates.
 *
 * - `even`: evenly from the first usable day to the last day.
 * - `front_loaded`: more posts early. About half fall in the first quarter of the days.
 * - `phases`: teaser, launch, sustain and last call, each with its own share of days and posts.
 */
export const CAMPAIGN_PACINGS = ['even', 'front_loaded', 'phases'] as const;
export type CampaignPacing = (typeof CAMPAIGN_PACINGS)[number];

export const CAMPAIGN_PACING_LABELS: Readonly<Record<CampaignPacing, string>> = {
  even: 'Even',
  front_loaded: 'Front-loaded',
  phases: 'Teaser, launch, sustain, last call',
};

export const CAMPAIGN_PACING_DESCRIPTIONS: Readonly<Record<CampaignPacing, string>> = {
  even: 'Posts are spread evenly from the first day to the last.',
  front_loaded:
    'Posts come earlier in the period, with about half in the first quarter of the days.',
  phases:
    'Posts follow four phases: teaser, launch, sustain and last call. The shares of days and posts are a convention, not research.',
};

/** The longest period a campaign may cover, counting the first and last day. */
export const MAX_CAMPAIGN_DAYS = 731;

/** Sent when a client tries to set `planned` or `finished` on a campaign that has dates. */
export const DATED_CAMPAIGN_STATUS_MESSAGE =
  'A campaign with dates is planned, active or finished according to its dates. Change the dates instead.';

const text = (max: number) => z.string().trim().max(max);

/** The rules for a campaign's name, shared by campaign suggestions. */
export const CAMPAIGN_NAME_MAX_LENGTH = 100;

const campaignFields = {
  name: text(CAMPAIGN_NAME_MAX_LENGTH).min(1, 'Enter a name.'),
  stage: z.enum(CAMPAIGN_STAGES).nullable(),
  /** Free text, such as "Always-on" or "Direct ask". */
  type: text(60),
  status: z.enum(CAMPAIGN_STATUSES),
  goal: text(1000),
  audience: text(1000),
  callToAction: text(500),
  watchFor: text(1000),
};

const calendarDate = (message: string) =>
  z.string(message).refine((value) => isCalendarDate(value), message);

/** The two dates of a period, when both are valid dates. */
export function periodProblems(startDate: string, endDate: string): string | null {
  if (!isCalendarDate(startDate) || !isCalendarDate(endDate)) return null;
  const days = daysBetween(startDate, endDate) + 1;
  if (days < 1) return 'The end date must be on or after the start date.';
  if (days > MAX_CAMPAIGN_DAYS) return `A campaign can be at most ${MAX_CAMPAIGN_DAYS} days long.`;
  return null;
}

export const createCampaignRequestSchema = z
  .object({
    brandId: z.uuid(),
    name: campaignFields.name,
    stage: campaignFields.stage.optional(),
    type: campaignFields.type.optional(),
    status: campaignFields.status.optional(),
    goal: campaignFields.goal.optional(),
    audience: campaignFields.audience.optional(),
    callToAction: campaignFields.callToAction.optional(),
    watchFor: campaignFields.watchFor.optional(),
    startDate: calendarDate('Enter a start date.'),
    endDate: calendarDate('Enter an end date.'),
    pacing: z.enum(CAMPAIGN_PACINGS).optional(),
  })
  .superRefine((value, context) => {
    const problem = periodProblems(value.startDate, value.endDate);
    if (problem !== null) context.addIssue({ code: 'custom', path: ['endDate'], message: problem });
  });
export type CreateCampaignRequest = z.infer<typeof createCampaignRequestSchema>;

/**
 * The brand of a campaign cannot change. Every other field may. A period can be set or changed
 * but not removed, so the dates are never null. When only one date is sent, the API checks it
 * against the stored other one.
 */
export const updateCampaignRequestSchema = z
  .object({
    ...campaignFields,
    startDate: calendarDate('Enter a start date.'),
    endDate: calendarDate('Enter an end date.'),
    pacing: z.enum(CAMPAIGN_PACINGS),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Send at least one field to change.')
  .superRefine((value, context) => {
    if (value.startDate === undefined || value.endDate === undefined) return;
    const problem = periodProblems(value.startDate, value.endDate);
    if (problem !== null) context.addIssue({ code: 'custom', path: ['endDate'], message: problem });
  });
export type UpdateCampaignRequest = z.infer<typeof updateCampaignRequestSchema>;

/**
 * What a `full` import key sends to `PUT /import/campaigns`. Every field but the brand and the
 * name is optional, and a field that is left out is left as it is: on a new campaign the
 * defaults of the Campaigns screen apply, on an existing one nothing changes. Each field has the
 * rules the owner's form has. Unknown fields are refused. A period needs both dates, or neither
 * (a campaign without a period is allowed here, as in the database). A date sent alone is
 * checked against the stored other one by the API.
 */
export const importCampaignRequestSchema = z
  .object({
    brand: z.string().trim().min(1).max(200).optional(),
    brandId: z.uuid().optional(),
    name: campaignFields.name,
    stage: campaignFields.stage.optional(),
    type: campaignFields.type.optional(),
    status: campaignFields.status.optional(),
    goal: campaignFields.goal.optional(),
    audience: campaignFields.audience.optional(),
    callToAction: campaignFields.callToAction.optional(),
    watchFor: campaignFields.watchFor.optional(),
    startDate: calendarDate('Enter a start date as YYYY-MM-DD.').optional(),
    endDate: calendarDate('Enter an end date as YYYY-MM-DD.').optional(),
    pacing: z.enum(CAMPAIGN_PACINGS).optional(),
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
    if (value.startDate !== undefined && value.endDate !== undefined) {
      const problem = periodProblems(value.startDate, value.endDate);
      if (problem !== null) {
        context.addIssue({ code: 'custom', path: ['endDate'], message: problem });
      }
    }
  });
export type ImportCampaignRequest = z.infer<typeof importCampaignRequestSchema>;

export type ImportCampaignOutcome = 'created' | 'updated' | 'unchanged';

/** The answer to `PUT /import/campaigns`. */
export interface PutImportCampaignResponse {
  readonly outcome: ImportCampaignOutcome;
  readonly id: string;
  /** The name as the app stores it, which may differ in case from the one sent. */
  readonly name: string;
  readonly webPath: string;
}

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
  /**
   * The effective status: from the period in effect (the campaign's own dates, or else the dates
   * of its posts), else the stored note.
   */
  readonly status: CampaignStatus;
  /** `dates` when the status follows a period, `manual` when there is none. */
  readonly statusSource: 'dates' | 'manual';
  /** True when the stored status is paused, whatever the dates say. */
  readonly paused: boolean;
  /** Inclusive calendar dates in the workspace time zone, or null for a campaign without a period. */
  readonly startDate: string | null;
  readonly endDate: string | null;
  /**
   * The period in effect: the campaign's own dates (`set`), or for a campaign without them the
   * earliest to the latest date of its posts (`from_posts`), or none. Only the display and the
   * status use a period from posts; recommendations and checks use the campaign's own dates.
   */
  readonly periodSource: CampaignPeriodSource;
  readonly period: { readonly startDate: string; readonly endDate: string } | null;
  /** Posts still to go out today or later although the period has ended. Zero otherwise. */
  readonly stillToGo: number;
  readonly pacing: CampaignPacing;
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

// ---------- The period ----------

/**
 * The status of a campaign with a period. Finished after the end date, unless posts are still to
 * go out (`stillToGo` above zero), when it stays active; paused when the stored status is paused;
 * otherwise planned before the start date and active from the start date to the end date. Without
 * a period it is the stored note. `today` is a calendar date in the workspace zone.
 */
export function effectiveCampaignStatus(
  stored: CampaignStatus,
  startDate: string | null,
  endDate: string | null,
  today: string,
  stillToGo = 0,
): CampaignStatus {
  if (startDate === null || endDate === null) return stored;
  if (today > endDate && stillToGo === 0) return 'finished';
  if (stored === 'paused') return 'paused';
  return today < startDate ? 'planned' : 'active';
}

/**
 * Where a campaign's period comes from: `set` by the owner, worked out `from_posts` for a
 * campaign without its own dates, or `none` when neither gives one.
 */
export type CampaignPeriodSource = 'set' | 'from_posts' | 'none';

/** The dates one post of a campaign has, as calendar dates in the workspace zone. */
export interface CampaignPostDates {
  /** Every date the post has: published, scheduled or planned. */
  readonly dates: readonly string[];
  /** The dates of the accounts that have not gone out yet (scheduled or planned). */
  readonly pending: readonly string[];
}

export interface CampaignPeriodState {
  readonly status: CampaignStatus;
  readonly periodSource: CampaignPeriodSource;
  /** The period in effect: the campaign's own, or the one from its posts. */
  readonly period: { readonly startDate: string; readonly endDate: string } | null;
  /** Posts still to go out today or later although the period has ended. Zero otherwise. */
  readonly stillToGo: number;
}

/**
 * The period and status of a campaign. Its own dates win. Without them, the period runs from the
 * earliest to the latest date of its posts, and the same status rule applies. A campaign with no
 * dates of its own and no dated post keeps its stored status.
 */
export function resolveCampaignPeriod(
  campaign: {
    readonly status: CampaignStatus;
    readonly startDate: string | null;
    readonly endDate: string | null;
  },
  posts: readonly CampaignPostDates[],
  today: string,
): CampaignPeriodState {
  let period: { startDate: string; endDate: string } | null = null;
  let periodSource: CampaignPeriodSource = 'none';
  if (campaign.startDate !== null && campaign.endDate !== null) {
    period = { startDate: campaign.startDate, endDate: campaign.endDate };
    periodSource = 'set';
  } else {
    for (const date of posts.flatMap((post) => post.dates)) {
      if (period === null) period = { startDate: date, endDate: date };
      else {
        if (date < period.startDate) period.startDate = date;
        if (date > period.endDate) period.endDate = date;
      }
    }
    if (period !== null) periodSource = 'from_posts';
  }
  if (period === null) {
    return { status: campaign.status, periodSource, period, stillToGo: 0 };
  }
  const stillToGo =
    today > period.endDate
      ? posts.filter((post) => post.pending.some((date) => date >= today)).length
      : 0;
  return {
    status: effectiveCampaignStatus(
      campaign.status,
      period.startDate,
      period.endDate,
      today,
      stillToGo,
    ),
    periodSource,
    period,
    stillToGo,
  };
}

export interface CampaignPeriodInfo {
  /** Days in the period, counting the first and last. */
  readonly totalDays: number;
  readonly state: 'before' | 'during' | 'after';
  /** Zero unless the period has not started. */
  readonly daysUntilStart: number;
  /** The 1-based day of the period that today is. Zero unless the period is running. */
  readonly dayNumber: number;
  /** Days gone, including today while running. All of them once it is over. */
  readonly elapsedDays: number;
  /** Days left, including today while running. All of them before the start. Zero once over. */
  readonly remainingDays: number;
}

export function campaignPeriodInfo(
  startDate: string,
  endDate: string,
  today: string,
): CampaignPeriodInfo {
  const totalDays = daysBetween(startDate, endDate) + 1;
  if (today < startDate) {
    return {
      totalDays,
      state: 'before',
      daysUntilStart: daysBetween(today, startDate),
      dayNumber: 0,
      elapsedDays: 0,
      remainingDays: totalDays,
    };
  }
  if (today > endDate) {
    return {
      totalDays,
      state: 'after',
      daysUntilStart: 0,
      dayNumber: 0,
      elapsedDays: totalDays,
      remainingDays: 0,
    };
  }
  const dayNumber = daysBetween(startDate, today) + 1;
  return {
    totalDays,
    state: 'during',
    daysUntilStart: 0,
    dayNumber,
    elapsedDays: dayNumber,
    remainingDays: totalDays - dayNumber + 1,
  };
}

const days = (count: number): string => `${count} ${count === 1 ? 'day' : 'days'}`;

/**
 * One sentence about where today is in the period, such as "Starts in 3 days.",
 * "Day 4 of 21. 18 days left, including today." or "Ended 2 days ago." `endDate` and `today`
 * are needed only to say how long ago a finished period ended.
 */
export function describeCampaignPeriod(
  info: CampaignPeriodInfo,
  endDate: string,
  today: string,
): string {
  switch (info.state) {
    case 'before':
      return `Starts in ${days(info.daysUntilStart)}.`;
    case 'during':
      return `Day ${info.dayNumber} of ${info.totalDays}. ${days(info.remainingDays)} left, including today.`;
    case 'after':
      return `Ended ${days(daysBetween(endDate, today))} ago.`;
  }
}

/** Where an instant sits against a period, by its calendar date in the time zone. */
export function periodPosition(
  at: Date | string,
  startDate: string,
  endDate: string,
  timeZone: string,
): 'before' | 'inside' | 'after' {
  const date = utcToZonedDate(at, timeZone);
  if (date < startDate) return 'before';
  if (date > endDate) return 'after';
  return 'inside';
}
