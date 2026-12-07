import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../server/index.js';
import { connectDb, disconnectDb } from '../../server/core/db.js';
import { User } from '../../server/auth/user.model.js';
import { validatePassword } from '../../server/auth/validators.js';
import { UnknownUserError, resetPassword, temporaryPassword } from '../../scripts/resetPassword.js';

// Admin reset and the forced password change (workflow.md M2, 3.2).
// In-memory MongoDB, never Atlas.
const SECRET = 'test-secret-'.padEnd(64, 'x');
const PASSWORD = 'first password';
const NEW = 'my new password';
const cookieOf = (res) => res.headers['set-cookie']?.find((c) => c.startsWith('token='))?.split(';')[0];

describe('reset-password and the forced change', { timeout: 180_000 }, () => {
  let mongod;
  const app = createApp({ jwtSecret: SECRET });
  const post = (path, body, cookie) => {
    const req = request(app).post(path).set('Content-Type', 'application/json');
    if (cookie) req.set('Cookie', cookie);
    return req.send(body);
  };
  const me = (cookie) => request(app).get('/api/auth/me').set('Cookie', cookie);

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await connectDb(mongod.getUri(), { retries: 1 });
    await User.init();
  });

  after(async () => {
    await disconnectDb();
    await mongod?.stop();
  });

  test('the temporary password is 16 URL-safe characters and follows the rules', () => {
    const fixed = temporaryPassword(() => Buffer.alloc(12, 0xfb));
    assert.equal(fixed, '-_v7-_v7-_v7-_v7');
    for (let i = 0; i < 20; i += 1) {
      const pw = temporaryPassword();
      assert.match(pw, /^[A-Za-z0-9_-]{16}$/);
      assert.equal(validatePassword(pw), true);
    }
  });

  test('reset, log in with the temporary password, choose a new one', async () => {
    const reg = await post('/api/auth/register', { username: 'Forgetful', password: PASSWORD });
    const oldCookie = cookieOf(reg);

    const { username, temporaryPassword: temp } = await resetPassword({ username: 'forgetful' });
    assert.equal(username, 'Forgetful');
    assert.equal((await me(oldCookie)).status, 401, 'old sessions end');
    assert.equal((await post('/api/auth/login', { username: 'Forgetful', password: PASSWORD })).status, 401);

    const login = await post('/api/auth/login', { username: 'Forgetful', password: temp });
    assert.equal(login.status, 200);
    assert.equal(login.body.mustChangePassword, true);
    const cookie = cookieOf(login);
    const meRes = await me(cookie);
    assert.equal(meRes.status, 200, '/me works');
    assert.equal(meRes.body.mustChangePassword, true);

    const changed = await post('/api/auth/change-password', { currentPassword: temp, newPassword: NEW }, cookie);
    assert.equal(changed.status, 200);
    assert.equal(changed.body.mustChangePassword, false);
    const after = await me(cookieOf(changed));
    assert.equal(after.body.mustChangePassword, false);

    const again = await post('/api/auth/login', { username: 'Forgetful', password: NEW });
    assert.equal(again.status, 200);
    assert.equal(again.body.mustChangePassword, false);
    assert.equal((await User.findOne({ usernameLower: 'forgetful' }).lean()).tokenVersion, 2);
  });

  test('a must-change session can log out', async () => {
    await post('/api/auth/register', { username: 'Leaver', password: PASSWORD });
    const { temporaryPassword: temp } = await resetPassword({ username: 'Leaver' });
    const cookie = cookieOf(await post('/api/auth/login', { username: 'Leaver', password: temp }));
    assert.equal((await post('/api/auth/logout', {}, cookie)).status, 204);
  });

  test('an unknown or invalid username throws UnknownUserError', async () => {
    await assert.rejects(resetPassword({ username: 'Nobody_here' }), UnknownUserError);
    await assert.rejects(resetPassword({ username: 'bad name!' }), UnknownUserError);
    await assert.rejects(resetPassword({ username: undefined }), UnknownUserError);
  });
});
