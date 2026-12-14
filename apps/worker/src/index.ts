import { createLogger, loadWorkerEnv, r2ConfigFrom } from '@sp/config';
import type { Platform } from '@sp/contracts';
import { createDatabase } from '@sp/database';
import { createMockProvider } from '@sp/publishing';
import type { SocialProvider } from '@sp/publishing';
import {
  createPublishingQueue,
  createPublishingWorker,
  createRedis,
  createSystemWorker,
  enqueuePublish,
  ensureTickSchedule,
} from '@sp/queue';
import { createPublishingProcessor, processSystemJob } from './processors.js';

const logger = createLogger('worker');

async function main(): Promise<void> {
  const env = loadWorkerEnv();
  const r2 = r2ConfigFrom(env);
  const database = createDatabase(env.DATABASE_URL);

  // Each BullMQ object needs its own connection.
  const connections = [0, 1, 2].map(() => createRedis(env.REDIS_URL));
  const [systemConnection, queueConnection, workerConnection] = connections;
  if (!systemConnection || !queueConnection || !workerConnection) {
    throw new Error('Redis connections were not created');
  }

  const providers = new Map<Platform, SocialProvider>();
  if (env.MOCK_PUBLISHING === 'true') {
    providers.set('instagram', createMockProvider('instagram'));
    logger.warn('MOCK_PUBLISHING is on. Posts go to a stand-in platform, not to real accounts.');
  }

  const publishingQueue = createPublishingQueue(queueConnection);
  const processor = createPublishingProcessor({
    logger,
    enqueue: (variantId) => enqueuePublish(publishingQueue, variantId),
    engine: {
      db: database.db,
      providers,
      logger,
      media:
        r2 === undefined
          ? { publicUrl: (key) => `/media/${key}`, publiclyReachable: false }
          : { publicUrl: (key) => `${r2.publicBaseUrl}/${key}`, publiclyReachable: true },
    },
  });

  const systemWorker = createSystemWorker(systemConnection, processSystemJob);
  const publishingWorker = createPublishingWorker(workerConnection, processor);
  await ensureTickSchedule(publishingQueue, env.PUBLISH_TICK_SECONDS * 1000);

  for (const worker of [systemWorker, publishingWorker]) {
    worker.on('ready', () => logger.info('Worker ready', { queue: worker.name }));
    worker.on('failed', (job, error) =>
      logger.error('Job failed', { queue: worker.name, jobId: job?.id, name: job?.name, error }),
    );
    worker.on('error', (error) => logger.error('Worker error', { queue: worker.name, error }));
  }
  publishingQueue.on('error', (error) => logger.error('Queue error', { error }));

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.info('Shutting down', { signal });
    // close() waits for jobs in progress, so a restart does not cut a publish in half.
    Promise.all([systemWorker.close(), publishingWorker.close()])
      .then(() => publishingQueue.close())
      .then(() => Promise.all(connections.map((connection) => connection.quit())))
      .then(() => database.close())
      .then(() => logger.info('Stopped'))
      .catch((error: unknown) => {
        logger.error('Shutdown failed', { error });
        process.exitCode = 1;
      });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  logger.error('Worker failed to start', { error });
  process.exitCode = 1;
});
