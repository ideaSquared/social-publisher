import { randomUUID } from 'node:crypto';
import express, { Router } from 'express';
import { MEDIA_MAX_BYTES, MEDIA_MIME_TYPE } from '@sp/contracts';
import type { MediaAssetDto } from '@sp/contracts';
import type { Database, MediaAsset } from '@sp/database';
import { schema } from '@sp/database';
import { currentUser } from '../auth/middleware.js';
import { HttpError, forbidden, notFound, uuidParam } from '../http/errors.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { readJpegSize } from './jpeg.js';
import type { MediaStorage } from './storage.js';

export function toMediaDto(asset: MediaAsset, storage: MediaStorage): MediaAssetDto {
  return {
    id: asset.id,
    workspaceId: asset.workspaceId,
    filename: asset.filename,
    url: storage.publicUrl(asset.storageKey),
    fileSize: asset.fileSize,
    width: asset.width,
    height: asset.height,
  };
}

/** The original file name, for display only. It is never used as a path. */
function readFilename(header: string | undefined): string {
  let name = 'image.jpg';
  if (header !== undefined && header !== '') {
    try {
      name = decodeURIComponent(header);
    } catch {
      name = header;
    }
  }
  // Drop any directory part and control characters, then cap the length.
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = [...base]
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code > 0x1f && code !== 0x7f;
    })
    .join('')
    .trim()
    .slice(0, 200);
  return clean === '' ? 'image.jpg' : clean;
}

/** Mounted behind `requireUser`. */
export function mediaRouter(db: Database, storage: MediaStorage): Router {
  const router = Router();

  router.post(
    '/workspaces/:workspaceId/media',
    // Check access before reading the body, so strangers cannot make the server buffer uploads.
    async (req, _res, next) => {
      const access = await getWorkspaceAccess(
        db,
        currentUser(req).id,
        uuidParam(req, 'workspaceId'),
      );
      if (access === undefined) throw notFound('Workspace not found.');
      if (!access.canManage) throw forbidden('You cannot upload to this workspace.');
      if (!req.is(MEDIA_MIME_TYPE)) {
        throw new HttpError(415, 'unsupported_media', 'Upload a JPEG image.');
      }
      next();
    },
    express.raw({ type: MEDIA_MIME_TYPE, limit: MEDIA_MAX_BYTES }),
    async (req, res) => {
      const workspaceId = uuidParam(req, 'workspaceId');
      const body: unknown = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        throw new HttpError(400, 'validation_failed', 'The upload was empty.');
      }
      const size = readJpegSize(body);
      if (size === undefined) {
        throw new HttpError(415, 'unsupported_media', 'That file is not a readable JPEG image.');
      }

      const storageKey = `${workspaceId}/${randomUUID()}.jpg`;
      await storage.put(storageKey, body, MEDIA_MIME_TYPE);
      try {
        const inserted = await db
          .insert(schema.mediaAssets)
          .values({
            workspaceId,
            uploadedBy: currentUser(req).id,
            filename: readFilename(req.get('x-filename')),
            storageKey,
            mimeType: MEDIA_MIME_TYPE,
            fileSize: body.length,
            width: size.width,
            height: size.height,
          })
          .returning();
        const asset = inserted[0];
        if (asset === undefined) throw new Error('Insert returned no row');
        res.status(201).json({ media: toMediaDto(asset, storage) });
      } catch (error) {
        // Do not leave a public file behind that no record points to.
        await storage.delete(storageKey).catch(() => undefined);
        throw error;
      }
    },
  );

  return router;
}
