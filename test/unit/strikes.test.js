import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStrikes } from '../../server/gateway/strikes.js';

test('the 10th strike says remove the socket', () => {
  const strikes = createStrikes();
  for (let i = 1; i <= 9; i += 1) assert.equal(strikes.add(), false, `strike ${i}`);
  assert.equal(strikes.count, 9);
  assert.equal(strikes.add(), true);
  assert.equal(strikes.count, 10);
});

test('max is configurable', () => {
  const strikes = createStrikes({ max: 2 });
  assert.equal(strikes.add(), false);
  assert.equal(strikes.add(), true);
});
