// M5: one match room. Owns the phase state machine (workflow.md 3.12), the
// latest key state per side, timers, and the tick loop that calls physics.
// The server is authoritative: clients only send key states, `ready` and
// `rematch`. Seats hold userIds, so a player is the same across sockets.
import { randomUUID } from 'node:crypto';
import { GAME } from '../core/config.js';
import { createLoop as defaultCreateLoop } from './loop.js';
import { step, stepPlayers } from './physics.js';
import { addPoint, initialState, nextServeSide, scorerFor, serveState, winner } from './rules.js';

export const PHASES = Object.freeze({
  WAITING_OPPONENT: 'waiting_opponent',
  WAITING_READY: 'waiting_ready',
  COUNTDOWN: 'countdown',
  PLAYING: 'playing',
  POINT_PAUSE: 'point_pause',
  ENDED: 'ended',
});

const INPUT_PHASES = new Set([PHASES.COUNTDOWN, PHASES.PLAYING, PHASES.POINT_PAUSE]);
const NO_KEYS = Object.freeze({ left: false, right: false, jump: false });
const SIDES = ['left', 'right'];

const body = ({ x, y, vx, vy }) => ({ x, y, vx, vy });

export class Room {
  constructor({
    broadcast,
    random = Math.random,
    createLoop = defaultCreateLoop,
    timers = { setTimeout, clearTimeout },
    C = GAME,
    phase = PHASES.WAITING_READY,
    newMatchId = randomUUID,
    matchId = newMatchId(),
    onEnded = () => {},
    now = Date.now,
  }) {
    this.broadcast = broadcast;
    this.newMatchId = newMatchId;
    this.matchId = matchId;
    this.onEnded = onEnded;
    this.now = now;
    this.random = random;
    this.timers = timers;
    this.C = C;
    this.seats = { left: null, right: null };
    this.loop = createLoop({ tickMs: 1000 / C.TICK_RATE, onTick: () => this.tick() });
    this.phaseTimer = null;
    this.reset();
    this.phase = phase;
  }

  // Back to a fresh match waiting for both players to be ready. Seats are kept.
  reset() {
    this.loop.stop();
    this.clearPhaseTimer();
    this.phase = PHASES.WAITING_READY;
    this.score = { left: 0, right: 0 };
    this.readySides = new Set();
    this.rematchSides = new Set();
    this.inputs = { left: NO_KEYS, right: NO_KEYS };
    this.ack = { left: 0, right: 0 };
    this.state = initialState('left', this.C);
    this.winner = null;
    this.startedAt = null;
    this.endedAt = null;
  }

  sideOf(id) {
    return SIDES.find((side) => this.seats[side] === id) ?? null;
  }

  get playerCount() {
    return SIDES.filter((side) => this.seats[side] !== null).length;
  }

  // Seats both players with random sides (workflow.md 3.4: the client never
  // chooses). A queue pair starts here; a private room when the second player
  // joins. Returns false if the room already has players.
  seatPlayers(idA, idB) {
    if (this.playerCount > 0 || idA === idB) return false;
    const aLeft = this.random() < 0.5;
    this.seats = { left: aLeft ? idA : idB, right: aLeft ? idB : idA };
    this.phase = PHASES.WAITING_READY;
    this.broadcastState();
    return true;
  }

  // P1 offline room only (removed with it in P3): first free seat, left before right. Returns the side or null if full.
  addPlayer(id) {
    const existing = this.sideOf(id);
    if (existing) return existing;
    const side = SIDES.find((s) => this.seats[s] === null);
    if (!side) return null;
    this.seats[side] = id;
    this.broadcastState();
    return side;
  }

  // P1 offline room only (removed with it in P3). No `paused` phase (that is P4): anyone leaving resets the match.
  // If nothing had started yet, the remaining player stays ready.
  removePlayer(id) {
    const side = this.sideOf(id);
    if (!side) return;
    this.seats[side] = null;
    const other = side === 'left' ? 'right' : 'left';
    const keepReady = this.phase === PHASES.WAITING_READY && this.readySides.has(other);
    this.reset();
    if (keepReady) this.readySides.add(other);
    this.broadcastState();
  }

