// P1/P2: one hard-coded room for the first two sockets. Since P2 every socket
// is logged in (gateway/authMiddleware.js runs first, so socket.data.user is
// set). The M3 gateway and matchmaking (P3) replace this file;
// gateway/schemas.js then owns the input shape check. Side, room and player always come from the server's own
// records, never from a message.
import { GAME } from '../core/config.js';
import { Room } from './Room.js';
import { isValidInput } from '../gateway/schemas.js';

const ROOM = 'offline';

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
