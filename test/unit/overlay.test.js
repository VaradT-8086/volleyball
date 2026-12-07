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
