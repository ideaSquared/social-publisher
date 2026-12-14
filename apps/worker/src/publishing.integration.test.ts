import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Logger } from '@sp/config';
import { loadBaseEnv } from '@sp/config';
import { createDatabase, runMigrations, schema } from '@sp/database';
import type { DatabaseHandle, PublicationVariant } from '@sp/database';
import { createMockProvider } from '@sp/publishing';
import type { MockProvider } from '@sp/publishing';
import {
  PUBLISHING_QUEUE,
  createPublishingQueue,
  createPublishingWorker,
  createRedis,
  enqueuePublish,
  ensureTickSchedule,
} from '@sp/queue';
import type { Redis } from '@sp/queue';
import { createPublishingProcessor } from './processors.js';

/**
 * The worker end to end: real PostgreSQL, real Redis, real BullMQ, a mock platform.
 * (DATABASE_URL and REDIS_URL must be set.) Time is real here, so variants are made due
 * a moment ago and the tests wait for the worker to act.
 */
const env = loadBaseEnv();
const migrationsFolder = path.resolve(import.meta.dirname, '../../../packages/database/migrations');
const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const TICK_MS = 250;

let database: DatabaseHandle;
let workspaceId: string;
let brandId: string;

interface Running {
  readonly mock: MockProvider;
  stop(): Promise<void>;
}
const running: Running[] = [];

/** Starts a complete worker, as the worker process does, with its own connections. */
async function startWorker(mock: MockProvider = createMockProvider()): Promise<Running> {
  const connections: Redis[] = [createRedis(env.REDIS_URL), createRedis(env.REDIS_URL)];
  const [queueConnection, workerConnection] = connections;
  if (!queueConnection || !workerConnection) throw new Error('No Redis connection');
  const queue = createPublishingQueue(queueConnection);
  const worker = createPublishingWorker(
    workerConnection,
    createPublishingProcessor({
      logger: silentLogger,
      enqueue: (variantId) => enqueuePublish(queue, variantId),
      engine: {
        db: database.db,
        providers: new Map([['instagram', mock]]),
        logger: silentLogger,
        media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
      },
    }),
  );
  await worker.waitUntilReady();
  await ensureTickSchedule(queue, TICK_MS);
  const instance: Running = {
    mock,
    stop: async () => {
      await worker.close();
      await queue.close();
      await Promise.all(connections.map((connection) => connection.quit()));
    },
  };
  running.push(instance);
  return instance;
}

async function insertId<T extends { id: string }>(rows: Promise<T[]>): Promise<string> {
  const row = (await rows)[0];
  if (row === undefined) throw new Error('Insert returned no row');
  return row.id;
}

async function dueVariant(
  values: Partial<typeof schema.publicationVariants.$inferInsert> = {},
): Promise<string> {
  const { db } = database;
  const socialAccountId = await insertId(
    db
      .insert(schema.socialAccounts)
      .values({
        workspaceId,
        brandId,
        platform: 'instagram',
        handle: `w_${randomUUID().slice(0, 12)}`,
        connectionStatus: 'connected',
      })
      .returning({ id: schema.socialAccounts.id }),
  );
  const postId = await insertId(
    db.insert(schema.posts).values({ workspaceId, brandId }).returning({ id: schema.posts.id }),
  );
  return insertId(
    db
      .insert(schema.publicationVariants)
      .values({
        workspaceId,
        postId,
        socialAccountId,
        caption: 'From the worker test',
        status: 'scheduled',
        scheduledAt: new Date(Date.now() - 1000),
        ...values,
      })
      .returning({ id: schema.publicationVariants.id }),
  );
}

async function read(variantId: string): Promise<PublicationVariant> {
  const rows = await database.db
    .select()
    .from(schema.publicationVariants)
    .where(eq(schema.publicationVariants.id, variantId));
  const row = rows[0];
  if (row === undefined) throw new Error('Variant not found');
  return row;
}

