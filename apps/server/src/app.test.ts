import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { Logger } from '@sp/config';
import { createApp } from './app.js';
import type { AppDeps } from './app.js';

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function buildApp(overrides: Partial<AppDeps> = {}) {
  return createApp({
    logger: silentLogger,
    pingDatabase: async () => true,
    pingRedis: async () => true,
    pingWorker: async () => ({ pong: true, processedAt: '2026-01-01T00:00:00.000Z' }),
    ...overrides,
  });
}

describe('health routes', () => {
  it('answers liveness without touching dependencies', async () => {
    const app = buildApp({
      pingDatabase: async () => {
        throw new Error('must not be called');
      },
    });
    const response = await request(app).get('/api/v1/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('reports ready when the database and Redis answer', async () => {
    const response = await request(buildApp()).get('/api/v1/health/ready');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });

  it('reports 503 and names the failed dependency', async () => {
    const response = await request(buildApp({ pingRedis: async () => false })).get(
      '/api/v1/health/ready',
    );
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: 'failed',
      checks: { database: 'ok', redis: 'failed' },
    });
  });

  it('returns the worker answer for a ping job', async () => {
    const response = await request(buildApp()).post('/api/v1/health/worker');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: 'ok',
      job: 'ping',
      processedAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('returns 503 when no worker answers', async () => {
    const app = buildApp({
      pingWorker: async () => {
        throw new Error('timed out');
      },
    });
    const response = await request(app).post('/api/v1/health/worker');
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('worker_unavailable');
  });
});

describe('fallbacks', () => {
  it('returns a JSON 404 for unknown API routes', async () => {
    const response = await request(buildApp()).get('/api/v1/nope');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('not_found');
  });

  it('does not advertise the framework', async () => {
    const response = await request(buildApp()).get('/api/v1/health');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });
});
