import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { connectDb, disconnectDb } from '../../server/core/db.js';
import { User } from '../../server/auth/user.model.js';
import { Match } from '../../server/stats/match.model.js';
import { hashPassword, verifyPassword } from '../../server/auth/password.js';
import { cleanupAccounts } from '../../scripts/cleanupAccounts.js';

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
    await Promise.all([User.init(), Match.init()]);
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

  describe('cleanup-accounts', () => {
    // The command line uses the real clock, so the seeded dates are relative to now.
    const NOW = new Date();
    const daysAgo = (d) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000);

    // Creates a user with exact dates (bypassing Mongoose's timestamps).
    async function seed(username, { createdDaysAgo, loginDaysAgo, matchesPlayed = 0 }) {
      const user = await User.create({ username, passwordHash: '$2b$12$' + 'h'.repeat(53) });
      const set = { createdAt: daysAgo(createdDaysAgo), 'stats.matchesPlayed': matchesPlayed };
      const update = { $set: set };
      if (loginDaysAgo === undefined) update.$unset = { lastLoginAt: 1 };
      else set.lastLoginAt = daysAgo(loginDaysAgo);
      await User.collection.updateOne({ _id: user._id }, update);
      return user;
    }

    before(async () => {
      await Promise.all([User.deleteMany({}), Match.deleteMany({})]);
      await seed('Old_login', { createdDaysAgo: 400, loginDaysAgo: 120 }); // deleted
      await seed('Never_in', { createdDaysAgo: 200 }); // never logged in: createdAt counts; deleted
      await seed('Recent', { createdDaysAgo: 400, loginDaysAgo: 10 }); // kept
      await seed('Old_new_login', { createdDaysAgo: 400, loginDaysAgo: 89 }); // kept at 90 days
      await seed('Player', { createdDaysAgo: 400, loginDaysAgo: 300, matchesPlayed: 3 }); // kept
      const uncounted = await seed('Farmer', { createdDaysAgo: 400, loginDaysAgo: 300 }); // in a match: kept
      const other = await seed('Opponent', { createdDaysAgo: 5, loginDaysAgo: 1 });
      await Match.create({
        matchId: 'm-uncounted',
        roomCode: 'ABCDEF',
        type: 'queue',
        players: [
          { userId: uncounted._id, username: 'Farmer', side: 'left', score: 11 },
          { userId: other._id, username: 'Opponent', side: 'right', score: 2 },
        ],
        winnerId: uncounted._id,
        forfeit: false,
        counted: false,
        pairKey: 'x:y',
        endedAt: daysAgo(300),
      });
    });

    test('a dry run lists the inactive accounts and deletes nothing', async () => {
      const before = await User.countDocuments();
      const res = await cleanupAccounts({ now: NOW });
      assert.deepEqual(res, { usernames: ['Never_in', 'Old_login'], count: 2, deleted: 0 });
      assert.equal(await User.countDocuments(), before);
    });

    test('--days widens or narrows the set', async () => {
      const res = await cleanupAccounts({ now: NOW, days: 30 });
      assert.deepEqual(res.usernames, ['Never_in', 'Old_login', 'Old_new_login']);
      assert.deepEqual((await cleanupAccounts({ now: NOW, days: 365 })).usernames, []);
    });

    test('the command line: dry run, then --apply deletes only those accounts', async () => {
      const dry = await run('cleanupAccounts.js', ['--days', '90']);
      assert.equal(dry.code, 0, dry.stderr);
      assert.match(dry.stdout, /^Never_in$/m);
      assert.match(dry.stdout, /^Old_login$/m);
      assert.match(dry.stdout, /^2 account\(s\) .* would be deleted \(dry run/m);
      assert.doesNotMatch(dry.stdout + dry.stderr, HASH_LIKE);
      assert.equal(await User.countDocuments({ username: { $in: ['Never_in', 'Old_login'] } }), 2);

      const applied = await run('cleanupAccounts.js', ['--apply']);
      assert.equal(applied.code, 0, applied.stderr);
      assert.match(applied.stdout, /^Deleted 2 account\(s\)\.$/m);
      assert.doesNotMatch(applied.stdout + applied.stderr, HASH_LIKE);
      const left = (await User.find().lean()).map((u) => u.username).sort();
      assert.deepEqual(left, ['Farmer', 'Old_new_login', 'Opponent', 'Player', 'Recent']);
    });

    test('bad options: usage and exit code 2', async () => {
      const res = await run('cleanupAccounts.js', ['--days', '0']);
      assert.equal(res.code, 2);
      assert.match(res.stderr, /^Usage: npm run cleanup-accounts/);
    });
  });
});
