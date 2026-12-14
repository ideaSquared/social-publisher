import { describe, expect, it } from 'vitest';
import { EnvError, loadServerEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgres://user:secret-password@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('loadServerEnv', () => {
  it('applies defaults', () => {
    const env = loadServerEnv(valid);
    expect(env.PORT).toBe(3000);
    expect(env.NODE_ENV).toBe('development');
    expect(env.WEB_DIST_DIR).toBeUndefined();
  });

  it('coerces PORT to a number', () => {
    expect(loadServerEnv({ ...valid, PORT: '8080' }).PORT).toBe(8080);
  });

  it('names the missing variable', () => {
    expect(() => loadServerEnv({ REDIS_URL: valid.REDIS_URL })).toThrow(/DATABASE_URL/);
  });

  it('does not leak values in the error', () => {
    try {
      loadServerEnv({ ...valid, PORT: 'not-a-port-secret' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      expect((error as Error).message).not.toContain('not-a-port-secret');
      expect((error as Error).message).not.toContain('secret-password');
    }
  });
});
