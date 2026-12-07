import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as server from '../../server/auth/validators.js';
import * as client from '../../public/js/shared/authRules.js';

test('client account rules match the server rules', () => {
  for (const name of ['USERNAME_MIN', 'USERNAME_MAX', 'PASSWORD_MIN', 'PASSWORD_MAX_BYTES']) {
    assert.equal(client[name], server[name], name);
  }
  assert.equal(client.USERNAME_PATTERN.source, server.USERNAME_PATTERN.source);
  assert.equal(client.USERNAME_PATTERN.flags, server.USERNAME_PATTERN.flags);
});

test('client checks agree with the server on sample inputs', () => {
  const names = ['ab', 'abc', 'a'.repeat(16), 'a'.repeat(17), 'bob smith', 'bób', 'Bob_1'];
  for (const n of names) assert.equal(client.usernameProblem(n) === null, server.validateUsername(n), n);
  const passwords = ['1234567', '12345678', 'x'.repeat(72), 'x'.repeat(73), '€'.repeat(24), '€'.repeat(25)];
  for (const p of passwords) assert.equal(client.passwordProblem(p) === null, server.validatePassword(p), p);
});

test('the change-password form checks', () => {
  const ok = { current: 'old password', next: 'new password', confirm: 'new password' };
  assert.equal(client.passwordChangeProblem(ok), null);
  assert.match(client.passwordChangeProblem({ ...ok, current: '' }), /current password/);
  assert.match(client.passwordChangeProblem({ ...ok, next: 'short', confirm: 'short' }), /^New password must be at least 8/);
  assert.match(client.passwordChangeProblem({ ...ok, confirm: 'other password' }), /do not match/);
  assert.match(client.passwordChangeProblem({ ...ok, next: ok.current, confirm: ok.current }), /different/);
});
