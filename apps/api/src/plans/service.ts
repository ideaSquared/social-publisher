import { and, asc, eq, ne } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import {
  formatAccountName,
  isHeldForApproval,
  outsidePeriodMessage,
  planPosts,
} from '@sp/contracts';
import type {
  ApplyPlanRequest,
  ApprovalState,
  ApplyPlanResponse,
  ApplyPlanResultDto,
  CampaignPacing,
  PlanDto,
  PlanPostInput,
  PlanRowDto,
  PlannedPost,
  PlanCalendar,
  Platform,
  PostingTimesByGroup,
  RecommendedTimesDto,
  RecommendedTimesRequest,
  TakenTime,
} from '@sp/contracts';
import type { Campaign, Database, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';
import { invalid } from '../http/errors.js';
import { linkSelection } from '../accounts/publish-mode.js';
import { emptyContent, loadPostContent } from '../media/post-media.js';
import { variantProblems } from '../posts/problems.js';
import { FRESH_ATTEMPT } from '../posts/service.js';
import {
  loadPlanCalendar,
  loadPostingTimes,
  loadTakenTimes,
  plannedDayOf,
} from '../schedule/service.js';

type Db = Database | Transaction;

const { posts, publicationVariants, socialAccounts, campaigns, workspaces } = schema;

const NO_DAY_NOT_IN_CAMPAIGN = 'This post has no planned day and is not in a campaign with dates.';

// ---------- Loading what a plan is made from ----------

interface PlanVariant {
  readonly id: string;
  readonly accountId: string;
  readonly platform: Platform;
  readonly handle: string;
  readonly status: string;
  readonly plannedAt: Date | null;
  readonly source: 'calculated' | 'manual' | null;
}

/** What a plan needs to know about a post. An unsaved post has the id "new". */
interface PostRef {
  readonly id: string;
  readonly title: string;
  readonly postCode: string | null;
  readonly campaignId: string | null;
  readonly approvalState: ApprovalState;
  readonly createdAt: Date;
}

/** A post with the accounts a plan proposes a time for. */
interface PlanPost {
  readonly post: PostRef;
  readonly plannedDate: string | null;
  readonly offered: readonly PlanVariant[];
}

interface Facts {
  readonly db: Db;
  readonly workspaceId: string;
  readonly timeZone: string;
  readonly calendar: PlanCalendar | null;
  readonly times: PostingTimesByGroup;
  readonly now: Date;
}

function loadFacts(db: Db, workspaceId: string, now: Date): Facts {
  const workspace = db
    .select({ timezone: workspaces.timezone })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  return {
    db,
    workspaceId,
    timeZone: workspace?.timezone ?? 'Europe/London',
    calendar: loadPlanCalendar(db, workspaceId),
    times: loadPostingTimes(db, workspaceId),
    now,
  };
}

const IN_PROGRESS = ['scheduled', 'ready_to_post', 'publishing'];

interface Loaded {
  readonly posts: PlanPost[];
  readonly leftAlone: PlanDto['leftAlone'];
}

/**
 * The posts of a campaign (or of the whole workspace) that a plan proposes times for, in the order
 * they were created. Rejected posts are not in a plan. An account is offered when it is a draft
 * with no time, or, when `recalculate` is true, a draft whose time the app calculated. Times typed
 * by hand, scheduled and published accounts are only counted.
 */
function loadPlanPosts(
  facts: Facts,
  scope: { readonly campaignId: string | null },
  recalculate: boolean,
): Loaded {
  const { db, workspaceId, calendar } = facts;
  const rows = db
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.workspaceId, workspaceId),
        ne(posts.approvalState, 'rejected'),
        scope.campaignId === null ? undefined : eq(posts.campaignId, scope.campaignId),
      ),
    )
    .orderBy(asc(posts.createdAt), asc(posts.id))
    .all();
  const leftAlone = { manual: 0, scheduled: 0, published: 0 };
  if (rows.length === 0) return { posts: [], leftAlone };

  const variants = db
    .select({
      id: publicationVariants.id,
      postId: publicationVariants.postId,
      accountId: publicationVariants.socialAccountId,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
      status: publicationVariants.status,
      plannedAt: publicationVariants.plannedAt,
      source: publicationVariants.plannedAtSource,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .where(
      inList(
        publicationVariants.postId,
        rows.map((post) => post.id),
      ),
    )
    .all();
  const byPost = new Map<string, PlanVariant[]>();
  for (const { postId, ...variant } of variants) {
    byPost.set(postId, [...(byPost.get(postId) ?? []), variant]);
  }

  const planPostsOut: PlanPost[] = [];
  for (const post of rows) {
    const offered: PlanVariant[] = [];
    for (const variant of byPost.get(post.id) ?? []) {
      if (variant.status === 'published') leftAlone.published += 1;
      else if (IN_PROGRESS.includes(variant.status)) leftAlone.scheduled += 1;
      else if (variant.status === 'draft') {
        if (variant.plannedAt === null || (recalculate && variant.source === 'calculated')) {
          offered.push(variant);
        } else if (variant.source !== 'calculated') {
          leftAlone.manual += 1;
        }
      }
    }
    if (offered.length > 0) {
      planPostsOut.push({ post, plannedDate: plannedDayOf(post, calendar), offered });
    }
  }
  return { posts: planPostsOut, leftAlone };
}

/** Accounts ordered the way a person reads them: platform, then name. */
const byPlatformThenName = (a: PlanVariant, b: PlanVariant): number =>
  a.platform === b.platform
    ? a.handle.localeCompare(b.handle)
    : a.platform.localeCompare(b.platform);

// ---------- Running the slot function ----------

interface Group {
  readonly campaign: Campaign | null;
  readonly period: { readonly startDate: string; readonly endDate: string } | null;
  readonly pacing: CampaignPacing;
  readonly posts: readonly PlanPost[];
}

const periodOf = (campaign: Campaign): Group['period'] =>
  campaign.startDate !== null && campaign.endDate !== null
    ? { startDate: campaign.startDate, endDate: campaign.endDate }
    : null;

const inputOf = (item: PlanPost): PlanPostInput => ({
  key: item.post.id,
  accounts: item.offered.map((variant) => ({
    accountId: variant.accountId,
    platform: variant.platform,
    label: variant.handle,
  })),
  plannedDate: item.plannedDate,
});

/**
 * Runs the slot function for each group, sharing `taken` between them: every slot proposed is
 * taken for the next call. Posts with a planned day go first in every group (their day is fixed),
 * then the posts the period paces, so a campaign's plan is the same whether it runs alone or
 * with the rest of the workspace.
 */
function runGroups(
  facts: Facts,
  groups: readonly Group[],
  taken: TakenTime[],
): Map<string, PlannedPost> {
  const results = new Map<string, PlannedPost>();
  const run = (group: Group, items: readonly PlanPost[]): void => {
    if (items.length === 0) return;
    const planned = planPosts({
      posts: items.map(inputOf),
      period: group.period,
      pacing: group.pacing,
      now: facts.now,
      timeZone: facts.timeZone,
      times: facts.times,
      taken,
    });
    for (const post of planned) {
      results.set(post.key, post);
      for (const account of post.accounts) {
        const first = account.slots[0];
        if (first !== undefined) taken.push({ accountId: account.accountId, at: first.at });
      }
    }
  };
  for (const group of groups)
    run(
      group,
      group.posts.filter((item) => item.plannedDate !== null),
    );
  for (const group of groups)
    run(
      group,
      group.posts.filter((item) => item.plannedDate === null),
    );
  return results;
}

// ---------- Rows ----------

const iso = (at: Date | null): string | null => (at === null ? null : at.toISOString());

function rowsFor(
  item: PlanPost,
  planned: PlannedPost | undefined,
  campaign: Campaign | null,
  fallbackNoFit: string,
): PlanRowDto[] {
  const post = item.post;
  const period = campaign === null ? null : periodOf(campaign);
  const outside =
    period === null || item.plannedDate === null
      ? null
      : outsidePeriodMessage(item.plannedDate, period);
  return [...item.offered].sort(byPlatformThenName).map((variant): PlanRowDto => {
    const recommendation = planned?.accounts.find((entry) => entry.accountId === variant.accountId);
    const slot = recommendation?.slots[0];
    const conflicts: string[] = [];
    if (outside !== null) conflicts.push(outside);
    if (slot !== undefined) conflicts.push(...slot.warnings);
    if (slot === undefined) conflicts.push(recommendation?.noFit ?? fallbackNoFit);
    const currentAt = iso(variant.plannedAt);
    const proposedAt = iso(slot?.at ?? null);
    return {
      postId: post.id,
      postTitle: post.title,
      postCode: post.postCode,
      variantId: variant.id,
      socialAccountId: variant.accountId,
      platform: variant.platform,
      accountLabel: formatAccountName(variant.platform, variant.handle),
      approvalState: post.approvalState,
      onAccept: post.approvalState === 'awaiting_approval' ? 'set_planned_time' : 'schedule',
      currentAt,
      currentSource:
        variant.plannedAt === null
          ? null
          : variant.source === 'calculated'
            ? 'calculated'
            : 'manual',
      proposedAt,
      reason: slot?.reason ?? null,
      alternatives: (recommendation?.slots ?? []).slice(1).map((alternative) => ({
        at: alternative.at.toISOString(),
        reason: alternative.reason,
      })),
      inWindow: slot?.inWindow ?? false,
      phase: planned?.phase ?? null,
      conflicts,
      changed: proposedAt !== null && proposedAt !== currentAt,
    };
  });
}

const NO_PLANNED_RESULT = 'No time could be worked out for this account.';

// ---------- Previews ----------

/**
 * A preview of the times for one campaign's posts. Writes nothing. `pacing` overrides the
 * campaign's own for this preview. Without dates, only posts with a planned day get a proposal.
 */
export function previewCampaignPlan(
  db: Db,
  campaign: Campaign,
  options: {
    readonly pacing?: CampaignPacing | undefined;
    readonly recalculate?: boolean | undefined;
  },
  now: Date = new Date(),
): PlanDto {
  const facts = loadFacts(db, campaign.workspaceId, now);
  const loaded = loadPlanPosts(facts, { campaignId: campaign.id }, options.recalculate === true);
  const group: Group = {
    campaign,
    period: periodOf(campaign),
    pacing: options.pacing ?? campaign.pacing,
    posts: loaded.posts,
  };
  const taken = loadTakenTimes(
    db,
    campaign.workspaceId,
    [],
    loaded.posts.flatMap((item) => item.offered.map((variant) => variant.id)),
  );
  const results = runGroups(facts, [group], taken);
  return {
    rows: loaded.posts.flatMap((item) =>
      rowsFor(item, results.get(item.post.id), campaign, NO_PLANNED_RESULT),
    ),
    timeZone: facts.timeZone,
    leftAlone: loaded.leftAlone,
  };
}

/**
 * A preview of the times for every post in the workspace that needs one. Each campaign is planned
 * with its own period and pacing, posts outside any campaign by their planned day, and the slots
 * proposed for one are taken for the next. Writes nothing.
 */
export function previewWorkspacePlan(
  db: Db,
  workspaceId: string,
  options: { readonly recalculate?: boolean | undefined },
  now: Date = new Date(),
): PlanDto {
  const facts = loadFacts(db, workspaceId, now);
  const loaded = loadPlanPosts(facts, { campaignId: null }, options.recalculate === true);
  const campaignRows = db
    .select()
    .from(campaigns)
    .where(eq(campaigns.workspaceId, workspaceId))
    .orderBy(asc(campaigns.createdAt), asc(campaigns.id))
    .all();
  const campaignById = new Map(campaignRows.map((campaign) => [campaign.id, campaign]));

  const inCampaign = new Map<string, PlanPost[]>();
  const loose: PlanPost[] = [];
  for (const item of loaded.posts) {
    const campaign =
      item.post.campaignId === null ? undefined : campaignById.get(item.post.campaignId);
    if (campaign === undefined) {
      loose.push(item);
    } else {
      inCampaign.set(campaign.id, [...(inCampaign.get(campaign.id) ?? []), item]);
    }
  }
  // Dated campaigns first, the earliest start first, then campaigns without dates.
  const ordered = campaignRows
    .filter((campaign) => inCampaign.has(campaign.id))
    .sort((a, b) =>
      a.startDate === b.startDate
        ? 0
        : a.startDate === null
          ? 1
          : b.startDate === null
            ? -1
            : a.startDate < b.startDate
              ? -1
              : 1,
    );
  const groups: Group[] = ordered.map((campaign) => ({
    campaign,
    period: periodOf(campaign),
    pacing: campaign.pacing,
    posts: inCampaign.get(campaign.id) ?? [],
  }));
  // Posts outside a campaign are placed on their planned day. Without one there is nothing to do.
  const planned = loose.filter((item) => item.plannedDate !== null);
  groups.push({ campaign: null, period: null, pacing: 'even', posts: planned });

  const taken = loadTakenTimes(
    db,
    workspaceId,
    [],
    loaded.posts.flatMap((item) => item.offered.map((variant) => variant.id)),
  );
  const results = runGroups(facts, groups, taken);
  const rows: PlanRowDto[] = [];
  for (const group of groups) {
    for (const item of group.posts) {
      rows.push(...rowsFor(item, results.get(item.post.id), group.campaign, NO_PLANNED_RESULT));
    }
  }
  for (const item of loose) {
    if (item.plannedDate === null) {
      rows.push(...rowsFor(item, undefined, null, NO_DAY_NOT_IN_CAMPAIGN));
    }
  }
  return { rows, timeZone: facts.timeZone, leftAlone: loaded.leftAlone };
}

// ---------- Applying ----------

type ApplyRow = ApplyPlanRequest['rows'][number];

function applyRow(
  tx: Transaction,
  workspaceId: string,
  row: ApplyRow,
  now: Date,
): ApplyPlanResultDto {
  const refuse = (message: string): ApplyPlanResultDto => ({
    variantId: row.variantId,
    outcome: 'refused',
    message,
  });
  const found = tx
    .select({
      variant: publicationVariants,
      platform: socialAccounts.platform,
      ...linkSelection,
      format: posts.format,
      approvalState: posts.approvalState,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .innerJoin(posts, eq(posts.id, publicationVariants.postId))
    .where(
      and(
        eq(publicationVariants.id, row.variantId),
        eq(publicationVariants.workspaceId, workspaceId),
      ),
    )
    .get();
  if (found === undefined) return refuse('This account was not found in this workspace.');
  const { variant, platform, format, approvalState, ...link } = found;
  if (approvalState === 'rejected') {
    return refuse('This post was rejected, so a plan does not change it. Reopen it first.');
  }
  if (variant.status !== 'draft') {
    return refuse('Only an account that is still a draft can be given a time by a plan.');
  }
  if (variant.plannedAtSource === 'manual') {
    return refuse('This time was typed by hand and is not changed by a plan.');
  }
  const at = new Date(row.at);
  if (at.getTime() <= now.getTime()) return refuse('The time is in the past.');

  if (isHeldForApproval(approvalState)) {
    tx.update(publicationVariants)
      .set({
        plannedAt: at,
        plannedAtSource: row.edited ? 'manual' : 'calculated',
        updatedAt: now,
      })
      .where(eq(publicationVariants.id, variant.id))
      .run();
    return { variantId: row.variantId, outcome: 'planned', message: null };
  }

  // A post that needs no approval is scheduled as saving it with this time would.
  const content = loadPostContent(tx, [variant.postId]).get(variant.postId) ?? emptyContent;
  const problems = variantProblems(tx, { platform, ...link }, variant, content, format);
  if (problems.length > 0) return refuse(problems.join(' '));
  tx.update(publicationVariants)
    .set({
      status: 'scheduled',
      scheduledAt: at,
      plannedAt: null,
      plannedAtSource: null,
      ...FRESH_ATTEMPT,
      updatedAt: now,
    })
    .where(and(eq(publicationVariants.id, variant.id), eq(publicationVariants.status, 'draft')))
    .run();
  return { variantId: row.variantId, outcome: 'scheduled', message: null };
}

/**
 * Applies the rows of a plan the owner accepted. Each row stands alone: one that is refused does
 * not stop the others. A held post gets its planned time; any other post's account is scheduled.
 */
export function applyPlan(
  db: Database,
  workspaceId: string,
  rows: ApplyPlanRequest['rows'],
  now: Date = new Date(),
): ApplyPlanResponse {
  const seen = new Set<string>();
  const results = rows.map((row): ApplyPlanResultDto => {
    if (seen.has(row.variantId)) {
      return {
        variantId: row.variantId,
        outcome: 'refused',
        message: 'This account is in the request more than once.',
      };
    }
    seen.add(row.variantId);
    return db.transaction((tx) => applyRow(tx, workspaceId, row, now));
  });
  return { results };
}

// ---------- Recommended times for one post ----------

/**
 * The times for the accounts of one post, saved or not, for the composer and the approval page.
 * It runs the campaign's plan, with this post in its place in the order (an unsaved post last),
 * so the answer agrees with the campaign page.
 */
export function recommendedTimes(
  db: Db,
  workspaceId: string,
  request: RecommendedTimesRequest,
  now: Date = new Date(),
): RecommendedTimesDto {
  const accountIds = [...new Set(request.socialAccountIds)];
  const accountRows = db
    .select({
      id: socialAccounts.id,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
    })
    .from(socialAccounts)
    .where(and(inList(socialAccounts.id, accountIds), eq(socialAccounts.workspaceId, workspaceId)))
    .all();
  if (accountRows.length !== accountIds.length) {
    throw invalid([
      {
        path: 'socialAccountIds',
        message: 'One or more of these accounts is not in this workspace.',
      },
    ]);
  }
  const campaign =
    request.campaignId === null
      ? undefined
      : db
          .select()
          .from(campaigns)
          .where(and(eq(campaigns.id, request.campaignId), eq(campaigns.workspaceId, workspaceId)))
          .get();
  if (request.campaignId !== null && campaign === undefined) {
    throw invalid([{ path: 'campaignId', message: 'That campaign is not in this workspace.' }]);
  }
  const saved =
    request.postId === undefined
      ? undefined
      : db
          .select()
          .from(posts)
          .where(and(eq(posts.id, request.postId), eq(posts.workspaceId, workspaceId)))
          .get();
  if (request.postId !== undefined && saved === undefined) {
    throw invalid([{ path: 'postId', message: 'That post is not in this workspace.' }]);
  }

  const facts = loadFacts(db, workspaceId, now);
  // The planned day: what the request says, and for a saved post what it has when the request
  // is silent. A request that sets a fixed date replaces a week and weekday, and the reverse.
  let slot = {
    plannedWeek:
      request.plannedWeek === undefined ? (saved?.plannedWeek ?? null) : request.plannedWeek,
    plannedWeekday:
      request.plannedWeekday === undefined
        ? (saved?.plannedWeekday ?? null)
        : request.plannedWeekday,
    plannedDate:
      request.plannedDate === undefined ? (saved?.plannedDate ?? null) : request.plannedDate,
  };
  if (request.plannedDate != null && request.plannedWeek === undefined) {
    slot = { ...slot, plannedWeek: null, plannedWeekday: null };
  }
  if (request.plannedWeek != null && request.plannedDate === undefined) {
    slot = { ...slot, plannedDate: null };
  }
  const plannedDay = plannedDayOf(slot, facts.calendar);
  // A planned day outside the campaign's period is flagged by the page. The time offered for it is
  // one inside the period, so the post is placed by the campaign's pacing as if it had no day.
  const period = campaign === undefined ? null : periodOf(campaign);
  const dayIsOutside =
    plannedDay !== null && period !== null && outsidePeriodMessage(plannedDay, period) !== null;
  const plannedDate = dayIsOutside ? null : plannedDay;

  const own: PlanPost = {
    post: saved ?? {
      id: 'new',
      title: '',
      postCode: null,
      campaignId: request.campaignId,
      approvalState: 'not_needed',
      createdAt: now,
    },
    plannedDate,
    offered: accountIds.flatMap((id): PlanVariant[] => {
      const account = accountRows.find((row) => row.id === id);
      return account === undefined
        ? []
        : [
            {
              id: '',
              accountId: account.id,
              platform: account.platform,
              handle: account.handle,
              status: 'draft',
              plannedAt: null,
              source: null,
            },
          ];
    }),
  };

  const key = own.post.id;
  const noDay = campaign === undefined && plannedDate === null;

  /**
   * This post's times when its campaign is laid out. With `recalculate` the times the app
   * calculated earlier for the campaign's other posts are laid out again too; without it they are
   * fixed, like every other time, and only posts with no time are placed around them.
   */
  const layOut = (recalculate: boolean): PlannedPost | undefined => {
    if (noDay) return undefined;
    let group: Group;
    let excluded: string[] = [];
    if (campaign === undefined) {
      group = { campaign: null, period: null, pacing: 'even', posts: [own] };
    } else {
      const loaded = loadPlanPosts(facts, { campaignId: campaign.id }, recalculate);
      const others = loaded.posts.filter((item) => item.post.id !== saved?.id);
      excluded = others.flatMap((item) => item.offered.map((variant) => variant.id));
      // An unsaved post goes last; a saved one takes its place by creation time.
      let at = others.length;
      if (saved !== undefined) {
        const index = others.findIndex(
          (item) =>
            item.post.createdAt.getTime() > saved.createdAt.getTime() ||
            (item.post.createdAt.getTime() === saved.createdAt.getTime() &&
              item.post.id > saved.id),
        );
        at = index === -1 ? others.length : index;
      }
      group = {
        campaign,
        period: periodOf(campaign),
        pacing: campaign.pacing,
        posts: [...others.slice(0, at), own, ...others.slice(at)],
      };
    }
    const taken = loadTakenTimes(db, workspaceId, saved === undefined ? [] : [saved.id], excluded);
    return runGroups(facts, [group], taken).get(key);
  };

  // A saved post that took its times from an accepted plan must be told the same times again, so
  // the whole campaign is first laid out afresh. If that gives exactly the times the post has, that
  // is the answer. Otherwise every time another post already has is kept fixed, so the time offered
  // never ignores one of them.
  let planned: PlannedPost | undefined;
  const storedTimes =
    saved === undefined || campaign === undefined
      ? []
      : db
          .select({
            accountId: publicationVariants.socialAccountId,
            plannedAt: publicationVariants.plannedAt,
            scheduledAt: publicationVariants.scheduledAt,
          })
          .from(publicationVariants)
          .where(eq(publicationVariants.postId, saved.id))
          .all()
          .flatMap((row) => {
            const at = row.scheduledAt ?? row.plannedAt;
            return at !== null && accountIds.includes(row.accountId)
              ? [{ accountId: row.accountId, at: at.getTime() }]
              : [];
          });
  if (storedTimes.length > 0) {
    const afresh = layOut(true);
    const agrees = storedTimes.every(
      (stored) =>
        afresh?.accounts
          .find((entry) => entry.accountId === stored.accountId)
          ?.slots[0]?.at.getTime() === stored.at,
    );
    if (agrees) planned = afresh;
  }
  planned ??= layOut(false);
  return {
    accounts: accountIds.flatMap((id) => {
      const account = accountRows.find((row) => row.id === id);
      if (account === undefined) return [];
      const recommendation = planned?.accounts.find((entry) => entry.accountId === id);
      return [
        {
          socialAccountId: id,
          platform: account.platform,
          slots: (recommendation?.slots ?? []).map((item) => ({
            at: item.at.toISOString(),
            reason: item.reason,
            inWindow: item.inWindow,
            warnings: item.warnings,
          })),
          noFit:
            recommendation === undefined
              ? noDay
                ? NO_DAY_NOT_IN_CAMPAIGN
                : NO_PLANNED_RESULT
              : recommendation.noFit,
        },
      ];
    }),
    period: campaign === undefined ? null : periodOf(campaign),
  };
}
