import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidInput } from '../../server/game/offlineRoom.js';

const ok = { seq: 0, left: false, right: true, jump: false };

test('accepts the exact input shape', () => {
  assert.equal(isValidInput(ok), true);
  assert.equal(isValidInput({ ...ok, seq: 92 }), true);
});

test('rejects extra or missing fields', () => {
  assert.equal(isValidInput({ ...ok, x: 100 }), false);
  assert.equal(isValidInput({ ...ok, score: 11 }), false);
  assert.equal(isValidInput({ seq: 0, left: false, right: true }), false);
});

test('rejects wrong types', () => {
  assert.equal(isValidInput({ ...ok, left: 1 }), false);
  assert.equal(isValidInput({ ...ok, jump: 'true' }), false);
  assert.equal(isValidInput({ ...ok, seq: '5' }), false);
});

test('rejects negative, fractional, huge or non-finite seq', () => {
  for (const seq of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity]) {
    assert.equal(isValidInput({ ...ok, seq }), false, String(seq));
  }
});

test('rejects non-objects, arrays and odd prototypes', () => {
  for (const v of [null, undefined, 5, 'input', [], [0, false, false, false]]) {
    assert.equal(isValidInput(v), false);
  }
  assert.equal(isValidInput(Object.assign(Object.create({ evil: 1 }), ok)), false);
});
