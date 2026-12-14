import { Queue, QueueEvents, Worker } from 'bullmq';
import type { Processor } from 'bullmq';
import { Redis } from 'ioredis';

export type { Redis } from 'ioredis';

/** Queue for operational jobs that prove the worker is alive. Publishing gets its own queue. */
export const SYSTEM_QUEUE = 'system';
export const PING_JOB = 'ping';

export interface PingJobData {
  readonly requestedAt: string;
}

export interface PingJobResult {
  readonly pong: true;
  readonly processedAt: string;
}

export type SystemQueue = Queue<PingJobData, PingJobResult, typeof PING_JOB>;
export type SystemProcessor = Processor<PingJobData, PingJobResult, typeof PING_JOB>;

/**
 * BullMQ blocks on Redis commands, so its connections must not give up after a fixed
 * number of retries. Each Queue, Worker and QueueEvents needs its own connection.
 */
export function createRedis(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null });
}

export function createSystemQueue(connection: Redis): SystemQueue {
  return new Queue<PingJobData, PingJobResult, typeof PING_JOB>(SYSTEM_QUEUE, {
    connection,
    defaultJobOptions: {
      removeOnComplete: { age: 3600, count: 100 },
      removeOnFail: { age: 24 * 3600 },
    },
  });
}

export function createSystemQueueEvents(connection: Redis): QueueEvents {
  return new QueueEvents(SYSTEM_QUEUE, { connection });
}

export function createSystemWorker(
  connection: Redis,
  processor: SystemProcessor,
): Worker<PingJobData, PingJobResult, typeof PING_JOB> {
  return new Worker<PingJobData, PingJobResult, typeof PING_JOB>(SYSTEM_QUEUE, processor, {
    connection,
  });
}

// ---------- Publishing ----------

/**
 * The publishing queue carries two kinds of job. Neither holds any state that matters:
 * the database decides what is due and who may publish it. Losing every job in Redis
 * delays publishing by one tick and nothing more.
 */
export const PUBLISHING_QUEUE = 'publishing';
/** Runs on a timer. Looks in the database for what is due and adds a publish job for each. */
export const TICK_JOB = 'tick';
/** Publishes one variant, if the database says it is still due. */
export const PUBLISH_JOB = 'publish';

export interface PublishJobData {
  readonly variantId?: string;
}

export type PublishingJobName = typeof TICK_JOB | typeof PUBLISH_JOB;
export type PublishingQueue = Queue<PublishJobData, unknown, PublishingJobName>;
export type PublishingProcessor = Processor<PublishJobData, unknown, PublishingJobName>;

export function createPublishingQueue(connection: Redis): PublishingQueue {
  return new Queue<PublishJobData, unknown, PublishingJobName>(PUBLISHING_QUEUE, { connection });
}

/**
 * Asks for a variant to be published now. Safe to call any number of times: while a job
 * for the variant is waiting or running, further requests for it are ignored, and the
 * worker checks the database before publishing anyway.
 */
export async function enqueuePublish(queue: PublishingQueue, variantId: string): Promise<void> {
  await queue.add(
    PUBLISH_JOB,
    { variantId },
    {
      jobId: `variant-${variantId}`,
      // Retries are decided from the database, not by the queue.
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: true,
    },
  );
}

/** Makes sure the tick runs on its timer. Safe to call on every start. */
export async function ensureTickSchedule(queue: PublishingQueue, everyMs: number): Promise<void> {
  await queue.upsertJobScheduler(
    TICK_JOB,
    { every: everyMs },
    { name: TICK_JOB, data: {}, opts: { removeOnComplete: true, removeOnFail: { count: 20 } } },
  );
}

export function createPublishingWorker(
  connection: Redis,
  processor: PublishingProcessor,
  concurrency = 5,
): Worker<PublishJobData, unknown, PublishingJobName> {
  return new Worker<PublishJobData, unknown, PublishingJobName>(PUBLISHING_QUEUE, processor, {
    connection,
    concurrency,
  });
}
