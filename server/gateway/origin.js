// M3: Origin check on the Socket.IO handshake (workflow.md 3.8). Used as the
// engine's `allowRequest`, so it runs for every polling and WebSocket request.
// - No Origin header: allowed. Browsers send none on same-origin GETs, and
//   Socket.IO's first request is a long-polling GET. A non-browser client
//   still needs a valid login cookie.
// - "null" (sandboxed pages, file://) and malformed origins: refused.
// - An Origin whose host is the request's Host, or one listed in
//   ALLOWED_ORIGINS (LAN testing): allowed. Anything else is refused.

export function isAllowedOrigin(origin, host, allowedOrigins = []) {
  if (origin === undefined) return true;
  if (typeof origin !== 'string' || origin === 'null') return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  if (typeof host === 'string' && url.host === host.toLowerCase()) return true;
  return allowedOrigins.includes(url.origin);
}

// Socket.IO `allowRequest(req, callback)`.
export function createOriginCheck(allowedOrigins = []) {
  const allowed = [...allowedOrigins];
  return (req, callback) => {
    const ok = isAllowedOrigin(req.headers.origin, req.headers.host, allowed);
    callback(ok ? null : 'forbidden_origin', ok);
  };
}
