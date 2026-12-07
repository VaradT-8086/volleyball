import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../server/index.js';
import { connectDb, disconnectDb } from '../../server/core/db.js';
import { User } from '../../server/auth/user.model.js';
import { hashPassword } from '../../server/auth/password.js';
import { signToken } from '../../server/auth/token.js';

// POST /api/auth/change-password (workflow.md M2, 3.2). In-memory MongoDB,
// never Atlas.
const SECRET = 'test-secret-'.padEnd(64, 'x');
const OLD = 'old password 1';
const NEW = 'new password 2';
const seen = [];
const track = (res) => {
  seen.push(res.text ?? '');
  return res;
};
const cookieOf = (res) => res.headers['set-cookie']?.find((c) => c.startsWith('token='))?.split(';')[0];

describe('change password', { timeout: 180_000 }, () => {
  let mongod;
  let hash;
  let n = 0;
  let t;
  let ended;
  let app;
  let user; // { id, username, cookie }

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await connectDb(mongod.getUri(), { retries: 1 });
    await User.init();
    hash = await hashPassword(OLD); // once: bcrypt cost 12 is slow
  });

  after(async () => {
    await disconnectDb();
    await mongod?.stop();
  });

  beforeEach(async () => {
    n += 1;
    t = 1_000_000;
    ended = [];
    app = createApp({ jwtSecret: SECRET, now: () => t, endSessions: async (id) => ended.push(id) });
    const doc = await User.create({ username: `Changer${n}`, passwordHash: hash });
    const id = String(doc._id);
    user = { id, username: doc.username, cookie: `token=${signToken({ id, username: doc.username }, SECRET)}` };
  });

  const change = (body, cookie = user.cookie, type = 'application/json') => {
    const req = request(app).post('/api/auth/change-password').set('Content-Type', type);
    if (cookie) req.set('Cookie', cookie);
    return req.send(typeof body === 'string' ? body : JSON.stringify(body)).then(track);
  };
  const me = (cookie) => request(app).get('/api/auth/me').set('Cookie', cookie).then(track);
  const login = (password) =>
    request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send({ username: user.username, password })
      .then(track);

  test('success: fresh cookie, other sessions end, the new password logs in', async () => {
    const otherDevice = user.cookie; // the same token, as on a second device
    const res = await change({ currentPassword: OLD, newPassword: NEW });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      username: user.username,
      stats: { wins: 0, losses: 0, matchesPlayed: 0, pointsFor: 0, pointsAgainst: 0 },
      mustChangePassword: false,
    });
    const fresh = cookieOf(res);
    assert.ok(fresh && fresh !== user.cookie, 'a fresh cookie');
    assert.equal((await me(fresh)).status, 200, 'this session stays logged in');
    assert.equal((await me(otherDevice)).status, 401, 'the old token is refused');
    const logout = await request(app)
      .post('/api/auth/logout')
      .set('Content-Type', 'application/json')
      .set('Cookie', otherDevice)
      .send({});
    assert.equal(logout.status, 401);
    assert.deepEqual(ended, [user.id], 'all sockets ended once');

    assert.equal((await login(OLD)).status, 401);
    assert.equal((await login(NEW)).status, 200);
    const doc = await User.findById(user.id).lean();
    assert.equal(doc.tokenVersion, 1);
    assert.equal(doc.mustChangePassword, false);
  });

  test('a wrong current password is the generic 401 and changes nothing', async () => {
    const res = await change({ currentPassword: 'not it at all', newPassword: NEW });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'invalid_credentials' });
    assert.equal((await me(user.cookie)).status, 200);
    assert.equal((await User.findById(user.id).lean()).tokenVersion, 0);
    assert.deepEqual(ended, []);
  });

  test('the new password must follow the rules and differ from the current one', async () => {
    const weak = await change({ currentPassword: OLD, newPassword: 'short' });
    assert.equal(weak.status, 400);
    assert.deepEqual(weak.body, { error: 'invalid_input' });
    const same = await change({ currentPassword: OLD, newPassword: OLD });
    assert.equal(same.status, 400);
    assert.deepEqual(same.body, { error: 'password_unchanged' });
    assert.equal((await User.findById(user.id).lean()).tokenVersion, 0);
    assert.deepEqual(ended, []);
  });

  test('rate limit: 5 attempts per 15 minutes per user, then 429', async () => {
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await change({ currentPassword: `wrong ${i}xxxx`, newPassword: NEW })).status, 401);
    }
    const blocked = await change({ currentPassword: OLD, newPassword: NEW });
    assert.equal(blocked.status, 429);
    assert.deepEqual(blocked.body, { error: 'rate_limited' });
    t += 15 * 60 * 1000;
    assert.equal((await change({ currentPassword: OLD, newPassword: NEW })).status, 200, 'a new window');
  });

  test('needs a login, JSON and the exact body', async () => {
    assert.equal((await change({ currentPassword: OLD, newPassword: NEW }, null)).status, 401);
    const form = await change('currentPassword=a&newPassword=b', user.cookie, 'application/x-www-form-urlencoded');
    assert.equal(form.status, 415);
    for (const body of [{ currentPassword: OLD }, { currentPassword: OLD, newPassword: NEW, tokenVersion: 0 }, []]) {
      const res = await change(body);
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { error: 'invalid_input' });
    }
    assert.deepEqual(ended, []);
  });

  test('no response contains a password hash', () => {
    assert.ok(seen.length > 10);
    for (const body of seen) assert.doesNotMatch(body, /passwordHash|\$2[aby]\$/);
  });
});
