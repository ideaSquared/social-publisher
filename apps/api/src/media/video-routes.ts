import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  completeVideoUploadRequestSchema,
  setVideoCoverRequestSchema,
  startVideoUploadRequestSchema,
} from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, forbidden, notFound, parseBody, uuidParam } from '../http/errors.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import {
  abortVideoUpload,
  completeVideoUpload,
  putVideoPart,
  readVideoDto,
  requireUpload,
  setVideoCover,
  startVideoUpload,
  toUploadDto,
} from './video-uploads.js';
import type { VideoDeps } from './video-uploads.js';

const { mediaAssets } = schema;

/** The `Content-Length` of a request, or undefined when it has none. */
export function contentLengthOf(c: Context): number | undefined {
  const header = c.req.header('content-length');
  if (header === undefined || !/^\d+$/.test(header)) return undefined;
  return Number(header);
}

/** A part number from the path: a whole number from 1. */
export function partNumberParam(c: Context): number {
  const raw = c.req.param('partNumber') ?? '';
  if (!/^\d{1,5}$/.test(raw)) throw notFound();
  return Number(raw);
}

/**
 * Chunked video upload for signed-in people. Mounted behind `requireUser`. The same access rules
 * as image upload apply: only someone who manages the workspace can upload to it.
 *
 *   POST   /workspaces/:id/media/video-uploads                     start
 *   GET    /workspaces/:id/media/video-uploads/:uploadId           status, to resume
 *   PUT    /workspaces/:id/media/video-uploads/:uploadId/parts/:n  one part
 *   POST   /workspaces/:id/media/video-uploads/:uploadId/complete  finish and check
 *   DELETE /workspaces/:id/media/video-uploads/:uploadId           cancel
 *   PUT    /workspaces/:id/media/:mediaId/cover                    set or clear a video's cover
 */
export function videoRoutes(db: Database, deps: Pick<VideoDeps, 'storage'>): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  const videoDeps: VideoDeps = { db, storage: deps.storage };

  /** Access is checked before any body is read, so strangers cannot make the server read one. */
  function manage(c: Context<AppEnv>) {
    const user = currentUser(c);
    const access = getWorkspaceAccess(db, user.id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    if (!access.canManage) throw forbidden('You cannot upload to this workspace.');
    return { user, workspaceId: access.workspace.id };
  }

  router.post('/workspaces/:workspaceId/media/video-uploads', async (c) => {
    const { user, workspaceId } = manage(c);
    const body = await parseBody(startVideoUploadRequestSchema, c);
    const result = await startVideoUpload(videoDeps, {
      ...body,
      workspaceId,
      uploadedBy: user.id,
    });
    if (result.kind === 'reused') {
      return c.json({ media: readVideoDto(db, result.asset), reused: true }, 200);
    }
    return c.json({ upload: toUploadDto(db, result.upload) }, 201);
  });

  router.get('/workspaces/:workspaceId/media/video-uploads/:uploadId', (c) => {
    const { workspaceId } = manage(c);
    const upload = requireUpload(db, workspaceId, uuidParam(c, 'uploadId'));
    return c.json({ upload: toUploadDto(db, upload) });
  });

  router.put(
    '/workspaces/:workspaceId/media/video-uploads/:uploadId/parts/:partNumber',
    async (c) => {
      const { workspaceId } = manage(c);
      const upload = requireUpload(db, workspaceId, uuidParam(c, 'uploadId'));
      const part = await putVideoPart(
        videoDeps,
        upload,
        partNumberParam(c),
        c.req.raw.body,
        contentLengthOf(c),
      );
      return c.json({ part });
    },
  );

  router.post('/workspaces/:workspaceId/media/video-uploads/:uploadId/complete', async (c) => {
    const { workspaceId } = manage(c);
    const upload = requireUpload(db, workspaceId, uuidParam(c, 'uploadId'));
    // The body is optional: it only carries a cover.
    const text = await c.req.text();
    let json: unknown = {};
    if (text.trim() !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        throw new HttpError(400, 'validation_failed', 'The request body could not be read.');
      }
    }
    const parsed = completeVideoUploadRequestSchema.safeParse(json);
    if (!parsed.success) {
      throw new HttpError(400, 'validation_failed', 'Some fields are not valid.');
    }
    const result = await completeVideoUpload(videoDeps, upload, parsed.data);
    return c.json({ media: readVideoDto(db, result.asset) }, 201);
  });

  router.delete('/workspaces/:workspaceId/media/video-uploads/:uploadId', async (c) => {
    const { workspaceId } = manage(c);
    const upload = requireUpload(db, workspaceId, uuidParam(c, 'uploadId'));
    await abortVideoUpload(videoDeps, upload);
    return c.json({ cancelled: true });
  });

  router.put('/workspaces/:workspaceId/media/:mediaId/cover', async (c) => {
    const { workspaceId } = manage(c);
    const video = db
      .select()
      .from(mediaAssets)
      .where(
        and(eq(mediaAssets.id, uuidParam(c, 'mediaId')), eq(mediaAssets.workspaceId, workspaceId)),
      )
      .get();
    if (video === undefined) throw notFound('Video not found.');
    const body = await parseBody(setVideoCoverRequestSchema, c);
    const updated = setVideoCover(db, video, body.coverMediaAssetId);
    return c.json({ media: readVideoDto(db, updated) });
  });

  return router;
}
