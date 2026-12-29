import { DurableObject } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import { migrate } from 'drizzle-orm/durable-sqlite/migrator';
import type { Hono } from 'hono';
import migrations from '../migrations/migrations.js';
import { createApp } from './app.js';
import type { AppEnv } from './auth/middleware.js';
import { createAttemptLimiter } from './auth/rate-limit.js';
import { schema } from './db/index.js';
import type { Database } from './db/index.js';
import { createLogger } from './logger.js';
import { cleanUpMedia } from './media/cleanup.js';
import { createR2VideoStorage } from './media/video-storage.js';
import { cleanUpVideoUploads } from './media/video-uploads.js';
import { publicMedia } from './media/public-address.js';
import { serveMedia } from './media/serve.js';
import { MEDIA_ROUTE, createR2Storage } from './media/storage.js';
import { createGraphClient } from './meta/graph.js';
import type { FetchLike } from './meta/graph.js';
import { advanceAccountTests, nextAccountTestWake } from './account-tests/service.js';
import type { AccountTestDeps } from './account-tests/service.js';
import { configuredAnnouncements } from './announcements/config.js';
import type { AnnouncementConfig } from './announcements/config.js';
import { createAnnouncer } from './announcements/service.js';
import type { Announcer } from './announcements/service.js';
import { createDiscordClient } from './discord/client.js';
import { webhookSecret } from './discord/webhook-crypto.js';
import { createDiscordProvider } from './publishing/discord-provider.js';
import { createTiktokAccess } from './tiktok/access.js';
import { createTiktokClient } from './tiktok/client.js';
import { createCreatorLookup } from './tiktok/creator-lookup.js';
import { MOCK_TIKTOK_CLIENT_SECRET, configuredTiktok } from './tiktok/config.js';
import { createMockTiktok } from './tiktok/mock-tiktok.js';
import { createYoutubeAccess } from './youtube/access.js';
import { createYoutubeClient } from './youtube/client.js';
import { MOCK_YOUTUBE_CLIENT_SECRET, configuredYoutube } from './youtube/config.js';
import { createMockYoutube } from './youtube/mock-youtube.js';
import type { MockYoutube } from './youtube/mock-youtube.js';
import { createYoutubeResults } from './results/youtube.js';
import { createYoutubeProvider } from './publishing/youtube-provider.js';
import { createLinkedinAccess } from './linkedin/access.js';
import { createLinkedInClient } from './linkedin/client.js';
import { MOCK_LINKEDIN_CLIENT_SECRET, configuredLinkedin } from './linkedin/config.js';
import { createMockLinkedin } from './linkedin/mock-linkedin.js';
import type { MockLinkedin } from './linkedin/mock-linkedin.js';
import { createLinkedInProvider } from './publishing/linkedin-provider.js';
import type { MockTiktok } from './tiktok/mock-tiktok.js';
import { createTiktokProvider } from './publishing/tiktok-provider.js';
import { createPostizTiktokProvider, createTiktokRouter } from './publishing/postiz-provider.js';
import { createPostizClient } from './postiz/client.js';
import { MOCK_POSTIZ_API_KEY, configuredPostiz } from './postiz/config.js';
import type { PostizConfig } from './postiz/config.js';
import { createMockPostiz } from './postiz/mock-postiz.js';
import { postizLinkOf } from './postiz/send.js';
import type { MockPostiz } from './postiz/mock-postiz.js';
import { createFacebookProvider } from './publishing/facebook-provider.js';
import { createInstagramProvider } from './publishing/instagram-provider.js';
import { createMockProvider } from './publishing/mock-provider.js';
import type { MockProvider } from './publishing/mock-provider.js';
import type { SocialProvider } from './publishing/provider.js';
import { createScheduler } from './publishing/scheduler.js';
import type { Scheduler } from './publishing/scheduler.js';
import type { Platform } from '@sp/contracts';

