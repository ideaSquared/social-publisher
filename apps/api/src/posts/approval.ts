import { and, eq, isNotNull, or } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import {
  TIKTOK_SCHEDULE_WINDOW_DAYS,
  addDays,
  beyondTiktokWindow,
  planPosts,
  tiktokSchedulableFrom,
  utcToZonedDate,
  utcToZonedInput,
} from '@sp/contracts';
import type {
  ApprovalFilter,
  ApprovalItemDto,
  ApproveManyResultDto,
  ApprovePostRequest,
  ErrorBody,
  WaitingForTiktokDto,
} from '@sp/contracts';
import { linkSelection, variantModeOf } from '../accounts/publish-mode.js';
import type { Database, Post } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, invalid, notFound } from '../http/errors.js';
import { emptyContent, loadPostContent } from '../media/post-media.js';
import { variantProblems } from './problems.js';
import type { MediaStorage } from '../media/storage.js';
import { loadPostingTimes, loadTakenTimes } from '../schedule/service.js';
import { FRESH_ATTEMPT, toPostDtos } from './service.js';

const { campaigns, posts, publicationVariants, socialAccounts, workspaces } = schema;

type FieldList = Array<NonNullable<ErrorBody['error']['fields']>[number]>;

/** How far ahead "move to the next free slot" looks for a recommended time. */
const NEXT_FREE_SLOT_DAYS = 60;

export interface ApproveOptions extends ApprovePostRequest {
  readonly userId: string;
  readonly now?: Date;
}

export interface ApproveResult {
  readonly postId: string;
  readonly scheduledAccounts: number;
  readonly draftAccounts: number;
  readonly waitingForTiktok: readonly WaitingForTiktokDto[];
}

function stateMessage(post: Post): string {
  switch (post.approvalState) {
    case 'approved':
      return 'This post has already been approved.';
    case 'rejected':
      return 'This post was rejected. Reopen it before approving it.';
    case 'not_needed':
      return 'This post does not need approval.';
    case 'awaiting_approval':
      return '';
  }
}

/**
 * Approves a post: every ticked account is scheduled at its planned time (or the time given for
 * it), and the post becomes approved. All or nothing: if any ticked account cannot be scheduled,
 * the request is refused with a reason for each and nothing changes.
 *
 * - An account with no time is put in the next free slot of its platform (inside the post's
 *   campaign dates when it has them), so approving never needs a time. A time in the past is
 *   refused, unless `useNextFreeSlot` moves it to that slot too.
 * - The platform's rules are checked as when a post is saved with a time (`schedulingProblems`),
 *   with the post's format, so a carousel for Instagram needs no image.
 * - Accounts that are not ticked stay drafts, with their planned time kept.
 * - A TikTok account posted by hand whose time is more than `TIKTOK_SCHEDULE_WINDOW_DAYS` away
 *   (TikTok's limit on scheduling in its own app; accounts the app posts to have none) is approved but
 *   not scheduled yet: it stays a draft with its time kept and `awaitingWindow` set, and the
 *   scheduler schedules it once the time is inside the window. The other accounts go ahead.
 * - `postedVariantIds` are by-hand accounts the person has already posted. They are marked as
 *   posted, as from Ready to post, and need no time and no check of the platform's rules. A time
 *   still ahead is kept as the posted time: it was scheduled in the platform's own app, so the
 *   calendar shows it on that day and no other post is given its slot.
 */
