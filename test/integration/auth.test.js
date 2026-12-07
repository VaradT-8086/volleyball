import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../server/index.js';
import { connectDb, disconnectDb } from '../../server/core/db.js';
import { User } from '../../server/auth/user.model.js';
import { signToken } from '../../server/auth/token.js';

// Always an in-memory MongoDB, never the Atlas URI from .env.
const SECRET = 'test-secret-'.padEnd(64, 'x');
const PASSWORD = 'correct horse';
const seen = []; // every response body in this file, checked for hashes at the end

function track(res) {
  seen.push(res.text ?? '');
  return res;
}

// Each call gets a fresh app, so each test group starts with empty rate limits.
function newApp(options = {}) {
  return createApp({ jwtSecret: SECRET, ...options });
}

const post = (app, path, body) => request(app).post(path).set('Content-Type', 'application/json').send(body).then(track);
const getMe = (app, cookie) => {
  const req = request(app).get('/api/auth/me');
  if (cookie) req.set('Cookie', cookie);
  return req.then(track);
};
const tokenCookie = (res) => res.headers['set-cookie']?.find((c) => c.startsWith('token='));
const cookiePair = (res) => tokenCookie(res).split(';')[0];

describe('accounts and login (/api/auth)', { timeout: 180_000 }, () => {
  let mongod;

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await connectDb(mongod.getUri(), { retries: 1 });
    await User.init(); // build the unique index before any test relies on it
  });

  after(async () => {
    await disconnectDb();
    await mongod?.stop();
  });

  describe('register', () => {
    const app = newApp();

    test('creates a user, returns 201 { username } and sets the token cookie', async () => {
      const res = await post(app, '/api/auth/register', { username: 'Alice', password: PASSWORD });
      assert.equal(res.status, 201);
      assert.deepEqual(res.body, { username: 'Alice' });
      const cookie = tokenCookie(res);
      assert.ok(cookie, 'token cookie set');
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Strict/);
      assert.match(cookie, /Path=\//);
      assert.doesNotMatch(cookie, /Secure/);

      const user = await User.findOne({ usernameLower: 'alice' }).select('+passwordHash');
      assert.equal(user.username, 'Alice');
      assert.notEqual(user.passwordHash, PASSWORD);
      assert.deepEqual(user.stats.toObject(), { wins: 0, losses: 0, matchesPlayed: 0, pointsFor: 0, pointsAgainst: 0 });
    });

    test('a duplicate username in any case is rejected with 409', async () => {
      const res = await post(app, '/api/auth/register', { username: 'aLiCe', password: PASSWORD });
      assert.equal(res.status, 409);
      assert.deepEqual(res.body, { error: 'username_taken' });
      assert.equal(await User.countDocuments({ usernameLower: 'alice' }), 1);
    });

    test('weak password and bad usernames are rejected with 400 invalid_input', async () => {
      const bodies = [
        { username: 'bob', password: 'short' },
        { username: 'b', password: PASSWORD },
        { username: 'bob smith', password: PASSWORD },
        { username: 'bob', password: PASSWORD, admin: true },
      ];
      for (const body of bodies) {
        const res = await post(newApp(), '/api/auth/register', body);
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.deepEqual(res.body, { error: 'invalid_input' });
      }
      assert.equal(await User.countDocuments({ usernameLower: 'bob' }), 0);
    });

    test('rate limit: 5 attempts per hour per IP, then 429', async () => {
      const limited = newApp();
      for (let i = 0; i < 5; i += 1) {
        const res = await post(limited, '/api/auth/register', { username: 'x', password: 'y' });
        assert.equal(res.status, 400);
      }
      const res = await post(limited, '/api/auth/register', { username: 'Fresh_user', password: PASSWORD });
      assert.equal(res.status, 429);
      assert.deepEqual(res.body, { error: 'rate_limited' });
      assert.equal(await User.countDocuments({ usernameLower: 'fresh_user' }), 0);
    });

    test('Secure cookie in production', async () => {
      const res = await post(newApp({ isProduction: true }), '/api/auth/register', {
        username: 'Prod_user',
        password: PASSWORD,
      });
      assert.equal(res.status, 201);
      assert.match(tokenCookie(res), /Secure/);
    });
  });

  describe('login', () => {
    before(async () => {
      await post(newApp(), '/api/auth/register', { username: 'Carol', password: PASSWORD });
    });

    test('correct password: 200 { username, stats, mustChangePassword } and a cookie; case-insensitive username', async () => {
      const res = await post(newApp(), '/api/auth/login', { username: 'CAROL', password: PASSWORD });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, {
        username: 'Carol',
        stats: { wins: 0, losses: 0, matchesPlayed: 0, pointsFor: 0, pointsAgainst: 0 },
        mustChangePassword: false,
      });
      assert.ok(tokenCookie(res));
      const user = await User.findOne({ usernameLower: 'carol' });
      assert.ok(user.lastLoginAt instanceof Date);
    });

    test('wrong password and unknown user give the same generic 401', async () => {
      const app = newApp();
      const wrong = await post(app, '/api/auth/login', { username: 'Carol', password: 'wrong password' });
      const unknown = await post(app, '/api/auth/login', { username: 'Nobody', password: PASSWORD });
      const badName = await post(app, '/api/auth/login', { username: 'no', password: PASSWORD });
      for (const res of [wrong, unknown, badName]) {
        assert.equal(res.status, 401);
        assert.deepEqual(res.body, { error: 'invalid_credentials' });
        assert.equal(tokenCookie(res), undefined);
      }
    });

    test('a badly shaped body is 400 invalid_input', async () => {
      const res = await post(newApp(), '/api/auth/login', { username: 'Carol', password: { $ne: '' } });
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { error: 'invalid_input' });
    });

    test('rate limit: 10 attempts per 15 minutes per IP, then 429', async () => {
      const app = newApp();
      for (let i = 0; i < 10; i += 1) {
        const res = await post(app, '/api/auth/login', { username: `nobody${i}`, password: PASSWORD });
        assert.equal(res.status, 401);
      }
      const res = await post(app, '/api/auth/login', { username: 'Carol', password: PASSWORD });
      assert.equal(res.status, 429);
      assert.deepEqual(res.body, { error: 'rate_limited' });
    });

    test('rate limit: 5 failures for one username, then 429 even with the right password', async () => {
      const app = newApp();
      for (let i = 0; i < 5; i += 1) {
        const res = await post(app, '/api/auth/login', { username: 'carol', password: 'wrong password' });
        assert.equal(res.status, 401);
      }
      const res = await post(app, '/api/auth/login', { username: 'Carol', password: PASSWORD });
      assert.equal(res.status, 429);
      assert.deepEqual(res.body, { error: 'rate_limited' });
    });

    test('a successful login clears the username failure count', async () => {
      const app = newApp();
      for (let i = 0; i < 4; i += 1) await post(app, '/api/auth/login', { username: 'Carol', password: 'nope nope' });
      assert.equal((await post(app, '/api/auth/login', { username: 'Carol', password: PASSWORD })).status, 200);
      assert.equal((await post(app, '/api/auth/login', { username: 'Carol', password: 'nope nope' })).status, 401);
    });
  });

  describe('non-JSON auth POSTs (CSRF protection)', () => {
    test('form-encoded and text/plain are rejected with 415', async () => {
      const app = newApp();
      for (const path of ['/api/auth/register', '/api/auth/login', '/api/auth/logout']) {
        const form = await request(app).post(path).type('form').send({ username: 'Dave_x', password: PASSWORD }).then(track);
        assert.equal(form.status, 415, path);
        assert.deepEqual(form.body, { error: 'unsupported_media_type' });
        const text = await request(app)
          .post(path)
          .set('Content-Type', 'text/plain')
          .send(JSON.stringify({ username: 'Dave_x', password: PASSWORD }))
          .then(track);
        assert.equal(text.status, 415, path);
      }
      assert.equal(await User.countDocuments({ usernameLower: 'dave_x' }), 0);
    });
  });

  describe('/me and logout', () => {
    const app = newApp();
    let cookie;

    before(async () => {
      const res = await post(app, '/api/auth/register', { username: 'Erin', password: PASSWORD });
      cookie = cookiePair(res);
    });

    test('/me without a cookie is 401', async () => {
      const res = await getMe(app);
      assert.equal(res.status, 401);
      assert.deepEqual(res.body, { error: 'unauthorized' });
    });

    test('/me with the cookie returns { username, stats, mustChangePassword, rank: null }', async () => {
      const res = await getMe(app, cookie);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, {
        username: 'Erin',
        stats: { wins: 0, losses: 0, matchesPlayed: 0, pointsFor: 0, pointsAgainst: 0 },
        mustChangePassword: false,
        rank: null,
      });
    });

    test('a tampered JWT is rejected', async () => {
      const [h, p, s] = cookie.slice('token='.length).split('.');
      const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
      claims.username = 'Admin';
      const forged = `${h}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${s}`;
      assert.equal((await getMe(app, `token=${forged}`)).status, 401);
      const wrongSecret = signToken({ id: claims.sub, username: 'Erin' }, 'another-secret');
      assert.equal((await getMe(app, `token=${wrongSecret}`)).status, 401);
    });

    test('a valid JWT for a deleted user is rejected', async () => {
      const res = await post(app, '/api/auth/register', { username: 'Gone_user', password: PASSWORD });
      const goneCookie = cookiePair(res);
      await User.deleteOne({ usernameLower: 'gone_user' });
      assert.equal((await getMe(app, goneCookie)).status, 401);
    });

    test('a token with an older version is rejected (password changed or reset)', async () => {
      const res = await post(app, '/api/auth/register', { username: 'Versioned', password: PASSWORD });
      const old = cookiePair(res);
      assert.equal((await getMe(app, old)).status, 200);
      const user = await User.findOneAndUpdate(
        { usernameLower: 'versioned' },
        { $inc: { tokenVersion: 1 } },
        { returnDocument: 'after' },
      );
      assert.equal((await getMe(app, old)).status, 401);
      const fresh = `token=${signToken({ id: user._id, username: 'Versioned', version: 1 }, SECRET)}`;
      assert.equal((await getMe(app, fresh)).status, 200);
    });

    test('logout needs a login', async () => {
      const res = await post(app, '/api/auth/logout', {});
      assert.equal(res.status, 401);
    });

    test('logout returns 204, clears the cookie and calls endSessions', async () => {
      const calls = [];
      const withHook = newApp({ endSessions: async (id) => calls.push(id) });
      const res = await request(withHook)
        .post('/api/auth/logout')
        .set('Content-Type', 'application/json')
        .set('Cookie', cookie)
        .send({})
        .then(track);
      assert.equal(res.status, 204);
      const cleared = tokenCookie(res);
      assert.match(cleared, /^token=;/);
      assert.match(cleared, /Expires=Thu, 01 Jan 1970/);
      assert.match(cleared, /HttpOnly/);
      const user = await User.findOne({ usernameLower: 'erin' });
      assert.deepEqual(calls, [String(user._id)]);
      // The browser drops the cookie, so the next /me has none.
      assert.equal((await getMe(withHook)).status, 401);
    });
  });

  test('the username index is unique', async () => {
    const indexes = await User.collection.indexes();
    assert.ok(indexes.some((i) => i.key.usernameLower === 1 && i.unique === true));
  });

  test('no response in this file ever contained a password hash', () => {
    assert.ok(seen.length > 30, `checked ${seen.length} responses`);
    for (const text of seen) {
      assert.doesNotMatch(text, /\$2[aby]\$/);
      assert.doesNotMatch(text, /passwordHash/);
      assert.doesNotMatch(text, new RegExp(PASSWORD));
    }
  });
});
