import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { io as connect } from 'socket.io-client';
import { startReplSet } from '../helpers/replSet.js';
import { createServer } from '../../server/index.js';
import { GAME } from '../../server/core/config.js';
import { signToken } from '../../server/auth/token.js';
import { hashPassword } from '../../server/auth/password.js';
import { User } from '../../server/auth/user.model.js';
import { Match } from '../../server/stats/match.model.js';

// Change password and delete account against live sockets and real saves
// (workflow.md M2, 3.2), on an in-memory replica set. Never Atlas.
const SECRET = 'test-secret-'.padEnd(64, 'x');
const PASSWORD = 'account password';
const C = { ...GAME, COUNTDOWN_MS: 300, REJOIN_WINDOW_MS: 800 };
const cookieOf = (res) => res.headers['set-cookie']?.find((c) => c.startsWith('token='))?.split(';')[0];

describe('account changes end sessions', { timeout: 180_000 }, () => {
  let rs;
  let app;
  let io;
  let gateway;
  let url;
  let hash;
  let clients = [];
  let n = 0;

  before(async () => {
    rs = await startReplSet();
    hash = await hashPassword(PASSWORD);
    let server;
    ({ app, server, io, gateway } = createServer(
      { jwtSecret: SECRET, isProduction: false, game: C },
      { recordTimeoutMs: 10_000 },
    ));
    await new Promise((resolve) => server.listen(0, resolve));
    url = `http://localhost:${server.address().port}`;
  });

  afterEach(() => {
    for (const c of clients) c.disconnect();
    clients = [];
  });

  after(async () => {
    gateway.dispose();
    await io.close();
    await gateway.flush();
    await rs?.stop();
  });

  function next(socket, event, ms = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), ms);
      socket.once(event, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });
  }

  async function waitFor(check, ms = 3000) {
    const end = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > end) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  async function newUser(extra = {}) {
    n += 1;
    const doc = await User.create({ username: `Acct${n}`, passwordHash: hash, ...extra });
    const user = { id: String(doc._id), username: doc.username };
    user.cookie = `token=${signToken({ id: user.id, username: user.username, version: doc.tokenVersion }, SECRET)}`;
    return user;
  }

  function socketFor(cookie) {
    const socket = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      extraHeaders: { cookie },
    });
    clients.push(socket);
    return socket;
  }

  async function connected(cookie) {
    const socket = socketFor(cookie);
    await next(socket, 'connect');
    return socket;
  }

  // Two players in a private room, play started.
  async function match(ua, ub) {
    const a = await connected(ua.cookie);
    const b = await connected(ub.cookie);
    a.emit('room:create');
    const { roomCode } = await next(a, 'room:created');
    const found = [next(a, 'match:found'), next(b, 'match:found')];
    b.emit('room:join', { roomCode });
    const [fa, fb] = await Promise.all(found);
    a.emit('ready');
    b.emit('ready');
    const entry = gateway.registry.get(roomCode);
    await waitFor(() => entry.room.phase === 'playing');
    return { a, b, fa, fb, entry };
  }

  const send = (method, path, body, cookie, type = 'application/json') => {
    const req = request(app)[method](path).set('Content-Type', type);
    if (cookie) req.set('Cookie', cookie);
    return req.send(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const changePassword = (user, newPassword) =>
    send('post', '/api/auth/change-password', { currentPassword: PASSWORD, newPassword }, user.cookie);
  const deleteAccount = (user, password = PASSWORD, type) =>
    send('delete', '/api/auth/account', { password }, user.cookie, type);

  test('changing the password closes every socket of the user and forfeits their match', async () => {
    const [ua, ub] = [await newUser(), await newUser()];
    const { a, b, fb } = await match(ua, ub);
    const kicked = next(a, 'error');
    const gone = next(a, 'disconnect');
    const end = next(b, 'match:end');

    const res = await changePassword(ua, 'brand new password');
    assert.equal(res.status, 200);
    assert.deepEqual(await kicked, { code: 'unauthorized' });
    await gone;
    const result = await end;
    assert.equal(result.forfeit, true);
    assert.equal(result.reason, 'left');
    assert.equal(result.winner, fb.side);
    assert.equal(gateway.presence.isLive(ua.id), false);

    const oldSocket = await next(socketFor(ua.cookie), 'connect_error');
    assert.equal(oldSocket.message, 'unauthorized', 'the old cookie is refused');
    const fresh = await connected(cookieOf(res));
    assert.equal(fresh.connected, true, 'the new cookie connects');
  });

  test('deleting the account mid-match: the forfeit is saved, then the user is gone', async () => {
    const [ua, ub] = [await newUser(), await newUser()];

    // A first match that ua wins puts ua on the (cached) leaderboard.
    let m = await match(ua, ub);
    const ends = [next(m.a, 'match:end'), next(m.b, 'match:end')];
    m.entry.room.score = { left: 3, right: 3 };
    m.entry.room.score[m.fa.side] = 10;
    m.entry.room.scorePoint(m.fa.side);
    await Promise.all(ends);
    const board = await request(app).get('/api/leaderboard?limit=50');
    assert.ok(board.body.players.some((p) => p.username === ua.username), 'listed and cached');
    m.a.emit('leave');
    await next(m.b, 'room:closed');
    for (const c of clients) c.disconnect();
    clients = [];

    // Second match: ub scores once, then ua deletes the account.
    m = await match(ua, ub);
    const matchId = m.entry.room.matchId;
    m.entry.room.scorePoint(m.fb.side);
    const end = next(m.b, 'match:end');
    const res = await deleteAccount(ua);
    assert.equal(res.status, 204);
    assert.equal(cookieOf(res), 'token=', 'cookie cleared');

    const result = await end;
    assert.equal(result.reason, 'left');
    assert.equal(result.counted, true, "the winner's result counted");
    assert.equal(result.yourStats.wins, 1);
    const saved = await Match.findOne({ matchId }).lean();
    assert.ok(saved, 'the forfeit was saved before the delete');
    assert.equal(String(saved.winnerId), ub.id);
    assert.ok(saved.players.some((p) => p.username === ua.username), 'the match keeps the username');

    assert.equal(await User.countDocuments({ _id: ua.id }), 0);
    assert.equal((await request(app).get('/api/auth/me').set('Cookie', ua.cookie)).status, 401);
    assert.equal((await request(app).get(`/api/users/${ua.username}`)).status, 404);
    assert.equal((await request(app).get(`/api/users/${ua.username}/matches`)).status, 404);
    const after = await request(app).get('/api/leaderboard?limit=50');
    assert.equal(
      after.body.players.some((p) => p.username === ua.username),
      false,
      'gone from the leaderboard at once (cache cleared)',
    );
    const recent = await request(app).get('/api/matches/recent?limit=50');
    assert.ok(recent.body.matches.some((x) => x.matchId === matchId && x.players.some((p) => p.username === ua.username)));

    // The username is free again; the new account has no history.
    const again = await send('post', '/api/auth/register', { username: ua.username, password: PASSWORD });
    assert.equal(again.status, 201);
    const history = await request(app).get(`/api/users/${ua.username}/matches`);
    assert.deepEqual(history.body, { matches: [] });
    assert.equal((await request(app).get(`/api/users/${ua.username}`)).body.stats.matchesPlayed, 0);
  });

  test('a wrong password, non-JSON or a must-change session deletes nothing', async () => {
    const user = await newUser();
    const wrong = await deleteAccount(user, 'not the password');
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.body, { error: 'invalid_credentials' });
    assert.equal((await deleteAccount(user, PASSWORD, 'text/plain')).status, 415);
    const extra = await send('delete', '/api/auth/account', { password: PASSWORD, now: true }, user.cookie);
    assert.equal(extra.status, 400);
    assert.equal(await User.countDocuments({ _id: user.id }), 1);

    const reset = await newUser({ mustChangePassword: true });
    const blocked = await deleteAccount(reset);
    assert.equal(blocked.status, 403);
    assert.deepEqual(blocked.body, { error: 'password_change_required' });
    assert.equal(await User.countDocuments({ _id: reset.id }), 1);
    assert.equal((await send('delete', '/api/auth/account', { password: PASSWORD })).status, 401, 'needs a login');
  });

  test('rate limit: 5 delete attempts per 15 minutes per user', async () => {
    const user = await newUser();
    for (let i = 0; i < 5; i += 1) assert.equal((await deleteAccount(user, `wrong one ${i}`)).status, 401);
    assert.equal((await deleteAccount(user)).status, 429);
    assert.equal(await User.countDocuments({ _id: user.id }), 1);
  });
});
