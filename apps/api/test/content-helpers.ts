import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { requireUser } from '../src/auth/middleware.js';
import type { AppEnv } from '../src/auth/middleware.js';
import { contentRoutes } from '../src/content-routes.js';
import { schema } from '../src/db/index.js';
import { toErrorResponse } from '../src/http/errors.js';
import { silentLogger } from '../src/logger.js';
import { createR2Storage } from '../src/media/storage.js';
import type { ProviderRegistry } from '../src/publishing/provider.js';
import type { Database } from '../src/db/index.js';
import { workspaceRoutes } from '../src/workspaces/routes.js';
import { ORIGIN, inApp } from './helpers.js';
import type { TestResponse } from './helpers.js';

/**
 * Stands in for the scheduler: counts how often the routes said the schedule changed, and
 * can be told to fail, to check that a failure never fails the request.
 */
class ScheduleSpy {
  calls = 0;
  failure: Error | undefined;

  reset(): void {
    this.calls = 0;
    this.failure = undefined;
  }

  readonly onScheduleChanged = (): Promise<void> => {
    this.calls += 1;
    return this.failure === undefined ? Promise.resolve() : Promise.reject(this.failure);
  };
}

/** What every ContentClient reports to unless it is given its own function. */
export const scheduleSpy = new ScheduleSpy();

/**
 * Like `Client`, but it mounts the content routes itself, inside the Durable Object, so
 * it uses the real database and R2 without going through the Worker's own router.
 * `as(userId)` stands in for signing in; a client that never calls it is anonymous.
 * The workspace routes are mounted too, because some tests use brand deletion.
 */
export class ContentClient {
  private userId: string | undefined;

  /** Builds the platform adapters inside the Durable Object. None unless a test sets this. */
  providers: (db: Database) => ProviderRegistry = () => new Map();

  constructor(
    private readonly onScheduleChanged: () => Promise<void> = scheduleSpy.onScheduleChanged,
  ) {}

  as(userId: string): this {
    this.userId = userId;
    return this;
  }

  request(
    method: string,
    path: string,
    options: { body?: unknown; headers?: Record<string, string>; raw?: BodyInit } = {},
  ): Promise<TestResponse> {
    const { userId, onScheduleChanged } = this;
    return inApp(async (app) => {
      const user =
        userId === undefined
          ? undefined
          : app.db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
      if (userId !== undefined && user === undefined) throw new Error(`No user ${userId}`);

      const api = new Hono<AppEnv>();
      api.use(async (c, next) => {
        if (user !== undefined) c.set('user', user);
        await next();
      });
      api.use(requireUser);
      api.route('/', workspaceRoutes(app.db));
      api.route(
        '/',
        contentRoutes({
          db: app.db,
          storage: createR2Storage(env.MEDIA),
          logger: silentLogger,
          providers: this.providers(app.db),
          onScheduleChanged,
        }),
      );
      const honoApp = new Hono<AppEnv>();
      honoApp.route('/api/v1', api);
      honoApp.onError((error, c) => toErrorResponse(error, c, silentLogger));

      const headers = new Headers(options.headers);
      let body: BodyInit | undefined = options.raw;
      if (options.body !== undefined) {
        headers.set('Content-Type', 'application/json');
        body = JSON.stringify(options.body);
      }
      const response = await honoApp.fetch(
        new Request(`${ORIGIN}${path}`, {
          method,
          headers,
          ...(body === undefined ? {} : { body }),
        }),
      );
      const text = await response.text();
      let parsed: unknown = text;
      if ((response.headers.get('content-type') ?? '').includes('application/json')) {
        parsed = JSON.parse(text);
      }
      return { status: response.status, body: parsed, headers: response.headers };
    });
  }

  get = (path: string, headers?: Record<string, string>) =>
    this.request('GET', path, headers === undefined ? {} : { headers });
  post = (path: string, body: unknown = {}, headers?: Record<string, string>) =>
    this.request('POST', path, { body, ...(headers === undefined ? {} : { headers }) });
  put = (path: string, body: unknown = {}) => this.request('PUT', path, { body });
  patch = (path: string, body: unknown = {}) => this.request('PATCH', path, { body });
  delete = (path: string) => this.request('DELETE', path);
}
