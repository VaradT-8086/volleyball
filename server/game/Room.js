// M5: one match room. Owns the phase state machine (workflow.md 3.12), the
// latest key state per side, timers, and the tick loop that calls physics.
// The server is authoritative: clients only send key states, `ready` and
// `rematch`. Seats hold userIds, so a player is the same across sockets.
import { randomUUID } from 'node:crypto';
import { GAME } from '../core/config.js';
import { createLoop as defaultCreateLoop } from './loop.js';
import { step, stepPlayers } from './physics.js';
import { addPoint, initialState, nextServeSide, scorerFor, serveState, trackRally, winner } from './rules.js';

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
    this.deadlineTimer = null;
    this.pauseTimer = null;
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
    this.clearAwayTimers();
    this.away = new Map(); // side -> { deadline (ms), pausing: true | false | null (both away) }
    this.budget = { left: { pauses: 0, usedMs: 0 }, right: { pauses: 0, usedMs: 0 } };
    this.accruedAt = this.now();
    this.pendingServe = null; // serve side owed when a point_pause is interrupted
    this.fault = null; // 'touches' or 'held' when the last point was a rally fault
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

  // Pause budget (workflow.md 3.10): each player gets at most PAUSE_LIMIT
  // pauses and PAUSE_BUDGET_MS of pause time per match. Only their own
  // disconnects count, and only while the other player is present.
  canPause(side) {
    const b = this.budget[side];
    return b.pauses < this.C.PAUSE_LIMIT && b.usedMs < this.C.PAUSE_BUDGET_MS;
  }

  pauseLeftMs(side) {
    return Math.max(0, this.C.PAUSE_BUDGET_MS - this.budget[side].usedMs);
  }

  // Charges the time since the last change to the side holding the match
  // paused. Runs before every change. Nothing is charged while both players
  // are away: then nobody's absence alone holds the match.
  accrue() {
    const t = this.now();
    if (this.away.size === 1) {
      for (const [side, a] of this.away) if (a.pausing) this.budget[side].usedMs += t - this.accruedAt;
    }
    this.accruedAt = t;
  }

  // A player who is the only one away: they pause the match if their budget
  // allows (one pause used), otherwise the match plays on without them.
  decide(side) {
    const a = this.away.get(side);
    if (this.canPause(side)) {
      this.budget[side].pauses += 1;
      a.pausing = true;
    } else {
      a.pausing = false;
    }
    return a.pausing;
  }

  // Derives the phase and timers from who is away (workflow.md 3.10). The
  // match is paused while both players are away, or while the one away is
  // pausing; otherwise it runs. `nowAway`: sides that just started being
  // away without a pause (the other player gets match:away).
  settle(nowAway = []) {
    const t = this.now();
    this.clearAwayTimers();
    const entries = [...this.away];
    const paused = entries.length === 2 || entries.some(([, a]) => a.pausing);

    // The first deadline to pass is a forfeit: that player loses.
    if (entries.length > 0) {
      const [side, a] = entries.reduce((x, y) => (y[1].deadline < x[1].deadline ? y : x));
      this.deadlineTimer = this.timers.setTimeout(() => {
        this.deadlineTimer = null;
        if (this.inMatch && this.away.has(side)) this.end(otherSide(side), { forfeit: 'timeout' });
      }, Math.max(0, a.deadline - t));
    }

    // One player away and pausing: the pause ends when their budget runs out,
    // if that comes before their deadline.
    let pauseEndsAt = Math.min(...entries.map(([, a]) => a.deadline));
    if (entries.length === 1 && entries[0][1].pausing) {
      const [side, a] = entries[0];
      const budgetEnd = t + this.pauseLeftMs(side);
      if (budgetEnd < a.deadline) {
        pauseEndsAt = budgetEnd;
        this.pauseTimer = this.timers.setTimeout(() => {
          this.pauseTimer = null;
          this.budgetRanOut(side);
        }, budgetEnd - t);
      }
    }

    if (paused) {
      if (this.phase !== PHASES.PAUSED) {
        this.loop.stop();
        this.clearPhaseTimer();
        this.phase = PHASES.PAUSED;
      }
      const who = entries.at(-1)[0]; // the only one away, or the one who just dropped
      this.broadcast('match:paused', { who, secondsLeft: Math.max(0, Math.ceil((pauseEndsAt - t) / 1000)) });
      this.broadcastState();
    } else if (this.phase === PHASES.PAUSED) {
      this.resume();
    }
    for (const side of nowAway) {
      const a = this.away.get(side);
      if (a) this.broadcast('match:away', { who: side, secondsLeft: Math.max(0, Math.ceil((a.deadline - t) / 1000)) });
    }
  }

  // Out of `paused`: the owed serve (if the pause came during point_pause),
  // then a countdown for both; ball, players and score are as they were.
  resume() {
    if (this.pendingServe) {
      this.state = serveState(this.state, this.pendingServe, this.C);
      this.pendingServe = null;
      this.fault = null;
    }
    this.broadcast('match:resumed');
    this.beginCountdown();
  }

  // The away player's pause budget ran out: the match goes on without them.
  budgetRanOut(side) {
    const a = this.away.get(side);
    if (!this.inMatch || !a?.pausing) return;
    this.accrue();
    a.pausing = false;
    this.settle([side]);
  }

  clearAwayTimers() {
    if (this.deadlineTimer !== null) this.timers.clearTimeout(this.deadlineTimer);
    if (this.pauseTimer !== null) this.timers.clearTimeout(this.pauseTimer);
    this.deadlineTimer = null;
    this.pauseTimer = null;
  }

  // A player dropped (closed tab, lost connection) during a match. They have
  // REJOIN_WINDOW_MS to come back or they forfeit (workflow.md 3.10). With
  // pause budget left the match is frozen meanwhile; without it, it plays on
  // and their blob stands still. If the other player is away too, the match
  // is paused whatever the budget and no pause is counted.
  disconnect(id) {
    const side = this.sideOf(id);
    if (!side || this.away.has(side)) return false;
    if (!RUNNING.has(this.phase) && this.phase !== PHASES.PAUSED) return false;
    this.accrue();
    this.inputs[side] = NO_KEYS;
    this.away.set(side, { deadline: this.now() + this.C.REJOIN_WINDOW_MS, pausing: null });
    const alone = this.away.size === 1;
    const pausing = alone ? this.decide(side) : null;
    this.settle(alone && !pausing ? [side] : []);
    return true;
  }

  // The same user is back. If they were holding the match paused and nobody
  // else is, a 3-second countdown for both, then play goes on from the frozen
  // state. If the match was playing on without them, they just play on.
  rejoin(id) {
    const side = this.sideOf(id);
    if (!side || !this.inMatch || !this.away.has(side)) return false;
    this.accrue();
    const { pausing } = this.away.get(side);
    this.away.delete(side);
    this.inputs[side] = NO_KEYS;
    this.ack[side] = 0; // the rejoining client counts seq from 0 again
    // The other player may still be away: normal rules for them now.
    const nowAway = [];
    for (const [other, a] of this.away) if (a.pausing === null && !this.decide(other)) nowAway.push(other);
    this.settle(nowAway);
    if (pausing === false) this.broadcast('match:back', { who: side });
    return true;
  }

  // A new socket for a player who never dropped (second tab, replaced
  // socket). With pause budget left it is a pause and a resume, so the new
  // client starts in sync; without it (or while the match is paused anyway)
  // only the seq count starts again, so reloading cannot stall the match.
  reconnect(id) {
    const side = this.sideOf(id);
    if (!side || !this.inMatch) return false;
    if (this.away.has(side)) return this.rejoin(id);
    if (this.phase !== PHASES.PAUSED && this.canPause(side) && !this.away.has(otherSide(side))) {
      this.disconnect(id);
      return this.rejoin(id);
    }
    this.inputs[side] = NO_KEYS;
    this.ack[side] = 0;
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
      } else {
        // Rally limits (workflow.md 3.7): too many touches, or the ball held
        // on one side too long, is a point for the other side.
        const { rally, fault } = trackRally(this.state.rally, this.state.ball, this.state.contact, this.C);
        this.state = { ...this.state, rally };
        if (fault) {
          this.scorePoint(otherSide(fault.side), fault.fault);
          if (this.phase === PHASES.ENDED) return;
        }
      }
    } else if (this.phase === PHASES.POINT_PAUSE) {
      this.state = stepPlayers(this.state, this.inputs, this.C);
    }
    this.broadcastState();
  }

  // `fault`: null when the ball touched the sand, or the rally fault that
  // gave the point ('touches' or 'held'), sent in `state` during point_pause.
  scorePoint(scorer, fault = null) {
    this.score = addPoint(this.score, scorer);
    this.fault = fault;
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
      this.fault = null;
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
    this.clearAwayTimers();
    this.away.clear();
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
      // Why the last point was given, only while its point_pause lasts.
      ...(this.fault && this.phase === PHASES.POINT_PAUSE && { fault: this.fault }),
    };
  }

  broadcastState() {
    this.broadcast('state', this.snapshot());
  }

  // Stops timers; used on server shutdown and in tests.
  dispose() {
    this.loop.stop();
    this.clearPhaseTimer();
    this.clearAwayTimers();
  }
}
