import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter } from '../../server/gateway/rateLimiter.js';

function setup() {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms) => (t += ms) };
  const limiter = createRateLimiter({ limits: { input: 60, other: 10 }, kickAfterS: 3, now: clock.now });
  const takeMany = (kind, n) => Array.from({ length: n }, () => limiter.take(kind));
  return { clock, limiter, takeMany };
}

const count = (results, value) => results.filter((r) => r === value).length;

test('one second of burst passes, the rest is dropped', () => {
  const { takeMany } = setup();
  const results = takeMany('input', 100);
  assert.equal(count(results, 'ok'), 60);
  assert.equal(count(results, 'drop'), 40);
});

test('the bucket refills continuously at the rate', () => {
  const { clock, limiter, takeMany } = setup();
  takeMany('other', 10);
  assert.equal(limiter.take('other'), 'drop');
  clock.advance(100); // one token at 10 per second
  assert.equal(limiter.take('other'), 'ok');
  assert.equal(limiter.take('other'), 'drop');
  clock.advance(10_000); // never more than one second of burst
  assert.equal(count(takeMany('other', 20), 'ok'), 10);
});

test('a steady stream at the limit is never dropped', () => {
  const { clock, limiter } = setup();
  for (let i = 0; i < 600; i += 1) {
    assert.equal(limiter.take('input'), 'ok');
    clock.advance(1000 / 60);
  }
});

test('kick once the drops in 3 s reach 3 s worth of the limit (180 inputs)', () => {
  const { takeMany } = setup();
  const results = takeMany('input', 60 + 180);
  assert.equal(count(results, 'ok'), 60);
  assert.equal(results.indexOf('kick'), 60 + 179);
});

test('kick for other events at 30 drops', () => {
  const { takeMany } = setup();
  const results = takeMany('other', 10 + 30);
  assert.equal(results.indexOf('kick'), 10 + 29);
});

test('drops older than 3 s no longer count', () => {
  const { clock, takeMany } = setup();
  takeMany('other', 10 + 29); // 29 drops
  clock.advance(3001); // they are now old (and the bucket is full again)
  const results = takeMany('other', 10 + 29);
  assert.equal(count(results, 'kick'), 0);
});

test('input and other buckets are independent', () => {
  const { limiter, takeMany } = setup();
  takeMany('input', 60);
  assert.equal(limiter.take('input'), 'drop');
  assert.equal(limiter.take('other'), 'ok');
});

test('an unknown kind is a programming error', () => {
  const { limiter } = setup();
  assert.throws(() => limiter.take('nope'), /unknown kind/);
});
