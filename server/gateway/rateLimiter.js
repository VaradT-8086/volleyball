// M3: per-socket rate limits (workflow.md 3.8). One token bucket per kind of
// message: `input` (60 per second) and `other` (every other event, unknown
// ones included: 10 per second). Each bucket holds one second of burst and
// refills continuously. A message over the limit is dropped silently (no
// strike). When the drops of one kind in the last `kickAfterS` seconds reach
// `kickAfterS` seconds' worth of its limit (180 inputs or 30 events), the
// socket is removed.
import { GAME } from '../core/config.js';

export function createRateLimiter({
  limits = { input: GAME.INPUT_RATE_LIMIT, other: GAME.EVENT_RATE_LIMIT },
  kickAfterS = GAME.RATE_LIMIT_KICK_SECONDS,
  now = Date.now,
} = {}) {
  const windowMs = kickAfterS * 1000;
  const buckets = new Map(); // kind -> { rate, tokens, last, drops: [times] }
  for (const [kind, rate] of Object.entries(limits)) {
    buckets.set(kind, { rate, tokens: rate, last: now(), drops: [] });
  }

  return {
    // Counts one message of `kind`: 'ok' (let it through), 'drop' (over the
    // limit) or 'kick' (dropped too many: remove the socket).
    take(kind) {
      const b = buckets.get(kind);
      if (!b) throw new Error(`rateLimiter: unknown kind ${kind}`);
      const t = now();
      b.tokens = Math.min(b.rate, b.tokens + ((t - b.last) / 1000) * b.rate);
      b.last = t;
      if (b.tokens >= 1) {
        b.tokens -= 1;
        return 'ok';
      }
      while (b.drops.length > 0 && b.drops[0] <= t - windowMs) b.drops.shift();
      b.drops.push(t);
      return b.drops.length >= kickAfterS * b.rate ? 'kick' : 'drop';
    },
  };
}