export function approvePost(db: Database, postId: string, options: ApproveOptions): ApproveResult {
  const now = options.now ?? new Date();
  return db.transaction((tx) => {
    const post = tx.select().from(posts).where(eq(posts.id, postId)).get();
    if (post === undefined) throw notFound('Post not found.');
    if (post.approvalState !== 'awaiting_approval') throw conflict(stateMessage(post));

    const workspace = tx
      .select({ timezone: workspaces.timezone })
      .from(workspaces)
      .where(eq(workspaces.id, post.workspaceId))
      .get();
    const rows = tx
      .select({
        variant: publicationVariants,
        platform: socialAccounts.platform,
        ...linkSelection,
      })
      .from(publicationVariants)
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .innerJoin(posts, eq(posts.id, publicationVariants.postId))
      .where(eq(publicationVariants.postId, post.id))
      .all();
    const timeZone = workspace?.timezone ?? 'Europe/London';
    const content = loadPostContent(tx, [post.id]).get(post.id) ?? emptyContent;

    // TikTok's 30 day limit is on scheduling by hand in TikTok. An account the app posts to
    // itself (through Postiz or its own login) is sent at its time, so it has no such limit.
    const byHand = (row: (typeof rows)[number]): boolean =>
      variantModeOf(
        row,
        post.format,
        content.images.length,
        null,
        content.video !== null,
        row.variant.handledOutside,
      ) === 'manual';
    const byHandTiktok = (row: (typeof rows)[number]): boolean =>
      row.platform === 'tiktok' && byHand(row);

    const eligible = rows.filter((row) => row.variant.status === 'draft');
    const postedIds = new Set(options.postedVariantIds ?? []);
    const posted = eligible.filter((row) => postedIds.has(row.variant.id));
    const notPostable = [...postedIds].filter(
      (variantId) => !posted.some((row) => row.variant.id === variantId && byHand(row)),
    );
    if (notPostable.length > 0) {
      throw invalid(
        notPostable.map((variantId) => ({
          path: 'postedVariantIds',
          message: `${variantId} is not an account of this post that is waiting to be posted by hand.`,
        })),
      );
    }
    let ticked = eligible;
    if (options.variantIds !== undefined) {
      const wanted = new Set(options.variantIds);
      const unknown = [...wanted].filter(
        (variantId) => !eligible.some((row) => row.variant.id === variantId),
      );
      if (unknown.length > 0) {
        throw invalid(
          unknown.map((variantId) => ({
            path: 'variantIds',
            message: `${variantId} is not an account of this post that is waiting to be scheduled.`,
          })),
        );
      }
      ticked = eligible.filter((row) => wanted.has(row.variant.id));
    }
    ticked = ticked.filter((row) => !postedIds.has(row.variant.id));
    if (ticked.length === 0 && posted.length === 0) {
      throw invalid([
        {
          path: 'variantIds',
          message:
            rows.length === 0
              ? 'This post has no accounts to schedule.'
              : 'Tick at least one account to approve.',
        },
      ]);
    }

    // "Next free slot": one recommendation for the post's accounts with no time, or a time in the
    // past, away from every other time on those accounts. Inside the post's campaign dates when it
    // has them and they have not ended; otherwise, or when the campaign has no free slot left,
    // from today for 60 days.
    const moves = new Map<string, Date | null>();
    // An account with no time always gets one (approving never needs a time chosen); a time in
    // the past is only moved when asked.
    const slotRows = ticked.filter((row) => {
      const given = options.times?.[row.variant.id];
      const at = given === undefined ? row.variant.plannedAt : new Date(given);
      return at === null || (options.useNextFreeSlot === true && at.getTime() <= now.getTime());
    });
    if (slotRows.length > 0) {
      const today = utcToZonedDate(now, timeZone);
      const campaign =
        post.campaignId === null
          ? undefined
          : tx
              .select({ startDate: campaigns.startDate, endDate: campaigns.endDate })
              .from(campaigns)
              .where(eq(campaigns.id, post.campaignId))
              .get();
      const periods: Array<{ startDate: string; endDate: string }> = [];
      if (
        campaign?.startDate !== null &&
        campaign?.startDate !== undefined &&
        campaign.endDate !== null &&
        campaign.endDate >= today
      ) {
        periods.push({
          startDate: campaign.startDate > today ? campaign.startDate : today,
          endDate: campaign.endDate,
        });
      }
      periods.push({ startDate: today, endDate: addDays(today, NEXT_FREE_SLOT_DAYS) });
      const times = loadPostingTimes(tx, post.workspaceId);
      const taken = loadTakenTimes(tx, post.workspaceId, [post.id]);
      for (const period of periods) {
        const open = slotRows.filter((row) => (moves.get(row.variant.id) ?? null) === null);
        if (open.length === 0) break;
        const planned = planPosts({
          posts: [
            {
              key: post.id,
              accounts: open.map((row) => ({
                accountId: row.variant.socialAccountId,
                platform: row.platform,
              })),
              plannedDate: null,
            },
          ],
          period,
          pacing: 'even',
          now,
          timeZone,
          times,
          taken,
        })[0];
        for (const row of open) {
          const slot = planned?.accounts.find(
            (entry) => entry.accountId === row.variant.socialAccountId,
          )?.slots[0];
          moves.set(row.variant.id, slot?.at ?? null);
        }
      }
    }

    const problems: FieldList = [];
    const chosen: Array<{
      id: string;
      at: Date;
      moved: boolean;
      typed: boolean;
      /** TikTok too far ahead: approved, kept as a draft, scheduled by the scheduler later. */
      awaiting: boolean;
    }> = [];
    const waitingForTiktok: WaitingForTiktokDto[] = [];
    for (const row of ticked) {
      const path = `variants.${row.variant.id}`;
      const typedTime = options.times?.[row.variant.id];
      let at = typedTime === undefined ? row.variant.plannedAt : new Date(typedTime);
      let moved = false;
      if (at === null || at.getTime() <= now.getTime()) {
        const local = at === null ? '' : utcToZonedInput(at, timeZone).replace('T', ' ');
        if (at === null || options.useNextFreeSlot === true) {
          const free = moves.get(row.variant.id) ?? null;
          if (free === null || (byHandTiktok(row) && beyondTiktokWindow(free, now))) {
            problems.push({
              path,
              message: byHandTiktok(row)
                ? `There is no free recommended time in the next ${TIKTOK_SCHEDULE_WINDOW_DAYS} days, which is as far ahead as TikTok can be scheduled.`
                : 'There is no free recommended time in the next 60 days.',
            });
            continue;
          }
          at = free;
          moved = true;
        } else {
          problems.push({
            path,
            message: `The time, ${local} (${timeZone}), is in the past. Move it to the next free slot or choose a new time.`,
          });
          continue;
        }
      }
      const awaiting = byHandTiktok(row) && beyondTiktokWindow(at, now);
      if (awaiting) {
        waitingForTiktok.push({
          variantId: row.variant.id,
          plannedAt: at.toISOString(),
          canScheduleFrom: utcToZonedDate(tiktokSchedulableFrom(at), timeZone),
        });
      }
      for (const message of variantProblems(tx, row, row.variant, content, post.format)) {
        problems.push({ path, message });
      }
      chosen.push({
        id: row.variant.id,
        at,
        moved,
        typed: typedTime !== undefined,
        awaiting,
      });
    }
    if (problems.length > 0) {
      throw new HttpError(422, 'cannot_schedule', 'This post cannot be approved yet.', problems);
    }

    for (const item of chosen) {
      const previous = rows.find((row) => row.variant.id === item.id)?.variant;
      const changed = item.moved || item.typed;
      tx.update(publicationVariants)
        .set({
          // A TikTok account too far ahead stays a draft with its time; the scheduler schedules
          // it once the time is inside TikTok's window.
          status: item.awaiting ? 'draft' : 'scheduled',
          scheduledAt: item.awaiting ? null : item.at,
          awaitingWindow: item.awaiting,
          plannedAt: item.at,
          plannedAtSource: changed ? 'manual' : (previous?.plannedAtSource ?? 'manual'),
          ...FRESH_ATTEMPT,
          updatedAt: now,
        })
        .where(and(eq(publicationVariants.id, item.id), eq(publicationVariants.status, 'draft')))
        .run();
    }
    for (const row of posted) {
      const typedTime = options.times?.[row.variant.id];
      const at = typedTime === undefined ? row.variant.plannedAt : new Date(typedTime);
      tx.update(publicationVariants)
        .set({
          status: 'published',
          // The planned time is kept, so "Undo" on the post puts it back to waiting for that time.
          scheduledAt: at ?? now,
          publishedAt: at !== null && at.getTime() > now.getTime() ? at : now,
          ...(typedTime === undefined ? {} : { plannedAt: at, plannedAtSource: 'manual' as const }),
          awaitingWindow: false,
          ...FRESH_ATTEMPT,
          updatedAt: now,
        })
        .where(
          and(eq(publicationVariants.id, row.variant.id), eq(publicationVariants.status, 'draft')),
        )
        .run();
    }
    tx.update(posts)
      .set({
        approvalState: 'approved',
        approvalDecidedBy: options.userId,
        approvalDecidedAt: now,
        approvalNote: null,
        updatedAt: now,
      })
      .where(eq(posts.id, post.id))
      .run();
    return {
      postId: post.id,
      scheduledAccounts: chosen.filter((item) => !item.awaiting).length,
      draftAccounts: rows.length - chosen.length - posted.length,
      waitingForTiktok,
    };
  });
}

