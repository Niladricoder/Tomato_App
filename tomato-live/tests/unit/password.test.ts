import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/lib/password.js';

describe('account password hashing', () => {
  it('verifies the original password without storing it as the hash', async () => {
    const password = 'correct-horse-battery-staple';
    const storedHash = await hashPassword(password);

    expect(storedHash).not.toContain(password);
    expect(await verifyPassword(password, storedHash)).toBe(true);
    expect(await verifyPassword('incorrect-password', storedHash)).toBe(false);
  });

  it('rejects malformed or unsupported password hashes', async () => {
    await expect(verifyPassword('any-password', 'plain-text')).resolves.toBe(false);
    await expect(verifyPassword('any-password', 'scrypt$bad$bad')).resolves.toBe(false);
  });
});
