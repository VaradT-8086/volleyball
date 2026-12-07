import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../../server/core/config.js';
import { PHASES, Room } from '../../server/game/Room.js';
import { ENDED_IDLE_MS, WAITING_IDLE_MS, createRoomRegistry } from '../../server/matchmaking/roomRegistry.js';

// Timers that run when the fake clock passes their due time.
function fakeClock() {
  let t = 0;
  let id = 0;
  const pending = new Map();
  return {
    now: () => t,
    timers: {
      setTimeout(fn, ms) {
        id += 1;
        pending.set(id, { fn, at: t + ms });
        return id;
      },
      clearTimeout(handle) {
        pending.delete(handle);
      },
    },
    advance(ms) {
      t += ms;
      for (const [key, timer] of [...pending]) {
        if (timer.at <= t && pending.has(key)) {
          pending.delete(key);
          timer.fn();
        }
      }
    },
    get pendingCount() {
      return pending.size;
    },
  };
}

const stubLoop = () => ({ start() {}, stop() {} });
const noTimers = { setTimeout: () => 0, clearTimeout() {} };

function setup({ queued = new Set(), codes, offline = new Set() } = {}) {
  const clock = fakeClock();
  const toUser = [];
  const toRoom = [];
  const closed = [];
  const ended = [];
  let i = 0;
  const registry = createRoomRegistry({
    emitToUser: (userId, event, payload) => toUser.push({ userId, event, payload }),
    emitToRoom: (code, event, payload) => toRoom.push({ code, event, payload }),
    onClose: (code, members) => closed.push({ code, members }),
    onMatchEnded: (entry, summary) => ended.push({ entry, summary }),
    isBusy: (userId) => queued.has(userId),
    isConnected: (userId) => !offline.has(userId),
    createRoom: (opts) => new Room({ ...opts, random: () => 0.1, createLoop: stubLoop, timers: noTimers }),
    timers: clock.timers,
    now: clock.now,
    ...(codes && { genCode: () => codes[i++] }),
  });
  return { registry, clock, toUser, toRoom, closed, ended, offline };
}

