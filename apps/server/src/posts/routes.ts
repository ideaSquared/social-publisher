import { Router } from 'express';
import type { Request } from 'express';
import { savePostRequestSchema } from '@sp/contracts';
import type { Database, Post } from '@sp/database';
import { currentUser } from '../auth/middleware.js';
import { forbidden, notFound, parseBody, uuidParam } from '../http/errors.js';
import type { MediaStorage } from '../media/storage.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import type { WorkspaceAccess } from '../workspaces/access.js';
import { deletePost, findPost, getPostDto, listPosts, savePost } from './service.js';

/** Mounted behind `requireUser`. */
export function postRouter(db: Database, storage: MediaStorage): Router {
  const router = Router();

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

  return router;
}
