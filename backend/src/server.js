import { env } from './config/env.js';
import { closeDb, getDb } from './config/db.js';
import { createApp } from './app.js';
import { closeRateLimiters } from './middleware/rateLimit.middleware.js';
import { log } from './utils/logger.js';

export async function startServer() {
  const db = getDb();
  const app = await createApp({ db, env });

  const server = app.listen(env.port, '0.0.0.0', () => {
    log('INFO', 'miticketing.server', {
      event: 'server_started',
      port: env.port,
      environment: env.environment,
      db_client: db.client,
    });
  });

  async function shutdown(signal) {
    log('INFO', 'miticketing.server', { event: 'server_stopping', signal });
    server.close(async () => {
      await closeRateLimiters(app.locals.rateLimiters).catch(() => {});
      await closeDb();
      process.exit(0);
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  return { app, server, db };
}

const isMainModule =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isMainModule) {
  startServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