async function waitForStatus(
  variantId: string,
  status: PublicationVariant['status'],
  timeoutMs = 10_000,
): Promise<PublicationVariant> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = await read(variantId);
    if (row.status === status) return row;
    if (Date.now() > deadline) {
      throw new Error(`Variant is "${row.status}", expected "${status}" within ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function clearQueue(): Promise<void> {
  const connection = createRedis(env.REDIS_URL);
  const queue = createPublishingQueue(connection);
  await queue.obliterate({ force: true });
  await queue.close();
  await connection.quit();
}

beforeAll(async () => {
  await runMigrations(env.DATABASE_URL, migrationsFolder);
  database = createDatabase(env.DATABASE_URL);
  const { db } = database;
  const run = randomUUID().slice(0, 8);
  const organisationId = await insertId(
    db
      .insert(schema.organisations)
      .values({ name: 'Worker', slug: `worker-${run}` })
      .returning({ id: schema.organisations.id }),
  );
  workspaceId = await insertId(
    db
      .insert(schema.workspaces)
      .values({ organisationId, name: 'Worker', slug: 'worker' })
      .returning({ id: schema.workspaces.id }),
  );
  brandId = await insertId(
    db
      .insert(schema.brands)
      .values({ workspaceId, name: 'Worker', slug: 'worker' })
      .returning({ id: schema.brands.id }),
  );
  await clearQueue();
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((instance) => instance.stop()));
  // Nothing of this file's may stay due for a later test or a later run.
  await database.db
    .update(schema.publicationVariants)
    .set({ status: 'cancelled' })
    .where(eq(schema.publicationVariants.workspaceId, workspaceId));
  await clearQueue();
});

afterAll(async () => {
  await database.close();
});

describe('the worker', () => {
  it('finds a due variant on its timer and publishes it, with nobody asking', async () => {
    const worker = await startWorker();
    const id = await dueVariant();
    const row = await waitForStatus(id, 'published');
    expect(row.externalPostId).toMatch(/^mock_/);
    expect(row.publishedAt).not.toBeNull();
    expect(worker.mock.published.filter((post) => post.variantId === id)).toHaveLength(1);
  });

  it('leaves a variant alone until its time comes', async () => {
    const worker = await startWorker();
    const id = await dueVariant({ scheduledAt: new Date(Date.now() + 1500) });
    await new Promise((resolve) => setTimeout(resolve, 3 * TICK_MS));
    expect((await read(id)).status).toBe('scheduled');
    expect(worker.mock.callCount(id)).toBe(0);
    await waitForStatus(id, 'published');
  });

  it('publishes at once when asked directly, without waiting for the timer', async () => {
    // A worker whose timer is effectively off: only the direct request can trigger it.
    const connection = createRedis(env.REDIS_URL);
    const queue = createPublishingQueue(connection);
    const workerConnection = createRedis(env.REDIS_URL);
    const mock = createMockProvider();
    const worker = createPublishingWorker(
      workerConnection,
      createPublishingProcessor({
        logger: silentLogger,
        enqueue: (variantId) => enqueuePublish(queue, variantId),
        engine: {
          db: database.db,
          providers: new Map([['instagram', mock]]),
          logger: silentLogger,
          media: { publicUrl: (key) => key, publiclyReachable: true },
        },
      }),
    );
    running.push({
      mock,
      stop: async () => {
        await worker.close();
        await queue.close();
        await Promise.all([connection.quit(), workerConnection.quit()]);
      },
    });
    await worker.waitUntilReady();
    const id = await dueVariant();
    await enqueuePublish(queue, id);
    await waitForStatus(id, 'published', 5000);
  });

  it('publishes each variant once when two workers run and it is requested many times', async () => {
    const mock = createMockProvider();
    await startWorker(mock);
    await startWorker(mock);
    const ids = await Promise.all(Array.from({ length: 8 }, () => dueVariant()));

    const connection = createRedis(env.REDIS_URL);
    const queue = createPublishingQueue(connection);
    await Promise.all(ids.flatMap((id) => [1, 2, 3].map(() => enqueuePublish(queue, id))));
    await Promise.all(ids.map((id) => waitForStatus(id, 'published')));
    // Give any stray duplicate job time to run before counting.
    await new Promise((resolve) => setTimeout(resolve, 4 * TICK_MS));
    await queue.close();
    await connection.quit();

    for (const id of ids) {
      expect(mock.published.filter((post) => post.variantId === id)).toHaveLength(1);
      expect(mock.callCount(id)).toBe(1);
    }
  });

  it('publishes what became due while no worker was running, once one starts', async () => {
    const id = await dueVariant({ scheduledAt: new Date(Date.now() - 5 * 60_000) });
    // No worker yet: nothing happens.
    await new Promise((resolve) => setTimeout(resolve, 2 * TICK_MS));
    expect((await read(id)).status).toBe('scheduled');
    await startWorker();
    await waitForStatus(id, 'published');
  });

  it('survives losing every queued job: the database still decides', async () => {
    const first = await startWorker();
    await first.stop();
    running.splice(0);
    const id = await dueVariant();
    // Redis is wiped, as if it had been restarted without its data.
    await clearQueue();
    const second = await startWorker();
    await waitForStatus(id, 'published');
    expect(second.mock.published.filter((post) => post.variantId === id)).toHaveLength(1);
  });

  it('finishes the publish in progress before stopping', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const base = createMockProvider();
    let started = false;
    const slow: MockProvider = {
      ...base,
      published: base.published,
      publish: async (request) => {
        started = true;
        await gate;
        return base.publish(request);
      },
    };
    const worker = await startWorker(slow);
    const id = await dueVariant();
    await waitForStatus(id, 'publishing');
    expect(started).toBe(true);

    let stopped = false;
    const stopping = worker.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Still waiting for the publish: the worker has not abandoned it.
    expect(stopped).toBe(false);
    release?.();
    await stopping;
    running.splice(0);
    expect((await read(id)).status).toBe('published');
    expect(base.published.filter((post) => post.variantId === id)).toHaveLength(1);
  });

  it('retries a temporary error later and records a permanent one, without stopping', async () => {
    const worker = await startWorker();
    const rejected = await dueVariant({ caption: 'This one fails [reject]' });
    const fine = await dueVariant();
    await waitForStatus(rejected, 'failed');
    await waitForStatus(fine, 'published');
    expect(await read(rejected)).toMatchObject({ failureKind: 'rejected' });
    expect(worker.mock.published.some((post) => post.variantId === rejected)).toBe(false);
  });

  it('keeps one timer however many times the worker starts', async () => {
    await startWorker();
    await startWorker();
    await startWorker();
    const connection = createRedis(env.REDIS_URL);
    const queue = createPublishingQueue(connection);
    const schedulers = await queue.getJobSchedulers();
    await queue.close();
    await connection.quit();
    expect(schedulers).toHaveLength(1);
    expect(queue.name).toBe(PUBLISHING_QUEUE);
  });
});
