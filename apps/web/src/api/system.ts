export type CheckStatus = 'ok' | 'failed';

export interface SystemStatus {
  readonly api: CheckStatus;
  readonly database: CheckStatus;
  /** Whether the app has a wake-up pending to publish the next post. */
  readonly scheduler: CheckStatus;
  /** Whether the Meta app ID, configuration ID and app secret are all set. Nothing more is shown. */
  readonly metaConfigured: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readCheck(checks: unknown, name: string): CheckStatus {
  return isRecord(checks) && checks[name] === 'ok' ? 'ok' : 'failed';
}

/** Asks the API about itself, its database and its scheduler. Never throws. */
export async function fetchSystemStatus(signal?: AbortSignal): Promise<SystemStatus> {
  try {
    const ready = await fetch('/api/v1/health/ready', signal === undefined ? {} : { signal });
    const body: unknown = await ready.json();
    const checks = isRecord(body) ? body['checks'] : undefined;
    return {
      api: 'ok',
      database: readCheck(checks, 'database'),
      scheduler: readCheck(checks, 'scheduler'),
      metaConfigured:
        isRecord(body) && isRecord(body['meta']) && body['meta']['configured'] === true,
    };
  } catch {
    return { api: 'failed', database: 'failed', scheduler: 'failed', metaConfigured: false };
  }
}
