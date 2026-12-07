// M2 admin script (workflow.md P5.5): npm run cleanup-accounts [-- --apply] [-- --days N]
// Finds accounts that never played: stats.matchesPlayed 0, in no saved match,
// and no login (or, if they never logged in, created) for `days` days (90 by
// default). Dry run by default: lists them and the count. --apply deletes them.
// Never reads or prints password hashes. Reads MONGODB_URI from .env.
import { parseArgs } from 'node:util';
import { loadConfig } from '../server/core/config.js';
import { connectDb, disconnectDb, redact } from '../server/core/db.js';
import { logger } from '../server/core/logger.js';
import { User } from '../server/auth/user.model.js';
import { Match } from '../server/stats/match.model.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 3650;
export const USAGE = 'Usage: npm run cleanup-accounts [-- --apply] [-- --days N]   (N from 1 to 3650, default 90)';

export class UsageError extends Error {
  constructor() {
    super(USAGE);
    this.name = 'UsageError';
  }
}

// Command-line options. Throws UsageError for anything unexpected.
export function parseCleanupArgs(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { apply: { type: 'boolean', default: false }, days: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new UsageError();
  }
  let days = 90;
  if (values.days !== undefined) {
    if (!/^\d{1,4}$/.test(values.days)) throw new UsageError();
    days = Number(values.days);
    if (days < 1 || days > MAX_DAYS) throw new UsageError();
  }
  return { apply: values.apply, days };
}

// Returns { usernames, count, deleted }. Deletes only with `apply`.
export async function cleanupAccounts({ days = 90, apply = false, now = new Date() } = {}) {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  const inactive = {
    'stats.matchesPlayed': 0,
    $or: [{ lastLoginAt: { $lt: cutoff } }, { lastLoginAt: null, createdAt: { $lt: cutoff } }],
  };
  const candidates = await User.find(inactive).select({ _id: 1, username: 1 }).sort({ usernameLower: 1 }).lean();
  // Someone in a saved match keeps their account, even if no match counted.
  const played = new Set(
    (await Match.distinct('players.userId', { 'players.userId': { $in: candidates.map((u) => u._id) } })).map(String),
  );
  const stale = candidates.filter((u) => !played.has(String(u._id)));
  let deleted = 0;
  if (apply && stale.length > 0) {
    // The same conditions again, in case someone logged in or played meanwhile.
    const res = await User.deleteMany({ _id: { $in: stale.map((u) => u._id) }, ...inactive });
    deleted = res.deletedCount;
  }
  return { usernames: stale.map((u) => u.username), count: stale.length, deleted };
}

// Command-line wrapper. Returns the exit code: 0 done, 1 failed, 2 bad usage.
export async function main(argv, { out = process.stdout, err = process.stderr } = {}) {
  let options;
  try {
    options = parseCleanupArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    err.write(`${USAGE}\n`);
    return 2;
  }
  logger.setLevel('warn');
  const config = loadConfig();
  await connectDb(config.mongodbUri, { retries: 2, delayMs: 1000 });
  try {
    const { usernames, count, deleted } = await cleanupAccounts(options);
    for (const name of usernames) out.write(`${name}\n`);
    if (options.apply) out.write(`Deleted ${deleted} account(s).\n`);
    else {
      out.write(
        `${count} account(s) with no matches and no login for ${options.days} days would be deleted ` +
          '(dry run; add -- --apply to delete).\n',
      );
    }
    return 0;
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
      process.stderr.write(`cleanup-accounts failed: ${redact(e?.message)}\n`);
      process.exitCode = 1;
    },
  );
}
