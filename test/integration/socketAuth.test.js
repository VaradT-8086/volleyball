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
const PASSWORD = 'correct horse';

describe('socket auth (gateway/authMiddleware.js)', { timeout: 180_000 }, () => {
  let mongod;
  let app;
  let io;
  let room;
  let url;
  const clients = [];

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await connectDb(mongod.getUri(), { retries: 1 });
    await User.init();
    let server;
    ({ app, server, io, room } = createServer({ jwtSecret: SECRET, isProduction: false, game: GAME }));
    await new Promise((resolve) => server.listen(0, resolve));
    url = `http://localhost:${server.address().port}`;
  });

  after(async () => {
    for (const c of clients) c.disconnect();
    room.dispose();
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
    assert.equal(room.playerCount, 0);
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

  test('a logged-in socket connects and is seated; logout closes it', async () => {
    const cookie = await register('Player_one');
    const socket = client(cookie);
    assert.deepEqual(await once(socket, 'hello'), { side: 'left', username: 'Player_one' });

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
    assert.equal(room.playerCount, 0);
  });
});
