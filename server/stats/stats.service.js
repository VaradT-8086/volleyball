// M7: saves a finished match and updates both players' stats (workflow.md
// 3.11). Called only by the server when a room reaches `ended`; no client
// event or REST endpoint can reach it.
import mongoose from 'mongoose';
import { STATS } from '../core/config.js';
import { User, toPublic } from '../auth/user.model.js';
import { Match } from './match.model.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const SIDES = ['left', 'right'];

// The same key whatever order the two players come in.
export function pairKeyOf(a, b) {
  return [String(a), String(b)].sort().join(':');
}

// Midnight UTC at the start of the day `date` falls in.
export function utcDayStart(date) {
  const d = new Date(date);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function pointsPlayed(score) {
  return (score?.left ?? 0) + (score?.right ?? 0);
}

// Turns the match summary from the gateway into a Match document (without
// `counted`, which depends on the database). `players` is
// [{ userId, username, side, score }]; `winner` is a side.
export function buildMatchDoc({ matchId, roomCode, type, players, winner, forfeit, reason, startedAt, endedAt }) {
  const winnerPlayer = players.find((p) => p.side === winner);
  if (players.length !== 2 || !winnerPlayer || !SIDES.every((side) => players.some((p) => p.side === side))) {
    throw new Error('buildMatchDoc: need one player per side and a winning side');
  }
  const doc = {
    matchId,
    roomCode,
    type,
    players: players.map(({ userId, username, side, score }) => ({ userId, username, side, score })),
    winnerId: winnerPlayer.userId,
    forfeit: Boolean(forfeit),
    pairKey: pairKeyOf(players[0].userId, players[1].userId),
    startedAt: startedAt ? new Date(startedAt) : undefined,
    endedAt: new Date(endedAt),
    durationMs: startedAt ? Math.max(0, new Date(endedAt) - new Date(startedAt)) : 0,
  };
  if (forfeit) doc.reason = reason;
  return doc;
}

// Current stats of each user, keyed by userId (missing users are left out).
async function currentStats(userIds) {
  const users = await User.find({ _id: { $in: userIds } });
  return Object.fromEntries(users.map((u) => [String(u._id), toPublic(u).stats]));
}

// Saves a finished match (workflow.md 3.11). `summary` is
// { matchId, roomCode, type, players: [{ userId, username, side, score }],
//   winner (side), forfeit, reason, startedAt, endedAt }.
// - No points played: nothing is saved.
// - Otherwise, in one transaction: insert the Match, `counted` only if the
//   pair has fewer than `maxPerDay` counted matches this UTC day, and for a
//   counted match $inc both users' stats. Any failure undoes all of it.
// - A duplicate matchId changes nothing (idempotent).
// Returns { saved, counted, duplicate?, stats: { [userId]: publicStats } }.
export async function recordMatch(summary, { maxPerDay = STATS.MAX_COUNTED_PER_PAIR_PER_DAY } = {}) {
  const ids = summary.players.map((p) => String(p.userId));
  const score = Object.fromEntries(summary.players.map((p) => [p.side, p.score]));
  if (pointsPlayed(score) === 0) {
    return { saved: false, counted: false, stats: await currentStats(ids) };
  }

  const doc = buildMatchDoc(summary);
  const dayStart = utcDayStart(doc.endedAt);
  let result;
  try {
    result = await mongoose.connection.transaction(async (session) => {
      const countedToday = await Match.countDocuments(
        { pairKey: doc.pairKey, counted: true, endedAt: { $gte: dayStart, $lt: new Date(+dayStart + DAY_MS) } },
        { session },
      );
      const counted = countedToday < maxPerDay;
      await Match.create([{ ...doc, counted }], { session });
      if (!counted) return { saved: true, counted };

      const stats = {};
      for (const player of doc.players) {
        const other = doc.players.find((p) => p !== player);
        const won = String(player.userId) === String(doc.winnerId);
        const user = await User.findOneAndUpdate(
          { _id: player.userId },
          {
            $inc: {
              [won ? 'stats.wins' : 'stats.losses']: 1,
              'stats.matchesPlayed': 1,
              'stats.pointsFor': player.score,
              'stats.pointsAgainst': other.score,
            },
          },
          { session, returnDocument: 'after' },
        );
        if (!user) throw new Error(`recordMatch: user ${player.userId} not found`);
        stats[String(user._id)] = toPublic(user).stats;
      }
      return { saved: true, counted, stats };
    });
  } catch (err) {
    if (err?.code === 11000) return { saved: false, counted: false, duplicate: true, stats: await currentStats(ids) };
    throw err;
  }
  if (!result.counted) result.stats = await currentStats(ids);
  return result;
}
