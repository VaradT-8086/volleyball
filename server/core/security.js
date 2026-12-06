// M1: HTTP security middleware. No CORS middleware: same origin only.
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';

export const JSON_BODY_LIMIT = '10kb';

export function applySecurity(app) {
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use(cookieParser());
  return app;
}
