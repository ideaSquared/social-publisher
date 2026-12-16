import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import type { ErrorBody } from '@sp/contracts';
import { authenticate, requireSameOrigin, requireUser } from './auth/middleware.js';
import type { AppEnv } from './auth/middleware.js';
import { discordRoutes } from './discord/routes.js';
import type { DiscordClient } from './discord/client.js';
import type { AttemptLimiter } from './auth/rate-limit.js';
import { contentRoutes } from './content-routes.js';
import type { MediaStorage } from './media/storage.js';
import type { ProviderRegistry } from './publishing/provider.js';
import { authRoutes } from './auth/routes.js';
import type { Database } from './db/index.js';
import { toErrorResponse } from './http/errors.js';
import { configuredMeta } from './meta/config.js';
import { configuredTiktok } from './tiktok/config.js';
import type { MetaConfig } from './meta/config.js';
import type { GraphClient } from './meta/graph.js';
import { metaAccountRoutes } from './meta/meta-routes.js';
import { importKeyRoutes } from './import/keys.js';
import { importRoutes } from './import/routes.js';
import { importVideoRoutes } from './import/video-routes.js';
import { videoRoutes } from './media/video-routes.js';
import type { VideoStorage } from './media/video-storage.js';
import { metaOAuthRoutes } from './meta/oauth-routes.js';
import type { TiktokAccess } from './tiktok/access.js';
import type { TiktokClient } from './tiktok/client.js';
import { configuredYoutube } from './youtube/config.js';
import type { YoutubeClient } from './youtube/client.js';
import type { YoutubeConfig } from './youtube/config.js';
import { youtubeOAuthRoutes } from './youtube/oauth-routes.js';
import { youtubeRoutes } from './youtube/routes.js';
import type { LinkedinAccess } from './linkedin/access.js';
import type { LinkedInClient } from './linkedin/client.js';
import { configuredLinkedin } from './linkedin/config.js';
import type { LinkedinConfig } from './linkedin/config.js';
import { linkedinOAuthRoutes } from './linkedin/oauth-routes.js';
import { linkedinRoutes } from './linkedin/routes.js';
import type { TiktokConfig } from './tiktok/config.js';
import { tiktokOAuthRoutes } from './tiktok/oauth-routes.js';
import { tiktokRoutes } from './tiktok/routes.js';
import type { PostizClient } from './postiz/client.js';
import type { ConfiguredPostiz } from './postiz/config.js';
import { postizRoutes } from './postiz/routes.js';
import type { Logger } from './logger.js';
import { setupRoutes } from './setup-routes.js';
import { workspaceRoutes } from './workspaces/routes.js';

export interface AppDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly loginLimiter: AttemptLimiter;
  /** Counts failed import-key attempts per address. */
  readonly importLimiter: AttemptLimiter;
  readonly storage: MediaStorage;
  /** Where videos are kept while they are sent in parts, and after. */
  readonly videoStorage: VideoStorage;
  readonly providers: ProviderRegistry;
  /** Called after anything that changes when a variant is due, so the scheduler can re-plan. */
  readonly onScheduleChanged: () => Promise<void>;
  /** True when the scheduler has a wake-up pending. */
  readonly hasPendingWake: () => Promise<boolean>;
  /** Allows the set-up routes when present. See `setup-routes.ts`. */
  readonly setupToken?: string | undefined;
  /** Meta's app settings and the client used to call it. */
  readonly meta: { readonly config: MetaConfig; readonly graph: GraphClient };
  /** Discord's webhook client, and the secret that encrypts stored webhooks (undefined when unset). */
  readonly discord: { readonly client: DiscordClient; readonly secret: string | undefined };
  /** TikTok's app settings, its client, the token keeper, and whether the stand-in TikTok is used. */
  readonly tiktok: {
    readonly config: TiktokConfig;
    readonly client: TiktokClient;
    readonly access: TiktokAccess;
    readonly mock: boolean;
  };
  /** YouTube's app settings, its client, and whether the stand-in YouTube is used. */
  readonly youtube: {
    readonly config: YoutubeConfig;
    readonly client: YoutubeClient;
    readonly mock: boolean;
  };
  /** LinkedIn's app settings, its client, the login keeper, and whether the stand-in LinkedIn is used. */
  readonly linkedin: {
    readonly config: LinkedinConfig;
    readonly client: LinkedInClient;
    readonly access: LinkedinAccess;
    readonly mock: boolean;
  };
  /**
   * Postiz's client, its key and address (undefined while POSTIZ_API_KEY is not set: then nothing
   * to do with Postiz works), and whether the stand-in Postiz is used.
   */
  readonly postiz: {
    readonly client: PostizClient;
    readonly config: () => ConfiguredPostiz | undefined;
    readonly mock: boolean;
  };
}

