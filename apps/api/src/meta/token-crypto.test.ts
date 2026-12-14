import { describe, expect, it } from 'vitest';
import { decryptToken, encryptToken } from './token-crypto.js';

const SECRET = 'a-test-app-secret-that-is-not-real';

describe('token encryption', () => {
  it('round-trips a token', async () => {
    const stored = await encryptToken('EAAB-token-value', SECRET, 'row-1');
    expect(await decryptToken(stored, SECRET, 'row-1')).toBe('EAAB-token-value');
  });

  it('does not contain the token and differs each time', async () => {
    const first = await encryptToken('EAAB-token-value', SECRET, 'row-1');
    const second = await encryptToken('EAAB-token-value', SECRET, 'row-1');
    expect(first).not.toContain('EAAB');
    expect(first).not.toBe(second);
    expect(first.startsWith('v1.')).toBe(true);
  });

  it('fails with another app secret, which is what rotating the secret does', async () => {
    const stored = await encryptToken('EAAB-token-value', SECRET, 'row-1');
    await expect(decryptToken(stored, 'another-secret', 'row-1')).rejects.toThrow();
  });

  it('fails when copied to another row', async () => {
    const stored = await encryptToken('EAAB-token-value', SECRET, 'row-1');
    await expect(decryptToken(stored, SECRET, 'row-2')).rejects.toThrow();
  });

  it('fails when damaged or in an unknown format', async () => {
    const stored = await encryptToken('EAAB-token-value', SECRET, 'row-1');
    const [version, iv, body] = stored.split('.');
    const flipped = `${version}.${iv}.${body?.slice(0, -2)}AA`;
    await expect(decryptToken(flipped, SECRET, 'row-1')).rejects.toThrow();
    await expect(decryptToken('plain-text', SECRET, 'row-1')).rejects.toThrow();
  });

  it('refuses an empty secret', async () => {
    await expect(encryptToken('x', '', 'row-1')).rejects.toThrow();
  });
});
