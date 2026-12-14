import path from 'node:path';
import express from 'express';
import type { ErrorRequestHandler, Express } from 'express';
import helmet from 'helmet';
import type { Logger } from '@sp/config';
import { healthRouter } from './routes/health.js';
import type { HealthDeps } from './routes/health.js';

export interface AppDeps extends HealthDeps {
  readonly logger: Logger;
  /** Directory of the built web app. When unset, only the API is served. */
  readonly webDistDir?: string | undefined;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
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

  app.use('/api/v1', healthRouter(deps));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'No such API route.' } });
  });

  if (deps.webDistDir !== undefined) {
    const webDistDir = path.resolve(deps.webDistDir);
    app.use(express.static(webDistDir));
    // The web app routes on the client, so any other path gets its entry page.
    app.get('/{*path}', (_req, res) => {
      res.sendFile(path.join(webDistDir, 'index.html'));
    });
  }

  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    deps.logger.error('Unhandled request error', { error });
    res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong.' } });
  };
  app.use(onError);

  return app;
}
