import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  RESULTS_CORRECTION_HOURS,
  RESULTS_WINDOW_DAYS,
  saveResultRequestSchema,
  workspaceScopeQuerySchema,
} from '@sp/contracts';
import type { PostResultDto, ResultItemDto } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import { inList } from '../db/in-list.js';
import { schema } from '../db/index.js';
import type { Database } from '../db/index.js';
import { conflict, forbidden, notFound, parse, parseBody, uuidParam } from '../http/errors.js';
import { resolveScope } from '../overview/scope.js';
import { getWorkspaceAccess, listAccessibleWorkspaces } from '../workspaces/access.js';

const { brands, postResults, posts, publicationVariants, socialAccounts } = schema;

const HOUR_MS = 60 * 60 * 1000;

function toDto(row: typeof postResults.$inferSelect): PostResultDto {
  return {
    views: row.views,
    watchedPercent: row.watchedPercent,
    readAt: row.readAt.toISOString(),
  };
}

/** The numbers a person typed in for published posts. Mounted behind `requireUser`. */
export function resultRoutes(db: Database): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get('/results', (c) => {
    const query = parse(workspaceScopeQuerySchema, c.req.query());
    const userId = currentUser(c).id;
    const scope = resolveScope(db, userId, query.workspaceId);
    const manageable = new Set(
      listAccessibleWorkspaces(db, userId)
        .filter((access) => access.canManage)
        .map((access) => access.workspace.id),
    );
    const now = Date.now();
    // A post scheduled outside the app is "published" with a time that may still be ahead.
    const shown = and(
      inList(publicationVariants.workspaceId, [...scope.ids]),
      eq(publicationVariants.status, 'published'),
      lte(publicationVariants.publishedAt, new Date(now)),
      gte(publicationVariants.publishedAt, new Date(now - RESULTS_WINDOW_DAYS * 24 * HOUR_MS)),
    );

    const newest = new Map<string, PostResultDto>();
    for (const { result } of db
      .select({ result: postResults })
      .from(postResults)
      .innerJoin(publicationVariants, eq(publicationVariants.id, postResults.variantId))
      .where(shown)
      .orderBy(postResults.readAt)
      .all()) {
      newest.set(result.variantId, toDto(result));
    }

    const items: ResultItemDto[] = db
      .select({
        variantId: publicationVariants.id,
        postId: posts.id,
        workspaceId: publicationVariants.workspaceId,
        brandName: brands.name,
        platform: socialAccounts.platform,
        handle: socialAccounts.handle,
        title: posts.title,
        publishedAt: publicationVariants.publishedAt,
        externalUrl: publicationVariants.externalUrl,
      })
      .from(publicationVariants)
      .innerJoin(posts, eq(posts.id, publicationVariants.postId))
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .innerJoin(brands, eq(brands.id, posts.brandId))
      .where(shown)
      .orderBy(desc(publicationVariants.publishedAt), desc(publicationVariants.id))
      .all()
      .map((row) => ({
        ...row,
        publishedAt: (row.publishedAt ?? new Date(now)).toISOString(),
        canManage: manageable.has(row.workspaceId),
        result: newest.get(row.variantId) ?? null,
      }));
    c.header('Cache-Control', 'no-store');
    return c.json({ items });
  });

  router.put('/variants/:variantId/result', async (c) => {
    const variant = db
      .select()
      .from(publicationVariants)
      .where(eq(publicationVariants.id, uuidParam(c, 'variantId')))
      .get();
    const access =
      variant === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, variant.workspaceId);
    if (variant === undefined || access === undefined) throw notFound('Post not found.');
    if (!access.canManage) throw forbidden('You cannot save results for this post.');
    const body = await parseBody(saveResultRequestSchema, c);
    const now = new Date();
    if (
      variant.status !== 'published' ||
      variant.publishedAt === null ||
      variant.publishedAt.getTime() > now.getTime()
    ) {
      throw conflict('Results can be saved once the post is live.');
    }
    const saved = db.transaction((tx) => {
      tx.delete(postResults)
        .where(
          and(
            eq(postResults.variantId, variant.id),
            gte(postResults.readAt, new Date(now.getTime() - RESULTS_CORRECTION_HOURS * HOUR_MS)),
          ),
        )
        .run();
      return tx
        .insert(postResults)
        .values({ variantId: variant.id, readAt: now, ...body })
        .returning()
        .get();
    });
    return c.json({ result: toDto(saved) });
  });

  return router;
}
