// M1: server entry. Creates the Express app and HTTP server, attaches
// Socket.IO and starts listening. Every socket must be logged in; the M3
// gateway then routes matchmaking, rooms and game input.
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import { Server } from 'socket.io';
import { loadConfig } from './core/config.js';
import { connectDb, disconnectDb, isDbUp } from './core/db.js';
import { logger } from './core/logger.js';
import { errorHandler, notFound } from './core/errors.js';
import { applySecurity } from './core/security.js';
import { createAuthRouter } from './auth/auth.routes.js';
import { createSocketAuth, disconnectUserSockets } from './gateway/authMiddleware.js';
import { attachGateway } from './gateway/socket.js';
import { createOriginCheck } from './gateway/origin.js';
import { recordMatch } from './stats/stats.service.js';
import { Match } from './stats/match.model.js';
import { User } from './auth/user.model.js';
import { createLeaderboard } from './leaderboard/leaderboard.service.js';
import { createLeaderboardRouter } from './leaderboard/leaderboard.routes.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

// `now` (tests) is the auth rate limiters' clock.
export function createApp({
  jwtSecret,
  isProduction = false,
  endSessions,
  leaderboard = createLeaderboard(),
  now = Date.now,
} = {}) {
  const app = express();
  applySecurity(app, { isProduction });

  app.use('/api/auth', createAuthRouter({
      jwtSecret,
      isProduction,
      endSessions,
      now,
      rankOf: leaderboard.rankOf,
      onAccountDeleted: () => leaderboard.invalidate(),
    }));
  app.use('/api', createLeaderboardRouter({ leaderboard }));

  app.get('/health', (_req, res) => {
    const up = isDbUp();
    res.status(up ? 200 : 503).json({ ok: up, db: up ? 'up' : 'down' });
  });

  app.use(express.static(PUBLIC_DIR));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

// Saves a finished match (M7) and gives each player's new stats and rank
// for match:end. A counted match clears the leaderboard cache.
export function createSaveResult(leaderboard) {
  return async (match) => {
    const { counted, stats } = await recordMatch(match);
    if (counted) leaderboard.invalidate();
    const withRank = {};
    for (const [userId, s] of Object.entries(stats)) withRank[userId] = { ...s, rank: await leaderboard.rankOf(s) };
    return { counted, stats: withRank };
  };
}

// Creates the collections and builds their indexes (the unique username and
// matchId indexes among them) before the server accepts anyone, so the first
// save is not slowed down and duplicates are always blocked.
export async function prepareCollections() {
  const startedAt = Date.now();
  await Promise.all([User.init(), Match.init()]);
  logger.info(`Collections and indexes ready in ${Date.now() - startedAt} ms`);
}

// App, HTTP server and Socket.IO wired together, not yet listening.
// `loadUser`, `roomOptions`, `registryOptions`, `recordResult` and
// `recordTimeoutMs` are for tests; by default results are saved to MongoDB.
export function createServer(
  config,
  { loadUser, roomOptions, registryOptions, recordResult, recordTimeoutMs, leaderboard = createLeaderboard() } = {},
) {
  let io = null;
  let gateway = null;
  const app = createApp({
    jwtSecret: config.jwtSecret,
    isProduction: config.isProduction,
    leaderboard,
    // Log out, a password change and deleting the account end every session
    // of the user: a deliberate leave (a match in progress is forfeited, not
    // paused), then all their sockets are closed. Waits for the forfeit to be
    // saved, so the user still exists when it is.
    endSessions: async (userId) => {
      gateway?.leave(userId);
      if (io) disconnectUserSockets(io, userId);
      await gateway?.flush();
    },
  });
  const server = http.createServer(app);
  // No CORS option, and the Origin check refuses pages from other sites
  // (workflow.md 3.8); ALLOWED_ORIGINS adds origins for LAN testing.
  io = new Server(server, { maxHttpBufferSize: 1024, allowRequest: createOriginCheck(config.allowedOrigins ?? []) });
  io.engine.use(cookieParser());
  io.use(createSocketAuth({ jwtSecret: config.jwtSecret, ...(loadUser && { loadUser }) }));
  gateway = attachGateway(io, {
    C: config.game,
    roomOptions,
    registryOptions,
    lagMs: config.simLagMs ?? 0,
    recordResult: recordResult ?? createSaveResult(leaderboard),
    ...(recordTimeoutMs !== undefined && { recordTimeoutMs }),
  });
  return { app, server, io, gateway };
}

export async function start() {
  const config = loadConfig();
  await connectDb(config.mongodbUri);
  await prepareCollections();

  const { app, server, io, gateway } = createServer(config);

  await new Promise((resolve) => server.listen(config.port, resolve));
  logger.info(`Listening on http://localhost:${server.address().port} (${config.nodeEnv})`);
  if (config.simLagMs > 0) logger.warn(`SIM_LAG_MS=${config.simLagMs}: every socket message is delayed (lag testing)`);
  if (config.simLagIgnored) logger.warn('SIM_LAG_MS is ignored in production');

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} received, shutting down`);
    try {
      gateway.dispose();
      await io.close(); // also closes the HTTP server
      await gateway.flush(); // let match saves still running finish
      await disconnectDb();
      process.exit(0);
    } catch (err) {
      logger.error('Error during shutdown:', err.message);
      process.exit(1);
    }
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return { app, server, io };
}

if (import.meta.main) {
  start().catch((err) => {
    // ConfigError and connectDb errors never contain secret values.
    logger.error(`Startup failed: ${err.message}`);
    process.exit(1);
  });
}
