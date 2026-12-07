import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connectDb, disconnectDb } from '../../server/core/db.js';
import { User } from '../../server/auth/user.model.js';
import { hashPassword, verifyPassword } from '../../server/auth/password.js';

// The admin scripts run as real commands against an in-memory MongoDB. The
// URI is passed in the environment, which dotenv never overrides, so the
// scripts never see the Atlas URI in .env.
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HASH_LIKE = /passwordHash|\$2[aby]\$/;

describe('admin scripts (command line)', { timeout: 180_000 }, () => {
  let mongod;
  let env;

  // Runs `node scripts/<file> ...args`; resolves to { code, stdout, stderr }.
  const run = (file, args = []) =>
    new Promise((resolve) => {
      execFile(process.execPath, [`scripts/${file}`, ...args], { cwd: ROOT, env, timeout: 60_000 }, (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, stdout, stderr }),
      );
    });

  before(async () => {
    mongod = await MongoMemoryServer.create();
    env = { ...process.env, MONGODB_URI: mongod.getUri(), JWT_SECRET: 'x'.repeat(64), NODE_ENV: 'test' };
    await connectDb(mongod.getUri(), { retries: 1 });
    await User.init();
  });

  after(async () => {
    await disconnectDb();
    await mongod?.stop();
  });

  describe('reset-password', () => {
    test('prints the temporary password once; it works and forces a change', async () => {
      await User.create({ username: 'Alice', passwordHash: await hashPassword('old password') });
      const res = await run('resetPassword.js', ['alice']);
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.stderr, '');
      const match = res.stdout.match(/^Temporary password for Alice: ([A-Za-z0-9_-]{16})$/m);
      assert.ok(match, res.stdout);
      const temp = match[1];
      assert.equal(res.stdout.split(temp).length, 2, 'printed exactly once');
      assert.doesNotMatch(res.stdout, HASH_LIKE);

      const user = await User.findOne({ usernameLower: 'alice' }).select('+passwordHash').lean();
      assert.equal(await verifyPassword(temp, user.passwordHash), true);
      assert.equal(user.mustChangePassword, true);
      assert.equal(user.tokenVersion, 1);
    });

    test('an unknown user: clear message and exit code 1', async () => {
      const res = await run('resetPassword.js', ['Nobody']);
      assert.equal(res.code, 1);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr.trim(), 'No user named "Nobody".');
    });

    test('no username or extra arguments: usage and exit code 2', async () => {
      for (const args of [[], ['a', 'b'], ['--help']]) {
        const res = await run('resetPassword.js', args);
        assert.equal(res.code, 2, args.join(' '));
        assert.match(res.stderr, /^Usage: npm run reset-password <username>/);
      }
    });
  });
});
