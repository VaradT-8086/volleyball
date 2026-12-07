import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueue } from '../../server/matchmaking/queue.js';

test('pairs the oldest two in join order and leaves the rest queued', () => {
  const q = createQueue();
  for (const id of ['a', 'b', 'c']) q.join(id);
  assert.deepEqual(q.tryPair(), ['a', 'b']);
  assert.equal(q.tryPair(), null, 'one user cannot be paired');
  assert.equal(q.has('c'), true);
  q.join('d');
  assert.deepEqual(q.tryPair(), ['c', 'd']);
  assert.equal(q.size, 0);
});

test('Cancel (leave) removes the user', () => {
  const q = createQueue();
  q.join('a');
  q.join('b');
  assert.equal(q.leave('a'), true);
  assert.equal(q.leave('a'), false);
  assert.equal(q.tryPair(), null);
  q.join('c');
  assert.deepEqual(q.tryPair(), ['b', 'c']);
});

test('the same user cannot queue twice', () => {
  const q = createQueue();
  assert.equal(q.join('a'), true);
  assert.equal(q.join('a'), false);
  assert.equal(q.size, 1);
  assert.equal(q.tryPair(), null, 'never paired with themselves');
});

test('entries with no live socket are dropped', () => {
  const live = new Set(['b', 'd']);
  const q = createQueue({ isAlive: (id) => live.has(id) });
  for (const id of ['a', 'b', 'c', 'd']) q.join(id);
  assert.deepEqual(q.tryPair(), ['b', 'd']);
  assert.equal(q.size, 0);
});
