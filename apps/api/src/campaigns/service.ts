import { and, asc, eq } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import {
  DATED_CAMPAIGN_STATUS_MESSAGE,
  MAX_CAMPAIGN_DAYS,
  daysBetween,
  resolveCampaignPeriod,
  utcToZonedDate,
} from '@sp/contracts';
import type {
  CampaignCountsDto,
  CampaignPeriodState,
  CampaignPostDates,
  PlanCalendar,
  CampaignDeletionPreviewDto,
  CampaignDetailDto,
  CampaignDto,
  CreateCampaignRequest,
  DeleteCampaignPostResultDto,
  DeleteCampaignResponse,
  Platform,
  PostDto,
  UpdateCampaignRequest,
} from '@sp/contracts';
import type { Campaign, Database, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, invalid, isUniqueViolation, notFound } from '../http/errors.js';
import type { MediaStorage } from '../media/storage.js';
import { deletePostEverywhere } from '../posts/removal.js';
import type { RemovalDeps } from '../posts/removal.js';
import { toPostDtos } from '../posts/service.js';
import { loadPlanCalendar, plannedDayOf } from '../schedule/service.js';
import { defined } from '../workspaces/routes.js';

const { campaigns, posts, publicationVariants, brands, workspaces } = schema;

const IN_PROGRESS = ['scheduled', 'ready_to_post', 'publishing'];

type CampaignPostRow = {
  readonly postId: string;
  readonly campaignId: string | null;
  readonly approvalState: string;
  readonly plannedWeek: number | null;
  readonly plannedWeekday: number | null;
  readonly plannedDate: string | null;
  readonly variantStatus: string | null;
  readonly publishedAt: Date | null;
  readonly scheduledAt: Date | null;
  readonly plannedAt: Date | null;
};

function countsFor(rows: readonly CampaignPostRow[]): CampaignCountsDto {
  const statuses = new Map<string, Set<string>>();
  const approval = new Map<string, string>();
  for (const row of rows) {
    approval.set(row.postId, row.approvalState);
    const set = statuses.get(row.postId) ?? new Set<string>();
    if (row.variantStatus !== null) set.add(row.variantStatus);
    statuses.set(row.postId, set);
  }
  let awaitingApproval = 0;
  let scheduled = 0;
  let published = 0;
  for (const [postId, own] of statuses) {
    if (approval.get(postId) === 'awaiting_approval') awaitingApproval += 1;
    if ([...own].some((status) => IN_PROGRESS.includes(status))) scheduled += 1;
    if (own.has('published')) published += 1;
  }
  return { total: statuses.size, awaitingApproval, scheduled, published };
}

/**
 * The dates of each post, for a period worked out from the posts. Gone out: the publication date
 * of a published (or handled outside, or since deleted) account. Still to go: the scheduled time
 * of one scheduled, ready to post or publishing, and the planned time of a draft. A post with no
 * such time counts with its planned day. Failed and cancelled accounts, and rejected posts that
 * never went out, give no date.
 */
function postDatesFor(
  rows: readonly CampaignPostRow[],
  timeZone: string,
  calendar: () => PlanCalendar | null,
): CampaignPostDates[] {
  const byPost = new Map<string, { dates: string[]; pending: string[]; row: CampaignPostRow }>();
  for (const row of rows) {
    const entry = byPost.get(row.postId) ?? { dates: [], pending: [], row };
    byPost.set(row.postId, entry);
    const rejected = row.approvalState === 'rejected';
    let instant: Date | null = null;
    let pending = false;
    if (row.variantStatus === 'published' || row.variantStatus === 'deleted') {
      instant = row.publishedAt ?? row.scheduledAt ?? row.plannedAt;
    } else if (row.variantStatus !== null && IN_PROGRESS.includes(row.variantStatus)) {
      instant = row.scheduledAt ?? row.plannedAt;
      pending = true;
    } else if (row.variantStatus === 'draft' && !rejected) {
      instant = row.plannedAt;
      pending = true;
    }
    if (instant === null) continue;
    const date = utcToZonedDate(instant, timeZone);
    entry.dates.push(date);
    if (pending) entry.pending.push(date);
  }
  return [...byPost.values()].map(({ dates, pending, row }) => {
    if (dates.length > 0 || row.approvalState === 'rejected') return { dates, pending };
    const day = plannedDayOf(row, row.plannedDate === null ? calendar() : null);
    return day === null ? { dates, pending } : { dates: [day], pending: [day] };
  });
}

/**
 * Campaigns with the counts of their posts. `brandId` narrows the list to one brand. `now` is
 * the moment "today" is taken from, for the status that follows a campaign's period.
 */