describe('roomRegistry', () => {
  let ctx;
  beforeEach(() => {
    ctx = setup();
  });

  test('create a private room, then a second user joins: both seated, waiting_ready', () => {
    const { code, room } = ctx.registry.createPrivate('alice');
    assert.match(code, /^[A-Z2-9]{6}$/);
    assert.equal(room.phase, PHASES.WAITING_OPPONENT);
    assert.equal(ctx.registry.roomOf('alice').code, code);

    const res = ctx.registry.join('bob', code.toLowerCase());
    assert.equal(res.error, undefined);
    assert.equal(res.entry.code, code);
    assert.equal(room.phase, PHASES.WAITING_READY);
    assert.deepEqual(room.seats, { left: 'alice', right: 'bob' });
    assert.equal(ctx.registry.roomOf('bob').code, code);
    assert.equal(ctx.clock.pendingCount, 0, 'idle timer cleared once the room is full');
  });

  test('a queue room seats both at once with the type recorded', () => {
    const entry = ctx.registry.createQueueRoom('alice', 'bob');
    assert.equal(entry.type, 'queue');
    assert.equal(entry.room.phase, PHASES.WAITING_READY);
    assert.equal(entry.room.sideOf('bob'), 'right');
    assert.equal(ctx.registry.join('carol', entry.code).error, 'room_full', 'never joinable by code');
  });

  test('bad format, unknown code and your own room are all bad_code', () => {
    const { code } = ctx.registry.createPrivate('alice');
    assert.equal(ctx.registry.join('bob', 'ABC1O0').error, 'bad_code');
    assert.equal(ctx.registry.join('bob', '').error, 'bad_code');
    assert.equal(ctx.registry.join('bob', code === 'ZZZZZZ' ? 'YYYYYY' : 'ZZZZZZ').error, 'bad_code');
    assert.equal(ctx.registry.join('alice', code).error, 'bad_code');
    assert.equal(ctx.registry.get(code).room.phase, PHASES.WAITING_OPPONENT);
  });

  test('a full room is room_full', () => {
    const { code } = ctx.registry.createPrivate('alice');
    ctx.registry.join('bob', code);
    assert.equal(ctx.registry.join('carol', code).error, 'room_full');
    assert.equal(ctx.registry.roomOf('carol'), null);
  });

  test('a queued user or one already in a room is already_busy', () => {
    const queued = new Set(['bob']);
    const c = setup({ queued });
    const { code } = c.registry.createPrivate('alice');
    assert.equal(c.registry.join('bob', code).error, 'already_busy');
    c.registry.createPrivate('carol');
    assert.equal(c.registry.join('carol', code).error, 'already_busy');
    assert.equal(c.registry.get(code).room.phase, PHASES.WAITING_OPPONENT);
  });

  test('join limit: 5 attempts per minute per user, then rate_limited, then allowed again', () => {
    const { code } = ctx.registry.createPrivate('alice');
    for (let i = 0; i < 5; i += 1) assert.equal(ctx.registry.join('mallory', 'AAAAAA').error, 'bad_code');
    assert.equal(ctx.registry.join('mallory', code).error, 'rate_limited', 'even a right code');
    assert.equal(ctx.registry.join('bob', 'AAAAAA').error, 'bad_code', 'limit is per user');
    ctx.clock.advance(59_999);
    assert.equal(ctx.registry.join('mallory', code).error, 'rate_limited');
    ctx.clock.advance(1);
    assert.equal(ctx.registry.join('mallory', code).error, undefined);
  });

  test('a private room with no opponent is deleted after 10 minutes', () => {
    const { code } = ctx.registry.createPrivate('alice');
    ctx.clock.advance(WAITING_IDLE_MS - 1);
    assert.notEqual(ctx.registry.get(code), null);
    ctx.clock.advance(1);
    assert.equal(ctx.registry.get(code), null);
    assert.equal(ctx.registry.roomOf('alice'), null);
    assert.deepEqual(ctx.toUser, [{ userId: 'alice', event: 'room:closed', payload: { reason: 'idle' } }]);
  });

  test('an ended room is deleted after 2 idle minutes; a rematch stops the timer', () => {
    const a = ctx.registry.createQueueRoom('alice', 'bob');
    a.room.end('left');
    ctx.clock.advance(ENDED_IDLE_MS);
    assert.equal(ctx.registry.get(a.code), null);
    assert.deepEqual(
      ctx.toUser.map((m) => [m.userId, m.payload.reason]),
      [
        ['alice', 'idle'],
        ['bob', 'idle'],
      ],
    );

    const b = ctx.registry.createQueueRoom('alice', 'bob');
    b.room.end('right');
    ctx.registry.rematch('alice');
    assert.equal(b.room.phase, PHASES.ENDED);
    ctx.registry.rematch('bob');
    assert.equal(b.room.phase, PHASES.COUNTDOWN);
    ctx.clock.advance(ENDED_IDLE_MS);
    assert.equal(ctx.registry.get(b.code), b, 'still there after the rematch started');
  });

  test('leaving before the match starts closes the room: the other player gets opponent_left', () => {
    const { code } = ctx.registry.createQueueRoom('alice', 'bob');
    assert.equal(ctx.registry.leave('alice'), true);
    assert.equal(ctx.registry.get(code), null);
    assert.equal(ctx.registry.roomOf('alice'), null);
    assert.equal(ctx.registry.roomOf('bob'), null);
    assert.deepEqual(ctx.toUser, [{ userId: 'bob', event: 'room:closed', payload: { reason: 'opponent_left' } }]);
    assert.deepEqual(ctx.closed, [{ code, members: ['alice', 'bob'] }]);
    assert.equal(ctx.registry.leave('alice'), false, 'idempotent');
  });

  test('the creator leaving a waiting room deletes it and tells no one', () => {
    const { code } = ctx.registry.createPrivate('alice');
    ctx.registry.leave('alice');
    assert.equal(ctx.registry.get(code), null);
    assert.deepEqual(ctx.toUser, []);
    assert.equal(ctx.clock.pendingCount, 0);
  });

  test('room broadcasts go to the room channel', () => {
    const { code } = ctx.registry.createQueueRoom('alice', 'bob');
    assert.ok(ctx.toRoom.some((m) => m.code === code && m.event === 'state'));
  });

  test('codes are unique: a collision is retried', () => {
    const c = setup({ codes: ['AAAAAA', 'AAAAAA', 'BBBBBB'] });
    assert.equal(c.registry.createPrivate('alice').code, 'AAAAAA');
    assert.equal(c.registry.createPrivate('bob').code, 'BBBBBB');
  });

  test('dispose stops every room and timer without notifying anyone', () => {
    ctx.registry.createPrivate('alice');
    ctx.registry.createQueueRoom('bob', 'carol');
    ctx.registry.dispose();
    assert.equal(ctx.registry.size, 0);
    ctx.clock.advance(WAITING_IDLE_MS);
    assert.deepEqual(ctx.toUser, []);
  });
});

