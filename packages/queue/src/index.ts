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
