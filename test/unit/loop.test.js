import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createLoop } from '../../server/game/loop.js';

// A fake clock with its own timer queue, so tests control time exactly.
function fakeClock() {
  let t = 0;
  let id = 0;
  const timers = new Map();
  const clock = {
    now: () => t,
    delays: [],
    setTimer(fn, delay) {
      id += 1;
      timers.set(id, { at: t + delay, fn });
      clock.delays.push(delay);
      return id;
    },
    clearTimer(handle) {
      timers.delete(handle);
    },
    spend(ms) {
      t += ms;
    },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [k, v] of timers) if (v.at <= end && (!next || v.at < next[1].at)) next = [k, v];
        if (!next) break;
        timers.delete(next[0]);
        t = Math.max(t, next[1].at);
        next[1].fn();
      }
      t = Math.max(t, end);
    },
    get pending() {
      return timers.size;
    },
  };
  return clock;
}

const TICK = 1000 / 30;
const SECOND = 1001; // 1 s plus a little, since 30 * (1000 / 30) is a hair over 1000

function makeLoop(clock, onTick) {
  return createLoop({
    tickMs: TICK,
    onTick,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
}

describe('tick loop', () => {
  test('runs 30 ticks per second', () => {
    const clock = fakeClock();
    let ticks = 0;
    const loop = makeLoop(clock, () => ticks++);
    loop.start();
    clock.advance(SECOND);
    assert.equal(ticks, 30);
    clock.advance(1000);
    assert.equal(ticks, 60);
    loop.stop();
  });

  test('a slow tick shortens the next delay (drift correction)', () => {
    const clock = fakeClock();
    let ticks = 0;
    const loop = makeLoop(clock, () => {
      ticks++;
      if (ticks === 3) clock.spend(20); // this tick takes 20 ms
    });
    loop.start();
    clock.advance(SECOND);
    assert.equal(ticks, 30, 'no ticks lost over a second');
    assert.ok(Math.abs(clock.delays[3] - (TICK - 20)) < 1e-9);
    loop.stop();
  });

  test('stop halts the loop and clears the timer', () => {
    const clock = fakeClock();
    let ticks = 0;
    const loop = makeLoop(clock, () => ticks++);
    loop.start();
    clock.advance(100);
    loop.stop();
    const at = ticks;
    clock.advance(1000);
    assert.equal(ticks, at);
    assert.equal(clock.pending, 0);
    assert.equal(loop.running, false);
  });

  test('onTick can stop the loop', () => {
    const clock = fakeClock();
    let ticks = 0;
    const loop = makeLoop(clock, () => {
      ticks++;
      if (ticks === 5) loop.stop();
    });
    loop.start();
    clock.advance(1000);
    assert.equal(ticks, 5);
    assert.equal(clock.pending, 0);
  });

  test('a long stall resyncs instead of bursting', () => {
    const clock = fakeClock();
    let ticks = 0;
    const loop = makeLoop(clock, () => {
      ticks++;
      if (ticks === 2) clock.spend(1000); // process stalls for 1 s
    });
    loop.start();
    clock.advance(1100); // includes the stall
    // Without resync ~30 catch-up ticks would run at once; with it, only the
    // ticks for the time after the stall run.
    assert.ok(ticks < 10, `got ${ticks} ticks`);
    loop.stop();
  });

  test('start twice does not double the rate', () => {
    const clock = fakeClock();
    let ticks = 0;
    const loop = makeLoop(clock, () => ticks++);
    loop.start();
    loop.start();
    clock.advance(SECOND);
    assert.equal(ticks, 30);
    loop.stop();
  });
});
