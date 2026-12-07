import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../../server/core/config.js';
import { spawnX, step } from '../../server/game/physics.js';
import {
  ballSide,
  maxSideTicks,
  newRally,
  trackRally,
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

describe('rally limits (workflow.md 3.7)', () => {
  const LEFT = { x: 100, y: 200, vx: 0, vy: 0 };
  const RIGHT = { x: 700, y: 200, vx: 0, vy: 0 };
  const ON = { left: true, right: false };
  const OFF = { left: false, right: false };

  // Runs `contacts` (one per tick) with the ball at `ball`; returns the last result.
  function run(contacts, ball = LEFT, rally = newRally()) {
    let result = { rally, fault: null };
    for (const contact of contacts) {
      result = trackRally(result.rally, ball, contact);
      if (result.fault) return result;
    }
    return result;
  }
  // `n` separate touches on the left blob, each with a full cooldown after it.
  const touches = (n) => Array.from({ length: n }, () => [ON, ...Array(GAME.TOUCH_COOLDOWN_TICKS).fill(OFF)]).flat();

  test('constants and helpers', () => {
    assert.equal(maxSideTicks(), 360);
    assert.equal(ballSide(LEFT), 'left');
    assert.equal(ballSide(RIGHT), 'right');
    assert.deepEqual(newRally().touches, { left: 0, right: 0 });
  });

  test('a ball in contact for several ticks counts as one touch', () => {
    const { rally, fault } = run(Array(20).fill(ON));
    assert.equal(rally.touches.left, 1);
    assert.equal(fault, null);
  });

  test('contact on, off and on again within the cooldown is one touch', () => {
    for (let gap = 1; gap < GAME.TOUCH_COOLDOWN_TICKS; gap += 1) {
      const { rally } = run([ON, ...Array(gap).fill(OFF), ON]);
      assert.equal(rally.touches.left, 1, `gap ${gap}`);
    }
  });

  test('contact again after the cooldown (5 or more ticks without contact) is a new touch', () => {
    for (const gap of [GAME.TOUCH_COOLDOWN_TICKS, GAME.TOUCH_COOLDOWN_TICKS + 10]) {
      const { rally } = run([ON, ...Array(gap).fill(OFF), ON]);
      assert.equal(rally.touches.left, 2, `gap ${gap}`);
    }
  });

  test('6 touches are fine; the 7th is a fault by that side', () => {
    const six = run(touches(6));
    assert.equal(six.rally.touches.left, 6);
    assert.equal(six.fault, null);
    const seven = run([...touches(6), ON]);
    assert.deepEqual(seven.fault, { side: 'left', fault: 'touches' });
  });

  test('crossing the net resets the count: 6 touches, over the net, then more is fine', () => {
    const before = run(touches(6));
    const crossed = trackRally(before.rally, RIGHT, OFF);
    assert.deepEqual(crossed.rally.touches, { left: 0, right: 0 });
    assert.equal(crossed.rally.side, 'right');
    const back = run(touches(6), LEFT, crossed.rally);
    assert.equal(back.fault, null);
    assert.equal(back.rally.touches.left, 6);
  });

  test('each side has its own count', () => {
    const rightTouch = { left: false, right: true };
    const r = run([ON, rightTouch, ...Array(GAME.TOUCH_COOLDOWN_TICKS).fill(OFF), ON]);
    assert.deepEqual(r.rally.touches, { left: 2, right: 1 });
  });

  test('the ball on one side for more than 12 s is a fault by that side; crossing resets the timer', () => {
    const exactly = run(Array(360).fill(OFF));
    assert.equal(exactly.fault, null);
    assert.equal(exactly.rally.sideTicks, 360);
    assert.deepEqual(trackRally(exactly.rally, LEFT, OFF).fault, { side: 'left', fault: 'held' });
    // Resting on a blob is one touch, so it ends with 'held', not 'touches'.
    assert.deepEqual(run(Array(400).fill(ON)).fault, { side: 'left', fault: 'held' });

    const crossed = trackRally(exactly.rally, RIGHT, OFF);
    assert.equal(crossed.fault, null);
    assert.equal(crossed.rally.sideTicks, 1);
    assert.deepEqual(run(Array(360).fill(OFF), RIGHT, crossed.rally).fault, { side: 'right', fault: 'held' });
  });

  test('a serve starts a fresh rally', () => {
    assert.deepEqual(initialState('left').rally, newRally());
  });
});
