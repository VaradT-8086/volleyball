import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../../server/core/config.js';
import {
  createPlayer,
  floorY,
  isOnGround,
  playerBounds,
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
