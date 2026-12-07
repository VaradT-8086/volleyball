// M4: owns room lifetime (workflow.md 3.4, 3.5, 3.11, 3.12). Maps
// roomCode -> room entry and userId -> roomCode, runs the room:join checks,
// and deletes idle rooms. During a match a dropped player pauses it (30 s to
// rejoin) and a deliberate leave forfeits it; outside a match a player
// leaving closes the room and the other player gets `room:closed`.
import { createLimiter } from '../auth/rateLimit.js';
import { GAME } from '../core/config.js';
import { PHASES, Room } from '../game/Room.js';
import { isValidCode, normalizeCode, uniqueCode } from './roomCodes.js';

export const WAITING_IDLE_MS = 10 * 60 * 1000; // private room with no opponent
export const ENDED_IDLE_MS = 2 * 60 * 1000; // result screen with no action
const JOIN_WINDOW_MS = 60 * 1000;

export function createRoomRegistry({
  emitToRoom = () => {},
  emitToUser = () => {},
  onClose = () => {},
  isBusy = () => false, // e.g. queued; the registry knows rooms itself
  isConnected = () => true, // the user has a live socket
  createRoom = (opts) => new Room(opts),
  // A room reached `ended`: (entry, summary). The gateway saves the result
  // and sends match:end. Called before the idle timer starts.
  onMatchEnded = () => {},
  timers = { setTimeout, clearTimeout },
  now = Date.now,
  C = GAME,
  joinLimiter = createLimiter({ limit: C.JOIN_RATE_LIMIT, windowMs: JOIN_WINDOW_MS, now }),
  genCode,
} = {}) {
  const rooms = new Map(); // code -> { code, type, creatorId, members, room, idleTimer }
  const userRoom = new Map(); // userId -> code

  function clearIdle(entry) {
    if (entry.idleTimer !== null) timers.clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }

  function startIdle(entry, ms) {
    clearIdle(entry);
    entry.idleTimer = timers.setTimeout(() => {
      entry.idleTimer = null;
      close(entry.code, 'idle');
    }, ms);
  }

  // Members still tied to the room (a player who forfeited by leaving is not).
  const attached = (entry) => entry.members.filter((id) => userRoom.get(id) === entry.code);

  // Both players gone: nobody to show the result to, so delete the room now.
  function closeIfNobodyHere(entry) {
    if (rooms.get(entry.code) === entry && !attached(entry).some(isConnected)) close(entry.code, 'idle');
  }

  // After a forfeit, the loser leaving or dropping only detaches them: the
  // winner stays on the result screen until they leave or the idle timer.
  function detachForfeitLoser(entry, userId) {
    const { room } = entry;
    if (room.phase !== PHASES.ENDED || !room.lastResult?.forfeit) return false;
    if (room.sideOf(userId) === room.lastResult.winner) return false;
    userRoom.delete(userId);
    closeIfNobodyHere(entry);
    return true;
  }

  function create(type, members, phase) {
    const code = uniqueCode((c) => rooms.has(c), genCode);
    const entry = { code, type, creatorId: members[0], members: [...members], room: null, idleTimer: null };
    entry.room = createRoom({
      C,
      phase,
      broadcast: (event, payload) => emitToRoom(code, event, payload),
      onEnded: (summary) => {
        onMatchEnded(entry, summary);
        startIdle(entry, ENDED_IDLE_MS);
        closeIfNobodyHere(entry);
      },
    });
    rooms.set(code, entry);
    for (const id of members) userRoom.set(id, code);
    return entry;
  }

  // Closes a room. Every member except `exceptUserId` gets `room:closed`.
  function close(code, reason, exceptUserId = null) {
    const entry = rooms.get(code);
    if (!entry) return false;
    clearIdle(entry);
    entry.room.dispose();
    rooms.delete(code);
    const members = attached(entry);
    for (const id of members) userRoom.delete(id);
    for (const id of members) {
      if (id !== exceptUserId && isConnected(id)) emitToUser(id, 'room:closed', { reason });
    }
    onClose(code, entry.members);
    return true;
  }

  return {
    // room:create: the creator waits in `waiting_opponent` for up to 10 minutes.
    createPrivate(userId) {
      const entry = create('private', [userId], PHASES.WAITING_OPPONENT);
      startIdle(entry, WAITING_IDLE_MS);
      return entry;
    },

    // A queue pair: both seated at once with random sides.
    createQueueRoom(userA, userB) {
      const entry = create('queue', [userA, userB], PHASES.WAITING_OPPONENT);
      entry.room.seatPlayers(userA, userB);
      return entry;
    },

    // room:join checks in order (workflow.md 3.5). Returns { error } or the entry.
    join(userId, rawCode) {
      if (!joinLimiter.hit(userId)) return { error: 'rate_limited' };
      const code = normalizeCode(rawCode);
      const entry = isValidCode(code) ? rooms.get(code) : undefined;
      // Bad format, no such room and your own room all look the same.
      if (!entry || entry.creatorId === userId) return { error: 'bad_code' };
      if (entry.type !== 'private' || entry.room.phase !== PHASES.WAITING_OPPONENT) {
        return { error: 'room_full' };
      }
      if (userRoom.has(userId) || isBusy(userId)) return { error: 'already_busy' };
      clearIdle(entry);
      entry.members.push(userId);
      userRoom.set(userId, code);
      entry.room.seatPlayers(entry.creatorId, userId);
      return { entry };
    },

    // Play again; once both ask, the ended-room idle timer stops.
    rematch(userId) {
      const entry = this.roomOf(userId);
      if (!entry) return;
      entry.room.rematch(userId);
      if (entry.room.phase !== PHASES.ENDED) clearIdle(entry);
    },

    // Deliberate leave (Leave match, Back to menu, Log out), or removal for
    // breaking the rules (`reason: 'kicked'`). During a match the leaver
    // forfeits and is free at once; the other player gets match:end.
    // Otherwise the room closes and the other player is told `opponent_left`.
    leave(userId, { reason = 'left' } = {}) {
      const entry = this.roomOf(userId);
      if (!entry) return false;
      if (detachForfeitLoser(entry, userId)) return true;
      if (!entry.room.inMatch) return close(entry.code, 'opponent_left', userId);
      entry.room.forfeit(userId, reason);
      userRoom.delete(userId);
      closeIfNobodyHere(entry);
      return true;
    },

    // Accidental disconnect (closed tab, lost connection). During a match it
    // pauses for the rejoin window; otherwise it is the same as leaving.
    disconnect(userId) {
      const entry = this.roomOf(userId);
      if (!entry) return false;
      if (detachForfeitLoser(entry, userId)) return true;
      if (!entry.room.inMatch) return close(entry.code, 'opponent_left', userId);
      // If both players end up away, the first deadline ends the match and
      // onEnded deletes the room (nobody is connected).
      entry.room.disconnect(userId);
      return true;
    },

    // The user has a new socket. A paused seat resumes; a running match they
    // never left (replaced socket) gets the same pause-and-countdown so the
    // new client starts in sync. Outside a match there is nothing to do.
    rejoin(userId) {
      const entry = this.roomOf(userId);
      if (!entry) return null;
      const { room } = entry;
      if (room.phase === PHASES.PAUSED) {
        if (room.isAway(userId)) room.rejoin(userId);
      } else if (room.inMatch) {
        room.disconnect(userId);
        room.rejoin(userId);
      }
      return entry;
    },

    roomOf(userId) {
      const code = userRoom.get(userId);
      return code ? rooms.get(code) : null;
    },

    get(code) {
      return rooms.get(code) ?? null;
    },

    close,

    get size() {
      return rooms.size;
    },

    // Server shutdown: stop every room and timer without notifying anyone.
    dispose() {
      for (const entry of rooms.values()) {
        clearIdle(entry);
        entry.room.dispose();
      }
      rooms.clear();
      userRoom.clear();
    },
  };
}
