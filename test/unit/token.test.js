import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { signToken, verifyToken } from '../../server/auth/token.js';

const SECRET = 'a'.repeat(64);
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

describe('JWT helpers', () => {
  test('round trip gives { id, username, version }; HS256 with a 24 h expiry', () => {
    const token = signToken({ id: 'abc123', username: 'Bob', version: 3 }, SECRET);
    assert.deepEqual(verifyToken(token, SECRET), { id: 'abc123', username: 'Bob', version: 3 });
    const v0 = signToken({ id: 'abc123', username: 'Bob' }, SECRET);
    assert.equal(verifyToken(v0, SECRET).version, 0, 'version defaults to 0');
    const { header, payload } = jwt.decode(token, { complete: true });
    assert.equal(header.alg, 'HS256');
    assert.equal(payload.exp - payload.iat, 24 * 60 * 60);
  });

  test('a tampered payload is rejected', () => {
    const [h, , s] = signToken({ id: 'abc123', username: 'Bob' }, SECRET).split('.');
    const forged = `${h}.${b64({ sub: 'other', username: 'Admin', iat: 1, exp: 9999999999 })}.${s}`;
    assert.equal(verifyToken(forged, SECRET), null);
  });

  test('a tampered signature is rejected', () => {
    const token = signToken({ id: 'abc123', username: 'Bob' }, SECRET);
    const last = token.at(-1) === 'A' ? 'B' : 'A';
    assert.equal(verifyToken(token.slice(0, -1) + last, SECRET), null);
  });

  test('the wrong secret is rejected', () => {
    const token = signToken({ id: 'abc123', username: 'Bob' }, 'b'.repeat(64));
    assert.equal(verifyToken(token, SECRET), null);
  });

  test('an expired token is rejected', () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const token = jwt.sign({ sub: 'abc123', username: 'Bob', iat: past - 10, exp: past }, SECRET);
    assert.equal(verifyToken(token, SECRET), null);
  });

  test('alg none and other algorithms are rejected', () => {
    const now = Math.floor(Date.now() / 1000);
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 'abc123', username: 'Bob', iat: now, exp: now + 60 })}.`;
    assert.equal(verifyToken(none, SECRET), null);
    const hs512 = jwt.sign({ sub: 'abc123', username: 'Bob' }, SECRET, { algorithm: 'HS512' });
    assert.equal(verifyToken(hs512, SECRET), null);
  });

  test('wrong payload shape and garbage are rejected', () => {
    assert.equal(verifyToken(jwt.sign({ username: 'Bob' }, SECRET), SECRET), null);
    assert.equal(verifyToken(jwt.sign({ sub: 'abc', username: 5, ver: 0 }, SECRET), SECRET), null);
    for (const bad of [undefined, null, '', 'x', 'a.b.c', 42, 'x'.repeat(5000)]) {
      assert.equal(verifyToken(bad, SECRET), null);
    }
  });

  test('a token without a valid version is rejected (tokens from before P5.5)', () => {
    for (const ver of [undefined, -1, 1.5, '0', null, 2 ** 60]) {
      const token = jwt.sign({ sub: 'abc', username: 'Bob', ...(ver !== undefined && { ver }) }, SECRET);
      assert.equal(verifyToken(token, SECRET), null, String(ver));
    }
  });
});
