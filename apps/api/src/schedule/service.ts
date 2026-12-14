import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import {
  DEFAULT_SLOT_RULES,
  assignSlotPositions,
  computeSlotsForPost,
  plannedSlotOf,
  settingsFromDto,
} from '@sp/contracts';
import type {
  Platform,
  PositionedPost,
  ScheduleSettings,
  ScheduleSettingsDto,
  ScheduleSettingsRequest,
} from '@sp/contracts';
import type { Database, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';

type Db = Database | Transaction;

const { scheduleSettings, posts, publicationVariants, socialAccounts, workspaces } = schema;

/** What a workspace uses before it saves any settings: the default slots, and no week 1. */
function defaultsDto(workspaceId: string): ScheduleSettingsDto {
  return {
    workspaceId,
    week1Start: null,
    breakStart: null,
    breakWeeks: 0,
    slots: DEFAULT_SLOT_RULES,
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
  return {
    workspaceId,
    week1Start: row.week1Start,
    breakStart: row.breakStart,
    breakWeeks: row.breakWeeks,
    // A group added to the app after the row was saved gets its default.
    slots: { ...DEFAULT_SLOT_RULES, ...row.slots },
    saved: true,
  };
}

/** The settings the slot function needs, or null while week 1 has not been set. */
export function loadSlotSettings(db: Db, workspaceId: string): ScheduleSettings | null {
  return settingsFromDto(loadScheduleSettings(db, workspaceId));
}

/**
 * Times for the held posts of a workspace that follow the schedule. Run after the settings
 * change and after a held post is saved.
 *
 * Every post of the workspace that has a planned slot (and is not rejected) takes its place in
 * the day, ordered by when it was created, so a post's time does not depend on which posts happen
 * to be waiting. Only the variants of posts that are held for approval are written, and only the
 * ones whose time was not typed in by hand.
 */
export function recalculateCalculatedTimes(db: Db, workspaceId: string): void {
  const workspace = db
    .select({ timezone: workspaces.timezone })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  const settings = loadSlotSettings(db, workspaceId);
  if (workspace === undefined || settings === null) return;

  const planned = db
    .select()
    .from(posts)
    .where(and(eq(posts.workspaceId, workspaceId), ne(posts.approvalState, 'rejected')))
    .orderBy(asc(posts.createdAt), asc(posts.id))
    .all();
  const slotted = planned.flatMap((post) => {
    const slot = plannedSlotOf(post);
    return slot === null ? [] : [{ post, slot }];
  });
  if (slotted.length === 0) return;

  const variants = db
    .select({
      id: publicationVariants.id,
      postId: publicationVariants.postId,
      platform: socialAccounts.platform,
      plannedAt: publicationVariants.plannedAt,
      source: publicationVariants.plannedAtSource,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .where(
      inArray(
        publicationVariants.postId,
        slotted.map((item) => item.post.id),
      ),
    )
    .all();
  const byPost = new Map<string, typeof variants>();
  for (const variant of variants) {
    byPost.set(variant.postId, [...(byPost.get(variant.postId) ?? []), variant]);
  }

  const positioned: PositionedPost[] = slotted.map(({ post, slot }) => ({
    key: post.id,
    planned: slot,
    platforms: [...new Set((byPost.get(post.id) ?? []).map((variant) => variant.platform))],
  }));
  const positions = assignSlotPositions(positioned, settings);
  const now = new Date();

  for (const item of positioned) {
    const post = slotted.find((entry) => entry.post.id === item.key)?.post;
    if (post === undefined || post.approvalState !== 'awaiting_approval') continue;
    const times = computeSlotsForPost(
      item,
      positions.get(item.key) ?? new Map(),
      settings,
      workspace.timezone,
    );
    for (const variant of byPost.get(item.key) ?? []) {
      if (variant.source === 'manual') continue;
      const at = times.get(variant.platform as Platform);
      if (at === undefined || variant.plannedAt?.getTime() === at.getTime()) continue;
      db.update(publicationVariants)
        .set({ plannedAt: at, plannedAtSource: 'calculated', updatedAt: now })
        .where(eq(publicationVariants.id, variant.id))
        .run();
    }
  }
}

/** Saves a workspace's schedule settings and recalculates the times that follow them. */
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
      slots: body.slots,
      updatedAt: new Date(),
    };
    tx.insert(scheduleSettings)
      .values({ workspaceId, ...values })
      .onConflictDoUpdate({ target: scheduleSettings.workspaceId, set: values })
      .run();
    recalculateCalculatedTimes(tx, workspaceId);
    return loadScheduleSettings(tx, workspaceId);
  });
}
