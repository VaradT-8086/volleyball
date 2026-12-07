// M3: the only door between clients and the game (workflow.md 3.3-3.6,
// 3.8, 3.13). Every socket is already logged in (authMiddleware runs first).
// Each event is shape-checked, then checked against the user's server-side
// state before it reaches matchmaking or a room. Side, room and user always
// come from the server's records, never from a message.
import { GAME, STATS } from '../core/config.js';
import { redact } from '../core/db.js';
import { logger } from '../core/logger.js';
import { PHASES, Room } from '../game/Room.js';
import { createQueue } from '../matchmaking/queue.js';
import { createRoomRegistry } from '../matchmaking/roomRegistry.js';
import { createPresence } from './presence.js';
import { isEmptyPayload, isValidInput, isValidPing, isValidRoomJoin } from './schemas.js';

const channel = (code) => `room:${code}`;
const SIDES = ['left', 'right'];

// Socket.IO sends `null` for an explicit undefined; events with no payload
// (match:resumed) are sent with no argument at all.
const emitTo = (target, event, payload) => (payload === undefined ? target.emit(event) : target.emit(event, payload));

// `roomOptions` go to every Room (tests: loop, timers, random);
// `registryOptions` to the registry (tests: timers, now, joinLimiter).
// `lagMs` (SIM_LAG_MS, lag testing) delays every message by half of it each way.
// `recordResult(match)` saves a finished match and resolves to
// { counted, stats: { [userId]: yourStats } } (server/index.js wires
// stats.service); without it match:end has `yourStats: null`.
// `recordTimeoutMs`: match:end waits at most this long for the save.
export function attachGateway(
  io,
  {
    C = GAME,
    roomOptions = {},
    registryOptions = {},
    lagMs = 0,
    recordResult = async () => null,
    recordTimeoutMs = STATS.RECORD_TIMEOUT_MS,
  } = {},
) {
  const pending = new Set();
  const records = new Set(); // saves still running (flush() waits for them)
  const recordTimers = new Set();
  // Runs `fn` after the simulated one-way delay, or now when lag is off.
  function later(fn) {
    if (lagMs <= 0) return fn();
    const timer = setTimeout(() => {
      pending.delete(timer);
      fn();
    }, lagMs / 2);
    pending.add(timer);
  }
  const send = (target, event, payload) => later(() => emitTo(target, event, payload));

  const presence = createPresence();
  const profiles = new Map(); // userId -> { username, wins, losses }, kept while away
  const queue = createQueue({ isAlive: (userId) => presence.isLive(userId) });
  const registry = createRoomRegistry({
    C,
    emitToRoom: (code, event, payload) => send(io.to(channel(code)), event, payload),
    emitToUser: (userId, event, payload) => {
      const socket = presence.get(userId);
      if (socket) send(socket, event, payload);
    },
    onClose: (code) => io.in(channel(code)).socketsLeave(channel(code)),
    isBusy: (userId) => queue.has(userId),
    isConnected: (userId) => presence.isLive(userId),
    createRoom: (opts) => new Room({ ...opts, ...roomOptions }),
    onMatchEnded: (entry, summary) => matchEnded(entry, summary),
    ...registryOptions,
  });

  const isBusy = (userId) => queue.has(userId) || registry.roomOf(userId) !== null;

  // Joins the user's socket to the room channel and tells them their side
  // and opponent (workflow.md 3.4 step 5; also on rejoin, 3.10).
  function sendSeat(entry, me) {
    const socket = presence.get(me);
    if (!socket) return;
    const them = entry.members.find((id) => id !== me);
    const opponent = profiles.get(them);
    socket.join(channel(entry.code));
    send(socket, 'match:found', {
      roomCode: entry.code,
      side: entry.room.sideOf(me),
      opponent: { username: opponent?.username ?? '?', wins: opponent?.wins ?? 0, losses: opponent?.losses ?? 0 },
    });
  }

  // Both players are seated.
  function matchFound(entry) {
    for (const id of entry.members) sendSeat(entry, id);
    entry.room.broadcastState();
  }

  // A user with a room connects again (reload, new device, replaced socket):
  // back to their seat with the current state (workflow.md 3.3 step 4, 3.10).
  function rejoin(socket, entry, userId) {
    const { room } = entry;
    if (room.phase === PHASES.WAITING_OPPONENT) {
      send(socket, 'room:created', { roomCode: entry.code });
      return;
    }
    sendSeat(entry, userId);
    send(socket, 'state', room.snapshot());
    registry.rejoin(userId); // paused or running: countdown for both, match:resumed
    // An ended room: this player's result, once saved (or timed out). While the
    // save is still running, matchEnded sends it when it is done.
    const result = room.phase === PHASES.ENDED ? entry.endResult?.payloads.get(userId) : null;
    if (result) send(socket, 'match:end', result);
  }

  // Saved stats are the database's values: keep the cached profiles (shown to
  // the opponent in match:found) in step with them.
  function refreshProfiles(stats) {
    for (const [userId, s] of Object.entries(stats ?? {})) {
      const profile = profiles.get(userId);
      if (profile) profiles.set(userId, { ...profile, wins: s.wins, losses: s.losses });
    }
  }

  // A room reached `ended` (workflow.md 3.11). Save the result, then send
  // each player still in the room match:end with their own stats. If the save
  // fails or takes longer than `recordTimeoutMs`, match:end goes out at once
  // with `yourStats: null`; a late save still refreshes the profiles and the
  // payload a rejoin gets, but match:end is never sent twice.
  function matchEnded(entry, summary) {
    const { matchId, score, winner, forfeit, reason, seats, startedAt, endedAt } = summary;
    const match = {
      matchId,
      roomCode: entry.code,
      type: entry.type,
      players: SIDES.map((side) => ({
        userId: seats[side],
        username: profiles.get(seats[side])?.username ?? '?',
        side,
        score: score[side],
      })),
      winner,
      forfeit,
      ...(forfeit && { reason }),
      startedAt,
      endedAt,
    };
    const base = { score, winner, forfeit, ...(forfeit && { reason }) };
    const token = {}; // this match's results; a rematch makes a new one
    entry.endResult = { token, payloads: new Map() };
    let sent = false;

    function store(result) {
      if (entry.endResult?.token !== token) return; // a rematch has started since
      for (const side of SIDES) {
        const id = seats[side];
        const yourStats = result?.stats?.[id] ?? null;
        entry.endResult.payloads.set(id, { ...base, counted: Boolean(result?.counted && yourStats), yourStats });
      }
    }

    function deliver(result) {
      if (sent) return;
      sent = true;
      store(result);
      for (const id of Object.values(seats)) {
        const payload = entry.endResult?.token === token ? entry.endResult.payloads.get(id) : null;
        const socket = presence.get(id);
        if (payload && socket && registry.roomOf(id) === entry) send(socket, 'match:end', payload);
      }
    }

    const timer = setTimeout(() => {
      recordTimers.delete(timer);
      if (sent) return;
      logger.warn(`stats: match ${matchId} not saved after ${recordTimeoutMs} ms; match:end sent without stats`);
      deliver(null);
    }, recordTimeoutMs);
    recordTimers.add(timer);

    const record = Promise.resolve()
      .then(() => recordResult(match))
      .then(
        (result) => {
          refreshProfiles(result?.stats);
          if (sent) store(result);
          else deliver(result);
        },
        (err) => {
          logger.error(`stats: saving match ${matchId} failed: ${redact(err?.message)}`);
          deliver(null);
        },
      )
      .finally(() => {
        clearTimeout(timer);
        recordTimers.delete(timer);
        records.delete(record);
      });
    records.add(record);
  }

  // Deliberate leave (leave event, Log out): out of the queue, and a match in
  // progress is forfeited at once.
  function leave(userId) {
    queue.leave(userId);
    registry.leave(userId);
  }

  io.on('connection', (socket) => {
    const { id: userId, username, wins, losses } = socket.data.user;
    profiles.set(userId, { username, wins, losses });

    // One live socket per user. The old one is closed (its disconnect is
    // then a no-op) and the user leaves the queue; a room seat is kept and
    // the new socket rejoins it below.
    const previous = presence.register(userId, socket);
    if (previous) {
      queue.leave(userId);
      previous.emit('error', { code: 'logged_in_elsewhere' });
      previous.disconnect(true);
    }
    const seat = registry.roomOf(userId);
    if (seat) rejoin(socket, seat, userId);

    // Registers a handler that runs only for the user's live socket and only
    // for a payload of the exact shape; anything else is `invalid_message`.
    function on(event, isValid, handler) {
      socket.on(event, (payload, ...extra) =>
        later(() => {
          if (!presence.isCurrent(userId, socket.id)) return;
          if (extra.length > 0 || !isValid(payload)) {
            send(socket, 'error', { code: 'invalid_message' });
            return;
          }
          try {
            handler(payload);
          } catch (err) {
            logger.error(`gateway: ${event} failed: ${err.message}`);
          }
        }),
      );
    }

    const roomOf = () => registry.roomOf(userId)?.room ?? null;

    on('queue:join', isEmptyPayload, () => {
      if (isBusy(userId)) {
        send(socket, 'error', { code: 'already_busy' });
        return;
      }
      queue.join(userId);
      for (let pair = queue.tryPair(); pair; pair = queue.tryPair()) {
        matchFound(registry.createQueueRoom(...pair));
      }
    });

    on('queue:leave', isEmptyPayload, () => queue.leave(userId));

    on('room:create', isEmptyPayload, () => {
      if (isBusy(userId)) {
        send(socket, 'error', { code: 'already_busy' });
        return;
      }
      send(socket, 'room:created', { roomCode: registry.createPrivate(userId).code });
    });

    on('room:join', isValidRoomJoin, ({ roomCode }) => {
      const result = registry.join(userId, roomCode);
      if (result.error) send(socket, 'error', { code: result.error });
      else matchFound(result.entry);
    });

    // The Room checks the phase and the seat for each of these.
    on('ready', isEmptyPayload, () => roomOf()?.ready(userId));
    on('input', isValidInput, (msg) => roomOf()?.setInput(userId, msg));
    on('rematch', isEmptyPayload, () => registry.rematch(userId));
    on('leave', isEmptyPayload, () => leave(userId));
    on('ping_check', isValidPing, ({ id }) => send(socket, 'pong_check', { id }));

    socket.on('disconnect', () => {
      // A replaced socket was already handled when its successor connected.
      if (!presence.unregister(userId, socket.id)) return;
      queue.leave(userId);
      registry.disconnect(userId); // pauses a match, closes an idle room
      if (!registry.roomOf(userId)) profiles.delete(userId);
    });
  });

  return {
    presence,
    queue,
    registry,
    leave,
    // Waits for every match save still running (server shutdown, tests).
    async flush() {
      await Promise.allSettled([...records]);
    },
    dispose() {
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
      for (const timer of recordTimers) clearTimeout(timer);
      recordTimers.clear();
      registry.dispose();
    },
  };
}