describe('roomRegistry (P4: pause, rejoin, forfeit)', () => {
  // A queue room in countdown (alice left, bob right with random 0.1).
  function inMatch(opts) {
    const ctx = setup(opts);
    const entry = ctx.registry.createQueueRoom('alice', 'bob');
    entry.room.ready('alice');
    entry.room.ready('bob');
    assert.equal(entry.room.phase, PHASES.COUNTDOWN);
    return { ...ctx, entry, room: entry.room };
  }

  test('a disconnect during a match pauses it and keeps both seats', () => {
    const c = inMatch();
    assert.equal(c.registry.disconnect('alice'), true);
    assert.equal(c.room.phase, PHASES.PAUSED);
    assert.equal(c.registry.roomOf('alice'), c.entry, 'seat kept');
    assert.deepEqual(c.toUser, [], 'no room:closed');
    assert.ok(c.toRoom.some((m) => m.event === 'match:paused'));
  });

  test('a replaced socket pauses while the budget lasts, then only restarts the seq count', () => {
    const c = inMatch();
    const count = (event) => c.toRoom.filter((m) => m.event === event).length;
    for (let i = 0; i < GAME.PAUSE_LIMIT; i += 1) c.registry.rejoin('alice'); // second tab or reload
    assert.equal(count('match:paused'), GAME.PAUSE_LIMIT);
    const countdowns = count('countdown');
    c.room.ack.left = 7;
    c.registry.rejoin('alice');
    assert.equal(count('match:paused'), GAME.PAUSE_LIMIT, 'no 4th pause');
    assert.equal(count('countdown'), countdowns, 'no countdown');
    assert.equal(c.room.ack.left, 0);
    assert.equal(c.room.phase, PHASES.COUNTDOWN);
  });

  test('a disconnect outside a match closes the room as before', () => {
    const c = setup();
    const { code } = c.registry.createQueueRoom('alice', 'bob');
    c.registry.disconnect('bob');
    assert.equal(c.registry.get(code), null);
    assert.deepEqual(c.toUser, [{ userId: 'alice', event: 'room:closed', payload: { reason: 'opponent_left' } }]);

    const w = c.registry.createPrivate('carol');
    c.registry.disconnect('carol');
    assert.equal(c.registry.get(w.code), null, "the creator's waiting room is deleted");
  });

  test('rejoin resumes a paused seat; a running match restarts with a countdown', () => {
    const c = inMatch();
    c.registry.disconnect('bob');
    assert.equal(c.registry.rejoin('bob'), c.entry);
    assert.equal(c.room.phase, PHASES.COUNTDOWN);
    assert.ok(c.toRoom.some((m) => m.event === 'match:resumed'));

    const n = c.toRoom.filter((m) => m.event === 'countdown').length;
    c.registry.rejoin('alice'); // replaced socket: alice never dropped
    assert.equal(c.room.phase, PHASES.COUNTDOWN);
    assert.equal(c.toRoom.filter((m) => m.event === 'countdown').length, n + 1);
    assert.equal(c.registry.rejoin('nobody'), null);
  });

  test('removal for breaking the rules mid-match is a forfeit with reason kicked', () => {
    const c = inMatch();
    assert.equal(c.registry.leave('alice', { reason: 'kicked' }), true);
    assert.equal(c.room.phase, PHASES.ENDED);
    assert.deepEqual(
      { winner: c.ended[0].summary.winner, forfeit: c.ended[0].summary.forfeit, reason: c.ended[0].summary.reason },
      { winner: 'right', forfeit: true, reason: 'kicked' },
    );
    assert.equal(c.registry.roomOf('alice'), null);
    assert.equal(c.registry.roomOf('bob'), c.entry);
  });

  test('removal outside a match closes the room like a leave', () => {
    const c = setup();
    const { code } = c.registry.createQueueRoom('alice', 'bob');
    assert.equal(c.registry.leave('alice', { reason: 'kicked' }), true);
    assert.equal(c.registry.get(code), null);
    assert.deepEqual(c.toUser, [{ userId: 'bob', event: 'room:closed', payload: { reason: 'opponent_left' } }]);
  });

  test('rejoin outside a match changes nothing in the room', () => {
    const c = setup();
    const entry = c.registry.createQueueRoom('alice', 'bob');
    assert.equal(c.registry.rejoin('alice'), entry);
    assert.equal(entry.room.phase, PHASES.WAITING_READY);
  });

  test('a deliberate leave mid-match forfeits and frees the leaver at once', () => {
    const c = inMatch();
    assert.equal(c.registry.leave('alice'), true);
    assert.equal(c.room.phase, PHASES.ENDED);
    assert.equal(c.ended.length, 1, 'onMatchEnded once');
    const { entry, summary } = c.ended[0];
    assert.equal(entry, c.entry);
    assert.equal(summary.matchId, c.room.matchId);
    assert.deepEqual(summary.seats, c.room.seats);
    assert.deepEqual(
      { score: summary.score, winner: summary.winner, forfeit: summary.forfeit, reason: summary.reason },
      { score: { left: 0, right: 0 }, winner: 'right', forfeit: true, reason: 'left' },
    );
    assert.equal(c.registry.roomOf('alice'), null, 'alice can queue again');
    assert.equal(c.registry.roomOf('bob'), c.entry, 'bob sees the result');
    assert.deepEqual(c.toUser, [], 'no room:closed for bob');

    c.registry.leave('bob'); // Back to menu from the result screen
    assert.equal(c.registry.get(c.entry.code), null);
    assert.deepEqual(c.toUser, [], 'alice, already gone, is not told either');
  });

  test('a deliberate leave while the other player is away deletes the room', () => {
    const c = inMatch();
    c.registry.disconnect('bob');
    c.offline.add('bob');
    c.registry.leave('alice');
    assert.equal(c.registry.get(c.entry.code), null);
    assert.equal(c.registry.roomOf('bob'), null);
  });

  test('timed out: the winner sees the result; the loser can still come back to it', () => {
    const c = inMatch();
    c.registry.disconnect('bob');
    c.offline.add('bob');
    c.room.end('left', { forfeit: 'timeout' }); // what bob's deadline does
    assert.equal(c.registry.roomOf('bob'), c.entry, 'still mapped for the 2-minute idle window');
    c.offline.delete('bob');
    assert.equal(c.registry.rejoin('bob'), c.entry);
    assert.equal(c.room.phase, PHASES.ENDED);
    c.clock.advance(ENDED_IDLE_MS);
    assert.equal(c.registry.get(c.entry.code), null);
  });

  test('after a forfeit the loser leaving only detaches them; the winner stays until idle', () => {
    for (const how of ['leave', 'disconnect']) {
      const c = inMatch();
      c.registry.disconnect('bob');
      c.room.end('left', { forfeit: 'timeout' }); // bob's deadline
      c.registry.rejoin('bob'); // bob comes back to see the result
      assert.equal(c.registry[how]('bob'), true, how);
      assert.equal(c.registry.roomOf('bob'), null, how);
      assert.equal(c.registry.roomOf('alice'), c.entry, `${how}: winner still on the result`);
      assert.deepEqual(c.toUser, [], `${how}: no room:closed for the winner`);
      c.clock.advance(ENDED_IDLE_MS);
      assert.equal(c.registry.get(c.entry.code), null, how);
      assert.deepEqual(c.toUser, [{ userId: 'alice', event: 'room:closed', payload: { reason: 'idle' } }], how);
    }
  });

  test('after a forfeit the winner leaving closes the room as usual', () => {
    const c = inMatch();
    c.registry.disconnect('bob');
    c.room.end('left', { forfeit: 'timeout' });
    c.registry.rejoin('bob');
    c.registry.leave('alice');
    assert.equal(c.registry.get(c.entry.code), null);
    assert.deepEqual(c.toUser, [{ userId: 'bob', event: 'room:closed', payload: { reason: 'opponent_left' } }]);
  });

  test('both players gone: the room is deleted when the match ends', () => {
    const c = inMatch();
    c.registry.disconnect('alice');
    c.registry.disconnect('bob');
    c.offline.add('alice');
    c.offline.add('bob');
    c.room.end('right', { forfeit: 'timeout' }); // the first deadline
    assert.equal(c.registry.get(c.entry.code), null);
    assert.equal(c.registry.roomOf('alice'), null);
    assert.deepEqual(c.toUser, []);
  });
});
