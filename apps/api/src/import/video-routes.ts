import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { completeVideoUploadRequestSchema, startVideoUploadRequestSchema } from '@sp/contracts';
import type { AttemptLimiter } from '../auth/rate-limit.js';
import type { Database, MediaAsset } from '../db/index.js';
import type { MediaUpload } from '../db/schema.js';
import { schema } from '../db/index.js';
import { HttpError, invalid, notFound, parse, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import { contentLengthOf, partNumberParam } from '../media/video-routes.js';
import {
  abortVideoUpload,
  completeVideoUpload,
  putVideoPart,
  startVideoUpload,
  toUploadDto,
  toVideoDto,
} from '../media/video-uploads.js';
import type { VideoDeps } from '../media/video-uploads.js';
import { importAuth } from './auth.js';
import { importScope } from './scopes.js';
import type { ImportEnv } from './auth.js';
import { readJson } from './body.js';
import { resolveBrand } from './matching.js';
import { importMediaQuerySchema } from './schema.js';

const { mediaUploads, workspaces } = schema;

/** The most a video-upload JSON body can be. */
const VIDEO_JSON_MAX_BYTES = 4 * 1024;

export interface ImportVideoRouteDeps {
  readonly db: Database;
  readonly storage: VideoDeps['storage'];
  readonly logger: Logger;
  readonly limiter: AttemptLimiter;
}

function assetBody(asset: MediaAsset, reused: boolean) {
  const dto = toVideoDto(asset, undefined);
  return {
    mediaAssetId: asset.id,
    width: asset.width,
    height: asset.height,
    durationMs: dto.durationMs,
    fileSize: asset.fileSize,
    videoCodec: dto.videoCodec,
    hasAudio: dto.hasAudio,
    audioCodec: dto.audioCodec,
    frameRate: dto.frameRate,
    fastStart: dto.fastStart,
    warnings: dto.warnings,
    coverMediaAssetId: asset.coverMediaAssetId,
    reused,
  };
}

/**
 * The video half of the import API: the generator sends an MP4 in parts.
 *
 *   POST   /import/media/video/start?brand=...        declare the file, get the part size
 *   PUT    /import/media/video/:uploadId/parts/:n     send one part
 *   GET    /import/media/video/:uploadId              which parts the server has
 *   POST   /import/media/video/:uploadId/complete     join, check and store
 *   DELETE /import/media/video/:uploadId              cancel
 *
 * It is mounted before the rest of the import routes and does its own authentication, on its own
 * paths only, with the same key check. See docs/IMPORT-API.md, "Video".
 */
export function importVideoRoutes(deps: ImportVideoRouteDeps): Hono<ImportEnv> {
  const { db, storage, logger } = deps;
  const router = new Hono<ImportEnv>();
  const videoDeps: VideoDeps = { db, storage };
  router.use('/media/video/*', importAuth({ db, logger, limiter: deps.limiter }), importScope());

  const audit = (c: Context<ImportEnv>, action: string, outcome: string): void => {
    logger.info('Import API call', {
      keyId: c.get('importKey').id,
      action,
      postKey: null,
      outcome,
    });
  };

  /** Runs a handler, logging how it ended. */
  async function audited<T>(
    c: Context<ImportEnv>,
    action: string,
    run: () => Promise<T>,
    outcomeOf: (result: T) => string,
  ): Promise<T> {
    try {
      const result = await run();
      audit(c, action, outcomeOf(result));
      return result;
    } catch (error) {
      audit(c, action, error instanceof HttpError ? `refused_${error.status}` : 'error');
      throw error;
    }
  }

  /** An upload of this key's organisation. Another organisation's is reported as missing. */
  function ownUpload(c: Context<ImportEnv>): MediaUpload {
    const { organisationId } = c.get('importKey');
    const row = db
      .select({ upload: mediaUploads })
      .from(mediaUploads)
      .innerJoin(workspaces, eq(workspaces.id, mediaUploads.workspaceId))
      .where(
        and(
          eq(mediaUploads.id, uuidParam(c, 'uploadId')),
          eq(workspaces.organisationId, organisationId),
        ),
      )
      .get();
    if (row === undefined) throw notFound('No such upload. It may have expired. Start again.');
    return row.upload;
  }

  const uploadBody = (upload: MediaUpload) => {
    const dto = toUploadDto(db, upload);
    return {
      uploadId: dto.uploadId,
      state: dto.state,
      fileSize: dto.fileSize,
      partSize: dto.partSize,
      totalParts: dto.totalParts,
      parts: dto.parts,
      mediaAssetId: dto.mediaAssetId,
      reused: false,
    };
  };

  router.post('/media/video/start', async (c) => {
    const { organisationId } = c.get('importKey');
    const result = await audited(
      c,
      'video_start',
      async () => {
        const query = parse(importMediaQuerySchema, {
          ...(c.req.query('brand') === undefined ? {} : { brand: c.req.query('brand') }),
          ...(c.req.query('brandId') === undefined ? {} : { brandId: c.req.query('brandId') }),
        });
        const { workspace } = resolveBrand(db, organisationId, query);
        const body = parse(startVideoUploadRequestSchema, await readJson(c, VIDEO_JSON_MAX_BYTES));
        if (body.sha256 === undefined) {
          throw invalid([
            {
              path: 'sha256',
              message:
                'The import API needs the SHA-256 of the whole file, so the same video is never stored twice.',
            },
          ]);
        }
        return startVideoUpload(videoDeps, {
          ...body,
          workspaceId: workspace.id,
          uploadedBy: null,
        });
      },
      (started) => (started.kind === 'reused' ? 'reused' : 'started'),
    );
    if (result.kind === 'reused') {
      return c.json(assetBody(result.asset, true), 200);
    }
    return c.json(uploadBody(result.upload), 201);
  });

  router.put('/media/video/:uploadId/parts/:partNumber', async (c) => {
    const upload = ownUpload(c);
    const part = await audited(
      c,
      'video_part',
      () => putVideoPart(videoDeps, upload, partNumberParam(c), c.req.raw.body, contentLengthOf(c)),
      () => 'stored',
    );
    return c.json(part);
  });

  router.get('/media/video/:uploadId', (c) => {
    const upload = ownUpload(c);
    audit(c, 'video_status', 'ok');
    return c.json(uploadBody(upload));
  });

  router.post('/media/video/:uploadId/complete', async (c) => {
    const upload = ownUpload(c);
    const result = await audited(
      c,
      'video_complete',
      async () => {
        // The body is optional: it only carries a cover.
        const declared = c.req.header('content-length');
        const hasBody = declared !== undefined && declared !== '0';
        const body = hasBody
          ? parse(completeVideoUploadRequestSchema, await readJson(c, VIDEO_JSON_MAX_BYTES))
          : {};
        return completeVideoUpload(videoDeps, upload, body);
      },
      (done) => (done.reused ? 'reused' : 'stored'),
    );
    return c.json(assetBody(result.asset, result.reused), result.reused ? 200 : 201);
  });

  router.delete('/media/video/:uploadId', async (c) => {
    const upload = ownUpload(c);
    await audited(
      c,
      'video_abort',
      () => abortVideoUpload(videoDeps, upload),
      () => 'cancelled',
    );
    return c.json({ cancelled: true });
  });

  return router;
}
