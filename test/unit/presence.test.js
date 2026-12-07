import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPresence } from '../../server/gateway/presence.js';

const sock = (id, connected = true) => ({ id, connected });

test('register returns the socket it replaces, or null', () => {
  const p = createPresence();
  const s1 = sock('s1');
  const s2 = sock('s2');
  assert.equal(p.register('u1', s1), null);
  assert.equal(p.register('u1', s1), null, 'same socket again is not a replacement');
  assert.equal(p.register('u1', s2), s1);
  assert.equal(p.get('u1'), s2);
  assert.equal(p.register('u2', sock('s3')), null, 'other users are independent');
  assert.equal(p.size, 2);
});

test('a stale unregister does not remove the new socket', () => {
  const p = createPresence();
  p.register('u1', sock('s1'));
  p.register('u1', sock('s2'));
  assert.equal(p.unregister('u1', 's1'), false);
  assert.equal(p.isCurrent('u1', 's2'), true);
  assert.equal(p.isCurrent('u1', 's1'), false);
  assert.equal(p.unregister('u1', 's2'), true);
  assert.equal(p.get('u1'), null);
  assert.equal(p.size, 0);
});

test('isLive needs a registered, connected socket', () => {
  const p = createPresence();
  assert.equal(p.isLive('u1'), false);
  const s = sock('s1');
  p.register('u1', s);
  assert.equal(p.isLive('u1'), true);
  s.connected = false;
  assert.equal(p.isLive('u1'), false);
});
