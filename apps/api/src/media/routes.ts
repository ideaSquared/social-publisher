import { Hono } from 'hono';
import { MEDIA_MAX_BYTES, MEDIA_MIME_TYPE } from '@sp/contracts';
import type { MediaAssetDto } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database, MediaAsset } from '../db/index.js';
import { schema } from '../db/index.js';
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
export function readFilename(header: string | undefined): string {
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

const tooLarge = (): HttpError =>
  new HttpError(413, 'payload_too_large', 'That is too large to upload.');

/** True when the Content-Type header is exactly the JPEG type, ignoring parameters and case. */
function isJpegContentType(header: string | undefined): boolean {
  const type = header?.split(';')[0]?.trim().toLowerCase();
  return type === MEDIA_MIME_TYPE;
}

/** Mounted behind `requireUser`. */
export function mediaRoutes(db: Database, storage: MediaStorage): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.post('/workspaces/:workspaceId/media', async (c) => {
    // Check access before reading the body, so strangers cannot make the server buffer uploads.
    const user = currentUser(c);
    const access = getWorkspaceAccess(db, user.id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    if (!access.canManage) throw forbidden('You cannot upload to this workspace.');
    if (!isJpegContentType(c.req.header('content-type'))) {
      throw new HttpError(415, 'unsupported_media', 'Upload a JPEG image.');
    }

    // A declared size over the limit is refused before anything is buffered.
    const declared = c.req.header('content-length');
    if (declared !== undefined && Number(declared) > MEDIA_MAX_BYTES) throw tooLarge();
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    // Without a Content-Length (chunked), the size is only known once the body is read.
    if (bytes.length > MEDIA_MAX_BYTES) throw tooLarge();
    if (bytes.length === 0) {
      throw new HttpError(400, 'validation_failed', 'The upload was empty.');
    }
    const size = readJpegSize(bytes);
    if (size === undefined) {
      throw new HttpError(415, 'unsupported_media', 'That file is not a readable JPEG image.');
    }

    const workspaceId = access.workspace.id;
    const storageKey = `${workspaceId}/${crypto.randomUUID()}.jpg`;
    await storage.put(storageKey, bytes, MEDIA_MIME_TYPE);
    try {
      const asset = db
        .insert(schema.mediaAssets)
        .values({
          workspaceId,
          uploadedBy: user.id,
          filename: readFilename(c.req.header('x-filename')),
          storageKey,
          mimeType: MEDIA_MIME_TYPE,
          fileSize: bytes.length,
          width: size.width,
          height: size.height,
        })
        .returning()
        .get();
      return c.json({ media: toMediaDto(asset, storage) }, 201);
    } catch (error) {
      // Do not leave a public file behind that no record points to.
      await storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
  });

  return router;
}
