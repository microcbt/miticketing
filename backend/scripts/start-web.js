import { runMigrations } from './migrate.js';
import { startServer } from '../src/server.js';

async function main() {
  await runMigrations({ seed: true });
  await startServer();
}

main().catch((err) => {
  console.error('Startup failed:', err);
  process.exit(1);
});