export interface Env {
  APP: DurableObjectNamespace<AppObject>;
  MEDIA: R2Bucket;
  /** The built web app. Absent in tests. */
  ASSETS?: Fetcher;
  /** Secret. Allows the account set-up routes when set. */
  SETUP_TOKEN?: string;
  /**
   * "true" publishes to a stand-in platform that keeps posts in memory, for trying the app
   * without real accounts. Never set where real posts are expected.
   */
  MOCK_PUBLISHING?: string;
  /**
   * Public. The https address of this site, such as `https://social.example.com`. Platforms
   * fetch images from it. Without it, images count as not reachable and Instagram posts fail.
   */
  PUBLIC_ORIGIN?: string;
  /** Public. The Meta app's ID. */
  META_APP_ID?: string;
  /** Public. The ID of the Meta login configuration. */
  META_CONFIG_ID?: string;
  /** Secret. Also the source of the key that encrypts stored Meta tokens. */
  META_APP_SECRET?: string;
  /**
   * Secret, optional. Encrypts stored Discord webhook addresses. When it is not set,
   * META_APP_SECRET is used. See docs/DECISIONS.md.
   */
  APP_ENCRYPTION_SECRET?: string;
  /** Public. The TikTok app's client key (the sandbox key until TikTok approves the app). */
  TIKTOK_CLIENT_KEY?: string;
  /**
   * Secret, optional. The TikTok app's client secret. Also the source of the key that encrypts
   * stored TikTok tokens. Without it TikTok cannot be connected and stays posted by hand.
   */
  TIKTOK_CLIENT_SECRET?: string;
  /**
   * `FILE_UPLOAD` (the default: the app sends the video to TikTok in chunks) or `PULL_FROM_URL`
   * (TikTok downloads it from /media, which needs the address verified in the TikTok developer
   * portal first). See docs/setup/tiktok-app.md.
   */
  TIKTOK_UPLOAD_METHOD?: string;
  /**
   * Public, optional. The file name and content of the verification file TikTok asks for when a
   * URL prefix is verified (only needed for `PULL_FROM_URL`). Served at `/<name>` as plain text.
   */
  TIKTOK_VERIFICATION_FILENAME?: string;
  TIKTOK_VERIFICATION_CONTENT?: string;
  /** Public. The OAuth client ID of the Google Cloud project (empty until the owner supplies it). */
  YOUTUBE_CLIENT_ID?: string;
  /**
   * Secret, optional. The OAuth client secret of that project. Also the source of the key that
   * encrypts stored YouTube tokens. Without it YouTube cannot be connected and stays posted by
   * hand. See docs/setup/youtube-app.md.
   */
  YOUTUBE_CLIENT_SECRET?: string;
  /** Public. The LinkedIn app's Client ID (empty until the owner creates the app and sends it). */
  LINKEDIN_CLIENT_ID?: string;
  /**
   * Secret, optional. The LinkedIn app's Primary Client Secret. Also the source of the key that
   * encrypts stored LinkedIn tokens. Without it LinkedIn cannot be connected and stays posted by
   * hand. See docs/setup/linkedin-app.md.
   */
  LINKEDIN_CLIENT_SECRET?: string;
  /**
   * Secret, optional. The Postiz API key (Postiz: Settings, Public API). A TikTok account linked
   * to a TikTok channel in Postiz is published through Postiz. Without it nothing to do with
   * Postiz works and nothing is sent to Postiz. Never logged. See docs/setup/postiz.md.
   */
  POSTIZ_API_KEY?: string;
  /** Public, optional. Postiz's API address, for a self-hosted Postiz. Postiz's cloud by default. */
  POSTIZ_API_URL?: string;
  /** Public, optional. Where the ideaSquared bot takes copies of published posts for Discord. */
  MEDIA_ANNOUNCE_URL?: string;
  /**
   * Secret, optional. Shared with the ideaSquared bot (the same name there). Without it no copy of
   * a post is sent to Discord. Never logged. See "Copies in Discord" in docs/ARCHITECTURE.md.
   */
  MEDIA_ANNOUNCE_SECRET?: string;
}

/** The one Durable Object every request goes to. Its name never changes. */
const APP_OBJECT_NAME = 'main';

/**
 * The app's single Durable Object. It holds the SQLite database and serves the whole API,
 * so every read and write happens in one place, one at a time.
 */
