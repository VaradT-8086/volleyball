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

// Ball resting above a side's spawn point, ready to be served.
export function serveBall(side, C = GAME) {
  return { x: spawnX(side, C), y: C.GROUND_Y - 2 * C.PLAYER_RADIUS - 150, vx: 0, vy: 0 };
}

function capSpeed(vx, vy, max) {
  const speed = Math.hypot(vx, vy);
  if (speed <= max) return [vx, vy];
  const k = max / speed;
  return [vx * k, vy * k];
}

// Reflects (vx, vy) about unit normal (nx, ny) if it moves into the surface.
function reflect(vx, vy, nx, ny, restitution) {
  const vn = vx * nx + vy * ny;
  if (vn >= 0) return [vx, vy];
  const k = (1 + restitution) * vn;
  return [vx - k * nx, vy - k * ny];
}

function collideNet(b, C) {
  const x0 = C.FIELD_W / 2 - C.NET_WIDTH / 2;
  const x1 = C.FIELD_W / 2 + C.NET_WIDTH / 2;
  const y0 = C.GROUND_Y - C.NET_HEIGHT;
  const r = C.BALL_RADIUS;
  const cx = clamp(b.x, x0, x1);
  const cy = clamp(b.y, y0, C.GROUND_Y);
  const dx = b.x - cx;
  const dy = b.y - cy;
  const d = Math.hypot(dx, dy);
  if (d >= r) return b;

  let nx;
  let ny;
  if (d > 0) {
    nx = dx / d;
    ny = dy / d;
  } else {
    // Centre inside the net (cannot happen at the capped speed): push out sideways.
    nx = b.vx > 0 ? -1 : 1;
    ny = 0;
  }
  const [vx, vy] = reflect(b.vx, b.vy, nx, ny, C.BALL_BOUNCE);
  const px = d > 0 ? cx : nx < 0 ? x0 : x1;
  return { x: px + nx * r, y: cy + ny * r, vx, vy };
}

// Returns { ball, contact }: contact is true when the ball touched the player.
function collidePlayer(b, p, C) {
  const minDist = C.PLAYER_RADIUS + C.BALL_RADIUS;
  const dx = b.x - p.x;
  const dy = b.y - p.y;
  const d = Math.hypot(dx, dy);
  if (d >= minDist) return { ball: b, contact: false };

  const nx = d > 0 ? dx / d : 0;
  const ny = d > 0 ? dy / d : -1;
  // Bounce relative to the player, then carry some of the player's motion.
  const rvx = b.vx - p.vx;
  const rvy = b.vy - p.vy;
  let vx = b.vx;
  let vy = b.vy;
  const vn = rvx * nx + rvy * ny;
  if (vn < 0) {
    vx = b.vx - 2 * vn * nx + C.HIT_BOOST * p.vx;
    vy = b.vy - 2 * vn * ny + C.HIT_BOOST * p.vy;
  }
  return { ball: { x: p.x + nx * minDist, y: p.y + ny * minDist, vx, vy }, contact: true };
}

// One tick for the ball. Returns { ball, landed, contact } where landed is the
// half ('left' or 'right') whose sand the ball touched, or null, and contact
// says which blobs the ball touched this tick ({ left, right } booleans).
export function stepBall(ball, left, right, C = GAME) {
  const r = C.BALL_RADIUS;
  let vy = ball.vy + C.GRAVITY;
  let vx = ball.vx;
  let b = { x: ball.x + vx, y: ball.y + vy, vx, vy };

  if (b.x - r < 0) b = { ...b, x: r, vx: Math.abs(b.vx) * C.BALL_BOUNCE };
  if (b.x + r > C.FIELD_W) b = { ...b, x: C.FIELD_W - r, vx: -Math.abs(b.vx) * C.BALL_BOUNCE };
  if (b.y - r < 0) b = { ...b, y: r, vy: Math.abs(b.vy) * C.BALL_BOUNCE };

  b = collideNet(b, C);
  const hitLeft = collidePlayer(b, left, C);
  const hitRight = collidePlayer(hitLeft.ball, right, C);
  b = hitRight.ball;
  const contact = { left: hitLeft.contact, right: hitRight.contact };

  [vx, vy] = capSpeed(b.vx, b.vy, C.BALL_MAX_SPEED);
  b = { ...b, vx, vy };

  if (b.y + r >= C.GROUND_Y) {
    const landed = b.x < C.FIELD_W / 2 ? 'left' : 'right';
    return { ball: { x: b.x, y: C.GROUND_Y - r, vx: 0, vy: 0 }, landed, contact };
  }
  return { ball: b, landed: null, contact };
}

// Players only (used while the ball rests on the sand during point_pause).
export function stepPlayers(state, inputs = {}, C = GAME) {
  return {
    ...state,
    tick: state.tick + 1,
    left: stepPlayer(state.left, inputs.left, 'left', C),
    right: stepPlayer(state.right, inputs.right, 'right', C),
  };
}

// Full tick: state is { tick, ball, left, right }, inputs is
// { left: keys, right: keys }. Returns a new state with `landed` and `contact`.
export function step(state, inputs = {}, C = GAME) {
  const moved = stepPlayers(state, inputs, C);
  const { ball, landed, contact } = stepBall(state.ball, moved.left, moved.right, C);
  return { ...moved, ball, landed, contact };
}
