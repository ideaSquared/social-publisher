import { Hono } from 'hono';
import { searchQuerySchema, workspaceScopeQuerySchema } from '@sp/contracts';
import type { AttentionDto, SearchResultsDto } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { parse } from '../http/errors.js';
import { resolveScope } from './scope.js';
import { getAttention, search } from './service.js';

/**
 * Reads across workspaces: what needs attention, and search. Both only ever cover workspaces
 * the user can see, and `workspaceId` can only narrow that. Mounted behind `requireUser`.
 */
export function overviewRoutes(db: Database): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get('/attention', (c) => {
    const query = parse(workspaceScopeQuerySchema, c.req.query());
    const scope = resolveScope(db, currentUser(c).id, query.workspaceId);
    const body: AttentionDto = getAttention(db, scope);
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.get('/search', (c) => {
    const query = parse(searchQuerySchema, c.req.query());
    const scope = resolveScope(db, currentUser(c).id, query.workspaceId);
    const body: SearchResultsDto = search(db, scope, query.q);
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  return router;
}
