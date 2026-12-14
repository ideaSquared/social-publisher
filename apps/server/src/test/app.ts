import type { Logger } from '@sp/config';
import type { Database } from '@sp/database';
import type { AppDeps } from '../app.js';
import { createAttemptLimiter } from '../auth/rate-limit.js';
import type { MediaStorage } from '../media/storage.js';

export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Storage that keeps files in memory, for tests. */
export function createMemoryStorage(): MediaStorage & { readonly files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  return {
    kind: 'local',
    publiclyReachable: false,
    files,
    put: async (key, bytes) => {
      files.set(key, bytes);
    },
    delete: async (key) => {
      files.delete(key);
    },
    publicUrl: (key) => `https://media.test/${key}`,
  };
}

/** Working defaults for every dependency of the app. Override what a test cares about. */
export function testAppDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  return {
    logger: silentLogger,
    // Tests that reach the database pass a real one.
    db: {} as Database,
    loginLimiter: createAttemptLimiter({ maxFailures: 10, windowMs: 60_000 }),
    storage: createMemoryStorage(),
    enqueuePublish: async () => undefined,
    secureCookies: false,
    trustProxyHops: 0,
    pingDatabase: async () => true,
    pingRedis: async () => true,
    pingWorker: async () => ({ pong: true, processedAt: '2026-01-01T00:00:00.000Z' }),
    ...overrides,
  };
}

/** The smallest valid JPEG header set that declares the given size. Not a viewable image. */
export function fakeJpeg(width: number, height: number): Buffer {
  const sof = Buffer.from([
    0xff,
    0xc0,
    0x00,
    0x0b,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    0x00,
  ]);
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
}