/** Rejects a post that is waiting for approval. It stays held, under the "Rejected" filter. */
export function rejectPost(
  db: Database,
  postId: string,
  options: { readonly userId: string; readonly reason: string | undefined; readonly now?: Date },
): void {
  const now = options.now ?? new Date();
  const reason = options.reason === undefined || options.reason === '' ? null : options.reason;
  const changed = db
    .update(posts)
    .set({
      approvalState: 'rejected',
      approvalDecidedBy: options.userId,
      approvalDecidedAt: now,
      approvalNote: reason,
      updatedAt: now,
    })
    .where(and(eq(posts.id, postId), eq(posts.approvalState, 'awaiting_approval')))
    .returning({ id: posts.id })
    .all();
  if (changed.length === 0) {
    const post = db.select().from(posts).where(eq(posts.id, postId)).get();
    if (post === undefined) throw notFound('Post not found.');
    throw conflict(
      post.approvalState === 'rejected'
        ? 'This post has already been rejected.'
        : post.approvalState === 'approved'
          ? 'This post has already been approved, so it cannot be rejected.'
          : 'This post does not need approval.',
    );
  }
}

/** Puts a rejected post back into the approval list. */
export function reopenPost(db: Database, postId: string, now = new Date()): void {
  const changed = db
    .update(posts)
    .set({
      approvalState: 'awaiting_approval',
      approvalDecidedBy: null,
      approvalDecidedAt: null,
      approvalNote: null,
      updatedAt: now,
    })
    .where(and(eq(posts.id, postId), eq(posts.approvalState, 'rejected')))
    .returning({ id: posts.id })
    .all();
  if (changed.length === 0) {
    const post = db.select().from(posts).where(eq(posts.id, postId)).get();
    if (post === undefined) throw notFound('Post not found.');
    throw conflict('Only a rejected post can be reopened.');
  }
}

