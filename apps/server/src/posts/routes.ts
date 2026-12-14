import { Router } from 'express';
import type { Request } from 'express';
import { publishNowRequestSchema, savePostRequestSchema } from '@sp/contracts';
import type { Logger } from '@sp/config';
import type { Database, Post } from '@sp/database';
import { currentUser } from '../auth/middleware.js';
import { forbidden, notFound, parseBody, uuidParam } from '../http/errors.js';
import type { MediaStorage } from '../media/storage.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import type { WorkspaceAccess } from '../workspaces/access.js';
import { summarisePublishing } from '@sp/publishing';
import { listAccessibleWorkspaces } from '../workspaces/access.js';
import {
  cancelVariant,
  deletePost,
  findPost,
  findVariant,
  getPostDto,
  listPosts,
  publishNow,
  savePost,
} from './service.js';

export interface PostRouterDeps {
  readonly db: Database;
  readonly storage: MediaStorage;
  readonly logger: Logger;
  /** Asks the worker to publish a variant straight away. */
  readonly enqueuePublish: (variantId: string) => Promise<void>;
}

/** Mounted behind `requireUser`. */
export function postRouter({ db, storage, logger, enqueuePublish }: PostRouterDeps): Router {
  const router = Router();

  /** The variant, its post, and the caller's access, or a 404 if any is absent. */
  const variantAccess = async (req: Request) => {
    const variant = await findVariant(db, uuidParam(req, 'variantId'));
    const access =
      variant === undefined
        ? undefined
        : await getWorkspaceAccess(db, currentUser(req).id, variant.workspaceId);
    const post = variant === undefined ? undefined : await findPost(db, variant.postId);
    if (variant === undefined || access === undefined || post === undefined) {
      throw notFound('Post not found.');
    }
    return { variant, post, access };
  };

  const workspaceAccess = async (req: Request): Promise<WorkspaceAccess> => {
    const access = await getWorkspaceAccess(db, currentUser(req).id, uuidParam(req, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    return access;
  };

  /** The post and the caller's access to its workspace, or a 404 for either being absent. */
  const postAccess = async (req: Request): Promise<{ post: Post; access: WorkspaceAccess }> => {
    const post = await findPost(db, uuidParam(req, 'postId'));
    const access =
      post === undefined
        ? undefined
        : await getWorkspaceAccess(db, currentUser(req).id, post.workspaceId);
    if (post === undefined || access === undefined) throw notFound('Post not found.');
    return { post, access };
  };

  router.get('/workspaces/:workspaceId/posts', async (req, res) => {
    const access = await workspaceAccess(req);
    res.json({ posts: await listPosts(db, storage, access.workspace.id) });
  });

  router.post('/workspaces/:workspaceId/posts', async (req, res) => {
    const access = await workspaceAccess(req);
    if (!access.canManage) throw forbidden('You cannot create posts in this workspace.');
    const body = parseBody(savePostRequestSchema, req);
    const post = await savePost(db, body, {
      workspaceId: access.workspace.id,
      userId: currentUser(req).id,
    });
    res.status(201).json({ post: await getPostDto(db, storage, post) });
  });

  router.get('/posts/:postId', async (req, res) => {
    const { post } = await postAccess(req);
    res.json({ post: await getPostDto(db, storage, post) });
  });

  router.put('/posts/:postId', async (req, res) => {
    const { post, access } = await postAccess(req);
    if (!access.canManage) throw forbidden('You cannot change this post.');
    const body = parseBody(savePostRequestSchema, req);
    const saved = await savePost(db, body, {
      workspaceId: post.workspaceId,
      userId: currentUser(req).id,
      existing: post,
    });
    res.json({ post: await getPostDto(db, storage, saved) });
  });

  router.delete('/posts/:postId', async (req, res) => {
    const { post, access } = await postAccess(req);
    if (!access.canManage) throw forbidden('You cannot delete this post.');
    await deletePost(db, post);
    res.status(204).end();
  });

  router.post('/variants/:variantId/publish-now', async (req, res) => {
    const { variant, post, access } = await variantAccess(req);
    if (!access.canManage) throw forbidden('You cannot publish this post.');
    const body = parseBody(publishNowRequestSchema, req);
    await publishNow(db, variant.id, { confirmNotPublished: body.confirmNotPublished === true });
    // If the queue cannot be reached, the worker's next tick finds the variant anyway.
    await enqueuePublish(variant.id).catch((error: unknown) =>
      logger.warn('Could not queue a publish job; the next tick will pick it up', { error }),
    );
    res.status(202).json({ post: await getPostDto(db, storage, post) });
  });

  router.post('/variants/:variantId/cancel', async (req, res) => {
    const { variant, post, access } = await variantAccess(req);
    if (!access.canManage) throw forbidden('You cannot cancel this post.');
    await cancelVariant(db, variant.id);
    res.json({ post: await getPostDto(db, storage, post) });
  });

  router.get('/publishing/summary', async (req, res) => {
    const accessible = await listAccessibleWorkspaces(db, currentUser(req).id);
    res.set('Cache-Control', 'no-store');
    res.json({
      summary: await summarisePublishing(
        db,
        accessible.map(({ workspace }) => workspace.id),
      ),
    });
  });

  return router;
}
