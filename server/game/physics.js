// M5: pure physics. No timers, sockets, randomness or mutation: every function
// returns new objects, so a match can be unit tested and replayed exactly.
// Units are logical field units; velocities are per tick (workflow.md 3.7, 3.14).
import { GAME } from '../core/config.js';

export const SIDES = Object.freeze(['left', 'right']);
const NO_KEYS = Object.freeze({ left: false, right: false, jump: false });

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

// y of a player's centre when standing on the sand.
export function floorY(C = GAME) {
  return C.GROUND_Y - C.PLAYER_RADIUS;
}

// Horizontal range a player's centre may occupy: their own half, inside the walls.
export function playerBounds(side, C = GAME) {
  const netHalf = C.NET_WIDTH / 2;
  const mid = C.FIELD_W / 2;
  return side === 'left'
    ? { min: C.PLAYER_RADIUS, max: mid - netHalf - C.PLAYER_RADIUS }
    : { min: mid + netHalf + C.PLAYER_RADIUS, max: C.FIELD_W - C.PLAYER_RADIUS };
}

export function spawnX(side, C = GAME) {
  return side === 'left' ? C.FIELD_W / 4 : (C.FIELD_W * 3) / 4;
}

export function createPlayer(side, C = GAME) {
  return { x: spawnX(side, C), y: floorY(C), vx: 0, vy: 0 };
}

export function isOnGround(player, C = GAME) {
  return player.y >= floorY(C);
}

// One tick for one player. `keys` is { left, right, jump } (booleans).
// Jumping works only from the sand; holding jump jumps again on landing.
export function stepPlayer(player, keys = NO_KEYS, side, C = GAME) {
  const dir = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
  let vx = dir * C.PLAYER_SPEED;
  let vy = player.vy;

  if (isOnGround(player, C)) vy = keys.jump ? C.JUMP_VELOCITY : 0;
  vy += C.GRAVITY;

  let y = player.y + vy;
  const floor = floorY(C);
  if (y >= floor) {
    y = floor;
    vy = 0;
  }

  const { min, max } = playerBounds(side, C);
  const rawX = player.x + vx;
  const x = clamp(rawX, min, max);
  if (x !== rawX) vx = 0;

  return { x, y, vx, vy };
}
