// M2 admin script (workflow.md 3.2, P5.5): npm run reset-password <username>
// Sets a random temporary password, makes the player choose a new one at the
// next login, and ends every session (tokenVersion). Prints the temporary
// password once and nothing else sensitive. Reads MONGODB_URI from .env.
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../server/core/config.js';
import { connectDb, disconnectDb, redact } from '../server/core/db.js';
import { logger } from '../server/core/logger.js';
import { User } from '../server/auth/user.model.js';
import { hashPassword } from '../server/auth/password.js';
import { validateUsername } from '../server/auth/validators.js';

export class UnknownUserError extends Error {
  constructor(username) {
    super(`No user named ${JSON.stringify(String(username))}.`);
    this.name = 'UnknownUserError';
  }
}

// 12 random bytes as base64url: 16 characters from A-Z a-z 0-9 - _.
export function temporaryPassword(random = randomBytes) {
  return random(12).toString('base64url');
}

// Resets the password of `username` (any case). Returns
// { username, temporaryPassword }, or throws UnknownUserError.
export async function resetPassword({ username, random = randomBytes }) {
  if (!validateUsername(username)) throw new UnknownUserError(username);
  const password = temporaryPassword(random);
  const passwordHash = await hashPassword(password);
  const user = await User.findOneAndUpdate(
    { usernameLower: username.toLowerCase() },
    { $set: { passwordHash, mustChangePassword: true }, $inc: { tokenVersion: 1 } },
    { returnDocument: 'after' },
  );
  if (!user) throw new UnknownUserError(username);
  return { username: user.username, temporaryPassword: password };
}

// Command-line wrapper. Returns the exit code: 0 done, 1 failed or unknown
// user, 2 bad usage.
export async function main(argv, { out = process.stdout, err = process.stderr } = {}) {
  if (argv.length !== 1 || argv[0].startsWith('-')) {
    err.write('Usage: npm run reset-password <username>\n');
    return 2;
  }
  logger.setLevel('warn');
  const config = loadConfig();
  await connectDb(config.mongodbUri, { retries: 2, delayMs: 1000 });
  try {
    const result = await resetPassword({ username: argv[0] });
    out.write(`Temporary password for ${result.username}: ${result.temporaryPassword}\n`);
    out.write('They must choose a new password at next login. Their other sessions have ended.\n');
    return 0;
  } catch (e) {
    if (!(e instanceof UnknownUserError)) throw e;
    err.write(`${e.message}\n`);
    return 1;
  } finally {
    await disconnectDb();
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(`reset-password failed: ${redact(e?.message)}\n`);
      process.exitCode = 1;
    },
  );
}
