import { and, eq, sql } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import { Hono } from 'hono';
import {
  approveManyRequestSchema,
  approvePostRequestSchema,
  deleteFromAccountsRequestSchema,
  deletionDecisionRequestSchema,
  markPostedRequestSchema,
  publishNowRequestSchema,
  publishPostNowRequestSchema,
  postListQuerySchema,
  rejectPostRequestSchema,
  savePostRequestSchema,
  workspaceScopeQuerySchema,
} from '@sp/contracts';
import type {
  ApprovalFilter,
  ApprovalListDto,
  ApproveManyResponse,
  ApprovePostResponse,
  CheckPresenceResponse,
  DeleteFromAccountsResponse,
  DeleteFromPlatformResponse,
  DeletionDecisionResponse,
  DeletionDecisionResultDto,
  MarkDeletedResponse,
  PostListDto,
  PublishPostNowResponse,
  PublishingSummaryDto,
  ReadyToPostDto,
} from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppContext, AppEnv } from '../auth/middleware.js';
import type { Database, Post } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, forbidden, notFound, parse, parseBody, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import type { MediaStorage } from '../media/storage.js';
import type { ProviderRegistry } from '../publishing/provider.js';
import { resolveScope } from '../overview/scope.js';
import { getWorkspaceAccess, listAccessibleWorkspaces } from '../workspaces/access.js';
import type { WorkspaceAccess } from '../workspaces/access.js';
import {
  approvalResultOf,
  approvePost,
  listApprovals,
  rejectPost,
  reopenPost,
  unapprovePost,
} from './approval.js';
import { decideDeletion } from './deletion-requests.js';
import {
  cancelVariant,
  findPost,
  findVariant,
  getPostDto,
  listPosts,
  listPostsInScope,
  listReadyToPost,
  markPosted,
  publishNow,
  publishPostNow,
  savePost,
  undoPosted,
} from './service.js';
import {
  checkPresence,
  deleteFromAccounts,
  deleteFromPlatform,
  deletePostEverywhere,
  markDeleted,
} from './removal.js';

const { publicationVariants, posts } = schema;

export interface PostRouteDeps {
  readonly db: Database;
  readonly storage: MediaStorage;
  readonly logger: Logger;
  /** What can be asked to delete or look up a published post. */
  readonly providers: ProviderRegistry;
  /** Called after anything that changes when a variant is due, so the scheduler can re-plan. */
  readonly onScheduleChanged: () => Promise<void>;
}

/** Counts of variants by where they are in publishing, for a set of workspaces. */
export function summarisePublishing(
  db: Database,
  workspaceIds: readonly string[],
): PublishingSummaryDto {
  const summary = {
    scheduled: 0,
    readyToPost: 0,
    publishing: 0,
    published: 0,
    failed: 0,
    deleted: 0,
    awaitingApproval: 0,
  };
  if (workspaceIds.length === 0) return summary;
  const rows = db
    .select({ status: publicationVariants.status, count: sql<number>`count(*)` })
    .from(publicationVariants)
    .where(inList(publicationVariants.workspaceId, [...workspaceIds]))
    .groupBy(publicationVariants.status)
    .all();
  for (const row of rows) {
    if (row.status === 'ready_to_post') summary.readyToPost = row.count;
    else if (row.status in summary) summary[row.status as keyof typeof summary] = row.count;
  }
  // Posts, not accounts: one post waiting for approval is one decision.
  summary.awaitingApproval =
    db
      .select({ count: sql<number>`count(*)` })
      .from(posts)
      .where(
        and(
          inList(posts.workspaceId, [...workspaceIds]),
          eq(posts.approvalState, 'awaiting_approval'),
        ),
      )
      .get()?.count ?? 0;
  return summary;
}

