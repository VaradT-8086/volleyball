// M2: login tokens. JWT HS256 signed with JWT_SECRET, valid for GAME.JWT_TTL (24 h).
import jwt from 'jsonwebtoken';
import { GAME } from '../core/config.js';

const ALGORITHM = 'HS256';

export function signToken({ id, username }, secret) {
  return jwt.sign({ sub: String(id), username }, secret, {
    algorithm: ALGORITHM,
    expiresIn: GAME.JWT_TTL,
  });
}

// Returns { id, username } or null for anything invalid: bad signature,
// wrong secret, expired, other algorithm (including `none`), wrong shape.
export function verifyToken(token, secret) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) return null;
  try {
    const payload = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
    if (typeof payload.sub !== 'string' || typeof payload.username !== 'string') return null;
    return { id: payload.sub, username: payload.username };
  } catch {
    return null;
  }
}
