import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlayLines } from '../../public/js/game/render.js';

const state = (phase) => ({ phase, score: { left: 0, right: 0 } });

test('no Enter prompt until the opponent is seated', () => {
  assert.deepEqual(overlayLines(null, {}), ['Waiting for opponent…']);
  assert.deepEqual(overlayLines(state('waiting_opponent'), { side: 'left' }), ['Waiting for opponent…']);
  assert.deepEqual(overlayLines(state('waiting_ready'), {}), ['Waiting for opponent…']);
});

test('once seated in waiting_ready: Press Enter, then Ready', () => {
  assert.equal(overlayLines(state('waiting_ready'), { side: 'left' })[0], 'Press Enter when ready');
  assert.equal(overlayLines(state('waiting_ready'), { side: 'left', readySent: true })[0], 'Ready!');
});

test('a message always wins', () => {
  assert.deepEqual(overlayLines(null, { message: 'Disconnected', subMessage: 'x' }), ['Disconnected', 'x']);
});

test('reconnecting or stale shows Reconnecting...', () => {
  assert.deepEqual(overlayLines(state('playing'), { side: 'left', reconnecting: true }), ['Reconnecting...']);
  assert.deepEqual(overlayLines(state('playing'), { side: 'left', stale: true }), ['Reconnecting...']);
  assert.deepEqual(overlayLines(state('playing'), { side: 'left' }), []);
});

test('paused counts down the rejoin window', () => {
  const lines = overlayLines(state('paused'), { side: 'left', pausedUntil: 10_500, now: 1000 });
  assert.deepEqual(lines, ['Opponent disconnected', 'Waiting for opponent (10 s)']);
  assert.equal(overlayLines(state('paused'), { side: 'left', pausedUntil: 0, now: 5 })[1], 'Waiting for opponent (0 s)');
});

test('an opponent away with no pauses left is shown while the match plays on', () => {
  const msg = 'Opponent disconnected (no pauses left)';
  assert.deepEqual(overlayLines(state('playing'), { side: 'left', opponentAway: true }), [msg]);
  assert.deepEqual(overlayLines(state('point_pause'), { side: 'left', opponentAway: true }), [msg]);
  assert.deepEqual(overlayLines(state('playing'), { side: 'left' }), []);
  const countdown = overlayLines(state('countdown'), { side: 'left', opponentAway: true, countdownEndsAt: 2500, now: 0 });
  assert.deepEqual(countdown, ['3', msg]);
  assert.equal(overlayLines(state('paused'), { side: 'left', opponentAway: true })[0], 'Opponent disconnected');
});

test('a point given for a rally fault says why during point_pause', () => {
  const fault = (f) => ({ ...state('point_pause'), fault: f });
  assert.deepEqual(overlayLines(fault('touches'), { side: 'left' }), ['Too many touches']);
  assert.deepEqual(overlayLines(fault('held'), { side: 'right' }), ['Ball held too long']);
  assert.deepEqual(overlayLines(state('point_pause'), { side: 'left' }), []);
  assert.deepEqual(overlayLines(fault('nonsense'), { side: 'left' }), []);
  assert.deepEqual(overlayLines(fault('touches'), { side: 'left', opponentAway: true }), [
    'Too many touches',
    'Opponent disconnected (no pauses left)',
  ]);
});
