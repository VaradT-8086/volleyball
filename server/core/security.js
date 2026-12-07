// M1: HTTP security middleware. No CORS middleware: same origin only.
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';

export const JSON_BODY_LIMIT = '10kb';

// Helmet's default CSP includes upgrade-insecure-requests, which makes the
// browser fetch every asset over HTTPS. Outside production the game is served
// over plain HTTP on a LAN (localhost is exempt, other hosts are not), so the
// directive is dropped there and kept in production.
export function applySecurity(app, { isProduction = false } = {}) {
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: isProduction ? {} : { upgradeInsecureRequests: null },
      },
    }),
  );
  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use(cookieParser());
  return app;
}