export class AppObject extends DurableObject<Env> {
  /** Public so tests can prepare and inspect data directly. */
  readonly db: Database;
  private readonly app: Hono<AppEnv>;
  /** Public so tests can run and inspect it. */
  readonly scheduler: Scheduler;
  /** The stand-in platform, when MOCK_PUBLISHING is on. Public so tests can script it. */
  readonly mockProvider: MockProvider | undefined;
  /** What calls Meta. Public so tests can put a fake Meta in its place. */
  metaFetch: FetchLike = (input, init) => fetch(input, init);
  /** What calls Discord. Public so tests can put a fake Discord in its place. */
  discordFetch: FetchLike = (input, init) => fetch(input, init);
  /** What calls TikTok. Public so tests can put a fake TikTok in its place. */
  tiktokFetch: FetchLike = (input, init) => fetch(input, init);
  /** What "Test this account" runs with. Public so tests can drive a test step by step. */
  readonly accountTestDeps: AccountTestDeps;
  /** The stand-in TikTok, when MOCK_PUBLISHING is on. Public so tests can inspect it. */
  readonly mockTiktok: MockTiktok | undefined;
  /** What calls Google and YouTube. Public so tests can put a fake in its place. */
  youtubeFetch: FetchLike = (input, init) => fetch(input, init);
  /** The stand-in YouTube, when MOCK_PUBLISHING is on. Public so tests can inspect it. */
  readonly mockYoutube: MockYoutube | undefined;
  /** What calls LinkedIn. Public so tests can put a fake in its place. */
  linkedinFetch: FetchLike = (input, init) => fetch(input, init);
  /** The stand-in LinkedIn, when MOCK_PUBLISHING is on. Public so tests can inspect it. */
  readonly mockLinkedin: MockLinkedin | undefined;
  /** What calls Postiz. Public so tests can put a fake in its place. */
  postizFetch: FetchLike = (input, init) => fetch(input, init);
  /** The stand-in Postiz, when MOCK_PUBLISHING is on. Public so tests can inspect it. */
  readonly mockPostiz: MockPostiz | undefined;
  /**
   * Postiz's key and address, read at each use. Public so tests can switch Postiz off and on
   * without a new Durable Object.
   */
  postizConfig: PostizConfig;

