import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './passwords.js';

describe('passwords', () => {
  it('verifies the password it hashed', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
  });

  it('rejects a different password', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(await verifyPassword('correct horse batterx', hash)).toBe(false);
  });

  it('salts: the same password hashes differently each time', async () => {
    expect(await hashPassword('same password here')).not.toBe(
      await hashPassword('same password here'),
    );
  });

  it('never stores the password itself', async () => {
    expect(await hashPassword('plain-text-secret')).not.toContain('plain-text-secret');
  });

  it.each([
    ['empty', ''],
    ['wrong scheme', 'bcrypt$1$2$3$c2FsdA$aGFzaA'],
    ['missing parts', 'scrypt$32768$8$1$c2FsdA'],
    ['oversized work factor', `scrypt$${2 ** 30}$8$1$c2FsdA$aGFzaA`],
    ['work factor not a power of two', 'scrypt$1000$8$1$c2FsdA$aGFzaA'],
  ])('treats a malformed stored hash (%s) as no match', async (_label, stored) => {
    expect(await verifyPassword('anything', stored)).toBe(false);
  });
});
