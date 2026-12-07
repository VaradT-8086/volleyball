import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { io as connect } from 'socket.io-client';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createServer } from '../../server/index.js';
import { GAME } from '../../server/core/config.js';
import { connectDb, disconnectDb } from '../../server/core/db.js';
import { User } from '../../server/auth/user.model.js';
import { signToken } from '../../server/auth/token.js';

// Full stack (REST + Socket.IO) on an in-memory MongoDB, never Atlas.
const SECRET = 'test-secret-'.padEnd(64, 'x');
// No database here: results are not saved, so match:end has no stats.
const noSave = async () => null;
const PASSWORD = 'correct horse';

describe('socket auth (gateway/authMiddleware.js)', { timeout: 180_000 }, () => {
  let mongod;
  let app;
  let io;
  let gateway;
  let url;
  const clients = [];

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await connectDb(mongod.getUri(), { retries: 1 });
    await User.init();
    let server;
    ({ app, server, io, gateway } = createServer({ jwtSecret: SECRET, isProduction: false, game: GAME }, { recordResult: noSave }));
    await new Promise((resolve) => server.listen(0, resolve));
    url = `http://localhost:${server.address().port}`;
  });

  after(async () => {
    for (const c of clients) c.disconnect();
    gateway.dispose();
    await io.close();
    await disconnectDb();
    await mongod?.stop();
  });

  function client(cookie) {
    const c = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      ...(cookie && { extraHeaders: { cookie } }),
    });
    clients.push(c);
    return c;
  }

  const once = (socket, event, ms = 5000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), ms);
      socket.once(event, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  async function register(username) {
    const res = await request(app)
      .post('/api/auth/register')
      .set('Content-Type', 'application/json')
      .send({ username, password: PASSWORD });
    assert.equal(res.status, 201);
    return res.headers['set-cookie'].find((c) => c.startsWith('token=')).split(';')[0];
  }

  async function assertRejected(cookie) {
    const err = await once(client(cookie), 'connect_error');
    assert.equal(err.message, 'unauthorized');
    assert.equal(gateway.presence.size, 0);
  }

  test('no cookie is rejected', async () => {
    await assertRejected();
  });

  test('a garbage or tampered token is rejected', async () => {
    await assertRejected('token=not-a-jwt');
    const cookie = await register('Tamper_me');
    const [h, p, s] = cookie.slice('token='.length).split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    claims.username = 'Someone';
    await assertRejected(`token=${h}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${s}`);
    await assertRejected(`token=${signToken({ id: claims.sub, username: 'Tamper_me' }, 'wrong-secret')}`);
  });

  test('a valid token for a deleted user is rejected', async () => {
    const cookie = await register('Deleted_1');
    await User.deleteOne({ usernameLower: 'deleted_1' });
    await assertRejected(cookie);
  });

  test('a token with an older version is rejected', async () => {
    // Created directly: the register route allows only 5 per hour per IP.
    const user = await User.create({ username: 'Old_token', passwordHash: 'x'.repeat(60), tokenVersion: 1 });
    await assertRejected(`token=${signToken({ id: user._id, username: 'Old_token', version: 0 }, SECRET)}`);
  });

  test('a session that must change its password is refused with password_change_required', async () => {
    const user = await User.create({ username: 'Must_change', passwordHash: 'x'.repeat(60), mustChangePassword: true });
    const err = await once(client(`token=${signToken({ id: user._id, username: 'Must_change' }, SECRET)}`), 'connect_error');
    assert.equal(err.message, 'password_change_required');
    assert.equal(gateway.presence.size, 0);
  });

  test('a logged-in socket connects and is registered; logout closes it', async () => {
    const cookie = await register('Player_one');
    const socket = client(cookie);
    await once(socket, 'connect');
    const live = [...io.sockets.sockets.values()].find((s) => s.id === socket.id);
    assert.equal(live.data.user.username, 'Player_one');
    assert.deepEqual([live.data.user.wins, live.data.user.losses], [0, 0]);
    assert.equal(gateway.presence.isCurrent(live.data.user.id, socket.id), true);

    const err = once(socket, 'error');
    const gone = once(socket, 'disconnect');
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Content-Type', 'application/json')
      .set('Cookie', cookie)
      .send({});
    assert.equal(res.status, 204);
    assert.deepEqual(await err, { code: 'unauthorized' });
    await gone;
    await new Promise((resolve) => setTimeout(resolve, 50)); // server-side disconnect
    assert.equal(gateway.presence.size, 0);
  });

  test('logging out mid-match is a forfeit, not a pause', async () => {
    const cookieA = await register('Quitter_1');
    const cookieB = await register('Stayer_1');
    const a = client(cookieA);
    const b = client(cookieB);
    await Promise.all([once(a, 'connect'), once(b, 'connect')]);
    const found = [once(a, 'match:found'), once(b, 'match:found')];
    a.emit('queue:join');
    await new Promise((resolve) => setTimeout(resolve, 50));
    b.emit('queue:join');
    const [, fb] = await Promise.all(found);
    const countdown = once(b, 'countdown');
    a.emit('ready');
    b.emit('ready');
    await countdown;

    let paused = false;
    b.on('match:paused', () => {
      paused = true;
    });
    const end = once(b, 'match:end');
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Content-Type', 'application/json')
      .set('Cookie', cookieA)
      .send({});
    assert.equal(res.status, 204);
    assert.deepEqual(await end, { score: { left: 0, right: 0 }, winner: fb.side, forfeit: true, reason: 'left', counted: false, yourStats: null });
    assert.equal(paused, false);
  });
});
