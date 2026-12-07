import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_SCHEMAS, isEmptyPayload, isValidInput, isValidPacket, isValidPing, isValidRoomJoin } from '../../server/gateway/schemas.js';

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

describe('isValidPacket', () => {
  const noPayload = ['queue:join', 'queue:leave', 'room:create', 'ready', 'rematch', 'leave'];

  test('knows exactly the client events of workflow.md 3.13', () => {
    assert.deepEqual(Object.keys(EVENT_SCHEMAS).sort(), [...noPayload, 'room:join', 'input', 'ping_check'].sort());
  });

  test('accepts each event with its exact arguments', () => {
    for (const event of noPayload) assert.equal(isValidPacket(event, []), true, event);
    assert.equal(isValidPacket('input', [ok]), true);
    assert.equal(isValidPacket('room:join', [{ roomCode: 'ABC234' }]), true);
    assert.equal(isValidPacket('ping_check', [{ id: 3 }]), true);
  });

  test('rejects unknown events, including server events and prototype names', () => {
    for (const event of ['match:end', 'stats:update', 'state', 'error', 'hello', 'toString', '__proto__', 'constructor', '', 5, null]) {
      assert.equal(isValidPacket(event, []), false, String(event));
    }
  });

  test('rejects extra arguments and ack callbacks', () => {
    const ack = () => {};
    for (const event of noPayload) {
      assert.equal(isValidPacket(event, [undefined]), false, event);
      assert.equal(isValidPacket(event, [null]), false, event);
      assert.equal(isValidPacket(event, [ack]), false, event);
      assert.equal(isValidPacket(event, [{}]), false, event);
    }
    assert.equal(isValidPacket('input', [ok, ack]), false);
    assert.equal(isValidPacket('input', [ok, 1]), false);
    assert.equal(isValidPacket('input', []), false);
    assert.equal(isValidPacket('ping_check', [{ id: 1 }, ack]), false);
    assert.equal(isValidPacket('room:join', [{ roomCode: 'ABC234' }, { roomCode: 'ABC234' }]), false);
  });

  test('rejects bad payloads and non-array arguments', () => {
    assert.equal(isValidPacket('input', [{ ...ok, x: 1 }]), false);
    assert.equal(isValidPacket('ping_check', [{ id: -1 }]), false);
    assert.equal(isValidPacket('ready', undefined), false);
  });
});
