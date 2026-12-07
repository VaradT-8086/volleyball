// M3: the only door between clients and the game (workflow.md 3.3-3.6,
// 3.8, 3.13). Every socket is already logged in (authMiddleware runs first).
// Each event is shape-checked, then checked against the user's server-side
// state before it reaches matchmaking or a room. Side, room and user always
// come from the server's records, never from a message.
import { GAME } from '../core/config.js';
import { logger } from '../core/logger.js';
import { Room } from '../game/Room.js';
import { createQueue } from '../matchmaking/queue.js';
import { createRoomRegistry } from '../matchmaking/roomRegistry.js';
import { createPresence } from './presence.js';
import { isEmptyPayload, isValidInput, isValidRoomJoin } from './schemas.js';

const channel = (code) => `room:${code}`;

// `roomOptions` go to every Room (tests: loop, timers, random);
// `registryOptions` to the registry (tests: timers, now, joinLimiter).
export function attachGateway(io, { C = GAME, roomOptions = {}, registryOptions = {} } = {}) {
  const presence = createPresence();
  const queue = createQueue({ isAlive: (userId) => presence.isLive(userId) });
  const registry = createRoomRegistry({
    C,
    emitToRoom: (code, event, payload) => io.to(channel(code)).emit(event, payload),
    emitToUser: (userId, event, payload) => presence.get(userId)?.emit(event, payload),
    onClose: (code) => io.in(channel(code)).socketsLeave(channel(code)),
    isBusy: (userId) => queue.has(userId),
    createRoom: (opts) => new Room({ ...opts, ...roomOptions }),
    ...registryOptions,
  });

  const isBusy = (userId) => queue.has(userId) || registry.roomOf(userId) !== null;

  // Both players are seated: join their sockets to the room channel and tell
  // each one their side and opponent (workflow.md 3.4 step 5).
  function matchFound(entry) {
    const { code, room } = entry;
    const [a, b] = entry.members;
    for (const [me, them] of [
      [a, b],
      [b, a],
    ]) {
      const socket = presence.get(me);
      const opponent = presence.get(them)?.data.user;
      socket?.join(channel(code));
      socket?.emit('match:found', {
        roomCode: code,
        side: room.sideOf(me),
        opponent: { username: opponent?.username ?? '?', wins: opponent?.wins ?? 0, losses: opponent?.losses ?? 0 },
      });
    }
    room.broadcastState();
  }

  // Leaving the queue and any room. P3: a room closes and the other player
  // gets room:closed { reason: "opponent_left" } (P4: pause and rejoin).
  function leaveAll(userId) {
    queue.leave(userId);
    registry.leave(userId);
  }

  io.on('connection', (socket) => {
    const { id: userId } = socket.data.user;

    // One live socket per user. The replaced socket counts as leaving: its
    // room closes and the new socket starts on the menu.
    const previous = presence.register(userId, socket);
    if (previous) {
      leaveAll(userId);
      previous.emit('error', { code: 'logged_in_elsewhere' });
      previous.disconnect(true);
    }

    // Registers a handler that runs only for the user's live socket and only
    // for a payload of the exact shape; anything else is `invalid_message`.
    function on(event, isValid, handler) {
      socket.on(event, (payload, ...extra) => {
        if (!presence.isCurrent(userId, socket.id)) return;
        if (extra.length > 0 || !isValid(payload)) {
          socket.emit('error', { code: 'invalid_message' });
          return;
        }
        try {
          handler(payload);
        } catch (err) {
          logger.error(`gateway: ${event} failed: ${err.message}`);
        }
      });
    }

    const roomOf = () => registry.roomOf(userId)?.room ?? null;

    on('queue:join', isEmptyPayload, () => {
      if (isBusy(userId)) {
        socket.emit('error', { code: 'already_busy' });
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
        socket.emit('error', { code: 'already_busy' });
        return;
      }
      socket.emit('room:created', { roomCode: registry.createPrivate(userId).code });
    });

    on('room:join', isValidRoomJoin, ({ roomCode }) => {
      const result = registry.join(userId, roomCode);
      if (result.error) socket.emit('error', { code: result.error });
      else matchFound(result.entry);
    });

    // The Room checks the phase and the seat for each of these.
    on('ready', isEmptyPayload, () => roomOf()?.ready(userId));
    on('input', isValidInput, (msg) => roomOf()?.setInput(userId, msg));
    on('rematch', isEmptyPayload, () => registry.rematch(userId));
    on('leave', isEmptyPayload, () => registry.leave(userId));

    socket.on('disconnect', () => {
      // A replaced socket was already handled when its successor connected.
      if (presence.unregister(userId, socket.id)) leaveAll(userId);
    });
  });

  return {
    presence,
    queue,
    registry,
    dispose() {
      registry.dispose();
    },
  };
}