export function listCampaigns(
  db: Database,
  workspaceId: string,
  brandId?: string,
  now: Date = new Date(),
): CampaignDto[] {
  const rows = db
    .select({ campaign: campaigns, brandName: brands.name })
    .from(campaigns)
    .innerJoin(brands, eq(brands.id, campaigns.brandId))
    .where(
      and(
        eq(campaigns.workspaceId, workspaceId),
        brandId === undefined ? undefined : eq(campaigns.brandId, brandId),
      ),
    )
    .orderBy(asc(brands.name), asc(campaigns.name))
    .all();
  return toCampaignDtos(db, rows, now);
}

/**
 * Every post of the campaigns with each of its accounts, in one query, for the counts and for
 * a period worked out from the posts. A post without accounts has one row with no account.
 */
function loadCampaignPostRows(db: Database, campaignIds: readonly string[]): CampaignPostRow[] {
  return db
    .select({
      postId: posts.id,
      campaignId: posts.campaignId,
      approvalState: posts.approvalState,
      plannedWeek: posts.plannedWeek,
      plannedWeekday: posts.plannedWeekday,
      plannedDate: posts.plannedDate,
      variantStatus: publicationVariants.status,
      publishedAt: publicationVariants.publishedAt,
      scheduledAt: publicationVariants.scheduledAt,
      plannedAt: publicationVariants.plannedAt,
    })
    .from(posts)
    .leftJoin(publicationVariants, eq(publicationVariants.postId, posts.id))
    .where(inList(posts.campaignId, campaignIds))
    .all();
}

/**
 * The period and status in effect for each campaign (see `resolveCampaignPeriod`), with the
 * counts of its posts, by campaign id. One query reads the posts of every campaign; `today` is
 * taken from `now` in each campaign's workspace zone. Also used by the import context.
 */
export function campaignStates(
  db: Database,
  list: readonly Campaign[],
  now: Date,
): Map<string, { readonly state: CampaignPeriodState; readonly counts: CampaignCountsDto }> {
  const out = new Map<string, { state: CampaignPeriodState; counts: CampaignCountsDto }>();
  if (list.length === 0) return out;
  const timeZones = new Map(
    db
      .select({ id: workspaces.id, timezone: workspaces.timezone })
      .from(workspaces)
      .where(inList(workspaces.id, [...new Set(list.map((campaign) => campaign.workspaceId))]))
      .all()
      .map((workspace) => [workspace.id, workspace.timezone]),
  );
  const byCampaign = new Map<string, CampaignPostRow[]>();
  for (const row of loadCampaignPostRows(
    db,
    list.map((campaign) => campaign.id),
  )) {
    if (row.campaignId === null) continue;
    const rows = byCampaign.get(row.campaignId) ?? [];
    rows.push(row);
    byCampaign.set(row.campaignId, rows);
  }
  // A week and weekday needs week 1: read once per workspace, and only when a post needs it.
  const calendars = new Map<string, PlanCalendar | null>();
  const calendarOf = (workspaceId: string): PlanCalendar | null => {
    if (!calendars.has(workspaceId)) calendars.set(workspaceId, loadPlanCalendar(db, workspaceId));
    return calendars.get(workspaceId) ?? null;
  };
  for (const campaign of list) {
    const own = byCampaign.get(campaign.id) ?? [];
    const timeZone = timeZones.get(campaign.workspaceId) ?? 'Europe/London';
    const state = resolveCampaignPeriod(
      campaign,
      postDatesFor(own, timeZone, () => calendarOf(campaign.workspaceId)),
      utcToZonedDate(now, timeZone),
    );
    out.set(campaign.id, { state, counts: countsFor(own) });
  }
  return out;
}

function toCampaignDtos(
  db: Database,
  rows: ReadonlyArray<{ campaign: Campaign; brandName: string }>,
  now: Date,
): CampaignDto[] {
  const states = campaignStates(
    db,
    rows.map((row) => row.campaign),
    now,
  );
  return rows.map(({ campaign, brandName }) => {
    const found = states.get(campaign.id);
    if (found === undefined) throw new Error('Campaign vanished while being read');
    const { state, counts } = found;
    return {
      id: campaign.id,
      workspaceId: campaign.workspaceId,
      brandId: campaign.brandId,
      brandName,
      name: campaign.name,
      stage: campaign.stage,
      type: campaign.type,
      status: state.status,
      statusSource: state.periodSource === 'none' ? 'manual' : 'dates',
      paused: campaign.status === 'paused',
      startDate: campaign.startDate,
      endDate: campaign.endDate,
      periodSource: state.periodSource,
      period: state.period,
      stillToGo: state.stillToGo,
      pacing: campaign.pacing,
      goal: campaign.goal,
      audience: campaign.audience,
      callToAction: campaign.callToAction,
      watchFor: campaign.watchFor,
      counts,
      createdAt: campaign.createdAt.toISOString(),
      updatedAt: campaign.updatedAt.toISOString(),
    };
  });
}

