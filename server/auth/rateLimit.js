// M2: small in-memory fixed-window rate limiter for the auth routes
// (register 5/h per IP; login 10/15 min per IP and 5 failures/15 min per username).
// One process only; state is lost on restart, which is fine for this game.

export function createLimiter({ limit, windowMs, now = Date.now, maxKeys = 10_000 }) {
  const windows = new Map(); // key -> { count, resetAt }

  function current(key) {
    const w = windows.get(key);
    if (w && w.resetAt <= now()) {
      windows.delete(key);
      return null;
    }
    return w ?? null;
  }

  function prune() {
    const t = now();
    for (const [key, w] of windows) if (w.resetAt <= t) windows.delete(key);
  }

  return {
    // Counts one attempt. Returns true if the attempt is allowed.
    hit(key) {
      let w = current(key);
      if (!w) {
        if (windows.size >= maxKeys) prune();
        w = { count: 0, resetAt: now() + windowMs };
        windows.set(key, w);
      }
      w.count += 1;
      return w.count <= limit;
    },
    // True once `limit` attempts have been counted in the current window.
    isBlocked(key) {
      const w = current(key);
      return w !== null && w.count >= limit;
    },
    reset(key) {
      windows.delete(key);
    },
    get size() {
      return windows.size;
    },
  };
}
