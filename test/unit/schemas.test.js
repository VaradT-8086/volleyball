import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { isEmptyPayload, isValidInput, isValidPing, isValidRoomJoin } from '../../server/gateway/schemas.js';

const ok = { seq: 0, left: false, right: true, jump: false };
const ODD = [null, 5, 'input', [], Object.assign(Object.create({ evil: 1 }), ok)];

describe('isValidInput', () => {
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
    for (const v of [undefined, [0, false, false, false], ...ODD]) assert.equal(isValidInput(v), false);
  });
});

describe('isValidRoomJoin', () => {
  test('accepts { roomCode: string }', () => {
    assert.equal(isValidRoomJoin({ roomCode: 'ABC234' }), true);
    assert.equal(isValidRoomJoin({ roomCode: 'not a code' }), true, 'format is the registry check');
  });

  test('rejects extra fields, wrong types, long strings and odd values', () => {
    assert.equal(isValidRoomJoin({ roomCode: 'ABC234', side: 'left' }), false);
    assert.equal(isValidRoomJoin({}), false);
    assert.equal(isValidRoomJoin({ roomCode: 123456 }), false);
    assert.equal(isValidRoomJoin({ roomCode: 'A'.repeat(17) }), false);
    for (const v of [undefined, ...ODD]) assert.equal(isValidRoomJoin(v), false);
  });
});

describe('isEmptyPayload', () => {
  test('only no payload at all is accepted', () => {
    assert.equal(isEmptyPayload(undefined), true);
    for (const v of [null, {}, { side: 'left' }, 0, '']) assert.equal(isEmptyPayload(v), false);
  });
});

describe('isValidPing', () => {
  test('accepts { id } with a non-negative safe integer', () => {
    assert.equal(isValidPing({ id: 0 }), true);
    assert.equal(isValidPing({ id: 12345 }), true);
  });

  test('rejects other shapes and values', () => {
    for (const v of [{}, { id: -1 }, { id: 1.5 }, { id: '1' }, { id: 1, t: 2 }, undefined, ...ODD]) {
      assert.equal(isValidPing(v), false, JSON.stringify(v));
    }
  });
});
