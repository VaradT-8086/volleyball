import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createServer } from '../../server/index.js';
import { GAME, STATS } from '../../server/core/config.js';
import { signToken } from '../../server/auth/token.js';

// match:end waits at most RECORD_TIMEOUT_MS (2 s) for the save (workflow.md
// 3.11). No database: users and the save are stubbed, the timeout is the real one.
const SECRET = 'test-secret-'.padEnd(64, 'x');
const C = { ...GAME, COUNTDOWN_MS: 300 };
const idOf = (n) => String(n).padStart(24, '0');
const nameOf = (n) => `Slow${n}`;
const db = new Map(); // userId -> stats, what a save has stored ("the database")
const loadUser = async (id) => {
  const n = Number.parseInt(id, 10);
  const stats = db.get(id) ?? { wins: 0, losses: 0 };
  return /^\d{24}$/.test(id) && n > 0 ? { _id: id, username: nameOf(n), stats } : null;
};
const cookieFor = (n) => `token=${signToken({ id: idOf(n), username: nameOf(n) }, SECRET)}`;
const statsFor = (wins, losses) => ({ wins, losses, matchesPlayed: wins + losses, pointsFor: 0, pointsAgainst: 0, rank: 1 });

describe('match:end when saving the result is slow', { timeout: 60_000 }, () => {
  let io;
  let gateway;
  let url;
  let clients = [];
  let nextUser = 300;
  let save = async () => null; // replaced per test
  const releases = []; // resolves saves that would never finish

  before(async () => {
    let server;
    ({ server, io, gateway } = createServer(
      { jwtSecret: SECRET, isProduction: false, game: C },
      { loadUser, recordResult: (match) => save(match) },
    ));
    await new Promise((resolve) => server.listen(0, resolve));
    url = `http://localhost:${server.address().port}`;
  });

  afterEach(() => {
    for (const c of clients) c.disconnect();
    clients = [];
  });

  after(async () => {
    for (const release of releases) release(null);
    await gateway.flush();
    gateway.dispose();
    await io.close();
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

  // Counts every `event` on the socket from now on.
  function count(socket, event) {
    const seen = [];
    socket.on(event, (payload) => seen.push(payload));
    return seen;
  }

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
    socket.waits = Object.fromEntries(events.map((e) => [e, next(socket, e)]));
    const connected = next(socket, 'connect');
    socket.connect();
    await connected;
    return socket;
  }

  // Two players in a private room, the countdown running.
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
    return { a, b, fa, fb, entry: gateway.registry.get(roomCode) };
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  test('a save that never finishes: match:end comes after about 2 s with no stats, once', async () => {
    assert.equal(STATS.RECORD_TIMEOUT_MS, 2000);
    save = () => new Promise((resolve) => releases.push(resolve));
    const { a, b, fa, entry } = await match();
    const endsA = count(a, 'match:end');
    const endsB = count(b, 'match:end');
    const endB = next(b, 'match:end', 4000);

    const t0 = Date.now();
    entry.room.score = { left: 11, right: 3 };
    entry.room.end('left');
    const payload = await endB;
    const waited = Date.now() - t0;
    assert.ok(waited >= 1900 && waited <= 2600, `match:end after ${waited} ms`);
    assert.deepEqual(payload, {
      score: { left: 11, right: 3 },
      winner: 'left',
      forfeit: false,
      counted: false,
      yourStats: null,
    });
    await sleep(500);
    assert.equal(endsA.length, 1, `a got match:end once (side ${fa.side})`);
    assert.equal(endsB.length, 1, 'b got match:end once');
  });

  test('a late save: match:end without stats at 2 s, then the saved stats are used everywhere', async () => {
    let finished;
    const done = new Promise((resolve) => {
      finished = resolve;
    });
    save = async (m) => {
      await sleep(2500);
      const [winner, loser] = m.winner === 'left' ? m.players : [...m.players].reverse();
      db.set(winner.userId, statsFor(7, 0));
      db.set(loser.userId, statsFor(0, 4));
      finished();
      return { counted: true, stats: { [winner.userId]: statsFor(7, 0), [loser.userId]: statsFor(0, 4) } };
    };
    const { a, b, fa, entry } = await match();
    const endsB = count(b, 'match:end');
    const endB = next(b, 'match:end', 4000);
    entry.room.score = { left: 11, right: 3 };
    entry.room.end(fa.side); // a wins
    assert.equal((await endB).yourStats, null, 'timed out first');
    await done;
    await sleep(100);
    assert.equal(endsB.length, 1, 'no second match:end after the late save');

    // A rejoin into the ended room (a second socket for a) gets the saved stats.
    const a2 = await player(a.n, ['match:found', 'match:end']);
    await a2.waits['match:found'];
    const rejoined = await a2.waits['match:end'];
    assert.deepEqual(rejoined.yourStats, statsFor(7, 0));
    assert.equal(rejoined.counted, true);

    // Both back to the menu, then queue again: match:found shows the saved
    // wins. b never reconnected, so b's come from the refresh after the save.
    const closed = next(b, 'room:closed');
    a2.emit('leave');
    await closed;
    const found = [next(a2, 'match:found'), next(b, 'match:found')];
    a2.emit('queue:join');
    b.emit('queue:join');
    const [foundA, foundB] = await Promise.all(found);
    assert.deepEqual(foundB.opponent, { username: nameOf(a.n), wins: 7, losses: 0 });
    assert.deepEqual(foundA.opponent, { username: nameOf(b.n), wins: 0, losses: 4 });
  });
});
