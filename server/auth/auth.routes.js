// M2: /api/auth/* (workflow.md sections 3.2 and 4.3).
import express from 'express';
import { AppError } from '../core/errors.js';
import { createLimiter } from './rateLimit.js';
import { requireAuth } from './requireAuth.js';
import { parseCredentials, parsePasswordBody, parsePasswordChange, validatePassword } from './validators.js';
import { signToken } from './token.js';
import { toPublic } from './user.model.js';
import * as auth from './auth.service.js';

const MINUTE = 60 * 1000;
const COOKIE = 'token';
const COOKIE_MAX_AGE_MS = 24 * 60 * MINUTE; // matches GAME.JWT_TTL

export const LIMITS = Object.freeze({
  register: { limit: 5, windowMs: 60 * MINUTE }, // per IP, every attempt
  loginIp: { limit: 10, windowMs: 15 * MINUTE }, // per IP, every attempt
  loginUser: { limit: 5, windowMs: 15 * MINUTE }, // per username, failures only
  password: { limit: 5, windowMs: 15 * MINUTE }, // per user and action, every attempt
});

const rateLimited = () => new AppError('rate_limited', 429);

// Auth POSTs and DELETEs must be JSON: a cross-site form cannot send that
// without CORS, which is off. Extra CSRF protection on top of SameSite=Strict.
function requireJson(req, _res, next) {
  if (!req.is('application/json')) return next(new AppError('unsupported_media_type', 415));
  return next();
}

// `rankOf(stats)` gives the player's leaderboard rank, or null (M8 supplies it).
// `endSessions(userId)` takes the user out of the queue, forfeits a match in
// progress (waiting for that result to be saved) and closes all their sockets.
// `onAccountDeleted(userId)` runs after a user is deleted (M8 clears its cache).
export function createAuthRouter({
  jwtSecret,
  isProduction = false,
  endSessions = async () => {},
  onAccountDeleted = () => {},
  now = Date.now,
  rankOf = async () => null,
}) {
  if (!jwtSecret) throw new Error('createAuthRouter: jwtSecret is required');

  const registerLimit = createLimiter({ ...LIMITS.register, now });
  const loginIpLimit = createLimiter({ ...LIMITS.loginIp, now });
  const loginUserLimit = createLimiter({ ...LIMITS.loginUser, now });
  const passwordLimit = createLimiter({ ...LIMITS.password, now }); // keys: `${action}:${userId}`

  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: isProduction, path: '/' };
  const setCookie = (res, user) =>
    res.cookie(COOKIE, signToken({ id: user._id, username: user.username, version: user.tokenVersion ?? 0 }, jwtSecret), {
      ...cookieOptions,
      maxAge: COOKIE_MAX_AGE_MS,
    });

  const router = express.Router();
  router.use((req, res, next) => (['POST', 'DELETE'].includes(req.method) ? requireJson(req, res, next) : next()));
  // Open to a session that must change its password (admin reset); other
  // routes that need a login use plain requireAuth(jwtSecret).
  const authenticatedOrMustChange = requireAuth(jwtSecret, { allowPasswordChange: true });
  // What a logged-in user sees about their own account.
  const account = (user) => ({ ...toPublic(user), mustChangePassword: Boolean(user.mustChangePassword) });

  router.post('/register', async (req, res) => {
    if (!registerLimit.hit(req.ip)) throw rateLimited();
    const { username, password } = parseCredentials(req.body);
    const user = await auth.register(username, password);
    setCookie(res, user);
    res.status(201).json({ username: user.username });
  });

  router.post('/login', async (req, res) => {
    if (!loginIpLimit.hit(req.ip)) throw rateLimited();
    const { username, password } = parseCredentials(req.body, { checkRules: false });
    const userKey = username.slice(0, 32).toLowerCase();
    if (loginUserLimit.isBlocked(userKey)) throw rateLimited();
    let user;
    try {
      user = await auth.login(username, password);
    } catch (err) {
      if (err instanceof AppError && err.code === 'invalid_credentials') loginUserLimit.hit(userKey);
      throw err;
    }
    loginUserLimit.reset(userKey);
    setCookie(res, user);
    res.status(200).json(account(user));
  });

  router.post('/logout', authenticatedOrMustChange, async (req, res) => {
    res.clearCookie(COOKIE, cookieOptions);
    await endSessions(req.user.id);
    res.status(204).end();
  });

  // Change password (workflow.md M2, 3.2). The session that changed it gets a
  // fresh cookie; every other session ends (tokenVersion), and all of the
  // user's sockets are closed (the client reconnects with the new cookie).
  router.post('/change-password', authenticatedOrMustChange, async (req, res) => {
    if (!passwordLimit.hit(`change:${req.user.id}`)) throw rateLimited();
    const { currentPassword, newPassword } = parsePasswordChange(req.body);
    await auth.checkPassword(req.user.id, currentPassword);
    if (!validatePassword(newPassword)) throw new AppError('invalid_input', 400);
    if (newPassword === currentPassword) throw new AppError('password_unchanged', 400);
    const user = await auth.changePassword(req.user.id, newPassword);
    setCookie(res, user);
    await endSessions(req.user.id);
    res.json(account(user));
  });

  // Delete account (workflow.md M2, 3.2). The match in progress is forfeited
  // and saved while the user still exists; then the user is deleted. Saved
  // matches keep the username they stored, and the username is free again.
  router.delete('/account', requireAuth(jwtSecret), async (req, res) => {
    if (!passwordLimit.hit(`delete:${req.user.id}`)) throw rateLimited();
    const { password } = parsePasswordBody(req.body);
    await auth.checkPassword(req.user.id, password);
    await endSessions(req.user.id);
    await auth.deleteAccount(req.user.id);
    // A socket that connected in between is refused from now on (no user);
    // close it too.
    await endSessions(req.user.id);
    onAccountDeleted(req.user.id);
    res.clearCookie(COOKIE, cookieOptions);
    res.status(204).end();
  });

  router.get('/me', authenticatedOrMustChange, async (req, res) => {
    const user = account(req.user.doc);
    res.json({ ...user, rank: await rankOf(user.stats) });
  });

  return router;
}
