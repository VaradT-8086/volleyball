// M4: owns room lifetime (workflow.md 3.4, 3.5, 3.11, 3.12). Maps
// roomCode -> room entry and userId -> roomCode, runs the room:join checks,
// and deletes idle rooms. P3: a player leaving closes the room and the other
// player gets `room:closed` (P4 replaces this with pause and rejoin).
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
  createRoom = (opts) => new Room(opts),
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

  function create(type, members, phase) {
    const code = uniqueCode((c) => rooms.has(c), genCode);
    const entry = { code, type, creatorId: members[0], members: [...members], room: null, idleTimer: null };
    entry.room = createRoom({
      C,
      phase,
      broadcast: (event, payload) => emitToRoom(code, event, payload),
      onEnded: () => startIdle(entry, ENDED_IDLE_MS),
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
    for (const id of entry.members) {
      if (userRoom.get(id) === code) userRoom.delete(id);
    }
    for (const id of entry.members) {
      if (id !== exceptUserId) emitToUser(id, 'room:closed', { reason });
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

    // The user leaves (leave event, Back to menu, disconnect, replaced socket):
    // the room closes and the other player is told `opponent_left`.
    leave(userId) {
      const code = userRoom.get(userId);
      return code ? close(code, 'opponent_left', userId) : false;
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
