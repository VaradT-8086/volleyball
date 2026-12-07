// M2: register, verify a login, look a user up. Routes add cookies and limits.
import mongoose from 'mongoose';
import { AppError } from '../core/errors.js';
import { User } from './user.model.js';
import { burnPasswordCheck, hashPassword, verifyPassword } from './password.js';
import { validateUsername } from './validators.js';

const invalidCredentials = () => new AppError('invalid_credentials', 401);

// Expects already validated input (validators.parseCredentials).
export async function register(username, password) {
  const passwordHash = await hashPassword(password);
  try {
    return await User.create({ username, passwordHash, lastLoginAt: new Date() });
  } catch (err) {
    if (err?.code === 11000) throw new AppError('username_taken', 409);
    throw err;
  }
}

// Every failure is the same 401 invalid_credentials, whatever the cause.
export async function login(username, password) {
  if (!validateUsername(username)) {
    await burnPasswordCheck(password);
    throw invalidCredentials();
  }
  const user = await User.findOne({ usernameLower: username.toLowerCase() }).select('+passwordHash');
  if (!user) {
    await burnPasswordCheck(password);
    throw invalidCredentials();
  }
  if (!(await verifyPassword(password, user.passwordHash))) throw invalidCredentials();

  const lastLoginAt = new Date();
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt } });
  user.passwordHash = undefined;
  user.lastLoginAt = lastLoginAt;
  return user;
}

// The password of a logged-in user, for change password and delete account.
// A wrong password is the same generic 401 as a failed login.
export async function checkPassword(userId, password) {
  const user = await User.findById(userId).select('+passwordHash');
  if (!user) throw new AppError('unauthorized', 401);
  if (!(await verifyPassword(password, user.passwordHash))) throw invalidCredentials();
}

// Saves a new password (already validated), clears mustChangePassword and
// bumps tokenVersion, so every older session ends. Returns the updated user.
export async function changePassword(userId, newPassword) {
  const passwordHash = await hashPassword(newPassword);
  const user = await User.findOneAndUpdate(
    { _id: userId },
    { $set: { passwordHash, mustChangePassword: false }, $inc: { tokenVersion: 1 } },
    { returnDocument: 'after' },
  );
  if (!user) throw new AppError('unauthorized', 401);
  return user;
}

export async function deleteAccount(userId) {
  await User.deleteOne({ _id: userId });
}

export async function getUserById(id) {
  if (!mongoose.isValidObjectId(id)) return null;
  return User.findById(id);
}
