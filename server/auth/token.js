// M2: login tokens. JWT HS256 signed with JWT_SECRET, valid for GAME.JWT_TTL (24 h).
// `ver` is the user's tokenVersion: changing or resetting the password bumps
// it, which ends every session holding an older token (workflow.md M2).
import jwt from 'jsonwebtoken';
import { GAME } from '../core/config.js';

const ALGORITHM = 'HS256';

export function signToken({ id, username, version = 0 }, secret) {
  return jwt.sign({ sub: String(id), username, ver: version }, secret, {
    algorithm: ALGORITHM,
    expiresIn: GAME.JWT_TTL,
  });
}

// Returns { id, username, version } or null for anything invalid: bad
// signature, wrong secret, expired, other algorithm (including `none`), wrong
// shape, or no `ver` (tokens from before P5.5).
export function verifyToken(token, secret) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) return null;
  try {
    const payload = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
    if (typeof payload.sub !== 'string' || typeof payload.username !== 'string') return null;
    if (!Number.isSafeInteger(payload.ver) || payload.ver < 0) return null;
    return { id: payload.sub, username: payload.username, version: payload.ver };
  } catch {
    return null;
  }
}
