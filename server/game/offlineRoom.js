// P1/P2: one hard-coded room for the first two sockets. Since P2 every socket
// is logged in (gateway/authMiddleware.js runs first, so socket.data.user is
// set). The M3 gateway and matchmaking (P3) replace this file;
// gateway/schemas.js then owns the input shape check. Side, room and player always come from the server's own
// records, never from a message.
import { GAME } from '../core/config.js';
import { Room } from './Room.js';

const ROOM = 'offline';
const INPUT_KEYS = ['jump', 'left', 'right', 'seq'];

// Exact shape of `input { seq, left, right, jump }`: no more, no fewer fields.
export function isValidInput(msg) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return false;
  if (Object.getPrototypeOf(msg) !== Object.prototype) return false;
  const keys = Object.keys(msg).sort();
  if (keys.length !== INPUT_KEYS.length || keys.some((k, i) => k !== INPUT_KEYS[i])) return false;
  return (
    Number.isSafeInteger(msg.seq) &&
    msg.seq >= 0 &&
    typeof msg.left === 'boolean' &&
    typeof msg.right === 'boolean' &&
    typeof msg.jump === 'boolean'
  );
}

export function attachOfflineRoom(io, { C = GAME, roomOptions = {} } = {}) {
  const room = new Room({
    broadcast: (event, payload) => io.to(ROOM).emit(event, payload),
    C,
    ...roomOptions,
  });

  io.on('connection', (socket) => {
    socket.join(ROOM);
    const side = room.addPlayer(socket.id);
    if (!side) {
      socket.leave(ROOM);
      socket.emit('error', { code: 'room_full' });
      socket.disconnect(true);
      return;
    }
    socket.emit('hello', { side, username: socket.data.user?.username ?? null });

    socket.on('ready', () => room.ready(socket.id));
    socket.on('input', (msg) => {
      if (!isValidInput(msg)) {
        socket.emit('error', { code: 'invalid_message' });
        return;
      }
      room.setInput(socket.id, msg);
    });
    socket.on('disconnect', () => room.removePlayer(socket.id));
  });

  return room;
}
