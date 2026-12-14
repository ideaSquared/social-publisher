import { Router } from 'express';
import { PING_JOB } from '@sp/queue';
import type { PingJobResult } from '@sp/queue';

export interface HealthDeps {
  readonly pingDatabase: () => Promise<boolean>;
  readonly pingRedis: () => Promise<boolean>;
  /** Sends a ping job through the queue and resolves with the worker's answer. */
  readonly pingWorker: (timeoutMs: number) => Promise<PingJobResult>;
}

const WORKER_PING_TIMEOUT_MS = 5000;

type CheckStatus = 'ok' | 'failed';
const toStatus = (ok: boolean): CheckStatus => (ok ? 'ok' : 'failed');

export function healthRouter(deps: HealthDeps): Router {
  const router = Router();

  // Liveness: the process answers. Used by the container health check.
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Readiness: the things this process depends on answer too.
  router.get('/health/ready', async (_req, res) => {
    const [database, redis] = await Promise.all([deps.pingDatabase(), deps.pingRedis()]);
    const ok = database && redis;
    res.status(ok ? 200 : 503).json({
      status: toStatus(ok),
      checks: { database: toStatus(database), redis: toStatus(redis) },
    });
  });

  // Round trip through the queue: proves a worker is consuming jobs.
  router.post('/health/worker', async (_req, res) => {
    try {
      const result = await deps.pingWorker(WORKER_PING_TIMEOUT_MS);
      res.json({ status: 'ok', job: PING_JOB, processedAt: result.processedAt });
    } catch {
      res.status(503).json({
        status: 'failed',
        error: { code: 'worker_unavailable', message: 'No worker answered in time.' },
      });
    }
  });

  return router;
}
