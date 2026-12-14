import type { SystemProcessor } from '@sp/queue';

/** Answers a ping job. Exists so a deployment can prove the worker consumes the queue. */
export const processSystemJob: SystemProcessor = async () => ({
  pong: true,
  processedAt: new Date().toISOString(),
});
