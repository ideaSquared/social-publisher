/**
 * Counts failed sign-in attempts per key in memory. One server process runs this app,
 * so shared storage is not needed; a restart clearing the counts is acceptable.
 */
export interface AttemptLimiter {
  /** Seconds until another attempt is allowed, or 0 when one is allowed now. */
  retryAfterSeconds(key: string, now?: number): number;
  recordFailure(key: string, now?: number): void;
  reset(key: string): void;
}

export interface AttemptLimiterOptions {
  readonly maxFailures: number;
  readonly windowMs: number;
  /** Cap on tracked keys, so a flood of distinct keys cannot grow memory without bound. */
  readonly maxKeys?: number;
}

export function createAttemptLimiter(options: AttemptLimiterOptions): AttemptLimiter {
  const { maxFailures, windowMs, maxKeys = 10_000 } = options;
  const failures = new Map<string, number[]>();

  const recent = (key: string, now: number): number[] => {
    const kept = (failures.get(key) ?? []).filter((time) => now - time < windowMs);
    if (kept.length === 0) failures.delete(key);
    else failures.set(key, kept);
    return kept;
  };

  return {
    retryAfterSeconds(key, now = Date.now()) {
      const kept = recent(key, now);
      if (kept.length < maxFailures) return 0;
      const oldest = kept[kept.length - maxFailures] ?? now;
      return Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    },
    recordFailure(key, now = Date.now()) {
      if (!failures.has(key) && failures.size >= maxKeys) {
        const oldestKey = failures.keys().next().value;
        if (oldestKey !== undefined) failures.delete(oldestKey);
      }
      failures.set(key, [...recent(key, now), now]);
    },
    reset(key) {
      failures.delete(key);
    },
  };
}
