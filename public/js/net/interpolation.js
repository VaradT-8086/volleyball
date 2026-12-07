// M6: smooth rendering (workflow.md 3.9). Keeps recent `state` messages with
// their arrival times and renders INTERP_DELAY_MS behind now, blending the
// positions of the two states around that moment. Pure: no DOM, no timers.
import { INTERP_DELAY_MS, STALE_MS } from '../shared/constants.js';

// Phases in which the server sends a state every tick.
const TICKING = new Set(['countdown', 'playing', 'point_pause']);
const BODIES = ['ball', 'left', 'right'];

const lerp = (a, b, k) => a + (b - a) * k;

function blend(a, b, k) {
  const out = { ...b };
  for (const name of BODIES) {
    out[name] = { ...b[name], x: lerp(a[name].x, b[name].x, k), y: lerp(a[name].y, b[name].y, k) };
  }
  return out;
}

// A serve or a phase change moves things in one step: show it as a jump,
// not a slide across the court.
const sameRally = (a, b) =>
  a.phase === b.phase && a.score.left === b.score.left && a.score.right === b.score.right;

export function createInterpolator({ delayMs = INTERP_DELAY_MS, staleMs = STALE_MS, keepMs = 1000 } = {}) {
  let buffer = []; // { state, at }, oldest first

  return {
    push(state, at) {
      buffer.push({ state, at });
      while (buffer.length > 2 && buffer[0].at < at - keepMs) buffer.shift();
    },

    clear() {
      buffer = [];
    },

    get latest() {
      return buffer.at(-1)?.state ?? null;
    },

    // { state, stale }: the state to draw now, and whether the server has
    // gone quiet while it should be sending every tick.
    sample(now) {
      if (buffer.length === 0) return { state: null, stale: false };
      const newest = buffer.at(-1);
      const stale = TICKING.has(newest.state.phase) && now - newest.at > staleMs;
      const t = now - delayMs;
      // Past the newest state: hold it (no guessing ahead).
      if (t >= newest.at) return { state: newest.state, stale };
      if (t <= buffer[0].at) return { state: buffer[0].state, stale };
      let i = buffer.length - 2;
      while (buffer[i].at > t) i -= 1;
      const a = buffer[i];
      const b = buffer[i + 1];
      if (!sameRally(a.state, b.state)) return { state: a.state, stale };
      return { state: blend(a.state, b.state, (t - a.at) / (b.at - a.at)), stale };
    },
  };
}