  // Only in waiting_ready, so never before the opponent is seated. The
  // countdown starts once both players are ready.
  ready(id) {
    const side = this.sideOf(id);
    if (!side || this.phase !== PHASES.WAITING_READY) return;
    this.readySides.add(side);
    if (this.readySides.size === 2) this.startCountdown();
  }

  // Only the three key booleans are kept; any other field is ignored.
  setInput(id, input) {
    const side = this.sideOf(id);
    if (!side || !INPUT_PHASES.has(this.phase)) return;
    this.inputs[side] = { left: input.left, right: input.right, jump: input.jump };
    this.ack[side] = input.seq;
  }

  // Play again (workflow.md 3.11, 3.12): once both players ask, a new match
  // with a new matchId and score starts straight away, same sides, no ready step.
  rematch(id) {
    const side = this.sideOf(id);
    if (!side || this.phase !== PHASES.ENDED) return;
    this.rematchSides.add(side);
    if (this.rematchSides.size < 2) return;
    this.matchId = this.newMatchId();
    this.reset();
    this.startCountdown();
  }

  startCountdown() {
    const serveSide = this.random() < 0.5 ? 'left' : 'right';
    this.state = initialState(serveSide, this.C);
    this.phase = PHASES.COUNTDOWN;
    this.broadcast('countdown', { seconds: Math.round(this.C.COUNTDOWN_MS / 1000) });
    this.broadcastState();
    this.loop.start();
    this.setPhaseTimer(() => {
      this.phase = PHASES.PLAYING;
      this.startedAt ??= this.now();
    }, this.C.COUNTDOWN_MS);
  }

  tick() {
    if (this.phase === PHASES.PLAYING) {
      this.state = step(this.state, this.inputs, this.C);
      if (this.state.landed) {
        this.scorePoint(scorerFor(this.state.landed));
        if (this.phase === PHASES.ENDED) return;
      }
    } else if (this.phase === PHASES.POINT_PAUSE) {
      this.state = stepPlayers(this.state, this.inputs, this.C);
    }
    this.broadcastState();
  }

  scorePoint(scorer) {
    this.score = addPoint(this.score, scorer);
    const won = winner(this.score, this.C);
    if (won) {
      this.end(won);
      return;
    }
    this.phase = PHASES.POINT_PAUSE;
    const serveSide = nextServeSide(scorer);
    this.setPhaseTimer(() => {
      this.state = serveState(this.state, serveSide, this.C);
      this.phase = PHASES.PLAYING;
    }, this.C.POINT_PAUSE_MS);
  }

  end(won) {
    this.phase = PHASES.ENDED;
    this.winner = won;
    this.endedAt = this.now();
    this.loop.stop();
    this.clearPhaseTimer();
    this.broadcastState();
    this.broadcast('match:end', { score: { ...this.score }, winner: won, forfeit: false });
    this.onEnded(won);
  }

  setPhaseTimer(fn, ms) {
    this.clearPhaseTimer();
    this.phaseTimer = this.timers.setTimeout(() => {
      this.phaseTimer = null;
      fn();
    }, ms);
  }

  clearPhaseTimer() {
    if (this.phaseTimer !== null) this.timers.clearTimeout(this.phaseTimer);
    this.phaseTimer = null;
  }

  // The `state` message (workflow.md 3.7).
  snapshot() {
    return {
      t: this.state.tick,
      phase: this.phase,
      ball: body(this.state.ball),
      left: body(this.state.left),
      right: body(this.state.right),
      score: { ...this.score },
      ack: { ...this.ack },
    };
  }

  broadcastState() {
    this.broadcast('state', this.snapshot());
  }

  // Stops timers; used on server shutdown and in tests.
  dispose() {
    this.loop.stop();
    this.clearPhaseTimer();
  }
}
