// M5: match rules. Pure: scoring, serve side and the win check
// (11 points with a 2-point lead, or the first to the 15-point cap).
import { GAME } from '../core/config.js';
import { createPlayer, serveBall } from './physics.js';

export const otherSide = (side) => (side === 'left' ? 'right' : 'left');

// The ball touched the sand on `landed`'s half, so the other side scores.
export function scorerFor(landed) {
  return otherSide(landed);
}

export function addPoint(score, side) {
  return { ...score, [side]: score[side] + 1 };
}

// Returns 'left', 'right' or null.
export function winner(score, C = GAME) {
  const { left, right } = score;
  if (left === right) return null;
  const leader = left > right ? 'left' : 'right';
  const top = Math.max(left, right);
  if (top >= C.POINT_CAP) return leader;
  if (top >= C.POINTS_TO_WIN && Math.abs(left - right) >= C.WIN_BY) return leader;
  return null;
}

// Rally limits (workflow.md 3.7): each side may touch the ball at most
// MAX_TOUCHES times before it crosses the net, and the ball may stay on one
// side for at most MAX_SIDE_TIME_MS. Counted in ticks, so it is frozen
// whenever the match does not tick (paused, countdown, point_pause).
export function newRally() {
  return { tick: 0, side: null, sideTicks: 0, touches: { left: 0, right: 0 }, lastContact: { left: null, right: null } };
}

export function ballSide(ball, C = GAME) {
  return ball.x < C.FIELD_W / 2 ? 'left' : 'right';
}

export const maxSideTicks = (C = GAME) => Math.round((C.MAX_SIDE_TIME_MS / 1000) * C.TICK_RATE);

// One playing tick of the rally. `contact` is physics' { left, right } for
// this tick. Returns { rally, fault }: fault is null, or { side, fault } with
// the side at fault ('touches' or 'held'); the other side scores.
export function trackRally(rally, ball, contact = {}, C = GAME) {
  const tick = rally.tick + 1;
  const side = ballSide(ball, C);
  const crossed = rally.side !== null && side !== rally.side;
  const touches = crossed ? { left: 0, right: 0 } : { ...rally.touches };
  const lastContact = { ...rally.lastContact };
  let fault = null;

  for (const s of ['left', 'right']) {
    if (!contact[s]) continue;
    // A touch starts only after TOUCH_COOLDOWN_TICKS ticks without contact,
    // so one bounce (or a ball resting on a blob) is one touch.
    const last = lastContact[s];
    if (last === null || tick - last - 1 >= C.TOUCH_COOLDOWN_TICKS) touches[s] += 1;
    lastContact[s] = tick;
    if (touches[s] > C.MAX_TOUCHES && !fault) fault = { side: s, fault: 'touches' };
  }

  const sideTicks = crossed ? 1 : rally.sideTicks + 1;
  if (!fault && sideTicks > maxSideTicks(C)) fault = { side, fault: 'held' };
  return { rally: { tick, side, sideTicks, touches, lastContact }, fault };
}

// The next serve goes above the player who lost the point.
export function nextServeSide(scorer) {
  return otherSide(scorer);
}

// Players back at their spawn points, ball resting above the server.
export function serveState(state, serveSide, C = GAME) {
  return {
    ...state,
    ball: serveBall(serveSide, C),
    left: createPlayer('left', C),
    right: createPlayer('right', C),
    landed: null,
    contact: { left: false, right: false },
    rally: newRally(),
  };
}

export function initialState(serveSide, C = GAME) {
  return serveState({ tick: 0 }, serveSide, C);
}
