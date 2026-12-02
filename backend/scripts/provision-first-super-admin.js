import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { audit } from '../src/services/audit.service.js';

export async function provisionFirstSuperAdmin(db, email) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  return db.transaction(async (conn) => {
    const countRow = await conn.queryOne(
      `SELECT COUNT(*) AS cnt FROM users WHERE role = 'super_admin'`
    );
    if (Number(countRow?.cnt || 0) > 0) {
      throw new Error('A Super Administrator already exists; first-admin bootstrap is closed');
    }

    const user = await conn.queryOne(`SELECT * FROM users WHERE email = ? FOR UPDATE`, [
      normalizedEmail,
    ]);
    if (!user) {
      throw new Error('User not found; register and verify the operator account first');
    }
    if (!user.is_active) {
      throw new Error('The operator account is inactive');
    }
    if (!user.email_verified_at) {
      throw new Error('The operator account must be email-verified before bootstrap');
    }

    const previousRole = user.role;
    const now = new Date();
    await conn.execute(`UPDATE users SET role = 'super_admin', updated_at = ? WHERE id = ?`, [
      now,
      user.id,
    ]);
    await audit(conn, {
      actorId: null,
      action: 'platform.super_admin_bootstrapped',
      targetType: 'user',
      targetId: user.id,
      metadata: {
        email: user.email,
        from_role: previousRole,
        to_role: 'super_admin',
      },
    });
    return { ...user, role: 'super_admin' };
  });
}

function parseArgs(argv) {
  let email = null;
  let confirm = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--email' && argv[i + 1]) {
      email = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--confirm') {
      confirm = true;
    }
  }
  return { email, confirm };
}

const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isMain) {
  const { email, confirm } = parseArgs(process.argv.slice(2));
  if (!confirm) {
    console.error('Refusing to run without --confirm');
    process.exit(2);
  }
  if (!email) {
    console.error('--email is required');
    process.exit(2);
  }
  if (!process.env.DATABASE_URL && !process.env.MYSQL_HOST) {
    console.error('DATABASE_URL or MYSQL_HOST must point at the intended database');
    process.exit(2);
  }
  const config = loadEnv();
  const db = createDatabase(config);
  provisionFirstSuperAdmin(db, email)
    .then(async (user) => {
      console.log(`Provisioned first Super Administrator: ${user.email}`);
      await db.close();
    })
    .catch(async (err) => {
      console.error(`Bootstrap refused: ${err.message}`);
      await db.close();
      process.exit(1);
    });
}
