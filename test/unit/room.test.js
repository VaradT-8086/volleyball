import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../../server/core/config.js';
import { spawnX } from '../../server/game/physics.js';
import { PHASES, Room } from '../../server/game/Room.js';

function fakeTimers() {
  let id = 0;
  const pending = new Map();
  return {
    setTimeout(fn, ms) {
      id += 1;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout(handle) {
      pending.delete(handle);
    },
    // Runs every pending timer (and not timers they create).
    fireAll() {
      const due = [...pending.entries()];
      pending.clear();
      for (const [, t] of due) t.fn();
    },
    get pending() {
      return [...pending.values()];
    },
  };
}

function setup({ random = () => 0.1, ...opts } = {}) {
  const sent = [];
  const timers = fakeTimers();
  let loop;
  const room = new Room({
    broadcast: (event, payload) => sent.push({ event, payload }),
    random,
    timers,
    ...opts,
    createLoop: ({ onTick }) => {
      loop = {
        running: false,
        start() {
          this.running = true;
        },
        stop() {
          this.running = false;
        },
        tick: onTick,
      };
      return loop;
    },
  });
  const last = (event) => sent.filter((m) => m.event === event).at(-1)?.payload;
  return { room, sent, timers, loop: () => loop, last };
}

const keys = (k = {}) => ({ seq: 1, left: false, right: false, jump: false, ...k });

// Two players seated, both ready, countdown finished.
function playing(opts) {
  const ctx = setup(opts);
  ctx.room.addPlayer('a');
  ctx.room.addPlayer('b');
  ctx.room.ready('a');
  ctx.room.ready('b');
  ctx.timers.fireAll();
  assert.equal(ctx.room.phase, PHASES.PLAYING);
  return ctx;
}

// Put the ball just above the sand on `half`, falling.
function dropBallOn(room, half) {
  const x = half === 'left' ? GAME.FIELD_W / 2 - 60 : GAME.FIELD_W / 2 + 60;
  room.state = {
    ...room.state,
    left: { ...room.state.left, x: GAME.PLAYER_RADIUS },
    right: { ...room.state.right, x: GAME.FIELD_W - GAME.PLAYER_RADIUS },
    ball: { x, y: GAME.GROUND_Y - GAME.BALL_RADIUS - 1, vx: 0, vy: 5 },
  };
}

describe('Room', () => {
  let ctx;
  beforeEach(() => {
    ctx = setup();
  });

  test('seats left then right; a third player is rejected', () => {
    assert.equal(ctx.room.addPlayer('a'), 'left');
    assert.equal(ctx.room.addPlayer('b'), 'right');
    assert.equal(ctx.room.addPlayer('c'), null);
    assert.equal(ctx.room.addPlayer('a'), 'left', 'same id keeps its seat');
  });

  test('ready counts only in waiting_ready; countdown needs both seats ready', () => {
    ctx.room.addPlayer('a');
    ctx.room.ready('a');
    ctx.room.ready('a');
    ctx.room.ready('stranger');
    assert.equal(ctx.room.phase, PHASES.WAITING_READY);
    ctx.room.addPlayer('b');
    assert.equal(ctx.room.phase, PHASES.WAITING_READY);
    ctx.room.ready('b');
    assert.equal(ctx.room.phase, PHASES.COUNTDOWN, 'a stayed ready while alone');
    ctx.room.ready('b');
    assert.equal(ctx.timers.pending.length, 1, 'ready in countdown is ignored');
  });

  test('an opponent leaving before the start keeps the other player ready', () => {
    ctx.room.addPlayer('a');
    ctx.room.addPlayer('b');
    ctx.room.ready('a');
    ctx.room.removePlayer('b');
    ctx.room.addPlayer('c');
    ctx.room.ready('c');
    assert.equal(ctx.room.phase, PHASES.COUNTDOWN);
  });

  test('both ready: countdown event, loop starts, then playing after 3 s', () => {
    ctx.room.addPlayer('a');
    ctx.room.addPlayer('b');
    ctx.room.ready('a');
    ctx.room.ready('b');
    assert.deepEqual(ctx.last('countdown'), { seconds: 3 });
    assert.equal(ctx.loop().running, true);
    assert.equal(ctx.timers.pending[0].ms, GAME.COUNTDOWN_MS);
    ctx.loop().tick();
    assert.equal(ctx.last('state').phase, PHASES.COUNTDOWN);
    ctx.timers.fireAll();
    assert.equal(ctx.room.phase, PHASES.PLAYING);
  });

  test('first serve goes to a random side', () => {
    const left = playing({ random: () => 0.1 });
    assert.equal(left.room.state.ball.x, spawnX('left'));
    const right = playing({ random: () => 0.9 });
    assert.equal(right.room.state.ball.x, spawnX('right'));
  });

  test('input is ignored before the countdown and from strangers', () => {
    ctx.room.addPlayer('a');
    ctx.room.addPlayer('b');
    ctx.room.setInput('a', keys({ right: true, seq: 5 }));
    assert.deepEqual(ctx.room.inputs.left, { left: false, right: false, jump: false });
    assert.equal(ctx.room.ack.left, 0);
    const p = playing();
    p.room.setInput('stranger', keys({ right: true }));
    assert.deepEqual(p.room.inputs, { left: { left: false, right: false, jump: false }, right: { left: false, right: false, jump: false } });
  });

  test('each tick applies the latest input and broadcasts state in the 3.7 shape', () => {
    const p = playing();
    const x0 = p.room.state.right.x;
    p.room.setInput('b', keys({ left: true, seq: 7 }));
    p.loop().tick();
    const s = p.last('state');
    assert.deepEqual(Object.keys(s).sort(), ['ack', 'ball', 'left', 'phase', 'right', 'score', 't']);
    assert.deepEqual(Object.keys(s.ball).sort(), ['vx', 'vy', 'x', 'y']);
    assert.equal(s.right.x, x0 - GAME.PLAYER_SPEED);
    assert.equal(s.ack.right, 7);
    assert.equal(s.phase, PHASES.PLAYING);
  });

  test('a message can never set positions or the score', () => {
    const p = playing();
    const before = p.room.snapshot();
    p.room.setInput('a', { ...keys(), x: 999, y: 0, score: { left: 10, right: 0 }, ball: { x: 1 } });
    assert.deepEqual(Object.keys(p.room.inputs.left).sort(), ['jump', 'left', 'right']);
    p.loop().tick();
    const after = p.last('state');
    assert.deepEqual(after.score, before.score);
    assert.equal(after.left.x, before.left.x);
  });

  test('ball on the sand: point, point_pause, then serve above the side that lost it', () => {
    const p = playing();
    dropBallOn(p.room, 'left');
    p.loop().tick();
    assert.deepEqual(p.room.score, { left: 0, right: 1 });
    assert.equal(p.room.phase, PHASES.POINT_PAUSE);
    assert.equal(p.timers.pending[0].ms, GAME.POINT_PAUSE_MS);

    // players can still move during point_pause; the ball stays put
    const ball = p.room.state.ball;
    p.room.setInput('a', keys({ right: true }));
    p.loop().tick();
    assert.deepEqual(p.room.state.ball, ball);

    p.timers.fireAll();
    assert.equal(p.room.phase, PHASES.PLAYING);
    assert.equal(p.room.state.ball.x, spawnX('left'), 'left lost the point, so left serves');
  });

  test('11-9 ends the match with match:end and stops the loop', () => {
    const p = playing();
    p.room.score = { left: 10, right: 9 };
    dropBallOn(p.room, 'right');
    p.loop().tick();
    assert.equal(p.room.phase, PHASES.ENDED);
    assert.equal(p.loop().running, false);
    assert.equal(p.timers.pending.length, 0);
    assert.deepEqual(p.last('match:end'), { score: { left: 11, right: 9 }, winner: 'left', forfeit: false });
    assert.equal(p.last('state').phase, PHASES.ENDED);
  });

  test('10-10 then a point is 11-10 and play goes on', () => {
    const p = playing();
    p.room.score = { left: 10, right: 10 };
    dropBallOn(p.room, 'left');
    p.loop().tick();
    assert.deepEqual(p.room.score, { left: 10, right: 11 });
    assert.equal(p.room.phase, PHASES.POINT_PAUSE);
  });

  test('a player leaving resets the room and keeps the other player', () => {
    const p = playing();
    p.room.score = { left: 4, right: 2 };
    p.room.removePlayer('a');
    assert.equal(p.room.phase, PHASES.WAITING_READY);
    assert.deepEqual(p.room.score, { left: 0, right: 0 });
    assert.equal(p.loop().running, false);
    assert.equal(p.timers.pending.length, 0);
    assert.equal(p.room.sideOf('b'), 'right');
    assert.equal(p.room.addPlayer('c'), 'left');
    assert.equal(p.last('state').phase, PHASES.WAITING_READY);
  });
});

describe('Room (P3: matchmaking, sides, ready, rematch)', () => {
  let n;
  const ids = () => `match-${(n += 1)}`;
  beforeEach(() => {
    n = 0;
  });

  // A seated pair through seatPlayers: random 0.1 puts the first id on the left.
  function seated(opts = {}) {
    const ctx = setup({ newMatchId: ids, ...opts });
    ctx.room.seatPlayers('u1', 'u2');
    return ctx;
  }

  function ended(opts) {
    const ctx = seated(opts);
    ctx.room.ready('u1');
    ctx.room.ready('u2');
    ctx.timers.fireAll();
    ctx.room.score = { left: 10, right: 4 };
    dropBallOn(ctx.room, 'right');
    ctx.loop().tick();
    assert.equal(ctx.room.phase, PHASES.ENDED);
    return ctx;
  }

  test('a private room waits for an opponent, then seating moves it to waiting_ready', () => {
    const ctx = setup({ phase: PHASES.WAITING_OPPONENT });
    assert.equal(ctx.room.phase, PHASES.WAITING_OPPONENT);
    assert.equal(ctx.room.playerCount, 0);
    assert.equal(ctx.room.seatPlayers('u1', 'u2'), true);
    assert.equal(ctx.room.phase, PHASES.WAITING_READY);
    assert.equal(ctx.last('state').phase, PHASES.WAITING_READY);
    assert.equal(ctx.room.seatPlayers('u3', 'u4'), false, 'already full');
    assert.equal(ctx.room.sideOf('u3'), null);
  });

  test('sides are random: the server picks, from the injected random', () => {
    const a = seated({ random: () => 0.1 });
    assert.deepEqual(a.room.seats, { left: 'u1', right: 'u2' });
    const b = seated({ random: () => 0.9 });
    assert.deepEqual(b.room.seats, { left: 'u2', right: 'u1' });
  });

  test('a user is never seated against themselves', () => {
    const ctx = setup({ phase: PHASES.WAITING_OPPONENT });
    assert.equal(ctx.room.seatPlayers('u1', 'u1'), false);
    assert.equal(ctx.room.phase, PHASES.WAITING_OPPONENT);
  });

  test('ready is ignored while waiting for an opponent and from strangers', () => {
    const ctx = setup({ phase: PHASES.WAITING_OPPONENT });
    ctx.room.ready('u1');
    assert.equal(ctx.room.readySides.size, 0);
    ctx.room.seatPlayers('u1', 'u2');
    ctx.room.ready('stranger');
    ctx.room.ready('u1');
    assert.equal(ctx.room.phase, PHASES.WAITING_READY, 'the early ready was not kept');
    ctx.room.ready('u2');
    assert.equal(ctx.room.phase, PHASES.COUNTDOWN);
  });

  test('ready is tracked by userId: the same user twice is still one ready', () => {
    const ctx = seated();
    ctx.room.ready('u1');
    ctx.room.ready('u1');
    assert.equal(ctx.room.phase, PHASES.WAITING_READY);
  });

  test('records startedAt when play begins and endedAt at the end; onEnded is called', () => {
    let t = 1000;
    const endedWith = [];
    const ctx = ended({ now: () => (t += 10), onEnded: (w) => endedWith.push(w) });
    assert.equal(typeof ctx.room.startedAt, 'number');
    assert.ok(ctx.room.endedAt > ctx.room.startedAt);
    assert.deepEqual(endedWith, ['left']);
  });

  test('rematch: one player is not enough; both start the countdown straight away', () => {
    const ctx = ended();
    const firstMatch = ctx.room.matchId;
    ctx.room.rematch('u1');
    ctx.room.rematch('u1');
    ctx.room.rematch('stranger');
    assert.equal(ctx.room.phase, PHASES.ENDED);

    ctx.room.rematch('u2');
    assert.equal(ctx.room.phase, PHASES.COUNTDOWN, 'no ready step');
    assert.notEqual(ctx.room.matchId, firstMatch);
    assert.deepEqual(ctx.room.score, { left: 0, right: 0 });
    assert.deepEqual(ctx.room.seats, { left: 'u1', right: 'u2' }, 'same sides');
    assert.deepEqual(ctx.last('countdown'), { seconds: 3 });
    assert.equal(ctx.loop().running, true);
    assert.equal(ctx.room.startedAt, null);
    ctx.timers.fireAll();
    assert.equal(ctx.room.phase, PHASES.PLAYING);
  });

  test('rematch is ignored outside ended', () => {
    const ctx = seated();
    ctx.room.rematch('u1');
    ctx.room.rematch('u2');
    assert.equal(ctx.room.phase, PHASES.WAITING_READY);
    ctx.room.ready('u1');
    ctx.room.ready('u2');
    ctx.room.rematch('u1');
    ctx.room.rematch('u2');
    assert.equal(ctx.timers.pending.length, 1, 'still the one countdown timer');
  });

  test('a rematch vote does not carry over into the next match', () => {
    const ctx = ended();
    ctx.room.rematch('u1');
    ctx.room.rematch('u2');
    ctx.timers.fireAll();
    ctx.room.score = { left: 10, right: 0 };
    dropBallOn(ctx.room, 'right');
    ctx.loop().tick();
    assert.equal(ctx.room.phase, PHASES.ENDED);
    ctx.room.rematch('u2');
    assert.equal(ctx.room.phase, PHASES.ENDED);
  });
});
