// M1: server entry. Creates the Express app and HTTP server, attaches
// Socket.IO and starts listening. P1 uses one hard-coded room; the gateway arrives in P3.
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { loadConfig } from './core/config.js';
import { connectDb, disconnectDb, isDbUp } from './core/db.js';
import { logger } from './core/logger.js';
import { errorHandler, notFound } from './core/errors.js';
import { applySecurity } from './core/security.js';
import { attachOfflineRoom } from './game/offlineRoom.js';
import { createAuthRouter } from './auth/auth.routes.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

export function createApp({ jwtSecret, isProduction = false, onLogout } = {}) {
  const app = express();
  applySecurity(app);

  app.use('/api/auth', createAuthRouter({ jwtSecret, isProduction, onLogout }));

  app.get('/health', (_req, res) => {
    const up = isDbUp();
    res.status(up ? 200 : 503).json({ ok: up, db: up ? 'up' : 'down' });
  });

  app.use(express.static(PUBLIC_DIR));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

export async function start() {
  const config = loadConfig();
  await connectDb(config.mongodbUri);

  const app = createApp({ jwtSecret: config.jwtSecret, isProduction: config.isProduction });
  const server = http.createServer(app);
  // No CORS option: browsers may only connect from the same origin.
  const io = new Server(server, { maxHttpBufferSize: 1024 });
  const room = attachOfflineRoom(io, { C: config.game });

  await new Promise((resolve) => server.listen(config.port, resolve));
  logger.info(`Listening on http://localhost:${server.address().port} (${config.nodeEnv})`);

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} received, shutting down`);
    try {
      room.dispose();
      await io.close(); // also closes the HTTP server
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
