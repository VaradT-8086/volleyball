// M3 (first version, P2): only logged-in sockets get in. Reads the `token`
// cookie from the handshake (the browser sends it automatically, same origin),
// verifies the JWT and loads the user. gateway/socket.js adds presence and
// schemas on top of this (P6: rate limits and strikes).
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
      // A changed or reset password bumps tokenVersion: older tokens are refused.
      if (!user || (user.tokenVersion ?? 0) !== claims.version) return next(new Error('unauthorized'));
      // After an admin reset the session may only choose a new password.
      if (user.mustChangePassword) return next(new Error('password_change_required'));
      // wins/losses are shown to the opponent in match:found. Loaded from the
      // database here; the gateway refreshes them after every saved match.
      socket.data.user = {
        id: String(user._id),
        username: user.username,
        wins: user.stats?.wins ?? 0,
        losses: user.stats?.losses ?? 0,
      };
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
