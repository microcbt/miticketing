import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import { env as defaultEnv } from './config/env.js';
import { getDb } from './config/db.js';
import { createContextMiddleware } from './middleware/context.middleware.js';
import { createErrorMiddleware } from './middleware/error.middleware.js';
import { createRateLimiters } from './middleware/rateLimit.middleware.js';
import healthRouter from './routes/health.routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const routesDir = path.join(__dirname, 'routes');
const defaultFrontendDist = path.resolve(__dirname, '..', '..', 'frontend', 'dist');

export const DOMAIN_ROUTE_FILES = [
  'auth.routes.js',
  'profiles.routes.js',
  'communities.routes.js',
  'governance.routes.js',
  'search.routes.js',
  'personalArchive.routes.js',
  'events.routes.js',
  'attendance.routes.js',
  'tickets.routes.js',
  'bookings.routes.js',
  'payments.routes.js',
  'tasks.routes.js',
  'engagement.routes.js',
  'opportunities.routes.js',
  'leaderboards.routes.js',
  'notifications.routes.js',
  'promotions.routes.js',
  'admin.routes.js',
  'audit.routes.js',
];

export async function createApp({
  db = null,
  env = defaultEnv,
  rateLimiters = null,
  frontendDistDir = defaultFrontendDist,
  setupRoutes = null,
} = {}) {
  const activeDb = db || getDb();
  const activeLimiters = rateLimiters || createRateLimiters(env);

  const app = express();
  app.disable('x-powered-by');
  app.locals.db = activeDb;
  app.locals.env = env;
  app.locals.rateLimiters = activeLimiters;
  app.locals.rateLimiter = activeLimiters.rateLimiter;
  app.locals.authRateLimiter = activeLimiters.authRateLimiter;
  app.locals.loginAttemptLimiter = activeLimiters.loginAttemptLimiter;

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        const normalized = origin.replace(/\/+$/, '');
        if (env.corsOrigins.includes(normalized)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
    })
  );

  app.use(cookieParser());
  app.use(
    express.json({
      limit: '2mb',
      verify(req, _res, buf) {
        req.rawBody = buf;
      },
    })
  );
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  app.use(createContextMiddleware(env, activeLimiters.rateLimiter));

  app.use('/', healthRouter);

  for (const filename of DOMAIN_ROUTE_FILES) {
    const filePath = path.join(routesDir, filename);
    if (fs.existsSync(filePath)) {
      const mod = await import(pathToFileURL(filePath).href);
      const router = mod.default || mod.router;
      if (router) {
        app.use(env.apiV1Prefix, router);
      }
    }
  }

  if (typeof setupRoutes === 'function') {
    setupRoutes(app);
  }

  // Strict JSON 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({ detail: 'Not found' });
  });

  if (env.serveStaticFrontend && fs.existsSync(path.join(frontendDistDir, 'index.html'))) {
    app.use(express.static(frontendDistDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        return next();
      }
      return res.sendFile(path.join(frontendDistDir, 'index.html'));
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ detail: 'Not found' });
  });

  app.use(createErrorMiddleware(env));

  return app;
}

export default createApp;