export function findCampaign(db: Database, campaignId: string): Campaign | undefined {
  return db.select().from(campaigns).where(eq(campaigns.id, campaignId)).get();
}

export function getCampaignDto(
  db: Database,
  campaign: Campaign,
  now: Date = new Date(),
): CampaignDto {
  const brand = db
    .select({ name: brands.name })
    .from(brands)
    .where(eq(brands.id, campaign.brandId))
    .get();
  const dto = toCampaignDtos(db, [{ campaign, brandName: brand?.name ?? '' }], now)[0];
  if (dto === undefined) throw new Error('Campaign vanished while being read');
  return dto;
}

/** The earliest time a post has anywhere: published, scheduled or planned. */
function earliestTime(post: PostDto): number | null {
  const times = post.variants
    .flatMap((variant) => [variant.publishedAt, variant.scheduledAt, variant.plannedAt])
    .filter((time): time is string => time !== null)
    .map((time) => Date.parse(time));
  if (times.length > 0) return Math.min(...times);
  return post.plannedOn === null ? null : Date.parse(post.plannedOn);
}

/** Posts in schedule order: soonest first, posts with no time last, then by when they were made. */
export function inScheduleOrder(dtos: readonly PostDto[]): PostDto[] {
  return [...dtos].sort((a, b) => {
    const left = earliestTime(a);
    const right = earliestTime(b);
    if (left !== right) {
      if (left === null) return 1;
      if (right === null) return -1;
      return left - right;
    }
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1;
  });
}

function deletionPreview(dtos: readonly PostDto[]): CampaignDeletionPreviewDto {
  const accounts = new Map<Platform, number>();
  let publishedPosts = 0;
  for (const post of dtos) {
    const live = post.variants.filter(
      (variant) => variant.status === 'published' || variant.status === 'publishing',
    );
    if (live.length > 0 || post.variants.some((variant) => variant.status === 'deleted')) {
      publishedPosts += 1;
    }
    for (const variant of live) {
      accounts.set(variant.platform, (accounts.get(variant.platform) ?? 0) + 1);
    }
  }
  return {
    posts: dtos.length,
    publishedPosts,
    publishedOn: [...accounts.entries()]
      .map(([platform, count]) => ({ platform, accounts: count }))
      .sort((a, b) => (a.platform < b.platform ? -1 : 1)),
  };
}

export function getCampaignDetail(
  db: Database,
  storage: MediaStorage,
  campaign: Campaign,
  now: Date = new Date(),
): CampaignDetailDto {
  const rows = db.select().from(posts).where(eq(posts.campaignId, campaign.id)).all();
  const dtos = inScheduleOrder(toPostDtos(db, storage, rows));
  return { ...getCampaignDto(db, campaign, now), posts: dtos, deletion: deletionPreview(dtos) };
}

/**
 * Deletes a campaign together with its posts. Each post goes through the whole-post deletion
 * rules (`deletePostEverywhere`): what is on a platform the app can reach is deleted there
 * first, and a post that cannot be deleted (still live where the app can check, being published,
 * a platform refusing) is reported and kept. The campaign is removed only when no post is left
 * in it; otherwise it stays with the remaining posts. Running it again carries on with those.
 */
export async function deleteCampaignWithPosts(
  deps: RemovalDeps,
  campaign: Campaign,
): Promise<DeleteCampaignResponse> {
  const { db } = deps;
  const rows = db
    .select()
    .from(posts)
    .where(eq(posts.campaignId, campaign.id))
    .orderBy(asc(posts.createdAt), asc(posts.id))
    .all();
  const results: DeleteCampaignPostResultDto[] = [];
  for (const post of rows) {
    const base = { postId: post.id, title: post.title, postCode: post.postCode };
    try {
      await deletePostEverywhere(deps, post);
      results.push({ ...base, outcome: 'deleted', message: null });
    } catch (error) {
      if (!(error instanceof HttpError)) {
        deps.logger.warn('Deleting a campaign post failed', { postId: post.id, error });
      }
      results.push({
        ...base,
        outcome: 'kept',
        message:
          error instanceof HttpError
            ? error.message
            : 'This post could not be deleted. Try again later.',
      });
    }
  }
  // Only when nothing is left, checked together with the removal so a post added meanwhile
  // keeps the campaign.
  const campaignDeleted = db.transaction((tx) => {
    const remaining = tx
      .select({ id: posts.id })
      .from(posts)
      .where(eq(posts.campaignId, campaign.id))
      .limit(1)
      .get();
    if (remaining !== undefined) return false;
    tx.delete(campaigns).where(eq(campaigns.id, campaign.id)).run();
    return true;
  });
  return { campaignDeleted, results };
}

