export type CheckStatus = 'ok' | 'failed';

export interface SystemStatus {
  readonly api: CheckStatus;
  readonly database: CheckStatus;
  readonly redis: CheckStatus;
  readonly worker: CheckStatus;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readCheck(checks: unknown, name: string): CheckStatus {
  return isRecord(checks) && checks[name] === 'ok' ? 'ok' : 'failed';
}

/** Asks the API about itself, its dependencies and the worker. Never throws. */
export async function fetchSystemStatus(signal?: AbortSignal): Promise<SystemStatus> {
  const init = signal === undefined ? {} : { signal };
  try {
    const [ready, worker] = await Promise.all([
      fetch('/api/v1/health/ready', init),
      fetch('/api/v1/health/worker', { ...init, method: 'POST' }),
    ]);
    const body: unknown = await ready.json();
    const checks = isRecord(body) ? body['checks'] : undefined;
    return {
      api: 'ok',
      database: readCheck(checks, 'database'),
      redis: readCheck(checks, 'redis'),
      worker: worker.ok ? 'ok' : 'failed',
    };
  } catch {
    return { api: 'failed', database: 'failed', redis: 'failed', worker: 'failed' };
  }
}
