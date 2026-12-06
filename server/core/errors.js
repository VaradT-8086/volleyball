// M1: application errors and the Express error handlers.
// Clients only ever get `{ error: "<code>" }`: no stack traces, no messages.
import { logger } from './logger.js';

export class AppError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
  }
}

// 404 for any route nothing else handled.
export function notFound(_req, res) {
  res.status(404).json({ error: 'not_found' });
}

// Maps an error to the status and code the client is allowed to see.
export function toClientError(err) {
  if (err instanceof AppError) return { status: err.status, code: err.code };
  // Errors raised by express.json() (body-parser).
  if (err?.type === 'entity.too.large') return { status: 413, code: 'payload_too_large' };
  if (err?.type === 'entity.parse.failed') return { status: 400, code: 'invalid_json' };
  return { status: 500, code: 'internal' };
}

// Express error handler (four arguments are required for Express to treat it as one).
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const { status, code } = toClientError(err);
  if (status >= 500) {
    // Full detail stays in the server log only. The request body is never logged.
    logger.error(`${req.method} ${req.path} failed:`, err);
  }
  res.status(status).json({ error: code });
}
