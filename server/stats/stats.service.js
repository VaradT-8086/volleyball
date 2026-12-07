// M7: saves a finished match and updates both players' stats (workflow.md
// 3.11). Called only by the server when a room reaches `ended`; no client
// event or REST endpoint can reach it.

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
