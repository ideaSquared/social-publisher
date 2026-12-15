import { and, asc, eq, ne } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import {
  DEFAULT_POSTING_TIMES,
  LEGACY_DEFAULT_SLOT_RULES,
  planPosts,
  plannedDateOf,
  plannedSlotOf,
  postingTimesFromLegacySlots,
} from '@sp/contracts';
import type {
  PlanCalendar,
  Platform,
  PostingTimesByGroup,
  ScheduleSettings,
  ScheduleSettingsDto,
  ScheduleSettingsRequest,
  TakenTime,
} from '@sp/contracts';
import type { Database, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';

type Db = Database | Transaction;

const { scheduleSettings, posts, publicationVariants, socialAccounts, workspaces } = schema;

/** What a workspace uses before it saves any settings: the default times, and no week 1. */
function defaultsDto(workspaceId: string): ScheduleSettingsDto {
  return {
    workspaceId,
    week1Start: null,
    breakStart: null,
    breakWeeks: 0,
    times: DEFAULT_POSTING_TIMES,
    timesSource: 'defaults',
    saved: false,
  };
}

export function loadScheduleSettings(db: Db, workspaceId: string): ScheduleSettingsDto {
  const row = db
    .select()
    .from(scheduleSettings)
    .where(eq(scheduleSettings.workspaceId, workspaceId))
    .get();
  if (row === undefined) return defaultsDto(workspaceId);
  const base = { workspaceId, week1Start: row.week1Start, breakStart: row.breakStart };
  if (row.postingTimes === null) {
    // Saved before posting times existed: the owner's own first times stay in charge.
    return {
      ...base,
      breakWeeks: row.breakWeeks,
      // A group added to the app after the row was saved gets its default.
      times: postingTimesFromLegacySlots({ ...LEGACY_DEFAULT_SLOT_RULES, ...row.slots }),
      timesSource: 'previous_settings',
      saved: true,
    };
  }
  return {
    ...base,
    breakWeeks: row.breakWeeks,
    times: { ...DEFAULT_POSTING_TIMES, ...row.postingTimes },
    timesSource: 'saved',
    saved: true,
  };
}

/** The plan calendar and posting times, or null while week 1 has not been set. */
export function loadSlotSettings(db: Db, workspaceId: string): ScheduleSettings | null {
  const dto = loadScheduleSettings(db, workspaceId);
  if (dto.week1Start === null) return null;
  return {
    week1Start: dto.week1Start,
    breakStart: dto.breakStart,
    breakWeeks: dto.breakWeeks,
    times: dto.times,
  };
}

/** Which date a planned week and weekday fall on, or null while week 1 has not been set. */
export function loadPlanCalendar(db: Db, workspaceId: string): PlanCalendar | null {
  return loadSlotSettings(db, workspaceId);
}

/** The posting times a workspace uses, saved or default. */
export function loadPostingTimes(db: Db, workspaceId: string): PostingTimesByGroup {
  return loadScheduleSettings(db, workspaceId).times;
}

/**
 * The day a post is planned for, or null when it has none. A week and weekday have no date until
 * week 1 is set, so without a calendar they count as no planned day.
 */
export function plannedDayOf(
  post: {
    readonly plannedWeek: number | null;
    readonly plannedWeekday: number | null;
    readonly plannedDate: string | null;
  },
  calendar: PlanCalendar | null,
): string | null {
  const slot = plannedSlotOf(post);
  if (slot === null) return null;
  if (slot.kind === 'date') return slot.date;
  return calendar === null ? null : plannedDateOf(slot, calendar);
}

/**
 * Every time another post already has on an account in the workspace, for the slot function:
 * the publication time of what is published, the scheduled time of what is scheduled, ready to
 * post or publishing, and the planned time of a draft whose post is waiting for approval.
 * Rejected posts count for nothing. A post can be left out whole (`excludePostIds`), or single
 * accounts of it (`excludeVariantIds`), such as the ones a plan is about to propose new times for.
 */
export function loadTakenTimes(
  db: Db,
  workspaceId: string,
  excludePostIds: readonly string[],
  excludeVariantIds: readonly string[] = [],
): TakenTime[] {
  const rows = db
    .select({
      id: publicationVariants.id,
      postId: publicationVariants.postId,
      accountId: publicationVariants.socialAccountId,
      status: publicationVariants.status,
      publishedAt: publicationVariants.publishedAt,
      scheduledAt: publicationVariants.scheduledAt,
      plannedAt: publicationVariants.plannedAt,
      approvalState: posts.approvalState,
    })
    .from(publicationVariants)
    .innerJoin(posts, eq(posts.id, publicationVariants.postId))
    .where(
      and(eq(publicationVariants.workspaceId, workspaceId), ne(posts.approvalState, 'rejected')),
    )
    .all();
  const excludedPosts = new Set(excludePostIds);
  const excludedVariants = new Set(excludeVariantIds);
  const taken: TakenTime[] = [];
  for (const row of rows) {
    if (excludedPosts.has(row.postId) || excludedVariants.has(row.id)) continue;
    let at: Date | null = null;
    if (row.status === 'published') at = row.publishedAt;
    else if (['scheduled', 'ready_to_post', 'publishing'].includes(row.status))
      at = row.scheduledAt;
    else if (row.status === 'draft' && row.approvalState === 'awaiting_approval')
      at = row.plannedAt;
    if (at !== null) taken.push({ accountId: row.accountId, at });
  }
  return taken;
}

interface HeldVariant {
  readonly id: string;
  readonly postId: string;
  readonly accountId: string;
  readonly platform: Platform;
  readonly handle: string;
  readonly plannedAt: Date | null;
  readonly source: 'calculated' | 'manual' | null;
}

/**
 * Gives the draft accounts of the given held posts a calculated time. Posts are handled in the
 * order they were created. `replaceCalculated` also recalculates the accounts whose time was
 * calculated; otherwise only accounts with no time are filled. A time typed by hand is never
 * touched. An account where nothing fits keeps no time.
 */
function fillTimes(
  db: Db,
  workspaceId: string,
  held: ReadonlyArray<typeof posts.$inferSelect>,
  replaceCalculated: boolean,
  now: Date,
): void {
  const workspace = db
    .select({ timezone: workspaces.timezone })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  if (workspace === undefined || held.length === 0) return;
  const calendar = loadPlanCalendar(db, workspaceId);
  const times = loadPostingTimes(db, workspaceId);

  const variantRows: HeldVariant[] = db
    .select({
      id: publicationVariants.id,
      postId: publicationVariants.postId,
      accountId: publicationVariants.socialAccountId,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
      plannedAt: publicationVariants.plannedAt,
      source: publicationVariants.plannedAtSource,
      status: publicationVariants.status,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .where(
      and(
        inList(
          publicationVariants.postId,
          held.map((post) => post.id),
        ),
        eq(publicationVariants.status, 'draft'),
      ),
    )
    .all();

  const wanted = (variant: HeldVariant): boolean =>
    variant.plannedAt === null || (replaceCalculated && variant.source === 'calculated');
  const targets = variantRows.filter(wanted);
  if (targets.length === 0) return;

  const taken = loadTakenTimes(
    db,
    workspaceId,
    [],
    targets.map((variant) => variant.id),
  );
  for (const post of held) {
    const own = targets.filter((variant) => variant.postId === post.id);
    if (own.length === 0) continue;
    const planned = planPosts({
      posts: [
        {
          key: post.id,
          accounts: own.map((variant) => ({
            accountId: variant.accountId,
            platform: variant.platform,
            label: variant.handle,
          })),
          plannedDate: plannedDayOf(post, calendar),
        },
      ],
      period: null,
      pacing: 'even',
      now,
      timeZone: workspace.timezone,
      times,
      taken,
      alternatives: 0,
    })[0];
    for (const variant of own) {
      const slot = planned?.accounts.find((entry) => entry.accountId === variant.accountId)
        ?.slots[0];
      if (slot === undefined) {
        // Only a time the app calculated for another day can be here: nothing fits now.
        if (variant.plannedAt !== null) {
          db.update(publicationVariants)
            .set({ plannedAt: null, plannedAtSource: null, updatedAt: now })
            .where(eq(publicationVariants.id, variant.id))
            .run();
        }
        continue;
      }
      taken.push({ accountId: variant.accountId, at: slot.at });
      if (variant.plannedAt?.getTime() === slot.at.getTime()) continue;
      db.update(publicationVariants)
        .set({ plannedAt: slot.at, plannedAtSource: 'calculated', updatedAt: now })
        .where(eq(publicationVariants.id, variant.id))
        .run();
    }
  }
}

/**
 * Fills in a calculated time for every account with no time of a post held for approval that has
 * a planned day. Run after a post is saved. It never changes a time that exists: not one typed by
 * hand, not one calculated earlier, and settings changes do not call it.
 */
export function recalculateCalculatedTimes(
  db: Db,
  workspaceId: string,
  now: Date = new Date(),
): void {
  const calendar = loadPlanCalendar(db, workspaceId);
  const held = db
    .select()
    .from(posts)
    .where(and(eq(posts.workspaceId, workspaceId), eq(posts.approvalState, 'awaiting_approval')))
    .orderBy(asc(posts.createdAt), asc(posts.id))
    .all()
    .filter((post) => plannedDayOf(post, calendar) !== null);
  fillTimes(db, workspaceId, held, false, now);
}

/**
 * Works out again the calculated times of one held post, after its planned day changed. Accounts
 * with no time are filled too. Times typed by hand are kept. Does nothing when the post is not
 * held, or has no planned day.
 */
export function recalculatePostTimes(db: Db, postId: string, now: Date = new Date()): void {
  const post = db.select().from(posts).where(eq(posts.id, postId)).get();
  if (post === undefined || post.approvalState !== 'awaiting_approval') return;
  if (plannedDayOf(post, loadPlanCalendar(db, post.workspaceId)) === null) return;
  fillTimes(db, post.workspaceId, [post], true, now);
}

/**
 * Saves a workspace's schedule settings. It changes no post's time: times already calculated,
 * typed by hand, approved or scheduled stay as they are, and a plan offers anything new.
 */
export function saveScheduleSettings(
  db: Database,
  workspaceId: string,
  body: ScheduleSettingsRequest,
): ScheduleSettingsDto {
  return db.transaction((tx) => {
    const values = {
      week1Start: body.week1Start,
      breakStart: body.breakStart,
      breakWeeks: body.breakStart === null ? 0 : body.breakWeeks,
      postingTimes: body.times,
      updatedAt: new Date(),
    };
    // `slots` is kept as the row has it, or filled on a first save, because the column is NOT NULL.
    tx.insert(scheduleSettings)
      .values({ workspaceId, slots: LEGACY_DEFAULT_SLOT_RULES, ...values })
      .onConflictDoUpdate({ target: scheduleSettings.workspaceId, set: values })
      .run();
    return loadScheduleSettings(tx, workspaceId);
  });
}
