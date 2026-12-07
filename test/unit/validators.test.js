import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCredentials,
  parsePasswordBody,
  parsePasswordChange,
  validatePassword,
  validateUsername,
} from '../../server/auth/validators.js';
import { AppError } from '../../server/core/errors.js';

const invalidInput = (err) => err instanceof AppError && err.code === 'invalid_input' && err.status === 400;

describe('validateUsername', () => {
  test('accepts 3 to 16 letters, digits and _', () => {
    for (const ok of ['abc', 'Bob_99', 'a'.repeat(16), '___', 'ABC123']) {
      assert.equal(validateUsername(ok), true, ok);
    }
  });

  test('rejects bad length, characters and types', () => {
    for (const bad of ['ab', 'a'.repeat(17), 'bob smith', 'bob-1', 'bób', 'b😀b', 'a$b', '', null, 123, undefined]) {
      assert.equal(validateUsername(bad), false, String(bad));
    }
  });
});

describe('validatePassword', () => {
  test('accepts 8 characters up to 72 bytes', () => {
    assert.equal(validatePassword('12345678'), true);
    assert.equal(validatePassword('x'.repeat(72)), true);
  });

  test('rejects short, over 72 bytes and non-strings', () => {
    assert.equal(validatePassword('1234567'), false);
    assert.equal(validatePassword('x'.repeat(73)), false);
    // 25 three-byte characters = 75 bytes, though only 25 characters long.
    assert.equal(validatePassword('€'.repeat(25)), false);
    assert.equal(validatePassword('€'.repeat(24)), true);
    assert.equal(validatePassword(12345678), false);
    assert.equal(validatePassword(null), false);
  });
});

describe('parseCredentials', () => {
  test('returns the two fields of a valid body', () => {
    assert.deepEqual(parseCredentials({ username: 'bob', password: 'password1' }), {
      username: 'bob',
      password: 'password1',
    });
  });

  test('rejects missing, extra and wrongly typed fields', () => {
    const bodies = [
      null,
      [],
      'bob',
      {},
      { username: 'bob' },
      { username: 'bob', password: 'password1', admin: true },
      { username: ['bob'], password: 'password1' },
      { username: 'bob', password: { $gt: '' } },
      Object.assign(Object.create({ inherited: 1 }), { username: 'bob', password: 'password1' }),
    ];
    for (const body of bodies) assert.throws(() => parseCredentials(body), invalidInput, JSON.stringify(body));
  });

  test('checks the rules unless told not to', () => {
    assert.throws(() => parseCredentials({ username: 'b', password: 'password1' }), invalidInput);
    assert.throws(() => parseCredentials({ username: 'bob', password: 'short' }), invalidInput);
    assert.deepEqual(parseCredentials({ username: 'b', password: 'short' }, { checkRules: false }), {
      username: 'b',
      password: 'short',
    });
  });
});

describe('parsePasswordChange and parsePasswordBody', () => {
  test('return the fields of an exact body', () => {
    assert.deepEqual(parsePasswordChange({ currentPassword: 'a', newPassword: 'b' }), {
      currentPassword: 'a',
      newPassword: 'b',
    });
    assert.deepEqual(parsePasswordBody({ password: 'secret' }), { password: 'secret' });
  });

  test('reject extra, missing and wrongly typed fields', () => {
    const bad = [
      null,
      [],
      'x',
      {},
      { currentPassword: 'a' },
      { currentPassword: 'a', newPassword: 'b', extra: 1 },
      { currentPassword: 'a', newPassword: 5 },
      { currentPassword: ['a'], newPassword: 'b' },
      { currentPassword: 'a', newPassword: 'x'.repeat(1025) },
      Object.assign(Object.create({ inherited: true }), { currentPassword: 'a', newPassword: 'b' }),
    ];
    for (const body of bad) {
      assert.throws(() => parsePasswordChange(body), (err) => err.code === 'invalid_input' && err.status === 400);
    }
    for (const body of [null, {}, { password: 1 }, { password: 'a', username: 'b' }, ['a']]) {
      assert.throws(() => parsePasswordBody(body), (err) => err.code === 'invalid_input');
    }
  });
});
