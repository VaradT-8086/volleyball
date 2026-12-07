// M5: fixed-step tick timer with drift correction. Each tick is scheduled for
// start + n * tickMs, so slow ticks or late timers do not add up. When the
// loop falls far behind (the process stalled) it resyncs instead of running a
// burst of catch-up ticks.
import { performance } from 'node:perf_hooks';

export const MAX_BEHIND_TICKS = 5;

export function createLoop({
  tickMs,
  onTick,
  now = () => performance.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let running = false;
  let timer = null;
  let origin = 0;
  let n = 0;

  function schedule() {
    n += 1;
    const delay = Math.max(0, origin + n * tickMs - now());
    timer = setTimer(tick, delay);
  }

  function tick() {
    timer = null;
    if (!running) return;
    onTick();
    if (!running) return; // onTick may stop the loop
    if (now() - (origin + n * tickMs) > MAX_BEHIND_TICKS * tickMs) {
      origin = now();
      n = 0;
    }
    schedule();
  }

  return {
    start() {
      if (running) return;
      running = true;
      origin = now();
      n = 0;
      schedule();
    },
    stop() {
      running = false;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    get running() {
      return running;
    },
  };
}
