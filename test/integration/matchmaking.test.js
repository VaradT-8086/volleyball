import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createServer } from '../../server/index.js';
import { GAME } from '../../server/core/config.js';
import { signToken } from '../../server/auth/token.js';

// Full gateway over real Socket.IO. No MongoDB needed: users are stubbed.
const SECRET = 'test-secret-'.padEnd(64, 'x');
const idOf = (n) => String(n).padStart(24, '0');
const nameOf = (n) => `User${n}`;
const loadUser = async (id) => {
  const n = Number.parseInt(id, 10);
  return /^\d{24}$/.test(id) && n > 0 ? { _id: id, username: nameOf(n), stats: { wins: n, losses: 1 } } : null;
};
const cookieFor = (n) => `token=${signToken({ id: idOf(n), username: nameOf(n) }, SECRET)}`;

describe('matchmaking and rooms over Socket.IO (gateway/socket.js)', { timeout: 60_000 }, () => {
  let io;
  let gateway;
  let url;
  let clients = [];
  let nextUser = 0;

  before(async () => {
    let server;
    ({ server, io, gateway } = createServer({ jwtSecret: SECRET, isProduction: false, game: GAME }, { loadUser }));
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
  });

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

  async function waitFor(check, ms = 3000) {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  // A connected socket for user number `n` (a fresh user if omitted).
  async function player(n = (nextUser += 1)) {
    const socket = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      extraHeaders: { cookie: cookieFor(n) },
    });
    clients.push(socket);
    await next(socket, 'connect');
    socket.n = n;
    socket.userId = idOf(n);
    return socket;
  }

  // Two players in a private room that has just been filled.
  async function privatePair() {
    const a = await player();
    const b = await player();
    a.emit('room:create');
    const { roomCode } = await next(a, 'room:created');
    const found = [next(a, 'match:found'), next(b, 'match:found')];
    b.emit('room:join', { roomCode });
    const [fa, fb] = await Promise.all(found);
    return { a, b, roomCode, fa, fb };
  }

  async function startCountdown(a, b) {
    const countdowns = [next(a, 'countdown'), next(b, 'countdown')];
    a.emit('ready');
    b.emit('ready');
    return Promise.all(countdowns);
  }

  test('the queue pairs two players: match:found with opposite sides and the opponent', async () => {
    const a = await player();
    const b = await player();
    const found = [next(a, 'match:found'), next(b, 'match:found')];
    a.emit('queue:join');
    await waitFor(() => gateway.queue.has(a.userId));
    b.emit('queue:join');
    const [fa, fb] = await Promise.all(found);

    assert.equal(fa.roomCode, fb.roomCode);
    assert.match(fa.roomCode, /^[A-Z2-9]{6}$/);
    assert.deepEqual([fa.side, fb.side].sort(), ['left', 'right']);
    assert.deepEqual(fa.opponent, { username: nameOf(b.n), wins: b.n, losses: 1 });
    assert.deepEqual(fb.opponent, { username: nameOf(a.n), wins: a.n, losses: 1 });
    assert.equal(gateway.registry.roomOf(a.userId).type, 'queue');
    assert.equal(gateway.queue.size, 0);
  });

  test('Cancel removes a player from the queue', async () => {
    const a = await player();
    a.emit('queue:join');
    await waitFor(() => gateway.queue.has(a.userId));
    a.emit('queue:leave');
    await waitFor(() => !gateway.queue.has(a.userId));

    const b = await player();
    const c = await player();
    const found = [next(b, 'match:found'), next(c, 'match:found')];
    const aFound = none(a, 'match:found', 500);
    b.emit('queue:join');
    await waitFor(() => gateway.queue.has(b.userId));
    c.emit('queue:join');
    await Promise.all(found);
    assert.equal(await aFound, true);
  });

  test('the same user cannot queue twice, or create a room while queued', async () => {
    const a = await player();
    a.emit('queue:join');
    await waitFor(() => gateway.queue.has(a.userId));
    a.emit('queue:join');
    assert.deepEqual(await next(a, 'error'), { code: 'already_busy' });
    a.emit('room:create');
    assert.deepEqual(await next(a, 'error'), { code: 'already_busy' });
    assert.equal(gateway.queue.size, 1);
    a.emit('queue:leave');
    await waitFor(() => gateway.queue.size === 0);
  });

  test('disconnecting while queued removes the player', async () => {
    const a = await player();
    a.emit('queue:join');
    await waitFor(() => gateway.queue.has(a.userId));
    a.disconnect();
    await waitFor(() => !gateway.queue.has(a.userId));
  });

  test('private room: create, then join with the code; both get match:found', async () => {
    const { a, b, roomCode, fa, fb } = await privatePair();
    assert.equal(fa.roomCode, roomCode);
    assert.deepEqual([fa.side, fb.side].sort(), ['left', 'right']);
    assert.equal(fa.opponent.username, nameOf(b.n));
    assert.equal(fb.opponent.username, nameOf(a.n));
    const entry = gateway.registry.get(roomCode);
    assert.equal(entry.type, 'private');
    assert.equal(entry.room.phase, 'waiting_ready');
  });

  test('a lower-case code works', async () => {
    const a = await player();
    const b = await player();
    a.emit('room:create');
    const { roomCode } = await next(a, 'room:created');
    const found = next(b, 'match:found');
    b.emit('room:join', { roomCode: ` ${roomCode.toLowerCase()} ` });
    assert.equal((await found).roomCode, roomCode);
  });

  test('bad code, own code and a full room are rejected', async () => {
    const a = await player();
    a.emit('room:create');
    const { roomCode } = await next(a, 'room:created');

    a.emit('room:join', { roomCode });
    assert.deepEqual(await next(a, 'error'), { code: 'bad_code' }, 'own room');

    const b = await player();
    b.emit('room:join', { roomCode: 'ZZZZZ1' });
    assert.deepEqual(await next(b, 'error'), { code: 'bad_code' }, 'bad format');
    b.emit('room:join', { roomCode: roomCode === 'ZZZZZZ' ? 'YYYYYY' : 'ZZZZZZ' });
    assert.deepEqual(await next(b, 'error'), { code: 'bad_code' }, 'no such room');

    const found = next(a, 'match:found');
    b.emit('room:join', { roomCode });
    await found;
    const c = await player();
    c.emit('room:join', { roomCode });
    assert.deepEqual(await next(c, 'error'), { code: 'room_full' });
    assert.equal(gateway.registry.roomOf(c.userId), null);
  });

  test('room:join is limited to 5 attempts per minute per user', async () => {
    const a = await player();
    a.emit('room:create');
    const { roomCode } = await next(a, 'room:created');
    const m = await player();
    for (let i = 0; i < 5; i += 1) {
      m.emit('room:join', { roomCode: 'AAAAAA' });
      assert.deepEqual(await next(m, 'error'), { code: 'bad_code' });
    }
    m.emit('room:join', { roomCode });
    assert.deepEqual(await next(m, 'error'), { code: 'rate_limited' });
    assert.equal(gateway.registry.get(roomCode).room.phase, 'waiting_opponent');
  });

  test('ready before the opponent joins is ignored; both ready starts the countdown', async () => {
    const a = await player();
    const b = await player();
    a.emit('room:create');
    const { roomCode } = await next(a, 'room:created');
    a.emit('ready'); // still waiting_opponent: dropped
    const found = next(a, 'match:found');
    b.emit('room:join', { roomCode });
    await found;
    const room = gateway.registry.get(roomCode).room;
    b.emit('ready');
    assert.equal(await none(b, 'countdown', 300), true, 'the early ready did not count');
    assert.equal(room.phase, 'waiting_ready');
    const countdown = next(b, 'countdown');
    a.emit('ready');
    assert.deepEqual(await countdown, { seconds: 3 });
    const s = await next(a, 'state', (st) => st.phase === 'countdown');
    assert.deepEqual(s.score, { left: 0, right: 0 });
  });

  test('leaving mid-match closes the room; the other player gets opponent_left', async () => {
    const { a, b, roomCode } = await privatePair();
    await startCountdown(a, b);
    const closed = next(b, 'room:closed');
    const aClosed = none(a, 'room:closed');
    a.emit('leave');
    assert.deepEqual(await closed, { reason: 'opponent_left' });
    assert.equal(await aClosed, true, 'the leaver is not told');
    assert.equal(gateway.registry.get(roomCode), null);
    assert.equal(gateway.registry.roomOf(b.userId), null);
    b.emit('queue:join');
    await waitFor(() => gateway.queue.has(b.userId));
  });

  test('disconnecting mid-match closes the room for the other player', async () => {
    const { a, b, roomCode } = await privatePair();
    await startCountdown(a, b);
    const closed = next(b, 'room:closed');
    a.disconnect();
    assert.deepEqual(await closed, { reason: 'opponent_left' });
    assert.equal(gateway.registry.get(roomCode), null);
  });

  test('a second socket for the same user closes the first with logged_in_elsewhere', async () => {
    const a1 = await player();
    const err = next(a1, 'error');
    const gone = next(a1, 'disconnect');
    const a2 = await player(a1.n);
    assert.deepEqual(await err, { code: 'logged_in_elsewhere' });
    await gone;
    assert.equal(a2.connected, true);
    await waitFor(() => gateway.presence.isCurrent(a1.userId, a2.id));
  });

  test('a replaced socket while in a room counts as leaving; the new socket is on the menu', async () => {
    const { a, b, roomCode } = await privatePair();
    await startCountdown(a, b);
    const err = next(a, 'error');
    const closed = next(b, 'room:closed');
    const a2 = await player(a.n);
    assert.deepEqual(await err, { code: 'logged_in_elsewhere' });
    assert.deepEqual(await closed, { reason: 'opponent_left' });
    assert.equal(gateway.registry.get(roomCode), null);
    assert.equal(gateway.registry.roomOf(a.userId), null);

    a2.emit('room:create');
    assert.match((await next(a2, 'room:created')).roomCode, /^[A-Z2-9]{6}$/, 'not already_busy');
    a2.emit('leave');
    await waitFor(() => gateway.registry.roomOf(a.userId) === null);
    a2.emit('queue:join');
    await waitFor(() => gateway.queue.has(a.userId));
  });

  test('a replaced socket while queued leaves the queue', async () => {
    const a = await player();
    a.emit('queue:join');
    await waitFor(() => gateway.queue.has(a.userId));
    const err = next(a, 'error');
    await player(a.n);
    assert.deepEqual(await err, { code: 'logged_in_elsewhere' });
    assert.equal(gateway.queue.has(a.userId), false);
  });

  test('rematch: both players start a new match straight away, same sides, 0-0', async () => {
    const { a, b, roomCode, fa } = await privatePair();
    await startCountdown(a, b);
    const entry = gateway.registry.get(roomCode);
    const firstMatch = entry.room.matchId;
    const ends = [next(a, 'match:end'), next(b, 'match:end')];
    entry.room.score = { left: 11, right: 3 };
    entry.room.end('left'); // stands in for a full match
    await Promise.all(ends);

    a.emit('rematch');
    assert.equal(await none(a, 'countdown', 200), true, 'one player is not enough');
    const countdowns = [next(a, 'countdown'), next(b, 'countdown')];
    b.emit('rematch');
    await Promise.all(countdowns);
    const s = await next(a, 'state', (st) => st.phase === 'countdown');
    assert.deepEqual(s.score, { left: 0, right: 0 });
    assert.notEqual(entry.room.matchId, firstMatch);
    assert.equal(entry.room.sideOf(a.userId), fa.side, 'same sides');
  });

  test('badly shaped messages get invalid_message and change nothing', async () => {
    const { a, b, roomCode } = await privatePair();
    const room = gateway.registry.get(roomCode).room;
    await startCountdown(a, b);
    a.emit('input', { seq: 1, left: true, right: false, jump: false, x: 999 });
    assert.deepEqual(await next(a, 'error'), { code: 'invalid_message' });
    a.emit('ready', { side: 'left' });
    assert.deepEqual(await next(a, 'error'), { code: 'invalid_message' });
    a.emit('room:join', { roomCode: 42 });
    assert.deepEqual(await next(a, 'error'), { code: 'invalid_message' });
    const side = room.sideOf(a.userId);
    assert.equal(room.ack[side], 0);
    assert.deepEqual(room.score, { left: 0, right: 0 });
  });

  test('input outside a room is dropped silently', async () => {
    const a = await player();
    a.emit('input', { seq: 1, left: true, right: false, jump: false });
    assert.equal(await none(a, 'error'), true);
  });
});
