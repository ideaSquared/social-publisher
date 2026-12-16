import { Hono } from 'hono';
import { accountTestRoutes } from './account-tests/routes.js';
import { bulkAccountRoutes } from './accounts/bulk.js';
import { accountRoutes } from './accounts/routes.js';
import type { AppEnv } from './auth/middleware.js';
import { calendarRoutes } from './calendar/routes.js';
import { campaignRoutes } from './campaigns/routes.js';
import { campaignSuggestionRoutes } from './campaigns/suggestion-routes.js';
import { draftRoutes } from './drafts/routes.js';
import type { Database } from './db/index.js';
import type { Logger } from './logger.js';
import { mediaRoutes } from './media/routes.js';
import type { MediaStorage } from './media/storage.js';
import type { ProviderRegistry } from './publishing/provider.js';
import { overviewRoutes } from './overview/routes.js';
import { planRoutes } from './plans/routes.js';
import { postRoutes } from './posts/routes.js';
import { scheduleRoutes } from './schedule/routes.js';
import { trendRoutes } from './trends/routes.js';

export interface ContentDeps {
  readonly db: Database;
  readonly storage: MediaStorage;
  readonly logger: Logger;
  /** The platform adapters, asked to delete or look up published posts. */
  readonly providers: ProviderRegistry;
  /** Called after anything that changes when a variant is due, so the scheduler can re-plan. */
  readonly onScheduleChanged: () => Promise<void>;
  /** True when Postiz is set up on the server (POSTIZ_API_KEY). Read at each request. */
  readonly postizConfigured?: () => boolean;
}

/**
 * Social accounts, image upload, posts, campaigns, plans, schedule settings, the calendar, the
 * publishing summary, trends, and attention and search across workspaces.
 * Mount it behind `requireUser`: every handler assumes a signed-in user.
 */
export function contentRoutes(deps: ContentDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.route('/', bulkAccountRoutes(deps.db));
  router.route('/', accountRoutes(deps.db));
  router.route('/', accountTestRoutes(deps));
  router.route('/', mediaRoutes(deps.db, deps.storage));
  router.route('/', postRoutes(deps));
  router.route('/', calendarRoutes(deps.db, deps.storage));
  router.route('/', overviewRoutes(deps.db));
  router.route('/', trendRoutes(deps.db, deps.storage, deps.postizConfigured));
  router.route('/', campaignRoutes(deps));
  router.route('/', draftRoutes(deps));
  router.route('/', campaignSuggestionRoutes(deps));
  router.route('/', scheduleRoutes(deps.db));
  router.route('/', planRoutes(deps));
  return router;
}
