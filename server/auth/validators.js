// M2: username and password rules (workflow.md M2). The client has a copy in
// public/js/shared/authRules.js for instant feedback; the server never trusts it.
import { AppError } from '../core/errors.js';

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 16;
export const USERNAME_PATTERN = /^[A-Za-z0-9_]+$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX_BYTES = 72; // bcrypt ignores anything past 72 bytes

const CREDENTIAL_KEYS = ['password', 'username'];

export function validateUsername(username) {
  return (
    typeof username === 'string' &&
    username.length >= USERNAME_MIN &&
    username.length <= USERNAME_MAX &&
    USERNAME_PATTERN.test(username)
  );
}

export function validatePassword(password) {
  return (
    typeof password === 'string' &&
    password.length >= PASSWORD_MIN &&
    Buffer.byteLength(password, 'utf8') <= PASSWORD_MAX_BYTES
  );
}

// Body must be exactly { username, password }, both strings. Throws
// AppError('invalid_input', 400) without saying which rule was broken.
// With `checkRules: false` (login) only the shape is checked, so a login with
// a rule-breaking username still gets the generic credentials error.
export function parseCredentials(body, { checkRules = true } = {}) {
  const bad = () => new AppError('invalid_input', 400);
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw bad();
  if (Object.getPrototypeOf(body) !== Object.prototype) throw bad();
  const keys = Object.keys(body).sort();
  if (keys.length !== 2 || keys.some((k, i) => k !== CREDENTIAL_KEYS[i])) throw bad();
  const { username, password } = body;
  if (typeof username !== 'string' || typeof password !== 'string') throw bad();
  if (checkRules && !(validateUsername(username) && validatePassword(password))) throw bad();
  return { username, password };
}

// Body must be a plain object with exactly these keys, each a string (at most
// 1024 characters). Throws AppError('invalid_input', 400) otherwise.
function exactStrings(body, keys) {
  const bad = () => new AppError('invalid_input', 400);
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw bad();
  if (Object.getPrototypeOf(body) !== Object.prototype) throw bad();
  const got = Object.keys(body).sort();
  const want = [...keys].sort();
  if (got.length !== want.length || got.some((k, i) => k !== want[i])) throw bad();
  if (keys.some((k) => typeof body[k] !== 'string' || body[k].length > 1024)) throw bad();
  return Object.fromEntries(keys.map((k) => [k, body[k]]));
}

// POST /api/auth/change-password: exactly { currentPassword, newPassword }.
// The new password's rules are checked after the current one (the route).
export const parsePasswordChange = (body) => exactStrings(body, ['currentPassword', 'newPassword']);

// DELETE /api/auth/account: exactly { password }.
export const parsePasswordBody = (body) => exactStrings(body, ['password']);
