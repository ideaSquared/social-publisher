import path from 'node:path';
import express from 'express';
import type { Express } from 'express';
import helmet from 'helmet';
import type { ErrorBody } from '@sp/contracts';
import type { Logger } from '@sp/config';
import type { Database } from '@sp/database';
import { authenticate, requireSameOrigin, requireUser } from './auth/middleware.js';
import type { AttemptLimiter } from './auth/rate-limit.js';
import { authRouter } from './auth/routes.js';
import { errorHandler } from './http/errors.js';
import { healthRouter } from './routes/health.js';
import type { HealthDeps } from './routes/health.js';
import { workspaceRouter } from './workspaces/routes.js';

export interface AppDeps extends HealthDeps {
  readonly logger: Logger;
  readonly db: Database;
  readonly loginLimiter: AttemptLimiter;
  readonly secureCookies: boolean;
  /** How many reverse proxies sit in front of the server. 0 when reached directly. */
  readonly trustProxyHops: number;
  /** Directory of the built web app. When unset, only the API is served. */
  readonly webDistDir?: string | undefined;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', deps.trustProxyHops);
  app.use(
    helmet({
      contentSecurityPolicy: {
        // TLS ends at the reverse proxy. Upgrading requests here would break plain-HTTP
        // access on the server itself, such as the container health check.
        directives: { upgradeInsecureRequests: null },
      },
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  const api = express.Router();
  // Health checks stay open: the container health check and the proxy call them unsigned.
  api.use(healthRouter(deps));
  api.use(requireSameOrigin);
  api.use(authenticate(deps.db));
  api.use(authRouter(deps));
  // Everything mounted below this line requires a signed-in user.
  api.use(requireUser);
  api.use(workspaceRouter(deps.db));
  api.use((_req, res) => {
    const body: ErrorBody = { error: { code: 'not_found', message: 'No such API route.' } };
    res.status(404).json(body);
  });
  app.use('/api/v1', api);

  app.use('/api', (_req, res) => {
    const body: ErrorBody = { error: { code: 'not_found', message: 'No such API route.' } };
    res.status(404).json(body);
  });

  if (deps.webDistDir !== undefined) {
    const webDistDir = path.resolve(deps.webDistDir);
    app.use(express.static(webDistDir));
    // The web app routes on the client, so any other path gets its entry page.
    app.get('/{*path}', (_req, res) => {
      res.sendFile(path.join(webDistDir, 'index.html'));
    });
  }

  app.use(errorHandler(deps.logger));
  return app;
}
