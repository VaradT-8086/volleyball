// M3 (first version, P2): only logged-in sockets get in. Reads the `token`
// cookie from the handshake (the browser sends it automatically, same origin),
// verifies the JWT and loads the user. The P3 gateway adds presence, schemas,
// rate limits and strikes on top of this.
import { verifyToken } from '../auth/token.js';
import { getUserById } from '../auth/auth.service.js';

// io.use() middleware. Expects io.engine.use(cookieParser()) to have filled
// socket.request.cookies. Any failure rejects the connection with
// `unauthorized` (the client sees it as connect_error).
export function createSocketAuth({ jwtSecret, loadUser = getUserById }) {
  return async (socket, next) => {
    try {
      const claims = verifyToken(socket.request.cookies?.token, jwtSecret);
      if (!claims) return next(new Error('unauthorized'));
      const user = await loadUser(claims.id);
      if (!user) return next(new Error('unauthorized'));
      socket.data.user = { id: String(user._id), username: user.username };
      return next();
    } catch {
      return next(new Error('unauthorized'));
    }
  };
}

// Logout closes the user's live sockets (workflow.md section 3.2).
export function disconnectUserSockets(io, userId) {
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data.user?.id === userId) {
      socket.emit('error', { code: 'unauthorized' });
      socket.disconnect(true);
    }
  }
}
