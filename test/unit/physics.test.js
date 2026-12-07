import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../../server/core/config.js';
import {
  createPlayer,
  floorY,
  isOnGround,
  playerBounds,
  serveBall,
  step,
  stepBall,
  stepPlayer,
} from '../../server/game/physics.js';

const keys = (k = {}) => ({ left: false, right: false, jump: false, ...k });

function run(player, k, side, ticks) {
  let p = player;
  for (let i = 0; i < ticks; i++) p = stepPlayer(p, k, side);
  return p;
}

describe('players', () => {
  test('spawn standing on the sand in their own half', () => {
    for (const side of ['left', 'right']) {
      const p = createPlayer(side);
      const { min, max } = playerBounds(side);
      assert.equal(p.y, floorY());
      assert.ok(p.x >= min && p.x <= max);
    }
  });

  test('left and right keys move by PLAYER_SPEED', () => {
    const p = createPlayer('left');
    assert.equal(stepPlayer(p, keys({ right: true }), 'left').x, p.x + GAME.PLAYER_SPEED);
    assert.equal(stepPlayer(p, keys({ left: true }), 'left').x, p.x - GAME.PLAYER_SPEED);
    assert.equal(stepPlayer(p, keys({ left: true, right: true }), 'left').x, p.x);
  });

  test('player cannot cross the net', () => {
    const left = run(createPlayer('left'), keys({ right: true }), 'left', 200);
    assert.equal(left.x, playerBounds('left').max);
    assert.ok(left.x + GAME.PLAYER_RADIUS <= GAME.FIELD_W / 2 - GAME.NET_WIDTH / 2);
    assert.equal(left.vx, 0);

    const right = run(createPlayer('right'), keys({ left: true }), 'right', 200);
    assert.equal(right.x, playerBounds('right').min);
    assert.ok(right.x - GAME.PLAYER_RADIUS >= GAME.FIELD_W / 2 + GAME.NET_WIDTH / 2);
  });

  test('player cannot leave through the walls', () => {
    const left = run(createPlayer('left'), keys({ left: true }), 'left', 200);
    assert.equal(left.x, GAME.PLAYER_RADIUS);
    const right = run(createPlayer('right'), keys({ right: true }), 'right', 200);
    assert.equal(right.x, GAME.FIELD_W - GAME.PLAYER_RADIUS);
  });

  test('jump from the sand, then gravity brings the player back', () => {
    let p = stepPlayer(createPlayer('left'), keys({ jump: true }), 'left');
    assert.equal(p.vy, GAME.JUMP_VELOCITY + GAME.GRAVITY);
    assert.ok(p.y < floorY());
    for (let i = 0; i < 100 && !isOnGround(p); i++) p = stepPlayer(p, keys(), 'left');
    assert.equal(p.y, floorY());
    assert.equal(p.vy, 0);
  });

  test('no double jump: pressing jump in mid-air does not change vy', () => {
    const airborne = stepPlayer(createPlayer('left'), keys({ jump: true }), 'left');
    const withJump = stepPlayer(airborne, keys({ jump: true }), 'left');
    const without = stepPlayer(airborne, keys(), 'left');
    assert.deepEqual(withJump, without);
    assert.equal(withJump.vy, airborne.vy + GAME.GRAVITY);
  });

  test('holding jump jumps again only after landing', () => {
    let p = createPlayer('left');
    let jumps = 0;
    for (let i = 0; i < 200; i++) {
      const before = p;
      p = stepPlayer(p, keys({ jump: true }), 'left');
      if (isOnGround(before) && p.vy < 0) jumps++;
      // a new jump only ever starts from the sand
      if (p.vy === GAME.JUMP_VELOCITY + GAME.GRAVITY) assert.ok(isOnGround(before));
    }
    assert.ok(jumps >= 2, `expected repeated jumps, got ${jumps}`);
  });

  test('stepPlayer is pure: frozen input, same result twice', () => {
    const p = Object.freeze(createPlayer('right'));
    const k = Object.freeze(keys({ left: true, jump: true }));
    const a = stepPlayer(p, k, 'right');
    const b = stepPlayer(p, k, 'right');
    assert.deepEqual(a, b);
    assert.notEqual(a, p);
  });
});

