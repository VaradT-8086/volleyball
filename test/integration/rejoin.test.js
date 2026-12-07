import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createServer } from '../../server/index.js';
import { GAME } from '../../server/core/config.js';
import { signToken } from '../../server/auth/token.js';

// Disconnect, rejoin and forfeit over real Socket.IO (workflow.md 3.10).
// Short rejoin window and countdown so the tests run fast; users are stubbed.
const SECRET = 'test-secret-'.padEnd(64, 'x');
// No database here: results are not saved, so match:end has no stats.
const noSave = async () => null;
const C = { ...GAME, REJOIN_WINDOW_MS: 800, COUNTDOWN_MS: 1000 };
const idOf = (n) => String(n).padStart(24, '0');
const nameOf = (n) => `Rejoin${n}`;
const loadUser = async (id) => {
  const n = Number.parseInt(id, 10);
  return /^\d{24}$/.test(id) && n > 0 ? { _id: id, username: nameOf(n), stats: { wins: 0, losses: 0 } } : null;
};
const cookieFor = (n) => `token=${signToken({ id: idOf(n), username: nameOf(n) }, SECRET)}`;

describe('disconnect, rejoin and forfeit (workflow.md 3.10)', { timeout: 60_000 }, () => {
  let io;
  let gateway;
  let url;
  let clients = [];
  let nextUser = 100;

  before(async () => {
    let server;
    ({ server, io, gateway } = createServer({ jwtSecret: SECRET, isProduction: false, game: C }, { loadUser, recordResult: noSave }));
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

  // A socket for user `n`, with listeners for `events` attached before it
  // connects (the server sends rejoin messages right on connection).
  async function player(n = (nextUser += 1), events = []) {
    const socket = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      autoConnect: false,
      extraHeaders: { cookie: cookieFor(n) },
    });
    clients.push(socket);
    socket.n = n;
    socket.userId = idOf(n);
    const waits = Object.fromEntries(events.map((e) => [e, next(socket, e)]));
    const connected = next(socket, 'connect');
    socket.connect();
    await connected;
    socket.waits = waits;
    return socket;
  }

  // Two players in a private room, both ready, countdown running.
  async function match() {
    const a = await player();
    const b = await player();
    a.emit('room:create');
    const { roomCode } = await next(a, 'room:created');
    const found = [next(a, 'match:found'), next(b, 'match:found')];
    b.emit('room:join', { roomCode });
    const [fa, fb] = await Promise.all(found);
    const countdowns = [next(a, 'countdown'), next(b, 'countdown')];
    a.emit('ready');
    b.emit('ready');
    await Promise.all(countdowns);
    return { a, b, roomCode, fa, fb, entry: gateway.registry.get(roomCode) };
  }

  test('a disconnect mid-match pauses; the same user reconnects and play resumes', async () => {
    const { a, b, roomCode, fa, entry } = await match();
    entry.room.score = { left: 2, right: 1 };
    const paused = next(b, 'match:paused');
    a.disconnect();
    assert.deepEqual(await paused, { who: fa.side, secondsLeft: 1 });
    assert.equal(entry.room.phase, 'paused');

    const resumed = next(b, 'match:resumed');
    const bCountdown = next(b, 'countdown');
    const a2 = await player(a.n, ['match:found', 'state', 'countdown']);
    const found = await a2.waits['match:found'];
    assert.equal(found.roomCode, roomCode);
    assert.equal(found.side, fa.side, 'same seat');
    assert.equal(found.opponent.username, nameOf(b.n));
    assert.deepEqual((await a2.waits.state).score, { left: 2, right: 1 }, 'same score');
    assert.deepEqual(await a2.waits.countdown, { seconds: 1 });
    assert.equal(await resumed, undefined, 'match:resumed has no payload');
    await bCountdown;
    assert.equal(entry.room.phase, 'countdown');
    await waitFor(() => entry.room.phase === 'playing');
  });

  test('the deadline passes: the other player wins by forfeit; the leaver can still see the result', async () => {
    const { a, b, fb, entry } = await match();
    const end = next(b, 'match:end', () => true, 3000);
    a.disconnect();
    assert.deepEqual(await end, { score: { left: 0, right: 0 }, winner: fb.side, forfeit: true, reason: 'timeout', counted: false, yourStats: null });

    const a2 = await player(a.n, ['match:found', 'match:end']);
    await a2.waits['match:found'];
    assert.deepEqual(await a2.waits['match:end'], { score: { left: 0, right: 0 }, winner: fb.side, forfeit: true, reason: 'timeout', counted: false, yourStats: null });
    assert.equal(entry.room.phase, 'ended');

    // The loser pressing Back to menu only detaches them: the winner stays.
    const bClosed = none(b, 'room:closed', 400);
    a2.emit('leave');
    await waitFor(() => gateway.registry.roomOf(a.userId) === null);
    assert.equal(await bClosed, true, 'no room:closed for the winner');
    assert.equal(gateway.registry.roomOf(b.userId), entry, 'the winner is still on the result');
    a2.emit('queue:join');
    await waitFor(() => gateway.queue.has(a.userId));
    a2.emit('queue:leave');
  });

  test('after a forfeit by leaving, the loser disconnecting does not close the room for the winner', async () => {
    const { a, b, fb, entry } = await match();
    const end = next(b, 'match:end');
    a.emit('leave');
    assert.deepEqual(await end, { score: { left: 0, right: 0 }, winner: fb.side, forfeit: true, reason: 'left', counted: false, yourStats: null });
    const bClosed = none(b, 'room:closed', 400);
    a.disconnect();
    assert.equal(await bClosed, true);
    assert.equal(gateway.registry.roomOf(b.userId), entry);
    b.emit('leave'); // the winner's Back to menu closes it
    await waitFor(() => gateway.registry.get(entry.code) === null);
  });

  test('another account cannot take the seat', async () => {
    const { a, roomCode, entry } = await match();
    a.disconnect();
    await waitFor(() => entry.room.phase === 'paused');
    const c = await player();
    c.emit('room:join', { roomCode });
    assert.deepEqual(await next(c, 'error'), { code: 'room_full' });
    assert.equal(await none(c, 'match:found'), true);
    assert.equal(entry.room.sideOf(c.userId), null);
    assert.equal(entry.room.phase, 'paused');
  });

  test('a replaced socket mid-match takes the seat: countdown for both, the room stays', async () => {
    const { a, b, roomCode, fa, entry } = await match();
    await waitFor(() => entry.room.phase === 'playing');
    const kicked = next(a, 'error');
    const bCountdown = next(b, 'countdown');
    const a2 = await player(a.n, ['match:found', 'countdown']);
    assert.deepEqual(await kicked, { code: 'logged_in_elsewhere' });
    assert.equal((await a2.waits['match:found']).side, fa.side);
    await a2.waits.countdown;
    await bCountdown;
    assert.equal(gateway.registry.get(roomCode), entry);
    assert.equal(entry.room.phase, 'countdown');
    assert.equal(await none(b, 'room:closed'), true);
  });

  test('a replaced socket in a waiting private room gets the same code back', async () => {
    const a = await player();
    a.emit('room:create');
    const { roomCode } = await next(a, 'room:created');
    const a2 = await player(a.n, ['room:created']);
    assert.deepEqual(await a2.waits['room:created'], { roomCode });
    assert.equal(gateway.registry.roomOf(a.userId)?.code, roomCode);
  });

  test('both players gone: the room is deleted at the deadline', async () => {
    const { a, b, roomCode } = await match();
    a.disconnect();
    b.disconnect();
    await waitFor(() => gateway.registry.get(roomCode) === null, 3000);
    assert.equal(gateway.registry.roomOf(a.userId), null);
    assert.equal(gateway.registry.roomOf(b.userId), null);
  });

  test('a disconnect before the match starts still closes the room (opponent_left)', async () => {
    const a = await player();
    const b = await player();
    a.emit('queue:join');
    await waitFor(() => gateway.queue.has(a.userId));
    const found = next(b, 'match:found');
    b.emit('queue:join');
    await found;
    const closed = next(b, 'room:closed');
    a.disconnect();
    assert.deepEqual(await closed, { reason: 'opponent_left' });
  });

  test('ping_check is echoed as pong_check; a bad ping is invalid_message', async () => {
    const a = await player();
    a.emit('ping_check', { id: 7 });
    assert.deepEqual(await next(a, 'pong_check'), { id: 7 });
    a.emit('ping_check', { id: 'x' });
    assert.deepEqual(await next(a, 'error'), { code: 'invalid_message' });
  });
});
