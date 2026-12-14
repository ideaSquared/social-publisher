import { createLogger, loadServerEnv, r2ConfigFrom } from '@sp/config';
import { createDatabase } from '@sp/database';
import {
  PING_JOB,
  createPublishingQueue,
  createRedis,
  createSystemQueue,
  createSystemQueueEvents,
  enqueuePublish,
} from '@sp/queue';
import { createApp } from './app.js';
import { createAttemptLimiter } from './auth/rate-limit.js';
import { createLocalStorage, createR2Storage } from './media/storage.js';

const logger = createLogger('server');

function main(): void {
  const env = loadServerEnv();
  const r2 = r2ConfigFrom(env);
  const storage = r2 === undefined ? createLocalStorage(env.MEDIA_DIR) : createR2Storage(r2);
  if (r2 === undefined) {
    logger.warn('R2 is not configured. Images are stored on this server and cannot be published.', {
      directory: env.MEDIA_DIR,
    });
  }
  const database = createDatabase(env.DATABASE_URL);
  const queueConnection = createRedis(env.REDIS_URL);
  const eventsConnection = createRedis(env.REDIS_URL);
  const systemQueue = createSystemQueue(queueConnection);
  const systemEvents = createSystemQueueEvents(eventsConnection);
  const publishingConnection = createRedis(env.REDIS_URL);
  const publishingQueue = createPublishingQueue(publishingConnection);
  publishingQueue.on('error', (error) =>
    logger.error('Redis error', { source: 'publishing queue', error }),
  );
  systemQueue.on('error', (error) => logger.error('Redis error', { source: 'queue', error }));
  systemEvents.on('error', (error) =>
    logger.error('Redis error', { source: 'queue events', error }),
  );

  const app = createApp({
    logger,
    db: database.db,
    loginLimiter: createAttemptLimiter({ maxFailures: 10, windowMs: 15 * 60 * 1000 }),
    secureCookies:
      env.SESSION_COOKIE_SECURE === undefined
        ? env.NODE_ENV === 'production'
        : env.SESSION_COOKIE_SECURE === 'true',
    trustProxyHops: env.TRUST_PROXY_HOPS,
    storage,
    enqueuePublish: (variantId) => enqueuePublish(publishingQueue, variantId),
    localMediaDir: r2 === undefined ? env.MEDIA_DIR : undefined,
    mediaOrigin: r2 === undefined ? undefined : new URL(r2.publicBaseUrl).origin,
    webDistDir: env.WEB_DIST_DIR,
    pingDatabase: () => database.ping(),
    pingRedis: async () => {
      try {
        return (await queueConnection.ping()) === 'PONG';
      } catch {
        return false;
      }
    },
    pingWorker: async (timeoutMs) => {
      const job = await systemQueue.add(PING_JOB, { requestedAt: new Date().toISOString() });
      try {
        return await job.waitUntilFinished(systemEvents, timeoutMs);
      } catch (error) {
        // Nobody is waiting for this answer any more, so do not leave it for a later worker.
        await job.remove().catch(() => undefined);
        throw error;
      }
    },
  });

  const server = app.listen(env.PORT, () => logger.info('Server listening', { port: env.PORT }));

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.info('Shutting down', { signal });
    server.close(() => {
      Promise.all([
        systemQueue.close(),
        systemEvents.close(),
        publishingQueue.close(),
        database.close(),
      ])
        .then(() =>
          Promise.all([
            queueConnection.quit(),
            eventsConnection.quit(),
            publishingConnection.quit(),
          ]),
        )
        .then(() => logger.info('Stopped'))
        .catch((error: unknown) => {
          logger.error('Shutdown failed', { error });
          process.exitCode = 1;
        });
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

try {
  main();
} catch (error) {
  logger.error('Server failed to start', { error });
  process.exitCode = 1;
}
