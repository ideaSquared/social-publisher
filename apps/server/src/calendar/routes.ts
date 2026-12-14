import { and, asc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { Router } from 'express';
import { calendarQuerySchema } from '@sp/contracts';
import type { CalendarEntryDto } from '@sp/contracts';
import type { Database } from '@sp/database';
import { schema } from '@sp/database';
import { currentUser } from '../auth/middleware.js';
import { HttpError, notFound } from '../http/errors.js';
import type { MediaStorage } from '../media/storage.js';
import { listAccessibleWorkspaces } from '../workspaces/access.js';

const { publicationVariants, posts, socialAccounts, brands, mediaAssets } = schema;

const CAPTION_PREVIEW_LENGTH = 140;
/** Far above what one month of real use produces; a guard, not a page size. */
const MAX_ENTRIES = 2000;

function preview(caption: string): string {
  const characters = [...caption.replace(/\s+/g, ' ').trim()];
  return characters.length <= CAPTION_PREVIEW_LENGTH
    ? characters.join('')
    : `${characters.slice(0, CAPTION_PREVIEW_LENGTH - 1).join('')}…`;
}

/** Mounted behind `requireUser`. */
export function calendarRouter(db: Database, storage: MediaStorage): Router {
  const router = Router();

  router.get('/calendar', async (req, res) => {
    const parsed = calendarQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new HttpError(
        400,
        'validation_failed',
        'Some fields are not valid.',
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      );
    }
    const query = parsed.data;

    // The calendar only ever reads from workspaces this user may see. Every filter below
    // narrows that set; none can widen it.
    const accessible = await listAccessibleWorkspaces(db, currentUser(req).id);
    const workspaceNames = new Map(
      accessible.map(({ workspace }) => [workspace.id, workspace.name]),
    );
    let workspaceIds = [...workspaceNames.keys()];
    if (query.workspaceId !== undefined) {
      if (!workspaceNames.has(query.workspaceId)) throw notFound('Workspace not found.');
      workspaceIds = [query.workspaceId];
    }
    if (workspaceIds.length === 0) {
      res.json({ entries: [] });
      return;
    }

    // Where an entry sits: when it went out if it has, otherwise when it is due.
    const at = sql<Date>`coalesce(${publicationVariants.publishedAt}, ${publicationVariants.scheduledAt})`;
    const rows = await db
      .select({
        variantId: publicationVariants.id,
        postId: posts.id,
        workspaceId: publicationVariants.workspaceId,
        brandId: brands.id,
        brandName: brands.name,
        platform: socialAccounts.platform,
        handle: socialAccounts.handle,
        title: posts.title,
        caption: publicationVariants.caption,
        status: publicationVariants.status,
        publishedAt: publicationVariants.publishedAt,
        scheduledAt: publicationVariants.scheduledAt,
        storageKey: mediaAssets.storageKey,
      })
      .from(publicationVariants)
      .innerJoin(posts, eq(posts.id, publicationVariants.postId))
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .innerJoin(brands, eq(brands.id, posts.brandId))
      .leftJoin(mediaAssets, eq(mediaAssets.id, posts.mediaAssetId))
      .where(
        and(
          inArray(publicationVariants.workspaceId, workspaceIds),
          isNotNull(at),
          gte(at, new Date(query.from)),
          lt(at, new Date(query.to)),
          query.brandId === undefined ? undefined : eq(posts.brandId, query.brandId),
        ),
      )
      .orderBy(asc(at), asc(publicationVariants.id))
      .limit(MAX_ENTRIES);

    const entries: CalendarEntryDto[] = [];
    for (const row of rows) {
      const instant = row.publishedAt ?? row.scheduledAt;
      if (instant === null) continue;
      entries.push({
        variantId: row.variantId,
        postId: row.postId,
        workspaceId: row.workspaceId,
        workspaceName: workspaceNames.get(row.workspaceId) ?? '',
        brandId: row.brandId,
        brandName: row.brandName,
        platform: row.platform,
        handle: row.handle,
        title: row.title,
        captionPreview: preview(row.caption),
        status: row.status,
        at: instant.toISOString(),
        imageUrl: row.storageKey === null ? null : storage.publicUrl(row.storageKey),
      });
    }
    res.set('Cache-Control', 'no-store');
    res.json({ entries });
  });

  return router;
}