const deepFreeze = (o) => {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
};

// Players parked far from the ball so they do not interfere.
const parked = () => ({
  left: { x: GAME.PLAYER_RADIUS, y: floorY(), vx: 0, vy: 0 },
  right: { x: GAME.FIELD_W - GAME.PLAYER_RADIUS, y: floorY(), vx: 0, vy: 0 },
});

function runBall(ball, ticks, players = parked()) {
  let b = ball;
  for (let i = 0; i < ticks; i++) {
    const res = stepBall(b, players.left, players.right);
    b = res.ball;
    if (res.landed) return { ball: b, landed: res.landed, tick: i };
  }
  return { ball: b, landed: null };
}

describe('ball', () => {
  test('falls under gravity', () => {
    const { ball } = stepBall({ x: 200, y: 100, vx: 0, vy: 0 }, parked().left, parked().right);
    assert.equal(ball.vy, GAME.GRAVITY);
    assert.equal(ball.y, 100 + GAME.GRAVITY);
    const next = stepBall(ball, parked().left, parked().right).ball;
    assert.equal(next.vy, 2 * GAME.GRAVITY);
  });

  test('bounces off the top of a player', () => {
    const p = createPlayer('left');
    const players = { left: p, right: parked().right };
    let b = { x: p.x, y: p.y - 150, vx: 0, vy: 0 };
    let bounced = false;
    for (let i = 0; i < 60; i++) {
      const res = stepBall(b, players.left, players.right);
      assert.equal(res.landed, null);
      if (b.vy > 0 && res.ball.vy < 0) bounced = true;
      b = res.ball;
      const d = Math.hypot(b.x - p.x, b.y - p.y);
      assert.ok(d >= GAME.PLAYER_RADIUS + GAME.BALL_RADIUS - 1e-9, 'ball never inside the player');
    }
    assert.ok(bounced);
  });

  test('a moving player adds some of its velocity to the ball', () => {
    const p = { ...createPlayer('left'), vx: GAME.PLAYER_SPEED };
    const b = { x: p.x, y: p.y - GAME.PLAYER_RADIUS - GAME.BALL_RADIUS + 2, vx: 0, vy: 2 };
    const { ball } = stepBall(b, p, parked().right);
    assert.ok(ball.vx > 0);
    assert.ok(ball.vy < 0);
  });

  test('bounces off the walls and the ceiling', () => {
    const r = GAME.BALL_RADIUS;
    const wall = stepBall({ x: r + 2, y: 100, vx: -8, vy: 0 }, parked().left, parked().right).ball;
    assert.ok(wall.vx > 0);
    assert.ok(wall.x >= r);

    const right = stepBall({ x: GAME.FIELD_W - r - 2, y: 100, vx: 8, vy: 0 }, parked().left, parked().right).ball;
    assert.ok(right.vx < 0);
    assert.ok(right.x <= GAME.FIELD_W - r);

    const ceil = stepBall({ x: 200, y: r + 2, vx: 0, vy: -10 }, parked().left, parked().right).ball;
    assert.ok(ceil.vy > 0);
    assert.ok(ceil.y >= r);
  });

  test('ball moving into the net comes back out on its own side', () => {
    const netLeft = GAME.FIELD_W / 2 - GAME.NET_WIDTH / 2;
    const y = GAME.GROUND_Y - GAME.NET_HEIGHT / 2;
    let b = { x: netLeft - GAME.BALL_RADIUS - 5, y, vx: 10, vy: -3 };
    for (let i = 0; i < 3; i++) b = stepBall(b, parked().left, parked().right).ball;
    assert.ok(b.vx < 0, 'ball reversed');
    assert.ok(b.x + GAME.BALL_RADIUS <= netLeft + 1e-9, 'ball stayed on the left');

    const netRight = GAME.FIELD_W / 2 + GAME.NET_WIDTH / 2;
    let c = { x: netRight + GAME.BALL_RADIUS + 5, y, vx: -10, vy: -3 };
    for (let i = 0; i < 3; i++) c = stepBall(c, parked().left, parked().right).ball;
    assert.ok(c.vx > 0);
    assert.ok(c.x - GAME.BALL_RADIUS >= netRight - 1e-9);
  });

  test('ball dropping on top of the net goes back up', () => {
    const top = GAME.GROUND_Y - GAME.NET_HEIGHT;
    const b = { x: GAME.FIELD_W / 2, y: top - GAME.BALL_RADIUS - 2, vx: 0, vy: 6 };
    const { ball, landed } = stepBall(b, parked().left, parked().right);
    assert.equal(landed, null);
    assert.ok(ball.vy < 0);
    assert.ok(ball.y <= top - GAME.BALL_RADIUS + 1e-9);
  });

  test('speed is capped after a strong hit', () => {
    const p = { ...createPlayer('left'), vx: GAME.PLAYER_SPEED, vy: GAME.JUMP_VELOCITY };
    const b = { x: p.x, y: p.y - GAME.PLAYER_RADIUS - GAME.BALL_RADIUS + 3, vx: -10, vy: 15 };
    const { ball } = stepBall(b, p, parked().right);
    assert.ok(Math.hypot(ball.vx, ball.vy) <= GAME.BALL_MAX_SPEED + 1e-9);
  });

  test('landing reports the half whose sand was touched', () => {
    const l = runBall({ x: 300, y: 300, vx: 0, vy: 0 }, 100);
    assert.equal(l.landed, 'left');
    assert.equal(l.ball.y, GAME.GROUND_Y - GAME.BALL_RADIUS);
    assert.equal(l.ball.vx, 0);
    assert.equal(l.ball.vy, 0);
    assert.equal(runBall({ x: 500, y: 300, vx: 0, vy: 0 }, 100).landed, 'right');
  });

  test('step is pure and deterministic', () => {
    const state = deepFreeze({
      tick: 0,
      ball: serveBall('left'),
      left: createPlayer('left'),
      right: createPlayer('right'),
    });
    const inputs = deepFreeze({ left: keys({ right: true, jump: true }), right: keys({ left: true }) });
    let a = state;
    let b = state;
    for (let i = 0; i < 120; i++) {
      a = step(a, inputs);
      b = step(b, inputs);
    }
    assert.deepEqual(a, b);
    assert.equal(a.tick, 120);
    assert.equal(state.tick, 0);
  });

  test('missing inputs mean no keys pressed', () => {
    const state = { tick: 0, ball: serveBall('right'), left: createPlayer('left'), right: createPlayer('right') };
    const next = step(state, {});
    assert.equal(next.left.x, state.left.x);
    assert.equal(next.right.x, state.right.x);
  });
});

describe('ball contact (rally limits, workflow.md 3.7)', () => {
  test('stepBall reports which blob the ball touched', () => {
    const players = parked();
    const onLeft = { x: players.left.x, y: players.left.y - GAME.PLAYER_RADIUS - GAME.BALL_RADIUS + 2, vx: 0, vy: 2 };
    assert.deepEqual(stepBall(onLeft, players.left, players.right).contact, { left: true, right: false });
    const onRight = { ...onLeft, x: players.right.x, y: players.right.y - GAME.PLAYER_RADIUS - GAME.BALL_RADIUS + 2 };
    assert.deepEqual(stepBall(onRight, players.left, players.right).contact, { left: false, right: true });
    assert.deepEqual(stepBall({ x: 400, y: 50, vx: 0, vy: 0 }, players.left, players.right).contact, { left: false, right: false });
  });

  test('step passes contact on, and a serve state starts with none', () => {
    const s = step({ tick: 0, ball: serveBall('left'), left: createPlayer('left'), right: createPlayer('right') });
    assert.deepEqual(s.contact, { left: false, right: false });
  });
});