/** Removes the campaign and keeps its posts, which are then in no campaign. */
export function deleteCampaignKeepingPosts(db: Database, campaign: Campaign): number {
  return db.transaction((tx) => {
    const kept = tx
      .update(posts)
      .set({ campaignId: null })
      .where(eq(posts.campaignId, campaign.id))
      .returning({ id: posts.id })
      .all();
    tx.delete(campaigns).where(eq(campaigns.id, campaign.id)).run();
    return kept.length;
  });
}

/** The only statuses a client may send for a campaign with dates: pause it, or resume it. */
const DATED_CAMPAIGN_STATUSES = ['paused', 'active'];

export const DUPLICATE_CAMPAIGN_NAME = 'This brand already has a campaign with that name.';

/**
 * What `createCampaign` takes: a validated create request, or the same without a period. A
 * campaign may have no dates, in the database and through the import API; the Campaigns screen
 * always sends both.
 */
export type NewCampaign = Omit<CreateCampaignRequest, 'startDate' | 'endDate'> & {
  readonly startDate: string | null;
  readonly endDate: string | null;
};

/**
 * Makes a campaign in a workspace. The one place campaigns are created: the Campaigns screen,
 * approving a campaign suggestion and the import API all come here, so they obey the same rules.
 * `body` has been validated against `createCampaignRequestSchema` (or, for the import API, has
 * both dates or neither). Refuses a brand outside the workspace (422), a status the dates decide
 * for a campaign with dates (422) and a name the brand already uses, ignoring case (409).
 */
export function createCampaign(
  db: Database | Transaction,
  workspaceId: string,
  body: NewCampaign,
): Campaign {
  const inWorkspace =
    db
      .select({ id: brands.id })
      .from(brands)
      .where(and(eq(brands.id, body.brandId), eq(brands.workspaceId, workspaceId)))
      .get() !== undefined;
  if (!inWorkspace) {
    throw invalid([{ path: 'brandId', message: 'That brand is not in this workspace.' }]);
  }
  const dated = body.startDate !== null && body.endDate !== null;
  if (dated && body.status !== undefined && !DATED_CAMPAIGN_STATUSES.includes(body.status)) {
    throw invalid([{ path: 'status', message: DATED_CAMPAIGN_STATUS_MESSAGE }]);
  }
  try {
    return db
      .insert(campaigns)
      .values({
        workspaceId,
        brandId: body.brandId,
        name: body.name,
        startDate: body.startDate,
        endDate: body.endDate,
        ...defined({
          stage: body.stage,
          type: body.type,
          status: body.status,
          pacing: body.pacing,
          goal: body.goal,
          audience: body.audience,
          callToAction: body.callToAction,
          watchFor: body.watchFor,
        }),
      })
      .returning()
      .get();
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(DUPLICATE_CAMPAIGN_NAME);
    throw error;
  }
}

/**
 * Changes a campaign. The one place campaigns are updated: the Campaigns screen and the import
 * API both come here. `body` has been validated against `updateCampaignRequestSchema`. A period
 * is both dates or neither (one date sent alone is checked against the stored other), at most
 * `MAX_CAMPAIGN_DAYS` long, and a campaign with dates may only be paused or resumed by status.
 * Every problem is a 400 that names the field; a name the brand already uses is a 409.
 */
export function updateCampaign(
  db: Database,
  campaign: Campaign,
  body: UpdateCampaignRequest,
): Campaign {
  const startDate = body.startDate ?? campaign.startDate;
  const endDate = body.endDate ?? campaign.endDate;
  if (startDate === null && endDate !== null) {
    throw invalid([{ path: 'startDate', message: 'Enter a start date.' }]);
  }
  if (startDate !== null && endDate === null) {
    throw invalid([{ path: 'endDate', message: 'Enter an end date.' }]);
  }
  if (startDate !== null && endDate !== null) {
    // One date may be sent alone, so the pair is checked against the stored other one.
    const days = daysBetween(startDate, endDate) + 1;
    if (days < 1) {
      throw invalid([
        { path: 'endDate', message: 'The end date must be on or after the start date.' },
      ]);
    }
    if (days > MAX_CAMPAIGN_DAYS) {
      throw invalid([
        {
          path: 'endDate',
          message: `A campaign can be at most ${MAX_CAMPAIGN_DAYS} days long.`,
        },
      ]);
    }
    if (body.status !== undefined && !DATED_CAMPAIGN_STATUSES.includes(body.status)) {
      throw invalid([{ path: 'status', message: DATED_CAMPAIGN_STATUS_MESSAGE }]);
    }
  }
  try {
    const updated = db
      .update(campaigns)
      .set({ ...defined(body), updatedAt: new Date() })
      .where(eq(campaigns.id, campaign.id))
      .returning()
      .get();
    if (updated === undefined) throw notFound('Campaign not found.');
    return updated;
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(DUPLICATE_CAMPAIGN_NAME);
    throw error;
  }
}
