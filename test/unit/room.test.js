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
  ctx.room.seatPlayers('a', 'b');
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

  test('ready in countdown is ignored', () => {
    ctx.room.seatPlayers('a', 'b');
    ctx.room.ready('a');
    ctx.room.ready('b');
    assert.equal(ctx.room.phase, PHASES.COUNTDOWN);
    ctx.room.ready('b');
    assert.equal(ctx.timers.pending.length, 1);
  });

  test('both ready: countdown event, loop starts, then playing after 3 s', () => {
    ctx.room.seatPlayers('a', 'b');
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
    ctx.room.seatPlayers('a', 'b');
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

  test('state messages are compact: numbers rounded to 1 decimal place', () => {
    const p = playing();
    p.room.state = {
      ...p.room.state,
      ball: { x: 400.123, y: 120.456, vx: 3.25, vy: -0.04 },
      left: { ...p.room.state.left, x: 200.06, vy: -12.999 },
    };
    const s = p.room.snapshot();
    assert.deepEqual(s.ball, { x: 400.1, y: 120.5, vx: 3.3, vy: 0 });
    assert.equal(Object.is(s.ball.vy, -0), false, 'no -0');
    assert.equal(s.left.x, 200.1);
    assert.equal(s.left.vy, -13);
    assert.equal(p.room.state.ball.x, 400.123, 'the simulation keeps full precision');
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

  test('11-9 ends the match and stops the loop; the room itself sends no match:end', () => {
    const p = playing();
    p.room.score = { left: 10, right: 9 };
    dropBallOn(p.room, 'right');
    p.loop().tick();
    assert.equal(p.room.phase, PHASES.ENDED);
    assert.equal(p.loop().running, false);
    assert.equal(p.timers.pending.length, 0);
    assert.deepEqual(p.room.lastResult, { score: { left: 11, right: 9 }, winner: 'left', forfeit: false });
    assert.equal(p.last('state').phase, PHASES.ENDED);
    assert.equal(p.last('match:end'), undefined, 'the gateway sends it after the save');
  });

  test('10-10 then a point is 11-10 and play goes on', () => {
    const p = playing();
    p.room.score = { left: 10, right: 10 };
    dropBallOn(p.room, 'left');
    p.loop().tick();
    assert.deepEqual(p.room.score, { left: 10, right: 11 });
    assert.equal(p.room.phase, PHASES.POINT_PAUSE);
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

  test('records startedAt when play begins and endedAt at the end; onEnded gets the summary', () => {
    let t = 1000;
    const endedWith = [];
    const ctx = ended({ now: () => (t += 10), onEnded: (summary) => endedWith.push(summary) });
    assert.equal(typeof ctx.room.startedAt, 'number');
    assert.ok(ctx.room.endedAt > ctx.room.startedAt);
    assert.equal(endedWith.length, 1);
    const [summary] = endedWith;
    assert.deepEqual(summary, {
      matchId: ctx.room.matchId,
      score: { ...ctx.room.score },
      winner: 'left',
      forfeit: false,
      seats: { ...ctx.room.seats },
      startedAt: ctx.room.startedAt,
      endedAt: ctx.room.endedAt,
    });
    summary.score.left = 99;
    assert.notEqual(ctx.room.score.left, 99, 'the summary is a copy');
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

describe('Room (P4: pause, rejoin, forfeit)', () => {
  const W = GAME.REJOIN_WINDOW_MS;
  let t;
  const now = () => t;
  beforeEach(() => {
    t = 1_000_000;
  });

  // 'a' is left and 'b' right (random 0.1); countdown done, playing.
  const live = () => playing({ now });
  const events = (ctx, event) => ctx.sent.filter((m) => m.event === event).map((m) => m.payload);

  test('a disconnect mid-match pauses: loop stopped, score frozen, match:paused to the room', () => {
    const p = live();
    p.room.score = { left: 3, right: 2 };
    p.room.setInput('a', keys({ right: true, seq: 9 }));
    assert.equal(p.room.disconnect('a'), true);
    assert.equal(p.room.phase, PHASES.PAUSED);
    assert.equal(p.loop().running, false);
    assert.deepEqual(p.last('match:paused'), { who: 'left', secondsLeft: W / 1000 });
    assert.equal(p.last('state').phase, PHASES.PAUSED);
    assert.deepEqual(p.timers.pending.map((x) => x.ms), [W], 'only the rejoin deadline');
    assert.deepEqual(p.room.inputs.left, { left: false, right: false, jump: false }, 'keys released');

    p.room.setInput('b', keys({ left: true, seq: 4 }));
    assert.deepEqual(p.room.inputs.right, { left: false, right: false, jump: false }, 'no input while paused');
    p.room.ready('b');
    p.room.rematch('b');
    assert.equal(p.room.phase, PHASES.PAUSED);
    assert.deepEqual(p.room.score, { left: 3, right: 2 });
  });

  test('rejoin: match:resumed, a countdown that keeps the state, then playing', () => {
    const p = live();
    p.room.score = { left: 4, right: 1 };
    p.room.state = { ...p.room.state, ball: { x: 321, y: 111, vx: 2, vy: -3 } };
    p.room.disconnect('b');
    p.room.ack.right = 50;
    assert.equal(p.room.rejoin('b'), true);
    assert.equal(events(p, 'match:resumed').length, 1);
    assert.equal(p.room.phase, PHASES.COUNTDOWN);
    assert.deepEqual(p.last('countdown'), { seconds: 3 });
    assert.equal(p.loop().running, true);
    assert.deepEqual(p.room.state.ball, { x: 321, y: 111, vx: 2, vy: -3 }, 'no new serve');
    assert.deepEqual(p.room.score, { left: 4, right: 1 });
    assert.equal(p.room.ack.right, 0, 'the new client starts its seq at 0');
    assert.deepEqual(p.timers.pending.map((x) => x.ms), [GAME.COUNTDOWN_MS], 'deadline cancelled');
    p.timers.fireAll();
    assert.equal(p.room.phase, PHASES.PLAYING);
  });

  test('seq must increase: replays and old seqs are dropped (workflow.md 3.8)', () => {
    const p = live();
    assert.equal(p.room.setInput('a', keys({ right: true, seq: 5 })), true);
    assert.equal(p.room.setInput('a', keys({ left: true, seq: 5 })), false, 'replay');
    assert.equal(p.room.setInput('a', keys({ left: true, seq: 3 })), false, 'old');
    assert.equal(p.room.setInput('a', keys({ left: true, seq: 0 })), false);
    assert.deepEqual(p.room.inputs.left, { left: false, right: true, jump: false });
    assert.equal(p.room.ack.left, 5);
    assert.equal(p.room.setInput('a', keys({ jump: true, seq: 6 })), true);
    assert.equal(p.room.ack.left, 6);
    assert.equal(p.room.setInput('b', keys({ left: true, seq: 1 })), true, 'each side has its own count');
  });

  test('the seq count starts again on rejoin and on a rematch', () => {
    const p = live();
    p.room.setInput('a', keys({ seq: 40 }));
    p.room.disconnect('a');
    p.room.rejoin('a');
    assert.equal(p.room.setInput('a', keys({ right: true, seq: 1 })), true, 'the rejoined client counts from 0');

    const r = live();
    r.room.setInput('a', keys({ seq: 70 }));
    r.room.score = { left: 10, right: 0 };
    dropBallOn(r.room, 'right');
    r.loop().tick();
    assert.equal(r.room.phase, PHASES.ENDED);
    r.room.rematch('a');
    r.room.rematch('b');
    assert.equal(r.room.phase, PHASES.COUNTDOWN);
    assert.equal(r.room.setInput('a', keys({ right: true, seq: 1 })), true, 'a new match counts from 0');
  });

  test('a pause during point_pause still gives the owed serve on resume', () => {
    const p = live();
    dropBallOn(p.room, 'left');
    p.loop().tick();
    assert.equal(p.room.phase, PHASES.POINT_PAUSE);
    p.room.disconnect('a');
    p.room.rejoin('a');
    assert.equal(p.room.state.ball.x, spawnX('left'), 'left lost the point, so left serves');
    p.timers.fireAll();
    assert.equal(p.room.phase, PHASES.PLAYING);
  });

  test('the deadline passing is a forfeit: the player who stayed wins', () => {
    const p = live();
    p.room.score = { left: 5, right: 7 };
    p.room.disconnect('b');
    p.timers.fireAll();
    assert.equal(p.room.phase, PHASES.ENDED);
    assert.deepEqual(p.room.lastResult, { score: { left: 5, right: 7 }, winner: 'left', forfeit: true, reason: 'timeout' });
    assert.equal(p.room.rejoin('b'), false, 'too late');
  });

  test('another account cannot take the seat', () => {
    const p = live();
    p.room.disconnect('a');
    assert.equal(p.room.rejoin('stranger'), false);
    assert.equal(p.room.rejoin('b'), false, 'b never left');
    assert.equal(p.room.phase, PHASES.PAUSED);
    assert.equal(p.room.sideOf('stranger'), null);
  });

  test('both away: one back stays paused; the first to leave loses at their deadline', () => {
    const p = live();
    p.room.disconnect('a'); // a's deadline: t + W
    t += 10_000;
    p.room.disconnect('b'); // b's deadline: t + 10 s + W
    assert.deepEqual(events(p, 'match:paused').map((m) => m.who), ['left', 'right']);
    assert.equal(p.timers.pending.at(-1).ms, W - 10_000, 'a goes first');

    p.timers.fireAll();
    assert.equal(p.room.phase, PHASES.ENDED);
    assert.equal(p.room.lastResult.winner, 'right', 'a left first, so a loses');

    const q = live();
    q.room.disconnect('a');
    t += 10_000;
    q.room.disconnect('b');
    q.room.rejoin('a');
    assert.equal(q.room.phase, PHASES.PAUSED, 'b is still away');
    assert.equal(events(q, 'match:resumed').length, 0);
    assert.equal(q.timers.pending.at(-1).ms, W, "re-armed for b's deadline");
    q.room.rejoin('b');
    assert.equal(q.room.phase, PHASES.COUNTDOWN);
  });

  test('a deliberate leave forfeits at once in countdown, playing, point_pause and paused', () => {
    const c = setup({ now });
    c.room.seatPlayers('a', 'b');
    c.room.ready('a');
    c.room.ready('b');
    assert.equal(c.room.forfeit('a'), true);
    assert.deepEqual(c.room.lastResult, { score: { left: 0, right: 0 }, winner: 'right', forfeit: true, reason: 'left' });

    const p = live();
    p.room.forfeit('b');
    assert.equal(p.room.lastResult.winner, 'left');

    const q = live();
    dropBallOn(q.room, 'left');
    q.loop().tick();
    q.room.forfeit('a');
    assert.deepEqual(q.room.lastResult, { score: { left: 0, right: 1 }, winner: 'right', forfeit: true, reason: 'left' });
    assert.equal(q.timers.pending.length, 0, 'no serve timer left');

    const r = live();
    r.room.disconnect('a');
    r.room.forfeit('b'); // b leaves on purpose while a is away
    assert.equal(r.room.lastResult.winner, 'left');
    assert.equal(r.timers.pending.length, 0);
  });

  test('no pause or forfeit before the match starts or after it ends', () => {
    const c = setup({ now });
    c.room.seatPlayers('a', 'b');
    assert.equal(c.room.disconnect('a'), false);
    assert.equal(c.room.forfeit('a'), false);
    assert.equal(c.room.phase, PHASES.WAITING_READY);

    const p = live();
    p.room.score = { left: 10, right: 0 };
    dropBallOn(p.room, 'right');
    p.loop().tick();
    assert.equal(p.room.phase, PHASES.ENDED);
    assert.equal(p.room.disconnect('a'), false);
    assert.equal(p.room.forfeit('a'), false);
    assert.equal(p.room.lastResult.forfeit, false);
  });

  test('the result says why a forfeit happened; a normal end has no reason', () => {
    const p = live();
    p.room.forfeit('a');
    assert.equal(p.room.lastResult.reason, 'left');
    const q = live();
    q.room.disconnect('b');
    q.timers.fireAll();
    assert.equal(q.room.lastResult.reason, 'timeout');
    assert.equal(q.room.lastResult.reason, 'timeout', 'kept for rejoin');
    const k = live();
    assert.equal(k.room.forfeit('a', 'kicked'), true);
    assert.deepEqual(k.room.lastResult, { score: { left: 0, right: 0 }, winner: 'right', forfeit: true, reason: 'kicked' });
    assert.equal(k.room.summary().reason, 'kicked');
    const r = live();
    r.room.score = { left: 10, right: 0 };
    dropBallOn(r.room, 'right');
    r.loop().tick();
    assert.equal('reason' in r.room.lastResult, false);
  });

  test('no rematch after a forfeit', () => {
    const p = live();
    p.room.forfeit('a');
    p.room.rematch('a');
    p.room.rematch('b');
    assert.equal(p.room.phase, PHASES.ENDED);
  });
});

// A clock whose timers fire in due order as time advances, so pause lengths
// and the 60 s budget can be measured (workflow.md 3.10).
function clockTimers(start = 1_000_000) {
  let t = start;
  let id = 0;
  const pending = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) {
      id += 1;
      pending.set(id, { fn, at: t + ms });
      return id;
    },
    clearTimeout(handle) {
      pending.delete(handle);
    },
    advance(ms) {
      const target = t + ms;
      for (;;) {
        let due = null;
        for (const entry of pending) if (entry[1].at <= target && (!due || entry[1].at < due[1].at)) due = entry;
        if (!due) break;
        pending.delete(due[0]);
        t = due[1].at;
        due[1].fn();
      }
      t = target;
    },
  };
}

describe('Room (P6: pause budget per player per match)', () => {
  const W = GAME.REJOIN_WINDOW_MS;
  const CD = GAME.COUNTDOWN_MS;
  const NO_KEYS = { left: false, right: false, jump: false };

  // 'a' is left and 'b' right (random 0.1); countdown done, playing.
  function live() {
    const clock = clockTimers();
    const ctx = setup({ now: clock.now, timers: clock });
    ctx.room.seatPlayers('a', 'b');
    ctx.room.ready('a');
    ctx.room.ready('b');
    clock.advance(CD);
    assert.equal(ctx.room.phase, PHASES.PLAYING);
    const count = (event) => ctx.sent.filter((m) => m.event === event).length;
    // A pause of `ms` by `id`: drop, wait, come back, countdown done.
    const pauseFor = (id, ms) => {
      assert.equal(ctx.room.disconnect(id), true);
      assert.equal(ctx.room.phase, PHASES.PAUSED);
      clock.advance(ms);
      ctx.room.rejoin(id);
      clock.advance(CD);
      assert.equal(ctx.room.phase, PHASES.PLAYING);
    };
    return { ...ctx, clock, count, pauseFor };
  }

  test('3 pauses, then a 4th disconnect does not pause: the match plays on without them', () => {
    const p = live();
    for (let i = 0; i < 3; i += 1) p.pauseFor('a', 1000);
    assert.deepEqual(p.room.budget.left, { pauses: 3, usedMs: 3000 });
    p.room.setInput('a', keys({ right: true, seq: 1 }));

    assert.equal(p.room.disconnect('a'), true);
    assert.equal(p.room.phase, PHASES.PLAYING, 'no pause');
    assert.equal(p.loop().running, true);
    assert.equal(p.count('match:paused'), 3);
    assert.deepEqual(p.last('match:away'), { who: 'left', secondsLeft: W / 1000 });
    assert.deepEqual(p.room.inputs.left, NO_KEYS, 'their blob stands still');
    assert.equal(p.room.budget.left.pauses, 3);

    // The opponent can still play (and score) meanwhile.
    assert.equal(p.room.setInput('b', keys({ left: true, seq: 1 })), true);
    const x0 = p.room.state.right.x;
    p.loop().tick();
    assert.ok(p.room.state.right.x < x0);

    // Back within the window: they just play on, no countdown.
    const countdowns = p.count('countdown');
    p.clock.advance(5000);
    assert.equal(p.room.rejoin('a'), true);
    assert.deepEqual(p.last('match:back'), { who: 'left' });
    assert.equal(p.room.phase, PHASES.PLAYING);
    assert.equal(p.count('countdown'), countdowns);
    assert.equal(p.room.ack.left, 0);
    assert.equal(p.room.setInput('a', keys({ right: true, seq: 1 })), true);
    p.clock.advance(W);
    assert.equal(p.room.phase, PHASES.PLAYING, 'the old deadline is gone');
  });

  test('no pause left and not back within 30 s: a timeout forfeit', () => {
    const p = live();
    for (let i = 0; i < 3; i += 1) p.pauseFor('a', 1000);
    p.room.disconnect('a');
    p.clock.advance(W - 1);
    assert.equal(p.room.phase, PHASES.PLAYING);
    p.clock.advance(1);
    assert.equal(p.room.phase, PHASES.ENDED);
    assert.deepEqual(p.room.lastResult, { score: { left: 0, right: 0 }, winner: 'right', forfeit: true, reason: 'timeout' });
  });

  test('the 60 s total cuts a pause short; the match resumes while they are still away', () => {
    const p = live();
    p.pauseFor('a', 25_000);
    p.pauseFor('a', 25_000);
    assert.equal(p.room.budget.left.usedMs, 50_000);

    p.room.disconnect('a');
    assert.deepEqual(p.last('match:paused'), { who: 'left', secondsLeft: 10 }, 'what is left of the budget, not 30 s');
    p.clock.advance(10_000 - 1);
    assert.equal(p.room.phase, PHASES.PAUSED);
    p.clock.advance(1);
    assert.equal(p.room.phase, PHASES.COUNTDOWN, 'resumes with the normal countdown');
    assert.equal(p.count('match:resumed'), 3);
    assert.deepEqual(p.last('match:away'), { who: 'left', secondsLeft: 20 });
    assert.equal(p.room.isAway('a'), true);
    assert.equal(p.room.budget.left.usedMs, 60_000);
    p.clock.advance(CD);
    assert.equal(p.room.phase, PHASES.PLAYING);

    // Their deadline is still 30 s after they dropped.
    p.clock.advance(20_000 - CD - 1);
    assert.equal(p.room.phase, PHASES.PLAYING);
    p.clock.advance(1);
    assert.equal(p.room.phase, PHASES.ENDED);
    assert.equal(p.room.lastResult.reason, 'timeout');
    assert.equal(p.room.lastResult.winner, 'right');
  });

  test('a pause longer than what is left of the budget is capped; a spent budget does not pause', () => {
    const p = live();
    p.pauseFor('a', 29_000);
    p.pauseFor('a', 29_000);
    p.room.disconnect('a'); // 2 s left
    assert.equal(p.last('match:paused').secondsLeft, 2);
    p.clock.advance(2000);
    assert.equal(p.room.phase, PHASES.COUNTDOWN);
    p.clock.advance(CD);
    p.room.rejoin('a');
    assert.equal(p.room.phase, PHASES.PLAYING);
    assert.equal(p.room.budget.left.usedMs, GAME.PAUSE_BUDGET_MS);
    p.room.disconnect('a'); // no pause left
    assert.equal(p.room.phase, PHASES.PLAYING);
  });

  test('the budget resets on a rematch', () => {
    const p = live();
    for (let i = 0; i < 3; i += 1) p.pauseFor('a', 1000);
    p.room.score = { left: 0, right: 10 };
    dropBallOn(p.room, 'left');
    p.loop().tick();
    assert.equal(p.room.phase, PHASES.ENDED);
    p.room.rematch('a');
    p.room.rematch('b');
    assert.deepEqual(p.room.budget, { left: { pauses: 0, usedMs: 0 }, right: { pauses: 0, usedMs: 0 } });
    p.clock.advance(CD);
    p.room.disconnect('a');
    assert.equal(p.room.phase, PHASES.PAUSED);
  });

  test("one player's pauses do not use up the other's", () => {
    const p = live();
    for (let i = 0; i < 3; i += 1) p.pauseFor('a', 1000);
    assert.deepEqual(p.room.budget.right, { pauses: 0, usedMs: 0 });
    p.pauseFor('b', 1000);
    assert.deepEqual(p.room.budget.right, { pauses: 1, usedMs: 1000 });
    assert.deepEqual(p.room.budget.left, { pauses: 3, usedMs: 3000 });
  });

  test('ball, players, score and serve are exactly the same before and after a pause', () => {
    const p = live();
    p.room.score = { left: 4, right: 6 };
    p.room.state = { ...p.room.state, ball: { x: 321.25, y: 111.5, vx: 2.75, vy: -3.5 } };
    p.loop().tick();
    const before = structuredClone(p.room.state);
    p.room.disconnect('a');
    p.clock.advance(7000);
    p.room.rejoin('a');
    p.loop().tick(); // ticks during the countdown change nothing
    p.clock.advance(CD);
    assert.equal(p.room.phase, PHASES.PLAYING);
    assert.deepEqual(p.room.state, before);
    assert.deepEqual(p.room.score, { left: 4, right: 6 });

    // A reload (new socket) never replays, cancels or awards a point.
    for (let i = 0; i < 5; i += 1) {
      p.room.reconnect('b');
      p.clock.advance(CD);
    }
    assert.deepEqual(p.room.state, before);
    assert.deepEqual(p.room.score, { left: 4, right: 6 });

    // A pause during point_pause: same score, the same side serves.
    const q = live();
    dropBallOn(q.room, 'left');
    q.loop().tick();
    assert.equal(q.room.phase, PHASES.POINT_PAUSE);
    assert.deepEqual(q.room.score, { left: 0, right: 1 });
    q.room.disconnect('b');
    q.clock.advance(5000);
    q.room.rejoin('b');
    assert.deepEqual(q.room.score, { left: 0, right: 1 });
    assert.equal(q.room.state.ball.x, spawnX('left'), 'left lost the point, so left serves');
    q.clock.advance(CD);
    assert.equal(q.room.phase, PHASES.PLAYING);
    assert.deepEqual(q.room.score, { left: 0, right: 1 });
  });

  test('a reload after the budget is spent does not pause or count down', () => {
    const p = live();
    for (let i = 0; i < 3; i += 1) {
      p.room.reconnect('a');
      p.clock.advance(CD);
    }
    assert.equal(p.count('match:paused'), 3);
    const countdowns = p.count('countdown');
    p.room.ack.left = 9;
    assert.equal(p.room.reconnect('a'), true);
    assert.equal(p.room.phase, PHASES.PLAYING);
    assert.equal(p.count('match:paused'), 3);
    assert.equal(p.count('countdown'), countdowns);
    assert.equal(p.room.ack.left, 0, 'the new client counts seq from 0');
  });

  test('both away with no budget left: paused anyway, no point scored, the first deadline ends it', () => {
    const p = live();
    for (let i = 0; i < 3; i += 1) {
      p.pauseFor('a', 1000);
      p.pauseFor('b', 1000);
    }
    p.room.score = { left: 2, right: 3 };
    p.room.disconnect('a');
    assert.equal(p.room.phase, PHASES.PLAYING);
    p.clock.advance(5000);
    p.room.disconnect('b');
    assert.equal(p.room.phase, PHASES.PAUSED, 'nobody is present, so the match stops');
    assert.equal(p.loop().running, false);
    assert.deepEqual(p.last('match:paused'), { who: 'right', secondsLeft: 25 }, "until a's deadline");
    dropBallOn(p.room, 'left');
    const before = structuredClone(p.room.state);
    p.loop().tick();
    assert.deepEqual(p.room.state, before, 'nothing moves');
    assert.deepEqual(p.room.score, { left: 2, right: 3 });
    assert.deepEqual([p.room.budget.left.pauses, p.room.budget.right.pauses], [3, 3]);

    p.clock.advance(25_000);
    assert.equal(p.room.phase, PHASES.ENDED);
    assert.deepEqual(p.room.lastResult, { score: { left: 2, right: 3 }, winner: 'right', forfeit: true, reason: 'timeout' });
  });

  test('both away does not use anyone budget; the one still away gets the normal rules', () => {
    const p = live();
    p.room.disconnect('a'); // a pauses (1 of 3)
    p.clock.advance(10_000);
    p.room.disconnect('b'); // both away: no pause counted for b
    assert.equal(p.room.budget.right.pauses, 0);
    p.clock.advance(15_000); // not charged to a
    p.room.rejoin('a');
    assert.equal(p.room.budget.left.usedMs, 10_000);
    assert.equal(p.room.phase, PHASES.PAUSED, 'b has budget left, so b pauses');
    assert.equal(p.room.budget.right.pauses, 1);
    assert.deepEqual(p.last('match:paused'), { who: 'right', secondsLeft: 15 }, "until b's deadline");
    p.clock.advance(5000);
    p.room.rejoin('b');
    assert.equal(p.room.budget.right.usedMs, 5000);
    assert.equal(p.room.phase, PHASES.COUNTDOWN);

    // b with no budget left: when a comes back, the match plays on without b.
    const q = live();
    for (let i = 0; i < 3; i += 1) q.pauseFor('b', 1000);
    q.room.disconnect('a');
    q.room.disconnect('b');
    assert.equal(q.room.phase, PHASES.PAUSED);
    q.room.rejoin('a');
    assert.equal(q.room.phase, PHASES.COUNTDOWN, 'resumes while b is away');
    assert.deepEqual(q.last('match:away'), { who: 'right', secondsLeft: W / 1000 });
    assert.equal(q.room.isAway('b'), true);
  });
});

describe('Room (P6: touch limit and ball held)', () => {
  test('a player standing still under the serve loses the point once it has bounced on them 7 times', () => {
    const p = playing(); // random 0.1: the first serve is above left ('a')
    assert.equal(p.room.state.ball.x, spawnX('left'));
    let bounces = 0;
    let wasTouching = false;
    while (p.room.phase === PHASES.PLAYING) {
      p.loop().tick();
      const touching = p.room.state.contact?.left === true;
      if (touching && !wasTouching) bounces += 1;
      wasTouching = touching;
      assert.ok(bounces <= GAME.MAX_TOUCHES + 1, 'stopped at the 7th touch');
    }
    assert.equal(bounces, GAME.MAX_TOUCHES + 1);
    assert.equal(p.room.phase, PHASES.POINT_PAUSE);
    assert.deepEqual(p.room.score, { left: 0, right: 1 });
    assert.equal(p.last('state').fault, 'touches');
    assert.equal(p.room.snapshot().fault, 'touches');

    p.timers.fireAll(); // the serve
    assert.equal(p.room.phase, PHASES.PLAYING);
    assert.equal('fault' in p.room.snapshot(), false, 'only during point_pause');
    assert.equal(p.room.state.ball.x, spawnX('left'), 'left lost the point, so left serves');
    assert.deepEqual(p.room.state.rally.touches, { left: 0, right: 0 }, 'reset on the serve');
  });

  test('the ball resting on a blob for over 12 s gives the point to the other side ("held")', () => {
    const p = playing();
    const blob = p.room.state.left;
    p.room.state = {
      ...p.room.state,
      ball: { x: blob.x, y: blob.y - GAME.PLAYER_RADIUS - GAME.BALL_RADIUS, vx: 0, vy: 0 },
    };
    for (let i = 0; i < 360; i += 1) p.loop().tick();
    assert.equal(p.room.phase, PHASES.PLAYING, 'exactly 12 s is still allowed');
    assert.equal(p.room.state.rally.touches.left, 1, 'resting is one touch');
    p.loop().tick();
    assert.equal(p.room.phase, PHASES.POINT_PAUSE);
    assert.deepEqual(p.room.score, { left: 0, right: 1 });
    assert.equal(p.last('state').fault, 'held');
  });

  test('a point on the sand has no fault', () => {
    const p = playing();
    dropBallOn(p.room, 'right');
    p.loop().tick();
    assert.equal(p.room.phase, PHASES.POINT_PAUSE);
    assert.equal('fault' in p.last('state'), false);
  });

  test('the touch count and side timer are frozen while paused and through the resume countdown', () => {
    const p = playing({ now: () => 1_000_000 });
    for (let i = 0; i < 60; i += 1) p.loop().tick(); // the serve has bounced once
    const rally = structuredClone(p.room.state.rally);
    assert.equal(rally.touches.left, 1);
    p.room.disconnect('a');
    p.loop().tick();
    p.room.rejoin('a');
    p.loop().tick(); // countdown
    p.timers.fireAll();
    assert.equal(p.room.phase, PHASES.PLAYING);
    assert.deepEqual(p.room.state.rally, rally);
  });

  test('a normal rally across the net never trips the limits', () => {
    const p = playing();
    // The ball crosses the net every few ticks: never 7 touches or 12 s on one side.
    for (let i = 0; i < 2000; i += 1) {
      const toLeft = Math.floor(i / 30) % 2 === 0;
      p.room.state = { ...p.room.state, ball: { x: toLeft ? 200 : 600, y: 100, vx: 0, vy: 0 } };
      p.loop().tick();
    }
    assert.equal(p.room.phase, PHASES.PLAYING);
    assert.deepEqual(p.room.score, { left: 0, right: 0 });
  });
});
