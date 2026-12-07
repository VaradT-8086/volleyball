import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import { BCRYPT_COST, burnPasswordCheck, hashPassword, verifyPassword } from '../../server/auth/password.js';

test('hashes with bcrypt cost 12 and verifies', async () => {
  const hash = await hashPassword('correct horse');
  assert.notEqual(hash, 'correct horse');
  assert.equal(BCRYPT_COST, 12);
  assert.equal(bcrypt.getRounds(hash), 12);
  assert.equal(await verifyPassword('correct horse', hash), true);
  assert.equal(await verifyPassword('wrong horse', hash), false);
});

test('the same password hashes differently each time (salted)', async () => {
  const [a, b] = await Promise.all([hashPassword('password1'), hashPassword('password1')]);
  assert.notEqual(a, b);
});

test('burnPasswordCheck always fails', async () => {
  assert.equal(await burnPasswordCheck('anything'), false);
});