/** Variant statuses that mean nothing has gone out yet, so approving can be taken back. */
const UNDOABLE_STATUSES = new Set(['draft', 'scheduled', 'ready_to_post', 'cancelled']);

/**
 * Takes back an approval ("Undo" on the approval page): the post waits for approval again and
 * its scheduled accounts become drafts, with their times kept as plans. Refused unless the post
 * is approved and none of its accounts has been published, is publishing, or has been tried
 * (failed). By-hand accounts marked as posted by that same approval become drafts again too.
 * Accounts handled outside the app are not touched. One transaction, so the engine
 * cannot claim an account half way through.
 */
export function unapprovePost(db: Database, postId: string, now = new Date()): void {
  db.transaction((tx) => {
    const post = tx.select().from(posts).where(eq(posts.id, postId)).get();
    if (post === undefined) throw notFound('Post not found.');
    if (post.approvalState !== 'approved') {
      throw conflict('Only an approved post can be returned to approval.');
    }
    const variants = tx
      .select({
        id: publicationVariants.id,
        status: publicationVariants.status,
        handledOutside: publicationVariants.handledOutside,
        externalPostId: publicationVariants.externalPostId,
        updatedAt: publicationVariants.updatedAt,
      })
      .from(publicationVariants)
      .where(eq(publicationVariants.postId, post.id))
      .all();
    // Last changed at the instant of the approval, so the approval is what marked it.
    const markedByApproval = variants.filter(
      (variant) =>
        variant.status === 'published' &&
        !variant.handledOutside &&
        variant.externalPostId === null &&
        variant.updatedAt.getTime() === post.approvalDecidedAt?.getTime(),
    );
    if (
      variants.some(
        (variant) =>
          !variant.handledOutside &&
          !UNDOABLE_STATUSES.has(variant.status) &&
          !markedByApproval.includes(variant),
      )
    ) {
      throw conflict('Part of this post has already gone out, so the approval cannot be undone.');
    }
    tx.update(publicationVariants)
      .set({
        status: 'draft',
        scheduledAt: null,
        publishedAt: null,
        awaitingWindow: false,
        ...FRESH_ATTEMPT,
        updatedAt: now,
      })
      .where(
        and(
          eq(publicationVariants.postId, post.id),
          eq(publicationVariants.handledOutside, false),
          or(
            eq(publicationVariants.status, 'scheduled'),
            eq(publicationVariants.status, 'ready_to_post'),
            inList(
              publicationVariants.id,
              markedByApproval.map((variant) => variant.id),
            ),
          ),
        ),
      )
      .run();
    tx.update(posts)
      .set({
        approvalState: 'awaiting_approval',
        approvalDecidedBy: null,
        approvalDecidedAt: null,
        approvalNote: null,
        updatedAt: now,
      })
      .where(eq(posts.id, post.id))
      .run();
  });
}

