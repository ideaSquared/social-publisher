import { and, asc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { calendarQuerySchema } from '@sp/contracts';
import type { CalendarEntryDto } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { notFound, parse } from '../http/errors.js';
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
export function calendarRoutes(db: Database, storage: MediaStorage): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get('/calendar', (c) => {
    const query = parse(calendarQuerySchema, c.req.query());

    // The calendar only ever reads from workspaces this user may see. Every filter below
    // narrows that set; none can widen it.
    const accessible = listAccessibleWorkspaces(db, currentUser(c).id);
    const workspaceNames = new Map(
      accessible.map(({ workspace }) => [workspace.id, workspace.name]),
    );
    let workspaceIds = [...workspaceNames.keys()];
    if (query.workspaceId !== undefined) {
      if (!workspaceNames.has(query.workspaceId)) throw notFound('Workspace not found.');
      workspaceIds = [query.workspaceId];
    }
    if (workspaceIds.length === 0) return c.json({ entries: [] });

    // Where an entry sits: when it went out if it has, otherwise when it is due. Raw SQL
    // sees the stored integers, so the range below is compared in milliseconds.
    const at = sql<
      number | null
    >`coalesce(${publicationVariants.publishedAt}, ${publicationVariants.scheduledAt})`;
    const rows = db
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
          gte(at, new Date(query.from).getTime()),
          lt(at, new Date(query.to).getTime()),
          query.brandId === undefined ? undefined : eq(posts.brandId, query.brandId),
        ),
      )
      .orderBy(asc(at), asc(publicationVariants.id))
      .limit(MAX_ENTRIES)
      .all();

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
    c.header('Cache-Control', 'no-store');
    return c.json({ entries });
  });

  return router;
}
