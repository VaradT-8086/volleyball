import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOriginCheck, isAllowedOrigin } from '../../server/gateway/origin.js';

const HOST = 'localhost:3000';

test('a missing Origin is allowed (same-origin polling GET)', () => {
  assert.equal(isAllowedOrigin(undefined, HOST), true);
});

test('"null", malformed and non-http origins are refused', () => {
  for (const origin of ['null', '', 'not a url', 'file:///x', 'chrome-extension://abc', 'ws://localhost:3000']) {
    assert.equal(isAllowedOrigin(origin, HOST), false, origin);
  }
});

test('an Origin matching the Host is allowed, in any case', () => {
  assert.equal(isAllowedOrigin('http://localhost:3000', HOST), true);
  assert.equal(isAllowedOrigin('https://localhost:3000', HOST), true);
  assert.equal(isAllowedOrigin('http://LOCALHOST:3000', 'LocalHost:3000'), true);
  assert.equal(isAllowedOrigin('http://example.com', 'example.com'), true);
  assert.equal(isAllowedOrigin('http://example.com:80', 'example.com'), true);
});

test('a foreign Origin is refused', () => {
  assert.equal(isAllowedOrigin('http://evil.example', HOST), false);
  assert.equal(isAllowedOrigin('http://localhost:3001', HOST), false);
  assert.equal(isAllowedOrigin('http://localhost:3000.evil.example', HOST), false);
  assert.equal(isAllowedOrigin('http://localhost:3000', undefined), false);
});

test('an Origin in the allowed list is accepted', () => {
  const allowed = ['http://192.168.1.20:3000'];
  assert.equal(isAllowedOrigin('http://192.168.1.20:3000', HOST, allowed), true);
  assert.equal(isAllowedOrigin('http://192.168.1.21:3000', HOST, allowed), false);
});

test('createOriginCheck answers like allowRequest', () => {
  const check = createOriginCheck(['http://lan.test:3000']);
  const answer = (headers) => {
    let result;
    check({ headers }, (err, ok) => {
      result = { err, ok };
    });
    return result;
  };
  assert.deepEqual(answer({ host: HOST }), { err: null, ok: true });
  assert.deepEqual(answer({ host: HOST, origin: 'http://lan.test:3000' }), { err: null, ok: true });
  assert.deepEqual(answer({ host: HOST, origin: 'http://evil.example' }), { err: 'forbidden_origin', ok: false });
  assert.deepEqual(answer({ host: HOST, origin: 'null' }), { err: 'forbidden_origin', ok: false });
});
