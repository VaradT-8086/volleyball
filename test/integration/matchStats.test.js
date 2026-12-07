import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { startReplSet } from '../helpers/replSet.js';
import { createServer } from '../../server/index.js';
import { GAME } from '../../server/core/config.js';
import { signToken } from '../../server/auth/token.js';
import { User } from '../../server/auth/user.model.js';
import { Match } from '../../server/stats/match.model.js';

// End to end (workflow.md 3.11): real users and real saves on an in-memory
// replica set, over a real Socket.IO server. Points are scored on the
// server's room directly; the client never sends results.
const SECRET = 'test-secret-'.padEnd(64, 'x');
const C = { ...GAME, COUNTDOWN_MS: 300, REJOIN_WINDOW_MS: 800 };
// Generous: these tests check what is saved; recordTimeout.test.js covers the 2 s timeout.
const RECORD_TIMEOUT_MS = 10_000;

describe('match results are saved and sent with match:end', { timeout: 180_000 }, () => {
  let rs;
  let io;
  let gateway;
  let url;
  let clients = [];
  let n = 0;

  before(async () => {
    rs = await startReplSet();
    let server;
    ({ server, io, gateway } = createServer(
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

  async function newUser() {
    n += 1;
    const user = await User.create({ username: `Player${n}`, passwordHash: 'x'.repeat(60) });
    return { id: String(user._id), username: user.username };
  }

  async function connectAs(user, events = []) {
    const socket = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      autoConnect: false,
      extraHeaders: { cookie: `token=${signToken({ id: user.id, username: user.username }, SECRET)}` },
    });
    clients.push(socket);
    socket.user = user;
    socket.waits = Object.fromEntries(events.map((e) => [e, next(socket, e)]));
    const connected = next(socket, 'connect');
    socket.connect();
    await connected;
    return socket;
  }

  // Two players in a private room. `playing`: wait until play has started.
  async function match({ users, playing = true } = {}) {
    const [ua, ub] = users ?? [await newUser(), await newUser()];
    const a = await connectAs(ua);
    const b = await connectAs(ub);
    a.emit('room:create');
    const { roomCode } = await next(a, 'room:created');
    const found = [next(a, 'match:found'), next(b, 'match:found')];
    b.emit('room:join', { roomCode });
    const [fa, fb] = await Promise.all(found);
    const countdowns = [next(a, 'countdown'), next(b, 'countdown')];
    a.emit('ready');
    b.emit('ready');
    await Promise.all(countdowns);
    const entry = gateway.registry.get(roomCode);
    if (playing) await waitFor(() => entry.room.phase === 'playing');
    return { a, b, fa, fb, ua, ub, entry };
  }

  const statsOf = async (u) => (await User.findById(u.id).lean()).stats;

  test('a finished match: one match saved, both players get their own new stats', async () => {
    const { a, b, fa, ua, ub, entry } = await match();
    const matchId = entry.room.matchId;
    const ends = [next(a, 'match:end'), next(b, 'match:end')];
    // Sides are random: give a's side the 10, whichever it is.
    entry.room.score = { left: 3, right: 3 };
    entry.room.score[fa.side] = 10;
    entry.room.scorePoint(fa.side); // a reaches 11-3
    const [endA, endB] = await Promise.all(ends);

    assert.equal(endA.counted, true);
    assert.equal(endA.winner, fa.side);
    assert.equal(endA.forfeit, false);
    assert.equal(endA.yourStats.wins, 1);
    assert.equal(endA.yourStats.losses, 0);
    assert.equal(endA.yourStats.rank, 1);
    assert.equal(endB.yourStats.wins, 0);
    assert.equal(endB.yourStats.losses, 1);
    assert.equal(typeof endB.yourStats.rank, 'number');

    const saved = await Match.find({ matchId }).lean();
    assert.equal(saved.length, 1);
    assert.equal(String(saved[0].winnerId), ua.id);
    assert.equal(saved[0].type, 'private');
    assert.ok(saved[0].durationMs >= 0);
    assert.equal((await statsOf(ua)).wins, 1);
    assert.equal((await statsOf(ub)).losses, 1);
  });

  test('leaving after a point: the leaver loses, reason left', async () => {
    const { a, b, fb, ua, ub, entry } = await match();
    const matchId = entry.room.matchId;
    entry.room.scorePoint(fb.side); // 1 point played
    const end = next(b, 'match:end');
    a.emit('leave');
    const payload = await end;
    assert.equal(payload.forfeit, true);
    assert.equal(payload.reason, 'left');
    assert.equal(payload.winner, fb.side);
    assert.equal(payload.counted, true);
    assert.equal(payload.yourStats.wins, 1);

    const saved = await Match.findOne({ matchId }).lean();
    assert.equal(saved.reason, 'left');
    assert.equal(String(saved.winnerId), ub.id);
    await waitFor(async () => (await statsOf(ua)).losses === 1);
  });

  test('not back in time: the player who dropped loses, reason timeout', async () => {
    const { a, b, fb, ua, entry } = await match();
    const matchId = entry.room.matchId;
    entry.room.scorePoint(fb.side);
    const end = next(b, 'match:end', 4000);
    a.disconnect();
    const payload = await end;
    assert.equal(payload.reason, 'timeout');
    assert.equal(payload.winner, fb.side);
    const saved = await Match.findOne({ matchId }).lean();
    assert.equal(saved.reason, 'timeout');
    assert.equal((await statsOf(ua)).losses, 1);
  });

  test('a forfeit before any point is not saved and changes no stats', async () => {
    const { a, b, ua, ub, entry } = await match({ playing: false });
    const matchId = entry.room.matchId;
    const end = next(b, 'match:end');
    a.emit('leave');
    const payload = await end;
    assert.equal(payload.forfeit, true);
    assert.equal(payload.counted, false);
    assert.deepEqual(payload.yourStats, {
      wins: 0,
      losses: 0,
      matchesPlayed: 0,
      pointsFor: 0,
      pointsAgainst: 0,
      rank: null,
    });
    await gateway.flush();
    assert.equal(await Match.countDocuments({ matchId }), 0);
    assert.equal((await statsOf(ua)).matchesPlayed, 0);
    assert.equal((await statsOf(ub)).matchesPlayed, 0);
  });

  test('rejoining the ended room re-sends your own result; the next match:found has the new stats', async () => {
    const { a, b, fa, ua, ub, entry } = await match();
    const ends = [next(a, 'match:end'), next(b, 'match:end')];
    entry.room.score = { left: 10, right: 10 };
    entry.room.score[fa.side] = 11;
    entry.room.scorePoint(fa.side); // 12-10
    await Promise.all(ends);

    // A second socket for b takes the seat in the ended room.
    const b2 = await connectAs(ub, ['match:found', 'match:end']);
    await b2.waits['match:found'];
    const again = await b2.waits['match:end'];
    assert.equal(again.yourStats.losses, 1, "b's own stats, not a's");
    assert.equal(again.yourStats.wins, 0);

    // Back to the menu, then the queue: the opponent's stats are the saved ones.
    const closed = next(a, 'room:closed');
    b2.emit('leave');
    await closed;
    const found = [next(a, 'match:found'), next(b2, 'match:found')];
    a.emit('queue:join');
    b2.emit('queue:join');
    const [foundA, foundB] = await Promise.all(found);
    assert.deepEqual(foundA.opponent, { username: ub.username, wins: 0, losses: 1 });
    assert.deepEqual(foundB.opponent, { username: ua.username, wins: 1, losses: 0 });
    assert.equal(b.connected, false, 'the first socket for b was replaced');
  });
});
