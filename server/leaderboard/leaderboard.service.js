// M8: read-only queries for the leaderboard, profiles and match history
// (workflow.md M8, 4.3). Ranking: wins, then win rate, then fewer matches;
// only players with at least one counted match are ranked. Equal players
// share a rank (1, 2, 2, 4).
import { STATS } from '../core/config.js';
import { User, toPublic } from '../auth/user.model.js';
import { Match } from '../stats/match.model.js';

const RANKED = { 'stats.matchesPlayed': { $gte: 1 } };
const WIN_RATE = { $divide: ['$stats.wins', '$stats.matchesPlayed'] };
const ORDER = { 'stats.wins': -1, winRate: -1, 'stats.matchesPlayed': 1 };
const MAX_CACHED_PAGES = 200;

const round3 = (n) => Math.round(n * 1000) / 1000;

// The public shape of a saved match: usernames only, never user ids.
export function toPublicMatch(m) {
  const winner = m.players.find((p) => String(p.userId) === String(m.winnerId));
  return {
    matchId: m.matchId,
    type: m.type,
    endedAt: m.endedAt,
    durationMs: m.durationMs ?? 0,
    forfeit: m.forfeit,
    ...(m.forfeit && { reason: m.reason }),
    counted: m.counted,
    winner: winner?.username ?? null,
    players: m.players.map(({ username, side, score }) => ({ username, side, score })),
  };
}

export function createLeaderboard({ now = Date.now, cacheMs = STATS.LEADERBOARD_CACHE_MS } = {}) {
  const cache = new Map(); // `${page}:${limit}` -> { at, value }

  function cached(key) {
    const hit = cache.get(key);
    if (hit && now() - hit.at < cacheMs) return hit.value;
    cache.delete(key);
    return null;
  }

  function remember(key, value) {
    if (cache.size >= MAX_CACHED_PAGES) cache.clear();
    cache.set(key, { at: now(), value });
  }

  // GET /api/leaderboard: one page, cached for `cacheMs`.
  async function getLeaderboard({ page, limit }) {
    const key = `${page}:${limit}`;
    const hit = cached(key);
    if (hit) return hit;
    const [result] = await User.aggregate([
      { $match: RANKED },
      { $addFields: { winRate: WIN_RATE } },
      { $setWindowFields: { sortBy: ORDER, output: { rank: { $rank: {} } } } },
      { $sort: { rank: 1, usernameLower: 1 } }, // stable pages for equal players
      {
        $facet: {
          total: [{ $count: 'n' }],
          players: [
            { $skip: (page - 1) * limit },
            { $limit: limit },
            {
              $project: {
                _id: 0,
                rank: 1,
                username: 1,
                wins: '$stats.wins',
                losses: '$stats.losses',
                matchesPlayed: '$stats.matchesPlayed',
                winRate: 1,
              },
            },
          ],
        },
      },
    ]);
    const value = {
      page,
      total: result.total[0]?.n ?? 0,
      players: result.players.map((p) => ({ ...p, winRate: round3(p.winRate) })),
    };
    remember(key, value);
    return value;
  }

  // Rank of a player with these stats, or null with no counted match: one
  // more than the number of ranked players strictly ahead in ORDER. The win
  // rate is the same division as in the aggregate, so both agree on ties.
  async function rankOf(stats) {
    const wins = stats?.wins ?? 0;
    const played = stats?.matchesPlayed ?? 0;
    if (played < 1) return null;
    const rate = wins / played;
    const ahead = await User.countDocuments({
      ...RANKED,
      $or: [
        { 'stats.wins': { $gt: wins } },
        { 'stats.wins': wins, $expr: { $gt: [WIN_RATE, rate] } },
        {
          'stats.wins': wins,
          $expr: { $and: [{ $eq: [WIN_RATE, rate] }, { $lt: ['$stats.matchesPlayed', played] }] },
        },
      ],
    });
    return ahead + 1;
  }

  // Expects a username that passed validateUsername.
  const findUser = (username) => User.findOne({ usernameLower: username.toLowerCase() });

  // GET /api/users/:username, or null.
  async function getProfile(username) {
    const user = await findUser(username);
    if (!user) return null;
    const profile = toPublic(user);
    return { ...profile, rank: await rankOf(profile.stats), joinedAt: user.createdAt ?? null };
  }

  // GET /api/users/:username/matches, newest first, or null for no such user.
  async function userMatches(username, limit) {
    const user = await findUser(username);
    if (!user) return null;
    const matches = await Match.find({ 'players.userId': user._id }).sort({ endedAt: -1 }).limit(limit).lean();
    return matches.map(toPublicMatch);
  }

  // GET /api/matches/recent, newest first.
  async function recentMatches(limit) {
    const matches = await Match.find().sort({ endedAt: -1 }).limit(limit).lean();
    return matches.map(toPublicMatch);
  }

  return {
    getLeaderboard,
    rankOf,
    getProfile,
    userMatches,
    recentMatches,
    // A counted match changed the order: the next read is fresh.
    invalidate() {
      cache.clear();
    },
  };
}
