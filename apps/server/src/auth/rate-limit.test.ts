import { describe, expect, it } from 'vitest';
import { createAttemptLimiter } from './rate-limit.js';

describe('createAttemptLimiter', () => {
  const options = { maxFailures: 3, windowMs: 60_000 };

  it('allows attempts below the limit', () => {
    const limiter = createAttemptLimiter(options);
    limiter.recordFailure('a', 0);
    limiter.recordFailure('a', 1000);
    expect(limiter.retryAfterSeconds('a', 2000)).toBe(0);
  });

  it('blocks at the limit and says how long to wait', () => {
    const limiter = createAttemptLimiter(options);
    for (const time of [0, 1000, 2000]) limiter.recordFailure('a', time);
    expect(limiter.retryAfterSeconds('a', 3000)).toBe(57);
  });

  it('allows attempts again once the window has passed', () => {
    const limiter = createAttemptLimiter(options);
    for (const time of [0, 1000, 2000]) limiter.recordFailure('a', time);
    expect(limiter.retryAfterSeconds('a', 60_001)).toBe(0);
  });

  it('counts each key separately', () => {
    const limiter = createAttemptLimiter(options);
    for (const time of [0, 1, 2]) limiter.recordFailure('a', time);
    expect(limiter.retryAfterSeconds('b', 3)).toBe(0);
  });

  it('forgets a key on reset', () => {
    const limiter = createAttemptLimiter(options);
    for (const time of [0, 1, 2]) limiter.recordFailure('a', time);
    limiter.reset('a');
    expect(limiter.retryAfterSeconds('a', 3)).toBe(0);
  });

  it('stops tracking the oldest key when full', () => {
    const limiter = createAttemptLimiter({ ...options, maxKeys: 2 });
    for (const time of [0, 1, 2]) limiter.recordFailure('a', time);
    limiter.recordFailure('b', 3);
    limiter.recordFailure('c', 4);
    expect(limiter.retryAfterSeconds('a', 5)).toBe(0);
  });
});
