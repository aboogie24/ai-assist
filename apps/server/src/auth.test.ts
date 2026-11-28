import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLimiter, hashPassword, hashToken, newSessionToken, verifyPassword } from './auth.ts';

test('password hash verifies only the right password', async () => {
  const stored = await hashPassword('correct horse battery');
  assert.ok(stored.startsWith('scrypt:'));
  assert.equal(await verifyPassword('correct horse battery', stored), true);
  assert.equal(await verifyPassword('wrong horse battery', stored), false);
  assert.equal(await verifyPassword('anything', 'not-a-hash'), false);
});

test('same password hashes differently each time', async () => {
  assert.notEqual(await hashPassword('same-password-1'), await hashPassword('same-password-1'));
});

test('session tokens are unique and hash deterministically', () => {
  const a = newSessionToken();
  assert.notEqual(a, newSessionToken());
  assert.equal(hashToken(a), hashToken(a));
  assert.notEqual(hashToken(a), a);
});

test('limiter blocks after max attempts and resets after the window', () => {
  const l = createLimiter(2, 1000);
  assert.equal(l.allow('ip', 0), true);
  assert.equal(l.allow('ip', 1), true);
  assert.equal(l.allow('ip', 2), false);
  assert.equal(l.allow('other', 2), true);
  assert.equal(l.allow('ip', 1001), true);
});
