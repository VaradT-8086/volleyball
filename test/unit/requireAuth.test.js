import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { requireAuth } from '../../server/auth/requireAuth.js';
import { signToken } from '../../server/auth/token.js';

const SECRET = 'a'.repeat(64);
const ID = '0000000000000000000000a1';

// Runs the middleware with a stubbed user; resolves to the error or req.user.
async function run(user, { version = 0, ...options } = {}) {
  const req = { cookies: { token: signToken({ id: ID, username: 'Bob', version }, SECRET) } };
  let error = null;
  await requireAuth(SECRET, { loadUser: async () => user, ...options })(req, {}, (err) => {
    error = err ?? null;
  });
  return { error, user: req.user };
}

describe('requireAuth (workflow.md M2)', () => {
  const bob = (extra = {}) => ({ _id: ID, username: 'Bob', tokenVersion: 0, mustChangePassword: false, ...extra });

  test('a matching token sets req.user', async () => {
    const { error, user } = await run(bob());
    assert.equal(error, null);
    assert.equal(user.id, ID);
  });

  test('a token with another version is 401', async () => {
    assert.equal((await run(bob({ tokenVersion: 2 }), { version: 1 })).error.status, 401);
    assert.equal((await run(bob({ tokenVersion: 0 }), { version: 1 })).error.status, 401);
    assert.equal((await run(bob({ tokenVersion: 2 }), { version: 2 })).error, null);
    const noField = { _id: ID, username: 'Bob' }; // older documents count as version 0
    assert.equal((await run(noField)).error, null);
  });

  test('a user who must change their password gets 403 unless the route allows it', async () => {
    const { error } = await run(bob({ mustChangePassword: true }));
    assert.equal(error.status, 403);
    assert.equal(error.code, 'password_change_required');
    assert.equal((await run(bob({ mustChangePassword: true }), { allowPasswordChange: true })).error, null);
  });
});
