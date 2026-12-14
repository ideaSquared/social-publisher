import { createLogger, loadBaseEnv } from '@sp/config';
import { createRedis, createSystemWorker } from '@sp/queue';
import { processSystemJob } from './processors.js';

const logger = createLogger('worker');

function main(): void {
  const env = loadBaseEnv();
  const connection = createRedis(env.REDIS_URL);
  const worker = createSystemWorker(connection, processSystemJob);

  worker.on('ready', () => logger.info('Worker ready', { queue: worker.name }));
  worker.on('completed', (job) => logger.info('Job completed', { jobId: job.id, name: job.name }));
  worker.on('failed', (job, error) =>
    logger.error('Job failed', { jobId: job?.id, name: job?.name, error }),
  );
  worker.on('error', (error) => logger.error('Worker error', { error }));

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.info('Shutting down', { signal });
    // close() waits for the job in progress, so a restart never abandons a job midway.
    worker
      .close()
      .then(() => connection.quit())
      .then(() => logger.info('Stopped'))
      .catch((error: unknown) => {
        logger.error('Shutdown failed', { error });
        process.exitCode = 1;
      });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

try {
  main();
} catch (error) {
  logger.error('Worker failed to start', { error });
  process.exitCode = 1;
}
