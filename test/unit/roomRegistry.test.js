import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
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

function setup({ queued = new Set(), codes } = {}) {
  const clock = fakeClock();
  const toUser = [];
  const toRoom = [];
  const closed = [];
  let i = 0;
  const registry = createRoomRegistry({
    emitToUser: (userId, event, payload) => toUser.push({ userId, event, payload }),
    emitToRoom: (code, event, payload) => toRoom.push({ code, event, payload }),
    onClose: (code, members) => closed.push({ code, members }),
    isBusy: (userId) => queued.has(userId),
    createRoom: (opts) => new Room({ ...opts, random: () => 0.1, createLoop: stubLoop, timers: noTimers }),
    timers: clock.timers,
    now: clock.now,
    ...(codes && { genCode: () => codes[i++] }),
  });
  return { registry, clock, toUser, toRoom, closed };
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

  test('leaving closes the room: the other player gets opponent_left, mappings cleared', () => {
    const { code, room } = ctx.registry.createQueueRoom('alice', 'bob');
    room.ready('alice');
    room.ready('bob');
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
