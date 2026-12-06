import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../../server/core/config.js';
import { spawnX, step } from '../../server/game/physics.js';
import {
  addPoint,
  initialState,
  nextServeSide,
  scorerFor,
  serveState,
  winner,
} from '../../server/game/rules.js';

const s = (left, right) => ({ left, right });

describe('win check', () => {
  test('11-9 wins', () => {
    assert.equal(winner(s(11, 9)), 'left');
    assert.equal(winner(s(9, 11)), 'right');
  });

  test('11-10 does not win', () => {
    assert.equal(winner(s(11, 10)), null);
    assert.equal(winner(s(10, 11)), null);
  });

  test('15-14 wins at the cap', () => {
    assert.equal(winner(s(15, 14)), 'left');
    assert.equal(winner(s(14, 15)), 'right');
  });

  test('12-10 wins; 14-14, 10-10, 10-8 and 0-0 do not', () => {
    assert.equal(winner(s(12, 10)), 'left');
    for (const [l, r] of [[14, 14], [10, 10], [10, 8], [0, 0], [13, 12]]) {
      assert.equal(winner(s(l, r)), null, `${l}-${r}`);
    }
  });
});

describe('scoring and serve', () => {
  test('the side opposite to where the ball landed scores', () => {
    assert.equal(scorerFor('left'), 'right');
    assert.equal(scorerFor('right'), 'left');
  });

  test('addPoint returns a new score', () => {
    const before = Object.freeze(s(3, 5));
    assert.deepEqual(addPoint(before, 'left'), s(4, 5));
    assert.deepEqual(before, s(3, 5));
  });

  test('the serve goes above the player who lost the point', () => {
    assert.equal(nextServeSide('left'), 'right');
    assert.equal(nextServeSide('right'), 'left');
  });

  test('serveState resets players and puts a still ball above the server', () => {
    const moved = step(initialState('left'), { left: { left: true, right: false, jump: true } });
    const served = serveState({ ...moved, landed: 'left' }, 'right');
    assert.equal(served.ball.x, spawnX('right'));
    assert.ok(served.ball.y < served.right.y - GAME.PLAYER_RADIUS);
    assert.equal(served.ball.vx, 0);
    assert.equal(served.ball.vy, 0);
    assert.equal(served.left.x, spawnX('left'));
    assert.equal(served.landed, null);
    assert.equal(served.tick, moved.tick);
  });

  test('a served ball falls onto the server, not into the sand', () => {
    let st = initialState('left');
    for (let i = 0; i < 40; i++) {
      st = step(st, {});
      assert.equal(st.landed, null);
    }
  });
});