  /** What calls the ideaSquared bot. Public so tests can put a fake in its place. */
  announceFetch: FetchLike = (input, init) => fetch(input, init);
  /** The bot's address and secret, read at each use. Public so tests can switch copies on. */
  announcementConfig: AnnouncementConfig;
  /** Copies published posts to Discord. Public so tests can run it. */
  readonly announcer: Announcer;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage, { schema });
    // No request is handled until the schema is up to date.
    void ctx.blockConcurrencyWhile(async () => {
      migrate(this.db, migrations);
    });
    const logger = createLogger('api');
    const graph = createGraphClient({ fetch: (input, init) => this.metaFetch(input, init) });
    const discord = createDiscordClient({ fetch: (input, init) => this.discordFetch(input, init) });
    const encryptionSecret = webhookSecret({
      appEncryptionSecret: env.APP_ENCRYPTION_SECRET,
      metaAppSecret: env.META_APP_SECRET,
    });
    const storage = createR2Storage(env.MEDIA);
    const videoStorage = createR2VideoStorage(env.MEDIA);
    const mocking = env.MOCK_PUBLISHING === 'true';
    if (mocking) {
      this.mockTiktok = createMockTiktok();
      const mock = this.mockTiktok;
      this.tiktokFetch = (input, init) => mock.fetch(input, init);
    }
    if (mocking) {
      this.mockYoutube = createMockYoutube();
      const mock = this.mockYoutube;
      this.youtubeFetch = (input, init) => mock.fetch(input, init);
    }
    if (mocking) {
      this.mockLinkedin = createMockLinkedin();
      const mock = this.mockLinkedin;
      this.linkedinFetch = (input, init) => mock.fetch(input, init);
    }
    if (mocking) {
      this.mockPostiz = createMockPostiz({ apiKey: env.POSTIZ_API_KEY || MOCK_POSTIZ_API_KEY });
      const mock = this.mockPostiz;
      this.postizFetch = (input, init) => mock.fetch(input, init);
    }
    this.postizConfig = {
      apiKey: env.POSTIZ_API_KEY || (mocking ? MOCK_POSTIZ_API_KEY : undefined),
      apiUrl: env.POSTIZ_API_URL,
    };
    const postizClient = createPostizClient({
      fetch: (input, init) => this.postizFetch(input, init),
    });
    const postiz = () => configuredPostiz(this.postizConfig);
    const linkedinConfig = {
      clientId: env.LINKEDIN_CLIENT_ID || (mocking ? 'mock-linkedin-client-id' : undefined),
      clientSecret:
        env.LINKEDIN_CLIENT_SECRET ?? (mocking ? MOCK_LINKEDIN_CLIENT_SECRET : undefined),
    };
    const linkedinClient = createLinkedInClient({
      fetch: (input, init) => this.linkedinFetch(input, init),
    });
    const linkedinAccess = createLinkedinAccess({
      db: this.db,
      client: linkedinClient,
      linkedin: () => configuredLinkedin(linkedinConfig),
      logger,
    });
    const youtubeConfig = {
      clientId: env.YOUTUBE_CLIENT_ID || (mocking ? 'mock-client-id' : undefined),
      clientSecret: env.YOUTUBE_CLIENT_SECRET ?? (mocking ? MOCK_YOUTUBE_CLIENT_SECRET : undefined),
    };
    const youtubeClient = createYoutubeClient({
      fetch: (input, init) => this.youtubeFetch(input, init),
    });
    const youtubeAccess = createYoutubeAccess({
      db: this.db,
      client: youtubeClient,
      youtube: () => configuredYoutube(youtubeConfig),
      logger,
    });
    const youtubeResults = createYoutubeResults({
      db: this.db,
      client: youtubeClient,
      access: youtubeAccess,
      logger,
    });
    const tiktokConfig = {
      clientKey: env.TIKTOK_CLIENT_KEY ?? (mocking ? 'mock-client-key' : undefined),
      clientSecret: env.TIKTOK_CLIENT_SECRET ?? (mocking ? MOCK_TIKTOK_CLIENT_SECRET : undefined),
    };
    const tiktokClient = createTiktokClient({
      fetch: (input, init) => this.tiktokFetch(input, init),
    });
    const tiktokAccess = createTiktokAccess({
      db: this.db,
      client: tiktokClient,
      tiktok: () => configuredTiktok(tiktokConfig),
      logger,
    });
    const providers = new Map<Platform, SocialProvider>();
    const db = this.db;
    providers.set(
      'tiktok',
      createTiktokRouter({
        direct: createTiktokProvider({
          db,
          client: tiktokClient,
          access: tiktokAccess,
          logger,
          videoStorage,
          ...(env.TIKTOK_UPLOAD_METHOD === 'PULL_FROM_URL'
            ? { uploadMethod: 'PULL_FROM_URL' }
            : {}),
        }),
        postiz: createPostizTiktokProvider({
          db,
          client: postizClient,
          postiz,
          videoStorage,
          logger,
        }),
        linkedToPostiz: (accountId) => postizLinkOf(db, accountId) !== undefined,
      }),
    );
    providers.set(
      'youtube',
      createYoutubeProvider({
        db: this.db,
        client: youtubeClient,
        access: youtubeAccess,
        logger,
        videoStorage,
      }),
    );
    providers.set(
      'linkedin',
      createLinkedInProvider({
        client: linkedinClient,
        credentials: (accountId) => linkedinAccess.credentials(accountId),
        reportProblem: (accountId, problem) => linkedinAccess.reportProblem(accountId, problem),
        media: videoStorage,
        logger,
      }),
    );
    if (mocking) {
      this.mockProvider = createMockProvider('instagram');
      providers.set('instagram', this.mockProvider);
      providers.set('facebook', this.mockProvider);
      providers.set('discord', this.mockProvider);
      logger.warn('MOCK_PUBLISHING is on. Posts go to a stand-in platform, not to real accounts.');
    } else {
      providers.set(
        'instagram',
        createInstagramProvider({
          db: this.db,
          appSecret: env.META_APP_SECRET,
          graph,
          logger,
          fetch: (input, init) => this.metaFetch(input, init),
        }),
      );
      providers.set(
        'facebook',
        createFacebookProvider({
          db: this.db,
          appSecret: env.META_APP_SECRET,
          graph,
          logger,
          fetch: (input, init) => this.metaFetch(input, init),
        }),
      );
      providers.set(
        'discord',
        createDiscordProvider({
          db: this.db,
          secret: encryptionSecret,
          client: discord,
          logger,
          videoStorage,
        }),
      );
    }
    // Images are served by this app itself, at /media/<key>. A platform fetches them from
    // outside, so it is given the whole address, built from PUBLIC_ORIGIN.
    const media = publicMedia(env.PUBLIC_ORIGIN, (key) => storage.publicUrl(key));
    // Posts to the stand-in platform are not real, so they are never copied to the real Discord.
    this.announcementConfig = mocking
      ? { url: undefined, secret: undefined }
      : { url: env.MEDIA_ANNOUNCE_URL, secret: env.MEDIA_ANNOUNCE_SECRET };
    this.announcer = createAnnouncer({
      db: this.db,
      config: () => configuredAnnouncements(this.announcementConfig),
      fetch: (input, init) => this.announceFetch(input, init),
      media,
      logger,
    });
    const testDeps: AccountTestDeps = {
      db: this.db,
      storage,
      providers,
      logger,
      tiktokCreator: createCreatorLookup({
        db: this.db,
        client: tiktokClient,
        access: tiktokAccess,
      }),
    };
    this.accountTestDeps = testDeps;
    this.scheduler = createScheduler({
      logger,
      accountTests: {
        advance: () => advanceAccountTests(testDeps),
        nextWake: (now) => nextAccountTestWake(this.db, now),
      },
      announcements: this.announcer,
      alarms: ctx.storage,
      housekeeping: async () => {
        const removed = await cleanUpMedia(this.db, storage);
        if (removed.abandoned + removed.published > 0)
          logger.info('Removed old images', { ...removed });
        const refreshed = await tiktokAccess.refreshDue();
        if (refreshed > 0) logger.info('Refreshed TikTok logins', { refreshed });
        const youtubeRefreshed = await youtubeAccess.refreshDue();
        if (youtubeRefreshed > 0) {
          logger.info('Refreshed YouTube logins', { refreshed: youtubeRefreshed });
        }
        const linkedin = await linkedinAccess.housekeeping();
        if (linkedin.refreshed + linkedin.ended > 0) {
          logger.info('Checked LinkedIn logins', { ...linkedin });
        }
        const videos = await cleanUpVideoUploads({ db: this.db, storage: videoStorage });
        if (videos.aborted + videos.forgotten > 0)
          logger.info('Cleaned up video uploads', { ...videos });
        const results = await youtubeResults.collect();
        if (results > 0) logger.info('Read results from YouTube', { results });
      },
      engine: {
        db: this.db,
        providers,
        logger,
        media,
      },
    });
    // Make sure a wake-up is always pending, including the first time the app runs.
    void ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) await this.scheduler.plan();
    });

    this.app = createApp({
      db: this.db,
      logger,
      // Kept in memory: a restart clearing the counts is acceptable.
      loginLimiter: createAttemptLimiter({ maxFailures: 10, windowMs: 15 * 60 * 1000 }),
      // Failed import-key attempts, counted per address like sign-in, but with a wider window.
      importLimiter: createAttemptLimiter({ maxFailures: 20, windowMs: 15 * 60 * 1000 }),
      setupToken: env.SETUP_TOKEN,
      meta: {
        config: {
          appId: env.META_APP_ID,
          configId: env.META_CONFIG_ID,
          appSecret: env.META_APP_SECRET,
        },
        graph,
      },
      discord: { client: discord, secret: encryptionSecret },
      tiktok: { config: tiktokConfig, client: tiktokClient, access: tiktokAccess, mock: mocking },
      youtube: { config: youtubeConfig, client: youtubeClient, mock: mocking },
      linkedin: {
        config: linkedinConfig,
        client: linkedinClient,
        access: linkedinAccess,
        mock: mocking,
      },
      postiz: { client: postizClient, config: postiz, mock: mocking },
      storage,
      videoStorage,
      providers,
      onScheduleChanged: () => this.scheduler.plan(),
      hasPendingWake: async () => (await ctx.storage.getAlarm()) !== null,
    });
  }

  override fetch(request: Request): Response | Promise<Response> {
    return this.app.fetch(request);
  }

  /** Runs when the next variant is due. See `publishing/scheduler.ts`. */
  override async alarm(): Promise<void> {
    await this.scheduler.wake();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    // The file TikTok asks to be served when a URL prefix is verified. Only when both are set.
    const verificationName = env.TIKTOK_VERIFICATION_FILENAME;
    if (
      verificationName !== undefined &&
      verificationName !== '' &&
      env.TIKTOK_VERIFICATION_CONTENT !== undefined &&
      /^[A-Za-z0-9._-]{1,100}$/.test(verificationName) &&
      pathname === `/${verificationName}`
    ) {
      return new Response(env.TIKTOK_VERIFICATION_CONTENT, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    if (pathname.startsWith('/api/')) {
      return env.APP.getByName(APP_OBJECT_NAME).fetch(request);
    }
    // Images are public by address, so that a social platform can fetch them. They are
    // served straight from R2 and never touch the database.
    if (pathname === MEDIA_ROUTE || pathname.startsWith(`${MEDIA_ROUTE}/`)) {
      return serveMedia(request, env.MEDIA);
    }
    // Everything else is the web app, served from static assets.
    if (env.ASSETS !== undefined) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
