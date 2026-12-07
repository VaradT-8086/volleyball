import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInterpolator } from '../../public/js/net/interpolation.js';

const body = (x, y = 100) => ({ x, y, vx: 0, vy: 0 });
const st = (x, { phase = 'playing', score = { left: 0, right: 0 } } = {}) => ({
  t: x,
  phase,
  ball: body(x),
  left: body(x + 1),
  right: body(x + 2),
  score,
  ack: { left: 0, right: 0 },
});

test('renders 100 ms behind, blending positions halfway between two states', () => {
  const ip = createInterpolator();
  ip.push(st(0), 1000);
  ip.push(st(10), 1033);
  const { state, stale } = ip.sample(1116.5); // 1016.5 is halfway
  assert.equal(state.ball.x, 5);
  assert.equal(state.left.x, 6);
  assert.equal(state.right.x, 7);
  assert.equal(stale, false);
});

test('holds the newest state when render time passes it; the oldest before the buffer', () => {
  const ip = createInterpolator();
  assert.deepEqual(ip.sample(0), { state: null, stale: false });
  ip.push(st(0), 1000);
  ip.push(st(10), 1033);
  assert.equal(ip.sample(1200).state.ball.x, 10, 'no extrapolation');
  assert.equal(ip.sample(1050).state.ball.x, 0);
  assert.equal(ip.latest.ball.x, 10);
});

test('a serve or phase change is a jump, not a slide', () => {
  const ip = createInterpolator();
  ip.push(st(0, { phase: 'point_pause' }), 1000);
  ip.push(st(300, { phase: 'playing' }), 1033);
  assert.equal(ip.sample(1116).state.ball.x, 0, 'still the earlier state');
  assert.equal(ip.sample(1133).state.ball.x, 300);

  const sc = createInterpolator();
  sc.push(st(0), 1000);
  sc.push(st(300, { score: { left: 1, right: 0 } }), 1033);
  assert.equal(sc.sample(1116).state.ball.x, 0);
});

test('stale after 250 ms without a state, only in phases that tick', () => {
  const ip = createInterpolator();
  ip.push(st(0), 1000);
  assert.equal(ip.sample(1250).stale, false);
  assert.equal(ip.sample(1251).stale, true);

  for (const phase of ['waiting_ready', 'paused', 'ended']) {
    const quiet = createInterpolator();
    quiet.push(st(0, { phase }), 1000);
    assert.equal(quiet.sample(9000).stale, false, phase);
  }
});

test('keeps about a second of states, and clear() empties it', () => {
  const ip = createInterpolator();
  for (let i = 0; i <= 100; i += 1) ip.push(st(i), 1000 + i * 33);
  assert.equal(ip.sample(1000).state.ball.x, 70, 'oldest kept is about 1 s old');
  ip.clear();
  assert.equal(ip.latest, null);
});
