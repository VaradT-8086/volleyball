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
  };
}

export function initialState(serveSide, C = GAME) {
  return serveState({ tick: 0 }, serveSide, C);
}
