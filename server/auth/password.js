// M2: bcrypt hashing. Passwords are never logged or returned.
import bcrypt from 'bcrypt';

export const BCRYPT_COST = 12;

export function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_COST);
}

export function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

// Compared against when the username does not exist, so an unknown user takes
// as long to reject as a wrong password (no username probing by timing).
let dummyHash;
export async function burnPasswordCheck(password) {
  dummyHash ??= await bcrypt.hash('dummy-password-for-timing', BCRYPT_COST);
  await bcrypt.compare(password, dummyHash);
  return false;
}
