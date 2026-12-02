import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../src/config/env.js';
import { createDatabase, closeDb } from '../src/config/db.js';
import { createApp } from '../src/app.js';
import { LoginAttemptLimiter, RateLimiter } from '../src/middleware/rateLimit.middleware.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const defaultDbPath = path.resolve(repoRoot, '.tmp-e2e.db');

async function main() {
  const databaseUrl = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL || `sqlite:///${defaultDbPath}`;
  const env = loadEnv({
    DATABASE_URL: databaseUrl,
    DB_CLIENT: 'sqlite',
    ENVIRONMENT: 'test',
    PAYMENT_PROVIDER: 'test',
    EMAIL_PROVIDER: 'memory',
    SERVE_STATIC_FRONTEND: 'false',
    PORT: '8000',
    CORS_ORIGINS: 'http://127.0.0.1:4173,http://localhost:4173,http://localhost:5173',
  });

  const db = createDatabase(env);
  const rateLimiters = {
    rateLimiter: new RateLimiter(5000, 60),
    authRateLimiter: new RateLimiter(500, 60),
    loginAttemptLimiter: new LoginAttemptLimiter(500, 900),
  };
  const app = await createApp({ db, env, rateLimiters });

  const server = app.listen(env.port, '127.0.0.1', () => {
    console.log(`E2E backend listening on http://127.0.0.1:${env.port}`);
  });

  async function shutdown() {
    server.close(async () => {
      await db.close();
      await closeDb().catch(() => {});
      process.exit(0);
    });
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('E2E backend startup failed:', err);
  process.exit(1);
});
