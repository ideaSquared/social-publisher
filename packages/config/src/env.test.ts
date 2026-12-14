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

describe('r2ConfigFrom', () => {
  const r2 = {
    R2_ACCOUNT_ID: 'abc123',
    R2_ACCESS_KEY_ID: 'key-id',
    R2_SECRET_ACCESS_KEY: 'very-secret-value',
    R2_BUCKET: 'media',
    R2_PUBLIC_BASE_URL: 'https://media.example.com/',
  };

  it('is undefined when no R2 setting is present, including empty strings', async () => {
    const { r2ConfigFrom } = await import('./env.js');
    expect(r2ConfigFrom(loadServerEnv(valid))).toBeUndefined();
    expect(
      r2ConfigFrom(loadServerEnv({ ...valid, R2_BUCKET: '', R2_ACCOUNT_ID: ' ' })),
    ).toBeUndefined();
  });

  it('returns the settings, without a trailing slash on the public address', async () => {
    const { r2ConfigFrom } = await import('./env.js');
    expect(r2ConfigFrom(loadServerEnv({ ...valid, ...r2 }))).toEqual({
      accountId: 'abc123',
      accessKeyId: 'key-id',
      secretAccessKey: 'very-secret-value',
      bucket: 'media',
      publicBaseUrl: 'https://media.example.com',
    });
  });

  it('names what is missing when only some settings are present, without leaking values', async () => {
    const { r2ConfigFrom } = await import('./env.js');
    const partial: Record<string, string> = { ...r2 };
    delete partial['R2_BUCKET'];
    try {
      r2ConfigFrom(loadServerEnv({ ...valid, ...partial }));
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).toContain('R2_BUCKET');
      expect((error as Error).message).not.toContain('very-secret-value');
    }
  });
});