/** The reasons an approval was refused, as plain sentences. */
export function refusalReasons(error: unknown): string[] {
  if (error instanceof HttpError) {
    const fields = error.fields ?? [];
    return fields.length > 0 ? fields.map((field) => field.message) : [error.message];
  }
  return ['This post could not be approved. Try again.'];
}

export function approvalResultOf(
  postId: string,
  attempt: () => ApproveResult,
): ApproveManyResultDto {
  try {
    const result = attempt();
    return {
      postId,
      outcome: 'approved',
      scheduledAccounts: result.scheduledAccounts,
      waitingForTiktok: result.waitingForTiktok.length,
      reasons: [],
    };
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return {
      postId,
      outcome: 'refused',
      scheduledAccounts: 0,
      waitingForTiktok: 0,
      reasons: refusalReasons(error),
    };
  }
}

/**
 * Posts that need a decision in the given workspaces, in the order they would go out: by planned
 * day, then planned time, then when they were made.
 */
export function listApprovals(
  db: Database,
  storage: MediaStorage,
  workspaces_: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly timezone: string;
    readonly canManage: boolean;
  }>,
  state: ApprovalFilter,
): ApprovalItemDto[] {
  if (workspaces_.length === 0) return [];
  const rows = db
    .select()
    .from(posts)
    .where(
      and(
        inList(
          posts.workspaceId,
          workspaces_.map((workspace) => workspace.id),
        ),
        ...(state === 'deletion_requested'
          ? [isNotNull(posts.deletionRequestedAt)]
          : [eq(posts.approvalState, state)]),
      ),
    )
    .all();
  const byWorkspace = new Map(workspaces_.map((workspace) => [workspace.id, workspace]));
  const dtos = toPostDtos(db, storage, rows);
  const sortKey = (post: (typeof dtos)[number]): string => {
    const times = post.variants
      .map((variant) => variant.plannedAt)
      .filter((time): time is string => time !== null)
      .sort();
    const day = post.plannedOn ?? times[0]?.slice(0, 10) ?? '9999-12-31';
    return `${day}|${times[0] ?? '9999'}|${post.createdAt}|${post.id}`;
  };
  return dtos
    .sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0))
    .map((post) => {
      const workspace = byWorkspace.get(post.workspaceId);
      return {
        post,
        workspaceName: workspace?.name ?? '',
        workspaceTimezone: workspace?.timezone ?? 'Europe/London',
        canManage: workspace?.canManage ?? false,
      };
    });
}
