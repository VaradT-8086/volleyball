// M3: one live socket per user (workflow.md 3.3). Maps userId -> socket.
// The gateway closes the previous socket with `logged_in_elsewhere`.

export function createPresence() {
  const sockets = new Map(); // userId -> socket

  return {
    // Records `socket` as the user's live socket; returns the one it replaces.
    register(userId, socket) {
      const previous = sockets.get(userId) ?? null;
      sockets.set(userId, socket);
      return previous && previous.id !== socket.id ? previous : null;
    },
    // Removes the user only if `socketId` is still their live socket, so a
    // replaced socket closing late cannot remove the new one.
    unregister(userId, socketId) {
      if (sockets.get(userId)?.id !== socketId) return false;
      sockets.delete(userId);
      return true;
    },
    isCurrent(userId, socketId) {
      return sockets.get(userId)?.id === socketId;
    },
    get(userId) {
      return sockets.get(userId) ?? null;
    },
    isLive(userId) {
      return sockets.get(userId)?.connected === true;
    },
    get size() {
      return sockets.size;
    },
  };
}
