// Cheating tests (workflow.md 5.4, P6). Every way a client could try to cheat
// or abuse the server, end to end: real users on an in-memory MongoDB replica
// set (never Atlas), real REST (Supertest) and a real Socket.IO server.
// Server state (a point scored, a room's phase) is set or read on the server
// directly; the client only ever sends what a real client could send.
import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { io as connect } from 'socket.io-client';
import { startReplSet } from './helpers/replSet.js';
import { createApp, createServer } from '../server/index.js';
import { GAME } from '../server/core/config.js';
import { signToken } from '../server/auth/token.js';
import { hashPassword } from '../server/auth/password.js';
import { User } from '../server/auth/user.model.js';
import { Match } from '../server/stats/match.model.js';

const SECRET = 'test-secret-'.padEnd(64, 'x');
// A shorter rejoin window so a timeout forfeit takes 1.5 s, not 30 s; the
// rules are the same.
const C = { ...GAME, COUNTDOWN_MS: 200, REJOIN_WINDOW_MS: 1500 };
const PASSWORD = 'correct horse';
const RECORD_TIMEOUT_MS = 10_000;
const keys = (seq, k = {}) => ({ seq, left: false, right: false, jump: false, ...k });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('cheating (workflow.md 5.4)', { timeout: 300_000 }, () => {
  let rs;
  let app;
  let io;
  let gateway;
  let url;
  let clients = [];
  let n = 0;
  let passwordHash;

  before(async () => {
    rs = await startReplSet();
    passwordHash = await hashPassword(PASSWORD);
    let server;
    ({ app, server, io, gateway } = createServer(
      { jwtSecret: SECRET, isProduction: false, game: C },
      { recordTimeoutMs: RECORD_TIMEOUT_MS },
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

  // --- helpers -------------------------------------------------------------

  function next(socket, event, predicate = () => true, ms = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.off(event, handler);
        reject(new Error(`timed out waiting for ${event}`));
      }, ms);
      function handler(payload) {
        if (!predicate(payload)) return;
        clearTimeout(timer);
        socket.off(event, handler);
        resolve(payload);
      }
      socket.on(event, handler);
    });
  }

  // Resolves true if `event` does not arrive within `ms`.
  function none(socket, event, ms = 300) {
    return new Promise((resolve) => {
      const handler = () => resolve(false);
      socket.once(event, handler);
      setTimeout(() => {
        socket.off(event, handler);
        resolve(true);
      }, ms);
    });
  }

  // Every payload of `event` that arrives from now on.
  function collect(socket, event) {
    const seen = [];
    socket.on(event, (payload) => seen.push(payload));
    return seen;
  }

  async function waitFor(check, ms = 5000) {
    const end = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > end) throw new Error('condition not met in time');
      await sleep(10);
    }
  }

  async function newUser(extra = {}) {
    n += 1;
    const user = await User.create({ username: `Cheat${n}`, passwordHash, ...extra });
    return { id: String(user._id), username: user.username, version: user.tokenVersion ?? 0 };
  }

  const cookieOf = (user) => `token=${signToken({ id: user.id, username: user.username, version: user.version }, SECRET)}`;

  function rawClient(cookie) {
    const socket = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      ...(cookie && { extraHeaders: { cookie } }),
    });
    clients.push(socket);
    return socket;
  }

  async function connectAs(user) {
    const socket = rawClient(cookieOf(user));
    await next(socket, 'connect');
    socket.user = user;
    return socket;
  }

  // Two players seated in a queue room (waiting_ready).
  async function seated() {
    const ua = await newUser();
    const ub = await newUser();
    const a = await connectAs(ua);
    const b = await connectAs(ub);
    const found = [next(a, 'match:found'), next(b, 'match:found')];
    a.emit('queue:join');
    await waitFor(() => gateway.queue.has(ua.id));
    b.emit('queue:join');
    const [fa, fb] = await Promise.all(found);
    return { a, b, ua, ub, fa, fb, entry: gateway.registry.roomOf(ua.id) };
  }

  // Two players in a match that is `playing`.
  async function playing() {
    const s = await seated();
    const countdowns = [next(s.a, 'countdown'), next(s.b, 'countdown')];
    s.a.emit('ready');
    s.b.emit('ready');
    await Promise.all(countdowns);
    await waitFor(() => s.entry.room.phase === 'playing');
    return s;
  }

  const statsOf = async (user) => (await User.findById(user.id).lean()).stats;
  const ZERO_STATS = { wins: 0, losses: 0, matchesPlayed: 0, pointsFor: 0, pointsAgainst: 0 };

  // Emits `count` messages from `socket` at once.
  function burst(socket, count, emitOne) {
    for (let i = 1; i <= count; i += 1) emitOne(i);
  }

  async function assertRefused(cookie, code = 'unauthorized') {
    const err = await next(rawClient(cookie), 'connect_error');
    assert.equal(err.message, code);
  }

  // --- section 5.4 ---------------------------------------------------------

  test('a socket with no cookie, or a tampered or wrongly signed JWT, is rejected', async () => {
    await assertRefused();
    await assertRefused('token=not-a-jwt');
    const user = await newUser();
    const [h, p, s] = cookieOf(user).slice('token='.length).split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    claims.username = 'SomeoneElse';
    await assertRefused(`token=${h}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${s}`);
    await assertRefused(`token=${signToken({ id: user.id, username: user.username, version: 0 }, 'wrong-secret')}`);
  });

  test('a token with an old tokenVersion is rejected', async () => {
    const user = await newUser({ tokenVersion: 3 });
    await assertRefused(cookieOf({ ...user, version: 2 }));
  });

  test('a session that must change its password has its socket refused', async () => {
    const user = await newUser({ mustChangePassword: true });
    await assertRefused(cookieOf(user), 'password_change_required');
  });

  test('position, score or winner fields in input are rejected and nothing moves', async () => {
    const { a, fa, entry } = await playing();
    const { room } = entry;
    const x0 = room.state[fa.side].x;
    const errors = collect(a, 'error');
    a.emit('input', { ...keys(1, { right: true }), x: 790 });
    a.emit('input', { ...keys(2, { right: true }), score: { left: 0, right: 11 } });
    a.emit('input', { ...keys(3, { right: true }), winner: fa.side });
    a.emit('input', { ...keys(4), [fa.side]: { x: 0, y: 0, vx: 0, vy: 0 } });
    a.emit('input', keys('5', { right: true }));
    a.emit('input', { ...keys(6), right: 'yes' });
    await sleep(300);
    assert.deepEqual(errors, Array(6).fill({ code: 'invalid_message' }));
    assert.equal(room.state[fa.side].x, x0, 'the player did not move');
    assert.deepEqual(room.score, { left: 0, right: 0 });
    assert.equal(room.ack[fa.side], 0, 'no input accepted');
    assert.equal(room.phase, 'playing');
  });

  test('made-up events like match:end or stats:update from a client do nothing', async () => {
    const { a, b, ua, ub, fa, entry } = await playing();
    const errors = collect(a, 'error');
    const noEnd = none(b, 'match:end', 400);
    a.emit('match:end', { score: { left: 11, right: 0 }, winner: fa.side, forfeit: false });
    a.emit('stats:update', { wins: 99 });
    a.emit('state', { score: { left: 11, right: 0 }, phase: 'ended' });
    a.emit('room:closed', { reason: 'idle' });
    assert.equal(await noEnd, true, 'the opponent got no match:end');
    assert.deepEqual(errors, Array(4).fill({ code: 'invalid_message' }));
    assert.deepEqual(entry.room.score, { left: 0, right: 0 });
    assert.notEqual(entry.room.phase, 'ended');
    assert.deepEqual(await statsOf(ua), ZERO_STATS);
    assert.deepEqual(await statsOf(ub), ZERO_STATS);
  });

  test('500 inputs in one second are mostly dropped and the socket is removed', async () => {
    const { a, b, fa, fb, entry } = await playing();
    const { room } = entry;
    const setInput = room.setInput.bind(room);
    let accepted = 0;
    room.setInput = (id, msg) => {
      const ok = setInput(id, msg);
      if (ok) accepted += 1;
      return ok;
    };
    const kicked = next(a, 'error', (e) => e.code === 'rate_limited');
    const gone = next(a, 'disconnect');
    const end = next(b, 'match:end');
    burst(a, 500, (seq) => a.emit('input', keys(seq, { right: seq % 2 === 0 })));
    await kicked;
    assert.equal(await gone, 'io server disconnect');
    // At most one second of burst gets through (Socket.IO runs handlers on the
    // next tick, so inputs still pending when the socket is removed are
    // discarded too, and fewer may be applied).
    assert.ok(accepted <= 70, `accepted ${accepted} of 500`);
    // Removal mid-match is a forfeit at once, never a pause.
    const result = await end;
    assert.equal(result.forfeit, true);
    assert.equal(result.reason, 'kicked');
    assert.equal(result.winner, fb.side);
    assert.notEqual(result.winner, fa.side);
  });

  test('an old or replayed seq is ignored; a rejoined client counts from 0 again', async () => {
    const { a, ua, fa, entry } = await playing();
    const { room } = entry;
    a.emit('input', keys(5, { right: true }));
    await waitFor(() => room.ack[fa.side] === 5);
    a.emit('input', keys(3, { left: true }));
    a.emit('input', keys(5, { left: true }));
    a.emit('input', keys(4, { jump: true }));
    await sleep(150);
    assert.equal(room.ack[fa.side], 5);
    assert.deepEqual(room.inputs[fa.side], { left: false, right: true, jump: false });

    // Reload: a new socket for the same user takes the seat; seq starts again.
    const a2 = rawClient(cookieOf(ua));
    const countdown = next(a2, 'countdown'); // sent right after the connect
    await next(a2, 'connect');
    await countdown;
    assert.equal(room.ack[fa.side], 0);
    a2.emit('input', keys(1, { left: true }));
    await waitFor(() => room.ack[fa.side] === 1);
    assert.deepEqual(room.inputs[fa.side], { left: true, right: false, jump: false });
    assert.equal(a.connected, false);
  });

  test('20 room codes in a minute are rate limited after 5', async () => {
    const user = await newUser();
    const a = await connectAs(user);
    const errors = collect(a, 'error');
    for (let i = 0; i < 20; i += 1) {
      a.emit('room:join', { roomCode: 'ZZZZZZ' });
      await sleep(150); // under the 10 events per second limit
    }
    await waitFor(() => errors.length === 20);
    assert.deepEqual(
      errors.map((e) => e.code),
      [...Array(5).fill('bad_code'), ...Array(15).fill('rate_limited')],
    );
    assert.equal(a.connected, true, 'the join limit does not remove the socket');
  });

  test('a second socket for the same user closes the first', async () => {
    const user = await newUser();
    const first = await connectAs(user);
    const replaced = next(first, 'error');
    const closed = next(first, 'disconnect');
    const second = await connectAs(user);
    assert.deepEqual(await replaced, { code: 'logged_in_elsewhere' });
    await closed;
    assert.equal(gateway.presence.isCurrent(user.id, second.id), true);
  });

  test('a user is never paired with themselves', async () => {
    const user = await newUser();
    const first = await connectAs(user);
    const busy = next(first, 'error');
    first.emit('queue:join');
    await waitFor(() => gateway.queue.has(user.id));
    first.emit('queue:join');
    assert.deepEqual(await busy, { code: 'already_busy' });

    const second = await connectAs(user); // the first socket leaves the queue
    const noMatch = [none(first, 'match:found', 400), none(second, 'match:found', 400)];
    second.emit('queue:join');
    await waitFor(() => gateway.queue.has(user.id));
    assert.deepEqual(await Promise.all(noMatch), [true, true]);
    assert.equal(gateway.queue.size, 1);
    second.emit('queue:leave');
    await waitFor(() => !gateway.queue.has(user.id));
  });

  test('no REST endpoint can change stats', async () => {
    const user = await newUser();
    const cookie = cookieOf(user);
    const paths = [
      '/api/leaderboard',
      `/api/users/${user.username}`,
      `/api/users/${user.username}/matches`,
      '/api/matches/recent',
      '/api/matches',
      '/api/stats',
      `/api/users/${user.username}/stats`,
      '/api/auth/me',
      '/api/auth/stats',
    ];
    const body = { stats: { wins: 99 }, wins: 99, winner: user.username };
    for (const path of paths) {
      for (const method of ['post', 'put', 'patch', 'delete']) {
        const res = await request(app)[method](path).set('Content-Type', 'application/json').set('Cookie', cookie).send(body);
        assert.equal(res.status, 404, `${method.toUpperCase()} ${path}`);
      }
    }

    // Extra fields on the auth routes are refused, never stored.
    const fresh = createApp({ jwtSecret: SECRET });
    const reg = await request(fresh)
      .post('/api/auth/register')
      .set('Content-Type', 'application/json')
      .send({ username: 'StatsFaker', password: PASSWORD, stats: { wins: 99 } });
    assert.equal(reg.status, 400);
    const login = await request(fresh)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send({ username: user.username, password: PASSWORD, stats: { wins: 99 } });
    assert.equal(login.status, 400);
    assert.deepEqual(await statsOf(user), ZERO_STATS);
    assert.equal(await User.exists({ usernameLower: 'statsfaker' }), null);
  });

  test('20 wrong passwords for one username are rate limited', async () => {
    const user = await newUser();
    const fresh = createApp({ jwtSecret: SECRET }); // its own per-IP limiter
    const login = (password) =>
      request(fresh).post('/api/auth/login').set('Content-Type', 'application/json').send({ username: user.username, password });
    const statuses = [];
    for (let i = 1; i <= 5; i += 1) statuses.push((await login(`wrong-${i}-password`)).status);
    // The 6th try is refused even with the right password: the username is
    // locked (the per-IP limit of 10 is not reached yet).
    statuses.push((await login(PASSWORD)).status);
    for (let i = 7; i <= 20; i += 1) statuses.push((await login(`wrong-${i}-password`)).status);
    assert.deepEqual(statuses, [...Array(5).fill(401), ...Array(15).fill(429)]);
  });

  // --- P6 extras -----------------------------------------------------------

  test('10 invalid messages remove the socket; unknown events, extra arguments and acks are strikes', async () => {
    const user = await newUser();
    const a = await connectAs(user);
    const errors = collect(a, 'error');
    a.emit('hello');
    a.emit('match:end', { winner: 'left' });
    a.emit('ready', () => {}); // an ack callback
    a.emit('ready', 1); // an extra argument
    a.emit('queue:join', {});
    a.emit('ping_check', { id: 1 }, 2);
    a.emit('room:join', 'ABCDEF');
    a.emit('input', keys(1), keys(2));
    a.emit('input', { seq: 1 });
    await waitFor(() => errors.length === 9);
    await sleep(100);
    assert.equal(a.connected, true, '9 strikes: still connected');
    assert.deepEqual(errors, Array(9).fill({ code: 'invalid_message' }));

    const gone = next(a, 'disconnect');
    a.emit('stats:update', { wins: 1 });
    assert.equal(await gone, 'io server disconnect');
    assert.equal(errors.length, 10);
    assert.equal(gateway.presence.get(user.id), null);
  });

  test('messages over the rate limit are dropped silently, with no strike', async () => {
    const user = await newUser();
    const a = await connectAs(user);
    const pongs = collect(a, 'pong_check');
    const errors = collect(a, 'error');
    burst(a, 35, (id) => a.emit('ping_check', { id })); // 10 pass, 25 dropped
    await sleep(400);
    assert.ok(pongs.length >= 10 && pongs.length <= 13, `${pongs.length} pongs`);
    assert.deepEqual(errors, []);
    assert.equal(a.connected, true);
    await sleep(1000); // the bucket refills
    const pong = next(a, 'pong_check', (p) => p.id === 99);
    a.emit('ping_check', { id: 99 });
    await pong;
  });

  test('a removal mid-match is a forfeit with reason kicked, and it is saved', async () => {
    const { a, b, ua, ub, fb, entry } = await playing();
    const { matchId } = entry.room;
    entry.room.scorePoint(fb.side); // one point played, so the match is saved
    const end = next(b, 'match:end');
    const gone = next(a, 'disconnect');
    burst(a, 300, (seq) => a.emit('input', keys(seq)));
    await gone;
    const result = await end;
    assert.equal(result.forfeit, true);
    assert.equal(result.reason, 'kicked');
    assert.equal(result.winner, fb.side);
    assert.equal(result.counted, true);
    assert.equal(result.yourStats.wins, 1);

    const saved = await Match.findOne({ matchId }).lean();
    assert.equal(saved.forfeit, true);
    assert.equal(saved.reason, 'kicked');
    assert.equal(String(saved.winnerId), ub.id);
    assert.equal((await statsOf(ua)).losses, 1);
    assert.equal((await statsOf(ub)).wins, 1);
    assert.equal(gateway.registry.roomOf(ua.id), null, 'the kicked player is out of the room');
  });

  test('a removal before the match starts closes the room; a removal while queued leaves the queue', async () => {
    const { a, b, ua, entry } = await seated();
    const closed = next(b, 'room:closed');
    burst(a, 45, (id) => a.emit('ping_check', { id })); // 10 pass, the 30th drop removes it
    assert.deepEqual(await closed, { reason: 'opponent_left' });
    assert.equal(gateway.registry.get(entry.code), null);
    assert.equal(gateway.registry.roomOf(ua.id), null);

    const queued = await connectAs(await newUser());
    queued.emit('queue:join');
    await waitFor(() => gateway.queue.has(queued.user.id));
    await sleep(1000); // a fresh bucket
    const kicked = next(queued, 'error', (e) => e.code === 'rate_limited');
    burst(queued, 45, (id) => queued.emit('ping_check', { id }));
    await kicked;
    await waitFor(() => !gateway.queue.has(queued.user.id) && gateway.presence.get(queued.user.id) === null);
  });

  test('reloading over and over cannot stall a match: 3 pauses, then it plays on; staying away is a timeout', async () => {
    const { a, b, ua, ub, fb, entry } = await playing();
    const { room } = entry;
    const { matchId } = room;
    room.scorePoint(fb.side); // one point played, so the match is saved
    const paused = collect(b, 'match:paused');
    const away = collect(b, 'match:away');
    const back = collect(b, 'match:back');

    // Reload 4 times in a row: the old socket closes, a new one connects.
    let current = a;
    for (let i = 1; i <= 4; i += 1) {
      current.disconnect();
      await waitFor(() => room.isAway(ua.id));
      assert.equal(room.phase === 'paused', i <= 3, `reload ${i}`);
      const fresh = rawClient(cookieOf(ua));
      const found = next(fresh, 'match:found');
      await next(fresh, 'connect');
      await found;
      await waitFor(() => !room.isAway(ua.id));
      current = fresh;
    }
    await waitFor(() => room.phase === 'playing' || room.phase === 'point_pause');
    assert.equal(paused.length, 3, 'only 3 pauses');
    assert.equal(room.budget[room.sideOf(ua.id)].pauses, 3);
    assert.equal(away.length, 1);
    assert.equal(back.length, 1);

    // Gone for good: no pause, and after the window a timeout forfeit.
    const end = next(b, 'match:end', () => true, 10_000);
    current.disconnect();
    await waitFor(() => room.isAway(ua.id));
    assert.notEqual(room.phase, 'paused');
    assert.equal(paused.length, 3);
    const result = await end;
    assert.equal(result.forfeit, true);
    assert.equal(result.reason, 'timeout');
    assert.equal(result.winner, fb.side);

    await waitFor(async () => (await Match.exists({ matchId })) !== null);
    const saved = await Match.findOne({ matchId }).lean();
    assert.equal(saved.reason, 'timeout');
    assert.equal(String(saved.winnerId), ub.id);
    assert.equal((await statsOf(ua)).losses, 1);
  });

  test('change password is limited to 5 attempts per 15 minutes per user', async () => {
    const user = await newUser();
    const fresh = createApp({ jwtSecret: SECRET });
    const change = (currentPassword) =>
      request(fresh)
        .post('/api/auth/change-password')
        .set('Content-Type', 'application/json')
        .set('Cookie', cookieOf(user))
        .send({ currentPassword, newPassword: 'a brand new password' });
    const statuses = [];
    for (let i = 1; i <= 5; i += 1) statuses.push((await change(`wrong-${i}-password`)).status);
    statuses.push((await change(PASSWORD)).status);
    assert.deepEqual(statuses, [...Array(5).fill(401), 429]);
    assert.equal((await User.findById(user.id).lean()).tokenVersion ?? 0, 0, 'the password was not changed');
  });

  test('delete account is limited to 5 attempts per 15 minutes per user', async () => {
    const user = await newUser();
    const fresh = createApp({ jwtSecret: SECRET });
    const remove = (password) =>
      request(fresh).delete('/api/auth/account').set('Content-Type', 'application/json').set('Cookie', cookieOf(user)).send({ password });
    const statuses = [];
    for (let i = 1; i <= 5; i += 1) statuses.push((await remove(`wrong-${i}-password`)).status);
    statuses.push((await remove(PASSWORD)).status);
    assert.deepEqual(statuses, [...Array(5).fill(401), 429]);
    assert.ok(await User.exists({ _id: user.id }), 'the account still exists');
  });
});
