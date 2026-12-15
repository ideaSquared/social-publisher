import { and, asc, eq, gte, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import { Hono } from 'hono';
import { calendarQuerySchema, effectivePostFormat } from '@sp/contracts';
import type { CalendarEntryDto } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { notFound, parse } from '../http/errors.js';
import { coverImages } from '../media/post-media.js';
import type { MediaStorage } from '../media/storage.js';
import { captionPreview } from '../text.js';
import { listAccessibleWorkspaces } from '../workspaces/access.js';

const { publicationVariants, posts, socialAccounts, brands, campaigns } = schema;

/** Far above what one month of real use produces; a guard, not a page size. */
const MAX_ENTRIES = 2000;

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

    // Where an entry sits: when it went out if it has, otherwise when it is due. A post waiting
    // for approval has no scheduled time, so its planned time is used: it shows as a plan, and
    // the entry says so. Raw SQL sees the stored integers, so the range below is compared in
    // milliseconds.
    const at = sql<
      number | null
    >`coalesce(${publicationVariants.publishedAt}, ${publicationVariants.scheduledAt},
      case when ${posts.approvalState} = 'awaiting_approval' then ${publicationVariants.plannedAt} end)`;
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
        plannedAt: publicationVariants.plannedAt,
        campaignName: campaigns.name,
        postCode: posts.postCode,
        format: posts.format,
        approvalState: posts.approvalState,
        handledOutside: publicationVariants.handledOutside,
      })
      .from(publicationVariants)
      .innerJoin(posts, eq(posts.id, publicationVariants.postId))
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .innerJoin(brands, eq(brands.id, posts.brandId))
      .leftJoin(campaigns, eq(campaigns.id, posts.campaignId))
      .where(
        and(
          inList(publicationVariants.workspaceId, workspaceIds),
          isNotNull(at),
          gte(at, new Date(query.from).getTime()),
          lt(at, new Date(query.to).getTime()),
          query.brandId === undefined ? undefined : eq(posts.brandId, query.brandId),
          // Trend posts are posted by hand from Trends, on no schedule, so they are not shown.
          ne(posts.kind, 'trend'),
        ),
      )
      .orderBy(asc(at), asc(publicationVariants.id))
      .limit(MAX_ENTRIES)
      .all();

    const covers = coverImages(db, [...new Set(rows.map((row) => row.postId))]);
    const entries: CalendarEntryDto[] = [];
    for (const row of rows) {
      const planned = row.approvalState === 'awaiting_approval' ? row.plannedAt : null;
      const instant = row.publishedAt ?? row.scheduledAt ?? planned;
      if (instant === null) continue;
      const cover = covers.get(row.postId);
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
        captionPreview: captionPreview(row.caption),
        status: row.status,
        at: instant.toISOString(),
        imageUrl:
          cover === undefined || cover.storageKey === null
            ? null
            : storage.publicUrl(cover.storageKey),
        imageCount: cover?.count ?? 0,
        hasVideo: cover?.hasVideo ?? false,
        campaignName: row.campaignName,
        postCode: row.postCode,
        format: effectivePostFormat(row.format, cover?.count ?? 0, cover?.hasVideo ?? false),
        approvalState: row.approvalState,
        handledOutside: row.handledOutside,
      });
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ entries });
  });

  return router;
}
