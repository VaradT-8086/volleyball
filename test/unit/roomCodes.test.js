import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALPHABET,
  CODE_LENGTH,
  generateCode,
  isValidCode,
  normalizeCode,
  uniqueCode,
} from '../../server/matchmaking/roomCodes.js';

test('alphabet has no I, L, O, 0 or 1 and no repeats', () => {
  for (const ch of 'ILO01') assert.equal(ALPHABET.includes(ch), false, ch);
  assert.equal(new Set(ALPHABET).size, ALPHABET.length);
  assert.equal(ALPHABET.length, 31);
});

test('generated codes are 6 characters from the alphabet', () => {
  for (let i = 0; i < 200; i += 1) {
    const code = generateCode();
    assert.equal(code.length, CODE_LENGTH);
    assert.equal(isValidCode(code), true, code);
  }
  assert.equal(generateCode(() => 0), 'AAAAAA');
  assert.equal(generateCode((n) => n - 1), '999999');
});

test('isValidCode accepts only exact codes', () => {
  assert.equal(isValidCode('ABC234'), true);
  for (const bad of ['abc234', 'ABC23', 'ABC2345', 'ABCI23', 'ABC0O1', ' ABC234', '', null, 123456]) {
    assert.equal(isValidCode(bad), false, String(bad));
  }
});

test('normalizeCode trims and upper-cases; non-strings become empty', () => {
  assert.equal(normalizeCode('  abc234 '), 'ABC234');
  assert.equal(normalizeCode(undefined), '');
  assert.equal(normalizeCode(42), '');
});

test('uniqueCode retries on collision and gives up after maxTries', () => {
  const codes = ['AAAAAA', 'AAAAAA', 'BBBBBB'];
  let i = 0;
  const taken = new Set(['AAAAAA']);
  assert.equal(uniqueCode((c) => taken.has(c), () => codes[i++]), 'BBBBBB');
  assert.equal(i, 3);
  assert.throws(() => uniqueCode(() => true, () => 'AAAAAA', 5), /free room code/);
});
