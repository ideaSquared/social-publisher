import { describe, expect, it } from 'vitest';
import { decryptWebhook, encryptWebhook, webhookSecret } from './webhook-crypto.js';
import { encryptToken } from '../meta/token-crypto.js';

const SECRET = 'a-test-secret-that-is-not-real';
const ADDRESS = 'https://discord.com/api/webhooks/123456789012345678/TOKEN-VALUE-0123456789abcdef';

describe('webhook encryption', () => {
  it('round-trips and hides the address', async () => {
    const stored = await encryptWebhook(ADDRESS, SECRET, 'account-1');
    expect(stored).not.toContain('TOKEN-VALUE');
    expect(stored).not.toContain('discord');
    expect(await decryptWebhook(stored, SECRET, 'account-1')).toBe(ADDRESS);
  });

  it('differs each time', async () => {
    expect(await encryptWebhook(ADDRESS, SECRET, 'a')).not.toBe(
      await encryptWebhook(ADDRESS, SECRET, 'a'),
    );
  });

  it('fails with another secret, another account, or damage', async () => {
    const stored = await encryptWebhook(ADDRESS, SECRET, 'account-1');
    await expect(decryptWebhook(stored, 'other', 'account-1')).rejects.toThrow();
    await expect(decryptWebhook(stored, SECRET, 'account-2')).rejects.toThrow();
    await expect(decryptWebhook('v1.x', SECRET, 'account-1')).rejects.toThrow();
    await expect(decryptWebhook(`${stored}x`, SECRET, 'account-1')).rejects.toThrow();
  });

  it('does not share a key with Meta tokens made from the same secret', async () => {
    const meta = await encryptToken(ADDRESS, SECRET, 'account-1');
    await expect(decryptWebhook(meta, SECRET, 'account-1')).rejects.toThrow();
  });

  it('takes the app secret first, then the Meta secret', () => {
    expect(webhookSecret({ appEncryptionSecret: 'a', metaAppSecret: 'm' })).toBe('a');
    expect(webhookSecret({ metaAppSecret: 'm' })).toBe('m');
    expect(webhookSecret({ appEncryptionSecret: '', metaAppSecret: 'm' })).toBe('m');
    expect(webhookSecret({})).toBeUndefined();
  });
});
