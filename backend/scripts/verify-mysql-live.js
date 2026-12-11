import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { createRateLimiters, closeRateLimiters } from '../src/middleware/rateLimit.middleware.js';
import { createAccessToken, hashToken } from '../src/utils/crypto.js';
import { addDays, addHours } from '../src/utils/datetime.js';

async function startServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

export async function verifyMysqlLive() {
  const config = loadEnv({
    ...process.env,
    ENVIRONMENT: 'test',
    DB_CLIENT: 'mysql',
    SECRET_KEY: process.env.SECRET_KEY || 'mysql-live-ci-verification-secret-key-2026',
    CORS_ORIGINS: 'http://localhost:5173',
  });
  assert.equal(config.dbClient, 'mysql');

  const db = createDatabase(config);
  const limiters = createRateLimiters(config);
  const app = await createApp({ db, env: config, rateLimiters: limiters });
  const { server, baseUrl } = await startServer(app);

  const suffix = crypto.randomUUID().slice(0, 8);
  const createdIds = { users: [], orgId: null, communityId: null, eventId: null };

  try {
    // 1. Health readiness against real MySQL 8.4
    const readyRes = await fetch(`${baseUrl}/health`);
    assert.equal(readyRes.status, 200);
    const readyBody = await readyRes.json();
    assert.equal(readyBody.database, 'ok');

    // 2. Savepoint rollback verification on InnoDB
    const tempEmail = `sp-${suffix}@example.com`;
    await db.transaction(async (conn) => {
      await assert.rejects(async () => {
        await conn.savepoint('sp_mysql_check', async (spConn) => {
          const now = new Date();
          await spConn.execute(
            `INSERT INTO users (id, email, role, is_active, created_at, updated_at)
             VALUES (?, ?, 'participant', 1, ?, ?)`,
            [crypto.randomUUID(), tempEmail, now, now]
          );
          throw new Error('intentional_savepoint_rollback');
        });
      }, /intentional_savepoint_rollback/);
    });
    const rolledBack = await db.queryOne(`SELECT id FROM users WHERE email = ?`, [tempEmail]);
    assert.equal(rolledBack, null);

    // 3. Provision Super Admin, Ops Admin candidate, and Buyer
    const now = new Date();
    const makeUser = async (role, label) => {
      const userId = crypto.randomUUID();
      const sessionId = crypto.randomUUID();
      createdIds.users.push(userId);
      await db.execute(
        `INSERT INTO users (id, email, role, is_active, email_verified_at, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?)`,
        [userId, `${label}-${suffix}@example.com`, role, now, now, now]
      );
      await db.execute(
        `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
         VALUES (?, ?, ?, ?, '[]', '[]', 'public', ?, ?)`,
        [crypto.randomUUID(), userId, `${label}_${suffix}`.replace(/-/g, '_'), `CI ${label}`, now, now]
      );
      await db.execute(
        `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [sessionId, userId, hashToken(crypto.randomUUID()), addDays(now, 7), now, now]
      );
      const token = createAccessToken(userId, role, {
        sessionId,
        secretKey: config.secretKey,
        expiresInMinutes: 30,
        environment: 'test',
      });
      return { userId, token };
    };

    const superAdmin = await makeUser('super_admin', 'sa');
    const opsUser = await makeUser('participant', 'ops');
    const organiser = await makeUser('participant', 'org');
    const buyer = await makeUser('participant', 'buyer');

    // 4. Grant ops_admin + verify governance history LIKE ... ESCAPE '!' query on MySQL 8.4
    const grantRes = await fetch(`${baseUrl}/api/v1/admin/platform/users/${opsUser.userId}/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdmin.token}`,
      },
      body: JSON.stringify({ role: 'ops_admin', reason: 'CI MySQL verification grant' }),
    });
    assert.equal(grantRes.status, 200);

    const histRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/history?target_id=${opsUser.userId}`,
      { headers: { Authorization: `Bearer ${superAdmin.token}` } }
    );
    assert.equal(histRes.status, 200);
    const histItems = await histRes.json();
    assert.ok(histItems.some((item) => item.action === 'platform role granted'));

    // 5. Organiser profile JSON + Event + FOR UPDATE booking + MySQL SQL aggregates
    const orgId = crypto.randomUUID();
    const communityId = crypto.randomUUID();
    createdIds.orgId = orgId;
    createdIds.communityId = communityId;
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 1, ?, ?)`,
      [orgId, organiser.userId, `Org ${suffix}`, `org-${suffix}`, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 1, 'active', 'open', ?, ?)`,
      [communityId, orgId, `Comm ${suffix}`, `comm-${suffix}`, now, now]
    );
    await db.execute(
      `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'admin', 'active', ?, ?, ?)`,
      [crypto.randomUUID(), communityId, organiser.userId, now, now, now]
    );

    const profRes = await fetch(`${baseUrl}/api/v1/profiles/organiser/me`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organiser.token}`,
      },
      body: JSON.stringify({
        organisation_name: `CI Org ${suffix}`,
        website_url: 'https://example.org',
        social_links: { twitter: 'https://x.com/miticketing' },
      }),
    });
    assert.equal(profRes.status, 200);

    const startsAt = addHours(now, 24).toISOString();
    const endsAt = addHours(now, 27).toISOString();
    const evRes = await fetch(`${baseUrl}/api/v1/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organiser.token}`,
      },
      body: JSON.stringify({
        community_id: communityId,
        title: `MySQL Event ${suffix}`,
        description: 'Live MySQL 8.4 verification event',
        category: 'technology',
        starts_at: startsAt,
        ends_at: endsAt,
        location_type: 'online',
        online_url: 'https://example.org/meet',
      }),
    });
    assert.equal(evRes.status, 201);
    const ev = await evRes.json();
    createdIds.eventId = ev.id;

    const pubRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/publish`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organiser.token}` },
    });
    assert.equal(pubRes.status, 200);

    const ttRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/ticket-types`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organiser.token}`,
      },
      body: JSON.stringify({ name: 'Free Pass', price: 0, currency: 'NGN', quantity: 10 }),
    });
    assert.equal(ttRes.status, 201);
    const tt = await ttRes.json();

    const orderRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: tt.id,
        quantity: 1,
        idempotency_key: `ci-${suffix}-order-0001`,
      }),
    });
    assert.equal(orderRes.status, 201);

    const bookingsRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/bookings`, {
      headers: { Authorization: `Bearer ${organiser.token}` },
    });
    assert.equal(bookingsRes.status, 200);
    const bookingsBody = await bookingsRes.json();
    assert.equal(bookingsBody.event.title, `MySQL Event ${suffix}`);
    assert.equal(bookingsBody.summary.total_bookings, 1);
    assert.equal(bookingsBody.summary.confirmed_count, 1);
  } finally {
    try {
      if (createdIds.communityId) {
        await db.execute(`DELETE FROM audit_logs WHERE community_id = ?`, [createdIds.communityId]);
        await db.execute(`DELETE FROM communities WHERE id = ?`, [createdIds.communityId]);
      }
      if (createdIds.orgId) {
        await db.execute(`DELETE FROM organizations WHERE id = ?`, [createdIds.orgId]);
      }
      for (const uid of createdIds.users) {
        await db.execute(`DELETE FROM audit_logs WHERE actor_id = ? OR target_id = ?`, [uid, uid]);
        await db.execute(`DELETE FROM users WHERE id = ?`, [uid]);
      }
    } catch {
      // ignore cleanup failures
    }
    await new Promise((resolve) => server.close(resolve));
    await closeRateLimiters(limiters);
    await db.close();
  }
}

const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isMain) {
  verifyMysqlLive()
    .then(() => {
      console.log('MySQL 8.4 live API, FOR UPDATE, savepoint, ops_admin, and aggregate verification passed.');
    })
    .catch((err) => {
      console.error('MySQL 8.4 live verification failed:', err);
      process.exit(1);
    });
}