/** The whole API, mounted under /api/v1. */
export function createApp(deps: AppDeps): Hono<AppEnv> {
  const api = new Hono<AppEnv>();

  // Liveness: open, so monitoring can call it unsigned.
  api.get('/health', (c) => c.json({ status: 'ok' }));

  // Readiness: the database answers, and a wake-up is pending to publish the next post.
  api.get('/health/ready', async (c) => {
    const database = ((): boolean => {
      try {
        return deps.db.get<{ ok: number }>(sql`select 1 as ok`)?.ok === 1;
      } catch {
        return false;
      }
    })();
    const scheduler = await deps.hasPendingWake().catch(() => false);
    const ok = database && scheduler;
    const status = (check: boolean): 'ok' | 'failed' => (check ? 'ok' : 'failed');
    c.header('Cache-Control', 'no-store');
    return c.json(
      {
        status: status(ok),
        checks: { database: status(database), scheduler: status(scheduler) },
        // Only whether it is set. Not part of the status: the app works without it.
        meta: { configured: configuredMeta(deps.meta.config) !== undefined },
        tiktok: { configured: configuredTiktok(deps.tiktok.config) !== undefined },
        youtube: { configured: configuredYoutube(deps.youtube.config) !== undefined },
        linkedin: { configured: configuredLinkedin(deps.linkedin.config) !== undefined },
        postiz: { configured: deps.postiz.config() !== undefined },
      },
      ok ? 200 : 503,
    );
  });

  // The import API (for the generator tool) is authenticated by an import key alone. It is
  // mounted before the same-origin check and the cookie session on purpose: the caller is a
  // script, not a browser, and no cookie is ever read for these paths. See import/auth.ts.
  // The video half of the import API, on its own paths (/import/media/video/...).
  api.route(
    '/import',
    importVideoRoutes({
      db: deps.db,
      storage: deps.videoStorage,
      logger: deps.logger,
      limiter: deps.importLimiter,
    }),
  );
  api.route(
    '/import',
    importRoutes({
      db: deps.db,
      storage: deps.storage,
      logger: deps.logger,
      limiter: deps.importLimiter,
      onScheduleChanged: deps.onScheduleChanged,
    }),
  );

  api.use(requireSameOrigin);
  api.route('/', setupRoutes(deps.db, deps.setupToken));
  api.use(authenticate(deps.db));
  api.route('/', authRoutes(deps));
  // Cloudflare Access does not cover /oauth/*, so these check the session themselves.
  api.route(
    '/',
    metaOAuthRoutes({
      db: deps.db,
      logger: deps.logger,
      config: deps.meta.config,
      graph: deps.meta.graph,
    }),
  );

  api.route(
    '/',
    tiktokOAuthRoutes({
      db: deps.db,
      logger: deps.logger,
      config: deps.tiktok.config,
      client: deps.tiktok.client,
      mock: deps.tiktok.mock,
    }),
  );

  api.route(
    '/',
    youtubeOAuthRoutes({
      db: deps.db,
      logger: deps.logger,
      config: deps.youtube.config,
      client: deps.youtube.client,
      mock: deps.youtube.mock,
    }),
  );

  api.route(
    '/',
    linkedinOAuthRoutes({
      db: deps.db,
      logger: deps.logger,
      config: deps.linkedin.config,
      client: deps.linkedin.client,
      mock: deps.linkedin.mock,
    }),
  );

  // Everything mounted below this line requires a signed-in user.
  api.use(requireUser);
  api.route('/', workspaceRoutes(deps.db));
  api.route('/', importKeyRoutes({ db: deps.db, logger: deps.logger }));
  api.route(
    '/',
    contentRoutes({ ...deps, postizConfigured: () => deps.postiz.config() !== undefined }),
  );
  api.route('/', videoRoutes(deps.db, { storage: deps.videoStorage }));
  api.route(
    '/',
    metaAccountRoutes({
      db: deps.db,
      logger: deps.logger,
      appSecret: deps.meta.config.appSecret,
      graph: deps.meta.graph,
    }),
  );
  api.route(
    '/',
    discordRoutes({
      db: deps.db,
      logger: deps.logger,
      client: deps.discord.client,
      secret: deps.discord.secret,
    }),
  );

  api.route(
    '/',
    tiktokRoutes({
      db: deps.db,
      logger: deps.logger,
      config: deps.tiktok.config,
      client: deps.tiktok.client,
      access: deps.tiktok.access,
      mock: deps.tiktok.mock,
    }),
  );

  api.route(
    '/',
    youtubeRoutes({
      db: deps.db,
      logger: deps.logger,
      config: deps.youtube.config,
      client: deps.youtube.client,
      mock: deps.youtube.mock,
    }),
  );

  api.route(
    '/',
    linkedinRoutes({
      db: deps.db,
      logger: deps.logger,
      config: deps.linkedin.config,
      client: deps.linkedin.client,
      access: deps.linkedin.access,
      mock: deps.linkedin.mock,
    }),
  );

  api.route(
    '/',
    postizRoutes({
      db: deps.db,
      logger: deps.logger,
      client: deps.postiz.client,
      postiz: deps.postiz.config,
      videoStorage: deps.videoStorage,
      mock: deps.postiz.mock,
    }),
  );

  const notFoundBody: ErrorBody = { error: { code: 'not_found', message: 'No such API route.' } };
  api.all('*', (c) => c.json(notFoundBody, 404));

  const app = new Hono<AppEnv>();
  // The API only ever returns JSON, so nothing it sends may be framed, sniffed or run.
  app.use(
    secureHeaders({
      contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      xFrameOptions: 'DENY',
      strictTransportSecurity: 'max-age=31536000',
      referrerPolicy: 'no-referrer',
    }),
  );
  app.route('/api/v1', api);
  app.all('/api/*', (c) => c.json(notFoundBody, 404));
  app.onError((error, c) => toErrorResponse(error, c, deps.logger));
  return app;
}