/** Mounted behind `requireUser`. */
export function postRoutes({
  db,
  storage,
  logger,
  providers,
  onScheduleChanged,
}: PostRouteDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  /**
   * Tells the scheduler something changed. The change is already saved, so a failure here
   * must not fail the request: the scheduler also re-plans on its own.
   */
  const scheduleChanged = async (): Promise<void> => {
    try {
      await onScheduleChanged();
    } catch (error) {
      logger.warn('Could not tell the scheduler about a change; it will re-plan on its own', {
        error,
      });
    }
  };

  /** The variant, its post, and the caller's access, or a 404 if any is absent. */
  const variantAccess = (c: AppContext) => {
    const variant = findVariant(db, uuidParam(c, 'variantId'));
    const access =
      variant === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, variant.workspaceId);
    const post = variant === undefined ? undefined : findPost(db, variant.postId);
    if (variant === undefined || access === undefined || post === undefined) {
      throw notFound('Post not found.');
    }
    return { variant, post, access };
  };

  const workspaceAccess = (c: AppContext): WorkspaceAccess => {
    const access = getWorkspaceAccess(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    return access;
  };

  /** The post and the caller's access to its workspace, or a 404 for either being absent. */
  const postAccess = (c: AppContext): { post: Post; access: WorkspaceAccess } => {
    const post = findPost(db, uuidParam(c, 'postId'));
    const access =
      post === undefined ? undefined : getWorkspaceAccess(db, currentUser(c).id, post.workspaceId);
    if (post === undefined || access === undefined) throw notFound('Post not found.');
    return { post, access };
  };

  router.get('/workspaces/:workspaceId/posts', (c) => {
    const access = workspaceAccess(c);
    return c.json({ posts: listPosts(db, storage, access.workspace.id) });
  });

  router.post('/workspaces/:workspaceId/posts', async (c) => {
    const access = workspaceAccess(c);
    if (!access.canManage) throw forbidden('You cannot create posts in this workspace.');
    const body = await parseBody(savePostRequestSchema, c);
    const post = savePost(db, body, {
      workspaceId: access.workspace.id,
      userId: currentUser(c).id,
    });
    await scheduleChanged();
    return c.json({ post: getPostDto(db, storage, post) }, 201);
  });

  router.get('/posts/:postId', (c) => {
    const { post } = postAccess(c);
    return c.json({ post: getPostDto(db, storage, post) });
  });

  router.put('/posts/:postId', async (c) => {
    const { post, access } = postAccess(c);
    if (!access.canManage) throw forbidden('You cannot change this post.');
    const body = await parseBody(savePostRequestSchema, c);
    const saved = savePost(db, body, {
      workspaceId: post.workspaceId,
      userId: currentUser(c).id,
      existing: post,
    });
    await scheduleChanged();
    return c.json({ post: getPostDto(db, storage, saved) });
  });

  router.delete('/posts/:postId', async (c) => {
    const { post, access } = postAccess(c);
    if (!access.canManage) throw forbidden('You cannot delete this post.');
    await deletePostEverywhere({ db, providers, logger }, post);
    await scheduleChanged();
    return c.body(null, 204);
  });

  router.post('/posts/:postId/publish-now', async (c) => {
    const { post, access } = postAccess(c);
    if (!access.canManage) throw forbidden('You cannot publish this post.');
    const body = await parseBody(publishPostNowRequestSchema, c);
    const results = publishPostNow(db, post.id, {
      uncertainAccountIds: body.uncertainAccountIds ?? [],
    });
    await scheduleChanged();
    const response: PublishPostNowResponse = { post: getPostDto(db, storage, post), results };
    return c.json(response);
  });

  router.post('/variants/:variantId/publish-now', async (c) => {
    const { variant, post, access } = variantAccess(c);
    if (!access.canManage) throw forbidden('You cannot publish this post.');
    const body = await parseBody(publishNowRequestSchema, c);
    publishNow(db, variant.id, { confirmNotPublished: body.confirmNotPublished === true });
    await scheduleChanged();
    return c.json({ post: getPostDto(db, storage, post) }, 202);
  });

  router.post('/variants/:variantId/cancel', async (c) => {
    const { variant, post, access } = variantAccess(c);
    if (!access.canManage) throw forbidden('You cannot cancel this post.');
    cancelVariant(db, variant.id);
    await scheduleChanged();
    return c.json({ post: getPostDto(db, storage, post) });
  });

  router.post('/variants/:variantId/mark-posted', async (c) => {
    const { variant, post, access } = variantAccess(c);
    if (!access.canManage) throw forbidden('You cannot mark this post as posted.');
    const body = await parseBody(markPostedRequestSchema, c);
    markPosted(db, variant.id, { postUrl: body.postUrl ?? null });
    await scheduleChanged();
    return c.json({ post: getPostDto(db, storage, post) });
  });

  router.post('/variants/:variantId/undo-posted', async (c) => {
    const { variant, post, access } = variantAccess(c);
    if (!access.canManage) throw forbidden('You cannot change this post.');
    undoPosted(db, variant.id);
    await scheduleChanged();
    return c.json({ post: getPostDto(db, storage, post) });
  });

  router.post('/posts/:postId/delete-from-accounts', async (c) => {
    const { post, access } = postAccess(c);
    if (!access.canManage) throw forbidden('You cannot delete posts from their platforms.');
    // The body is optional: no body means every published account.
    const raw = (await c.req.text()).trim();
    let json: unknown = {};
    if (raw !== '') {
      try {
        json = JSON.parse(raw);
      } catch {
        throw new HttpError(400, 'validation_failed', 'The request body could not be read.');
      }
    }
    const request = parse(deleteFromAccountsRequestSchema, json);
    const results = await deleteFromAccounts(
      { db, providers, logger },
      post.id,
      request.variantIds,
    );
    const body: DeleteFromAccountsResponse = { post: getPostDto(db, storage, post), results };
    return c.json(body);
  });

  router.post('/variants/:variantId/check', async (c) => {
    const { variant, post, access } = variantAccess(c);
    if (!access.canManage) throw forbidden('You cannot check this post.');
    const result = await checkPresence({ db, providers, logger }, variant.id);
    const body: CheckPresenceResponse = { post: getPostDto(db, storage, post), ...result };
    return c.json(body);
  });

  router.post('/variants/:variantId/delete-from-platform', async (c) => {
    const { variant, post, access } = variantAccess(c);
    if (!access.canManage) throw forbidden('You cannot delete this post from its platform.');
    const result = await deleteFromPlatform({ db, providers, logger }, variant.id);
    const body: DeleteFromPlatformResponse = { post: getPostDto(db, storage, post), ...result };
    return c.json(body);
  });

  router.post('/variants/:variantId/mark-deleted', async (c) => {
    const { variant, post, access } = variantAccess(c);
    if (!access.canManage) throw forbidden('You cannot mark this post as deleted.');
    const result = await markDeleted({ db, providers, logger }, variant.id);
    const body: MarkDeletedResponse = { post: getPostDto(db, storage, post), ...result };
    return c.json(body);
  });

  // ---------- Approval ----------

  /** Posts that need a decision, in every workspace the user can see. */
  router.get('/approvals', (c) => {
    const state = c.req.query('state');
    const filter: ApprovalFilter =
      state === 'rejected' || state === 'deletion_requested' ? state : 'awaiting_approval';
    const accessible = listAccessibleWorkspaces(db, currentUser(c).id);
    const body: ApprovalListDto = {
      items: listApprovals(
        db,
        storage,
        accessible.map(({ workspace, canManage }) => ({
          id: workspace.id,
          name: workspace.name,
          timezone: workspace.timezone,
          canManage,
        })),
        filter,
      ),
    };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.post('/posts/:postId/approve', async (c) => {
    const { post, access } = postAccess(c);
    if (!access.canManage) throw forbidden('You cannot approve posts in this workspace.');
    const body = await parseBody(approvePostRequestSchema, c);
    const result = approvePost(db, post.id, { ...body, userId: currentUser(c).id });
    await scheduleChanged();
    const response: ApprovePostResponse = {
      post: getPostDto(db, storage, findPost(db, post.id) ?? post),
      scheduledAccounts: result.scheduledAccounts,
      draftAccounts: result.draftAccounts,
      waitingForTiktok: result.waitingForTiktok,
    };
    return c.json(response);
  });

  router.post('/posts/:postId/reject', async (c) => {
    const { post, access } = postAccess(c);
    if (!access.canManage) throw forbidden('You cannot reject posts in this workspace.');
    const body = await parseBody(rejectPostRequestSchema, c);
    rejectPost(db, post.id, { userId: currentUser(c).id, reason: body.reason });
    return c.json({ post: getPostDto(db, storage, findPost(db, post.id) ?? post) });
  });

  router.post('/posts/:postId/reopen', (c) => {
    const { post, access } = postAccess(c);
    if (!access.canManage) throw forbidden('You cannot reopen posts in this workspace.');
    reopenPost(db, post.id);
    return c.json({ post: getPostDto(db, storage, findPost(db, post.id) ?? post) });
  });

  /**
   * Takes back an approval ("Undo"): the post waits for approval again. Refused once any account
   * has gone out.
   */
  router.post('/posts/:postId/unapprove', async (c) => {
    const { post, access } = postAccess(c);
    if (!access.canManage) throw forbidden('You cannot change approvals in this workspace.');
    unapprovePost(db, post.id);
    await scheduleChanged();
    return c.json({ post: getPostDto(db, storage, findPost(db, post.id) ?? post) });
  });

  /**
   * Decides posts an import key asked to delete. Each is decided on its own: one that cannot be
   * deleted is reported and the rest go ahead.
   */
  router.post('/approvals/deletion-requests', async (c) => {
    const { decision, postIds } = await parseBody(deletionDecisionRequestSchema, c);
    const userId = currentUser(c).id;
    const results = [...new Set(postIds)].map((postId): DeletionDecisionResultDto => {
      try {
        const post = findPost(db, postId);
        const access =
          post === undefined ? undefined : getWorkspaceAccess(db, userId, post.workspaceId);
        if (post === undefined || access === undefined) throw notFound('Post not found.');
        if (!access.canManage) throw forbidden('You cannot delete posts in this workspace.');
        decideDeletion(db, postId, decision);
        logger.info('Deletion request decided', {
          postId,
          postKey: post.importRef,
          decision,
          userId,
        });
        return { postId, outcome: decision === 'delete' ? 'deleted' : 'kept', reason: null };
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        return { postId, outcome: 'refused', reason: error.message };
      }
    });
    if (results.some((result) => result.outcome === 'deleted')) await scheduleChanged();
    const response: DeletionDecisionResponse = { results };
    return c.json(response);
  });

  /**
   * Approves several posts. Each is decided on its own: one that cannot be approved is reported
   * and the rest go ahead. A post the user cannot manage is reported like one that does not exist.
   */
  router.post('/approvals/approve-many', async (c) => {
    const body = await parseBody(approveManyRequestSchema, c);
    const userId = currentUser(c).id;
    const results = body.posts.map((item) => {
      const post = findPost(db, item.postId);
      const access =
        post === undefined ? undefined : getWorkspaceAccess(db, userId, post.workspaceId);
      if (post === undefined || access === undefined) {
        return approvalResultOf(item.postId, () => {
          throw notFound('Post not found.');
        });
      }
      if (!access.canManage) {
        return approvalResultOf(item.postId, () => {
          throw forbidden('You cannot approve posts in this workspace.');
        });
      }
      return approvalResultOf(item.postId, () =>
        approvePost(db, item.postId, {
          userId,
          ...(item.variantIds === undefined ? {} : { variantIds: item.variantIds }),
          ...(item.times === undefined ? {} : { times: item.times }),
          ...(item.useNextFreeSlot === undefined ? {} : { useNextFreeSlot: item.useNextFreeSlot }),
          ...(item.postedVariantIds === undefined
            ? {}
            : { postedVariantIds: item.postedVariantIds }),
        }),
      );
    });
    await scheduleChanged();
    const response: ApproveManyResponse = { results };
    return c.json(response);
  });

  /**
   * Posts in every workspace the user can see, or one, newest created first. A filter keeps
   * the posts with at least one account that matches.
   */
  router.get('/posts', (c) => {
    const query = parse(postListQuerySchema, c.req.query());
    const scope = resolveScope(db, currentUser(c).id, query.workspaceId);
    const body: PostListDto = listPostsInScope(db, storage, scope, query.filter, {
      includePast: query.includePast === 'true',
    });
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  /** Posts waiting to be made by hand, oldest first, in every workspace the user can see. */
  router.get('/ready-to-post', (c) => {
    const query = parse(workspaceScopeQuerySchema, c.req.query());
    const scope = resolveScope(db, currentUser(c).id, query.workspaceId);
    const items = listReadyToPost(db, storage, scope.ids);
    const body: ReadyToPostDto = { items, count: items.length };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.get('/publishing/summary', (c) => {
    const query = parse(workspaceScopeQuerySchema, c.req.query());
    const scope = resolveScope(db, currentUser(c).id, query.workspaceId);
    c.header('Cache-Control', 'no-store');
    return c.json({ summary: summarisePublishing(db, scope.ids) });
  });

  return router;
}
