import { describe, expect, it } from 'vitest';
import { processSystemJob } from './processors.js';

describe('processSystemJob', () => {
  it('answers a ping with the time it was processed', async () => {
    const before = Date.now();
    // The processor ignores the job, so a bare object stands in for one.
    const result = await processSystemJob({} as Parameters<typeof processSystemJob>[0]);
    expect(result.pong).toBe(true);
    expect(Date.parse(result.processedAt)).toBeGreaterThanOrEqual(before);
  });
});
