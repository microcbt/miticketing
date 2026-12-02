import { createDatabase } from '../src/config/db.js';
import { env } from '../src/config/env.js';

export async function runMigrations({ seed = true, db = null } = {}) {
  const ownDb = !db;
  const activeDb = db || createDatabase(env);
  try {
    await activeDb.applySchema({ seed });
    return { client: activeDb.client, seeded: seed };
  } finally {
    if (ownDb) {
      await activeDb.close();
    }
  }
}

const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isMain) {
  runMigrations({ seed: !process.argv.includes('--no-seed') })
    .then((result) => {
      console.log(`Migrations applied cleanly (client=${result.client}, seeded=${result.seeded})`);
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}
