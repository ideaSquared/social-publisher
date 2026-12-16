import { Hono } from 'hono';
import { workspaceScopeQuerySchema } from '@sp/contracts';
import type { TrendListDto } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { parse } from '../http/errors.js';
import type { MediaStorage } from '../media/storage.js';
import { resolveScope } from '../overview/scope.js';
import { listTrends } from './service.js';

/**
 * The Trends page's list. Marking an account as posted, and undoing it, use the same routes as
 * Ready to post (`/variants/:id/mark-posted`, `/variants/:id/undo-posted`); "Send to TikTok" is
 * `/variants/:id/send-to-tiktok` in `postiz/routes.ts`. Mounted behind
 * `requireUser`.
 */
export function trendRoutes(
  db: Database,
  storage: MediaStorage,
  /** True when Postiz is set up on the server. Read at each request. */
  postizConfigured: () => boolean = () => false,
): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get('/trends', (c) => {
    const query = parse(workspaceScopeQuerySchema, c.req.query());
    const scope = resolveScope(db, currentUser(c).id, query.workspaceId);
    const body: TrendListDto = listTrends(db, storage, scope, new Date(), postizConfigured());
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  return router;
}
