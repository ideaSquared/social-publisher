import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StorageError, createLocalStorage, createR2Storage } from './storage.js';

const KEY = '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.jpg';

describe('local storage', () => {
  let directory: string;
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'sp-media-'));
  });
  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('stores, addresses and deletes a file', async () => {
    const storage = createLocalStorage(directory);
    await storage.put(KEY, Buffer.from('bytes'), 'image/jpeg');
    expect((await readFile(path.join(directory, KEY))).toString()).toBe('bytes');
    expect(storage.publicUrl(KEY)).toBe(`/media/${KEY}`);
    await storage.delete(KEY);
    await expect(readFile(path.join(directory, KEY))).rejects.toThrow();
  });

  it.each(['../escape.jpg', '/etc/passwd', 'a/../../b.jpg', 'a/b.png', 'a/b/c.jpg', 'A/B.jpg'])(
    'refuses the unsafe key %j',
    async (key) => {
      const storage = createLocalStorage(directory);
      await expect(storage.put(key, Buffer.from('x'), 'image/jpeg')).rejects.toThrow();
      expect(() => storage.publicUrl(key)).toThrow();
    },
  );
});

describe('R2 storage', () => {
  const config = {
    accountId: 'acct123',
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'example-secret-key',
    bucket: 'media-bucket',
    publicBaseUrl: 'https://media.example.com',
  };

  it('sends a signed PUT to the bucket and never puts the secret in the request', async () => {
    const calls: Request[] = [];
    const storage = createR2Storage(config, async (input) => {
      calls.push(input as Request);
      return new Response(null, { status: 200 });
    });
    await storage.put(KEY, Buffer.from('bytes'), 'image/jpeg');
    const request = calls[0];
    expect(request?.method).toBe('PUT');
    expect(request?.url).toBe(`https://acct123.r2.cloudflarestorage.com/media-bucket/${KEY}`);
    expect(request?.headers.get('content-type')).toBe('image/jpeg');
    expect(request?.headers.get('authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//,
    );
    const headers = JSON.stringify([...(request?.headers.entries() ?? [])]);
    expect(headers).not.toContain('example-secret-key');
  });

  it('builds the public address from the public base URL', () => {
    expect(createR2Storage(config).publicUrl(KEY)).toBe(`https://media.example.com/${KEY}`);
  });

  it('raises an error that carries the status but no credentials when an upload is refused', async () => {
    const storage = createR2Storage(config, async () => new Response('denied', { status: 403 }));
    const error = await storage.put(KEY, Buffer.from('x'), 'image/jpeg').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StorageError);
    expect(String(error)).toContain('403');
    expect(String(error)).not.toContain('example-secret-key');
  });

  it('treats deleting a missing object as done', async () => {
    const storage = createR2Storage(config, async () => new Response(null, { status: 404 }));
    await expect(storage.delete(KEY)).resolves.toBeUndefined();
  });
});
