// M2: Express middleware. Reads the `token` cookie, verifies the JWT, loads the
// user (who must still exist, with the same tokenVersion as the token) and
// sets req.user = { id, username, doc }.
// A user who must change their password (admin reset) may only use routes
// created with `allowPasswordChange` (change-password, logout, /me); anything
// else is 403 password_change_required.
import { AppError } from '../core/errors.js';
import { verifyToken } from './token.js';
import { getUserById } from './auth.service.js';

export function requireAuth(jwtSecret, { loadUser = getUserById, allowPasswordChange = false } = {}) {
  return async (req, _res, next) => {
    const claims = verifyToken(req.cookies?.token, jwtSecret);
    if (!claims) return next(new AppError('unauthorized', 401));
    const user = await loadUser(claims.id);
    if (!user || (user.tokenVersion ?? 0) !== claims.version) return next(new AppError('unauthorized', 401));
    if (user.mustChangePassword && !allowPasswordChange) {
      return next(new AppError('password_change_required', 403));
    }
    req.user = { id: String(user._id), username: user.username, doc: user };
    return next();
  };
}
