import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Logger } from '@sp/config';
import { loadBaseEnv } from '@sp/config';
import { createDatabase, runMigrations, schema } from '@sp/database';
import type { DatabaseHandle } from '@sp/database';
import {
  PING_JOB,
  createRedis,
  createSystemQueue,
  createSystemQueueEvents,
  createSystemWorker,
} from '@sp/queue';
import type { Redis } from '@sp/queue';
import { processSystemJob } from '../../worker/src/processors.js';
import { createApp } from './app.js';
import { createAttemptLimiter } from './auth/rate-limit.js';

/**
 * Runs against a real PostgreSQL and Redis (DATABASE_URL and REDIS_URL must be set).
 * Covers the milestone 0 acceptance criteria: migrations run, the API answers,
 * and a worker processes a job sent through the queue.
 */
const env = loadBaseEnv();
const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const migrationsFolder = path.resolve(import.meta.dirname, '../../../packages/database/migrations');

describe('server, database, queue and worker together', () => {
  let database: DatabaseHandle;
  const connections: Redis[] = [];
  const closers: Array<() => Promise<unknown>> = [];
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    await runMigrations(env.DATABASE_URL, migrationsFolder);
    database = createDatabase(env.DATABASE_URL);

    const connect = (): Redis => {
      const connection = createRedis(env.REDIS_URL);
      connections.push(connection);
      return connection;
    };
    const queue = createSystemQueue(connect());
    const events = createSystemQueueEvents(connect());
    const worker = createSystemWorker(connect(), processSystemJob);
    closers.push(
      () => worker.close(),
      () => events.close(),
      () => queue.close(),
    );
    await Promise.all([events.waitUntilReady(), worker.waitUntilReady()]);

    const pingConnection = connect();
    app = createApp({
      logger: silentLogger,
      db: database.db,
      loginLimiter: createAttemptLimiter({ maxFailures: 10, windowMs: 60_000 }),
      secureCookies: false,
      trustProxyHops: 0,
      pingDatabase: () => database.ping(),
      pingRedis: async () => (await pingConnection.ping()) === 'PONG',
      pingWorker: async (timeoutMs) => {
        const job = await queue.add(PING_JOB, { requestedAt: new Date().toISOString() });
        return job.waitUntilFinished(events, timeoutMs);
      },
    });
  });

  afterAll(async () => {
    for (const close of closers) await close();
    await Promise.all(connections.map((connection) => connection.quit()));
    await database.close();
  });

  it('applies migrations, and applying them again changes nothing', async () => {
    await runMigrations(env.DATABASE_URL, migrationsFolder);
    const rows = await database.db.select().from(schema.organisations).limit(1);
    expect(Array.isArray(rows)).toBe(true);
  });

  it('reports ready with real dependencies', async () => {
    const response = await request(app).get('/api/v1/health/ready');
    expect(response.status).toBe(200);
    expect(response.body.checks).toEqual({ database: 'ok', redis: 'ok' });
  });

  it('gets a ping job processed by the worker', async () => {
    const response = await request(app).post('/api/v1/health/worker');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
    expect(Number.isNaN(Date.parse(response.body.processedAt))).toBe(false);
  });
});
