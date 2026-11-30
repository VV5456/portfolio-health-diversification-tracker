import fs from 'node:fs';
import path from 'node:path';
import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { createApiRouter, ApiDeps } from './routes/index.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

export interface AppOptions {
  /** Allowed browser origin(s) for CORS in development (comma-separated). */
  corsOrigin?: string;
  /** If set and it exists, serve the built React app from here (production, single origin). */
  staticDir?: string;
  /**
   * Number of reverse-proxy hops to trust for X-Forwarded-For (e.g. 1 on Render/Heroku).
   * Without it, req.ip is the proxy's address and every visitor shares one rate-limit bucket.
   */
  trustProxy?: number;
}

/**
 * Builds the Express app from injected dependencies (no DB connection, no listen),
 * which keeps it testable with supertest.
 *
 * Request pipeline:  helmet -> cors -> JSON body -> cookies -> /api router -> API 404 -> [static React app] -> error handler
 */
export function createApp(deps: ApiDeps, options: AppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  if (options.trustProxy) app.set('trust proxy', options.trustProxy);

  // Security headers: Content-Security-Policy, X-Content-Type-Options, frame-ancestors, HSTS…
  app.use(helmet());

  if (options.corsOrigin) {
    // credentials: true so the dev frontend may send the session cookie if it calls :4000 directly.
    app.use(cors({ origin: options.corsOrigin.split(',').map((o) => o.trim()), credentials: true }));
  }
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use('/api', createApiRouter(deps));
  app.use('/api', notFoundHandler);

  // Production: Express also serves the React build, so one service hosts everything.
  if (options.staticDir && fs.existsSync(path.join(options.staticDir, 'index.html'))) {
    const indexHtml = path.join(options.staticDir, 'index.html');
    app.use(express.static(options.staticDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(indexHtml));
  }

  app.use(errorHandler);
  return app;
}
