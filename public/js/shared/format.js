// M9: text for stats, ranks and matches. Pure functions (unit tested); the
// screens put the results in the page with textContent.

export const winRatePct = (rate) => `${Math.round((Number(rate) || 0) * 100)}%`;

export const rankText = (rank) => (rank ? `You are #${rank}` : 'Not ranked yet: play a match to get a rank');

export function statsLine(stats = {}) {
  return `Wins ${stats.wins ?? 0} · Losses ${stats.losses ?? 0} · Matches ${stats.matchesPlayed ?? 0}`;
}

// The stats line under a result (match:end, workflow.md 3.11).
export function resultStatsText({ score, counted, yourStats }) {
  if (!yourStats) return "Stats aren't available right now.";
  const line = `Wins ${yourStats.wins} · Losses ${yourStats.losses}${yourStats.rank ? ` · #${yourStats.rank}` : ''}`;
  if (counted) return line;
  const noPoints = (score?.left ?? 0) + (score?.right ?? 0) === 0;
  const why = noPoints ? 'No points played: not counted.' : 'Daily limit with this opponent reached: not counted.';
  return `${why} ${line}`;
}

const REASONS = {
  left: 'forfeit: left the match',
  timeout: 'forfeit: did not come back',
  kicked: 'forfeit: removed for breaking the rules',
};

// One line of a player's match history, seen from `username`'s side.
export function matchLine(match, username) {
  const lower = String(username).toLowerCase();
  const me = match.players.find((p) => p.username.toLowerCase() === lower) ?? match.players[0];
  const them = match.players.find((p) => p !== me);
  const won = match.winner === me.username;
  const notes = [];
  if (match.forfeit) notes.push(REASONS[match.reason] ?? 'forfeit');
  if (!match.counted) notes.push('not counted');
  return {
    won,
    text: `${won ? 'Won' : 'Lost'} ${me.score} : ${them.score} vs ${them.username}`,
    notes,
    date: String(match.endedAt ?? '').slice(0, 10),
  };
}
