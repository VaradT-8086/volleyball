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
  PAUSED: 'paused',
  ENDED: 'ended',
});

// A match is running in these phases: input is accepted, and a disconnect
// pauses it instead of closing the room (workflow.md 3.10, 3.12).
const RUNNING = new Set([PHASES.COUNTDOWN, PHASES.PLAYING, PHASES.POINT_PAUSE]);
const INPUT_PHASES = RUNNING;
const NO_KEYS = Object.freeze({ left: false, right: false, jump: false });
const SIDES = ['left', 'right'];
const otherSide = (side) => (side === 'left' ? 'right' : 'left');

// Compact state messages: every number rounded to 1 decimal place (M6).
// Rounding only touches what is sent; the simulation keeps full precision.
export const round1 = (n) => Math.round(n * 10) / 10 || 0; // `|| 0` turns -0 into 0
const body = ({ x, y, vx, vy }) => ({ x: round1(x), y: round1(y), vx: round1(vx), vy: round1(vy) });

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
    this.away = new Map(); // side -> rejoin deadline (ms), while paused
    this.pendingServe = null; // serve side owed when a point_pause is interrupted
    this.lastResult = null; // the match:end payload, re-sent on rejoin
  }

  sideOf(id) {
    return SIDES.find((side) => this.seats[side] === id) ?? null;
  }

  // Running or paused: leaving now is a forfeit, dropping now is a pause.
  get inMatch() {
    return RUNNING.has(this.phase) || this.phase === PHASES.PAUSED;
  }

  isAway(id) {
    const side = this.sideOf(id);
    return side !== null && this.away.has(side);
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

  // Only in waiting_ready, so never before the opponent is seated. The
  // countdown starts once both players are ready.
  ready(id) {
    const side = this.sideOf(id);
    if (!side || this.phase !== PHASES.WAITING_READY) return;
    this.readySides.add(side);
    if (this.readySides.size === 2) this.startCountdown();
  }

  // Only the three key booleans are kept; any other field is ignored.
  // `seq` must be greater than the last accepted one: replays and old
  // messages are dropped (workflow.md 3.8). The count starts again at 0 for a
  // new match (reset) and when the player rejoins.
  setInput(id, input) {
    const side = this.sideOf(id);
    if (!side || !INPUT_PHASES.has(this.phase)) return false;
    if (input.seq <= this.ack[side]) return false;
    this.inputs[side] = { left: input.left, right: input.right, jump: input.jump };
    this.ack[side] = input.seq;
    return true;
  }

  // Play again (workflow.md 3.11, 3.12): once both players ask, a new match
  // with a new matchId and score starts straight away, same sides, no ready step.
  rematch(id) {
    const side = this.sideOf(id);
    if (!side || this.phase !== PHASES.ENDED || this.lastResult?.forfeit) return;
    this.rematchSides.add(side);
    if (this.rematchSides.size < 2) return;
    this.matchId = this.newMatchId();
    this.reset();
    this.startCountdown();
  }

  // A player dropped (closed tab, lost connection): freeze everything and
  // give them REJOIN_WINDOW_MS to come back (workflow.md 3.10). Allowed while
  // the match runs, or while paused if the other player drops too.
  disconnect(id) {
    const side = this.sideOf(id);
    if (!side || this.away.has(side)) return false;
    if (!RUNNING.has(this.phase) && this.phase !== PHASES.PAUSED) return false;
    if (this.phase !== PHASES.PAUSED) {
      this.loop.stop();
      this.clearPhaseTimer();
      this.phase = PHASES.PAUSED;
    }
    this.inputs[side] = NO_KEYS;
    this.away.set(side, this.now() + this.C.REJOIN_WINDOW_MS);
    this.broadcast('match:paused', { who: side, secondsLeft: Math.round(this.C.REJOIN_WINDOW_MS / 1000) });
    this.broadcastState();
    this.armDeadline();
    return true;
  }

  // The same user is back. When nobody is away any more: a 3-second
  // countdown for both, then play goes on from the frozen state.
  rejoin(id) {
    const side = this.sideOf(id);
    if (!side || this.phase !== PHASES.PAUSED || !this.away.has(side)) return false;
    this.away.delete(side);
    this.inputs[side] = NO_KEYS;
    this.ack[side] = 0; // the rejoining client counts seq from 0 again
    if (this.away.size > 0) {
      this.armDeadline();
      return true;
    }
    if (this.pendingServe) {
      this.state = serveState(this.state, this.pendingServe, this.C);
      this.pendingServe = null;
    }
    this.broadcast('match:resumed');
    this.beginCountdown();
    return true;
  }

  // A deliberate leave (Leave match, Back to menu, Log out) during a match,
  // or removal for breaking the rules (`reason` 'kicked', workflow.md 3.8):
  // the leaver loses at once, never a pause.
  forfeit(id, reason = 'left') {
    const side = this.sideOf(id);
    if (!side || !this.inMatch) return false;
    this.end(otherSide(side), { forfeit: reason });
    return true;
  }

  // The first player to drop loses when their deadline passes.
  armDeadline() {
    const [side, at] = [...this.away].sort((a, b) => a[1] - b[1])[0];
    this.setPhaseTimer(() => this.end(otherSide(side), { forfeit: 'timeout' }), Math.max(0, at - this.now()));
  }

  startCountdown() {
    const serveSide = this.random() < 0.5 ? 'left' : 'right';
    this.state = initialState(serveSide, this.C);
    this.beginCountdown();
  }

  // Countdown, then playing; the state (positions, ball) is kept.
  beginCountdown() {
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
    this.pendingServe = nextServeSide(scorer);
    this.setPhaseTimer(() => {
      this.state = serveState(this.state, this.pendingServe, this.C);
      this.pendingServe = null;
      this.phase = PHASES.PLAYING;
    }, this.C.POINT_PAUSE_MS);
  }

  // `forfeit` is false for a normal end, or the reason the loser forfeited:
  // 'left' (deliberate leave or Log out), 'timeout' (rejoin window ran out)
  // or 'kicked' (removed for breaking the rules).
  // The room does not send match:end itself: it carries each player's saved
  // stats, so the gateway sends it once the result is saved (workflow.md 3.11).
  end(won, { forfeit = false } = {}) {
    this.phase = PHASES.ENDED;
    this.winner = won;
    this.endedAt = this.now();
    this.pendingServe = null;
    this.loop.stop();
    this.clearPhaseTimer();
    this.lastResult = forfeit
      ? { score: { ...this.score }, winner: won, forfeit: true, reason: forfeit }
      : { score: { ...this.score }, winner: won, forfeit: false };
    this.broadcastState();
    this.onEnded(this.summary());
  }

  // A snapshot of the finished match for stats.service (copies only, so it
  // stays valid after a rematch or after the room is closed).
  summary() {
    return {
      matchId: this.matchId,
      ...this.lastResult,
      score: { ...this.score },
      seats: { ...this.seats },
      startedAt: this.startedAt,
      endedAt: this.endedAt,
    };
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
