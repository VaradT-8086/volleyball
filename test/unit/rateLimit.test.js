import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from '../../server/auth/rateLimit.js';

function clock() {
  let t = 1_000;
  return { now: () => t, advance: (ms) => (t += ms) };
}

test('allows `limit` hits per window, then refuses', () => {
  const c = clock();
  const l = createLimiter({ limit: 3, windowMs: 1000, now: c.now });
  assert.deepEqual([l.hit('ip'), l.hit('ip'), l.hit('ip'), l.hit('ip')], [true, true, true, false]);
});

test('the window resets after windowMs', () => {
  const c = clock();
  const l = createLimiter({ limit: 1, windowMs: 1000, now: c.now });
  assert.equal(l.hit('ip'), true);
  assert.equal(l.hit('ip'), false);
  c.advance(999);
  assert.equal(l.hit('ip'), false);
  c.advance(1);
  assert.equal(l.hit('ip'), true);
});

test('isBlocked reports a full window without counting', () => {
  const c = clock();
  const l = createLimiter({ limit: 2, windowMs: 1000, now: c.now });
  assert.equal(l.isBlocked('u'), false);
  l.hit('u');
  assert.equal(l.isBlocked('u'), false);
  l.hit('u');
  assert.equal(l.isBlocked('u'), true);
  assert.equal(l.isBlocked('u'), true);
  c.advance(1000);
  assert.equal(l.isBlocked('u'), false);
});

test('reset clears a key; keys are independent', () => {
  const c = clock();
  const l = createLimiter({ limit: 1, windowMs: 1000, now: c.now });
  l.hit('a');
  assert.equal(l.hit('a'), false);
  assert.equal(l.hit('b'), true);
  l.reset('a');
  assert.equal(l.hit('a'), true);
});

test('expired keys are pruned when the map is full', () => {
  const c = clock();
  const l = createLimiter({ limit: 1, windowMs: 1000, now: c.now, maxKeys: 3 });
  l.hit('a');
  l.hit('b');
  l.hit('c');
  c.advance(1000);
  l.hit('d');
  assert.equal(l.size, 1);
});
