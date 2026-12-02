import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { createRateLimiters } from '../src/middleware/rateLimit.middleware.js';
import { createAccessToken, hashToken } from '../src/utils/crypto.js';
import { addDays } from '../src/utils/datetime.js';

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function createUser(
  db,
  testEnv,
  { email, username, displayName, role = 'participant', visibility = 'public', verified = true }
) {
  const userId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const now = new Date();
  await db.execute(
    `INSERT INTO users (id, email, role, is_active, email_verified_at, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?, ?)`,
    [userId, email, role, verified ? now : null, now, now]
  );
  await db.execute(
    `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
     VALUES (?, ?, ?, ?, '[]', '[]', ?, ?, ?)`,
    [crypto.randomUUID(), userId, username, displayName, visibility, now, now]
  );
  await db.execute(
    `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sessionId, userId, hashToken(crypto.randomUUID()), addDays(now, 7), now, now]
  );
  const token = createAccessToken(userId, role, {
    sessionId,
    secretKey: testEnv.secretKey,
    expiresInMinutes: 30,
    environment: 'test',
  });
  return { userId, sessionId, token };
}

describe('M2a Governance, Global Search & Personal Archive API', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-governance-suite-only',
      CORS_ORIGINS: 'http://localhost:5173',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv, rateLimiters: createRateLimiters(testEnv) });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (db) await db.close();
  });

  it('enforces Super Admin platform governance moderation, admin guards, and history', async () => {
    const superAdmin = await createUser(db, testEnv, {
      email: 'gov-sa@example.com',
      username: 'govsa',
      displayName: 'Gov SuperAdmin',
      role: 'super_admin',
    });
    const commAdmin = await createUser(db, testEnv, {
      email: 'gov-admin@example.com',
      username: 'govadmin',
      displayName: 'Gov CommAdmin',
    });
    const regularUser = await createUser(db, testEnv, {
      email: 'gov-user@example.com',
      username: 'govuser',
      displayName: 'Gov User',
    });

    // Regular user gets 403 on governance endpoints
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/admin/platform/governance/user`, {
      headers: { Authorization: `Bearer ${regularUser.token}` },
    });
    assert.equal(forbiddenRes.status, 403);

    const now = new Date();
    const orgId = crypto.randomUUID();
    const commId = crypto.randomUUID();
    const adminMemId = crypto.randomUUID();
    const userMemId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Gov Org', 'gov-org', 1, 1, ?, ?)`,
      [orgId, commAdmin.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Gov Comm', 'gov-comm', 1, 1, 'active', 'open', ?, ?)`,
      [commId, orgId, now, now]
    );
    await db.execute(
      `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'admin', 'active', ?, ?, ?)`,
      [adminMemId, commId, commAdmin.userId, now, now, now]
    );
    await db.execute(
      `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'member', 'active', ?, ?, ?)`,
      [userMemId, commId, regularUser.userId, now, now, now]
    );

    // Suspending the sole verified admin of an active community returns 409
    const suspAdmin409 = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/user/${commAdmin.userId}/moderation`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdmin.token}`,
        },
        body: JSON.stringify({ suspended: true, reason: 'Policy violation' }),
      }
    );
    assert.equal(suspAdmin409.status, 409);

    // Promote regularUser to admin, then suspend commAdmin -> succeeds & revokes sessions
    const promoteRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${commId}/administrators`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdmin.token}`,
        },
        body: JSON.stringify({ user_id: regularUser.userId, reason: 'Backup admin' }),
      }
    );
    assert.equal(promoteRes.status, 200);
    assert.equal((await promoteRes.json()).role, 'admin');

    const suspAdminOk = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/user/${commAdmin.userId}/moderation`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdmin.token}`,
        },
        body: JSON.stringify({ suspended: true, reason: 'Confirmed violation' }),
      }
    );
    assert.equal(suspAdminOk.status, 200);
    assert.equal((await suspAdminOk.json()).suspended, true);

    // Suspended user's session is revoked -> /auth/me returns 401
    const meSuspended = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${commAdmin.token}` },
    });
    assert.equal(meSuspended.status, 401);

    // Inspect target & governance directory & history
    const dirRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/user?suspended=true`,
      { headers: { Authorization: `Bearer ${superAdmin.token}` } }
    );
    assert.equal(dirRes.status, 200);
    const dirBody = await dirRes.json();
    assert.equal(dirBody.some((u) => u.id === commAdmin.userId), true);

    const inspectRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${commId}`,
      { headers: { Authorization: `Bearer ${superAdmin.token}` } }
    );
    assert.equal(inspectRes.status, 200);
    const inspectBody = await inspectRes.json();
    assert.equal(inspectBody.active_admin_count, 2);
    assert.equal(inspectBody.memberships.length, 2);

    const histRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/history?target_id=${commId}`,
      { headers: { Authorization: `Bearer ${superAdmin.token}` } }
    );
    assert.equal(histRes.status, 200);
    assert.ok((await histRes.json()).length >= 1);
  });

  it('filters global search by community membership & profile visibility', async () => {
    const member = await createUser(db, testEnv, {
      email: 'search-mem@example.com',
      username: 'searchmem',
      displayName: 'Search Member',
    });
    const outsider = await createUser(db, testEnv, {
      email: 'search-out@example.com',
      username: 'searchout',
      displayName: 'Search Outsider',
    });
    const hiddenProfile = await createUser(db, testEnv, {
      email: 'search-priv@example.com',
      username: 'searchpriv',
      displayName: 'Alpha Hidden',
      visibility: 'private',
    });

    const now = new Date();
    const orgId = crypto.randomUUID();
    const pubCommId = crypto.randomUUID();
    const privCommId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Search Org', 'search-org', 1, 1, ?, ?)`,
      [orgId, member.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Alpha Public Community', 'alpha-pub-comm', 1, 1, 'active', 'open', ?, ?)`,
      [pubCommId, orgId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Alpha Private Community', 'alpha-priv-comm', 0, 1, 'active', 'invite_only', ?, ?)`,
      [privCommId, orgId, now, now]
    );
    await db.execute(
      `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'organizer', 'active', ?, ?, ?)`,
      [crypto.randomUUID(), privCommId, member.userId, now, now, now]
    );

    const futStart = new Date(now.getTime() + 24 * 3600 * 1000);
    const futEnd = new Date(now.getTime() + 48 * 3600 * 1000);
    await db.execute(
      `INSERT INTO events (id, community_id, organizer_id, title, slug, description, category, tags, starts_at, ends_at, location_type, status, required_verification_methods, peer_eligibility_statuses, created_at, updated_at)
       VALUES (?, ?, ?, 'Alpha Public Summit', 'alpha-pub-evt', 'Desc', 'technology', '[]', ?, ?, 'online', 'published', '[]', '[]', ?, ?)`,
      [crypto.randomUUID(), pubCommId, member.userId, futStart, futEnd, now, now]
    );
    await db.execute(
      `INSERT INTO events (id, community_id, organizer_id, title, slug, description, category, tags, starts_at, ends_at, location_type, status, required_verification_methods, peer_eligibility_statuses, created_at, updated_at)
       VALUES (?, ?, ?, 'Alpha Secret Summit', 'alpha-priv-evt', 'Desc', 'technology', '[]', ?, ?, 'online', 'published', '[]', '[]', ?, ?)`,
      [crypto.randomUUID(), privCommId, member.userId, futStart, futEnd, now, now]
    );
    await db.execute(
      `INSERT INTO tasks (id, community_id, created_by_id, title, description, attachments, task_config, required_evidence_types, is_active, is_suspended, created_at, updated_at)
       VALUES (?, ?, ?, 'Alpha Task', 'Task desc', '[]', '{}', '[]', 1, 0, ?, ?)`,
      [crypto.randomUUID(), privCommId, member.userId, now, now]
    );

    // Outsider sees only public event & public community, not private event/task or private profile
    const outRes = await fetch(`${baseUrl}/api/v1/search?q=Alpha`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(outRes.status, 200);
    const outBody = await outRes.json();
    assert.equal(outBody.events.length, 1);
    assert.equal(outBody.events[0].title, 'Alpha Public Summit');
    assert.equal(outBody.communities.length, 1);
    assert.equal(outBody.tasks.length, 0);
    assert.equal(outBody.members.some((m) => m.id === hiddenProfile.userId), false);

    // Member of private community sees both events and the private community task
    const memRes = await fetch(`${baseUrl}/api/v1/search?q=Alpha`, {
      headers: { Authorization: `Bearer ${member.token}` },
    });
    assert.equal(memRes.status, 200);
    const memBody = await memRes.json();
    assert.equal(memBody.events.length, 2);
    assert.equal(memBody.tasks.length, 1);
  });

  it('supports personal archive eligibility checks, archiving, and unarchiving', async () => {
    const user = await createUser(db, testEnv, {
      email: 'arch@example.com',
      username: 'archuser',
      displayName: 'Archive User',
    });
    const other = await createUser(db, testEnv, {
      email: 'arch-other@example.com',
      username: 'archother',
      displayName: 'Other User',
    });

    const now = new Date();
    const notifId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO notifications (id, user_id, notification_type, title, message, payload, created_at, updated_at)
       VALUES (?, ?, 'info', 'Welcome', 'Hello', '{}', ?, ?)`,
      [notifId, user.userId, now, now]
    );

    const orgId = crypto.randomUUID();
    const commId = crypto.randomUUID();
    const taskId = crypto.randomUUID();
    const assignPendingId = crypto.randomUUID();
    const assignVerifiedId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Arch Org', 'arch-org', 1, 1, ?, ?)`,
      [orgId, user.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Arch Comm', 'arch-comm', 1, 1, 'active', 'open', ?, ?)`,
      [commId, orgId, now, now]
    );
    await db.execute(
      `INSERT INTO tasks (id, community_id, created_by_id, title, description, attachments, task_config, required_evidence_types, is_active, is_suspended, created_at, updated_at)
       VALUES (?, ?, ?, 'Arch Task', 'Desc', '[]', '{}', '[]', 1, 0, ?, ?)`,
      [taskId, commId, user.userId, now, now]
    );
    await db.execute(
      `INSERT INTO task_assignments (id, task_id, assignee_id, assigned_by_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'assigned', ?, ?)`,
      [assignPendingId, taskId, user.userId, user.userId, now, now]
    );
    await db.execute(
      `INSERT INTO task_assignments (id, task_id, assignee_id, assigned_by_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'verified', ?, ?)`,
      [assignVerifiedId, taskId, other.userId, user.userId, now, now]
    );

    // Notification is eligible and archivable
    const archNotif = await fetch(`${baseUrl}/api/v1/me/archive/notification/${notifId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.equal(archNotif.status, 204);

    // Other user cannot archive user's notification -> 404
    const idorArch = await fetch(`${baseUrl}/api/v1/me/archive/notification/${notifId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${other.token}` },
    });
    assert.equal(idorArch.status, 404);

    // Incomplete task assignment cannot be archived -> 409
    const ineligTask = await fetch(`${baseUrl}/api/v1/me/archive/task/${assignPendingId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.equal(ineligTask.status, 409);

    // Verified task assignment CAN be archived by assignee
    const okTask = await fetch(`${baseUrl}/api/v1/me/archive/task/${assignVerifiedId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${other.token}` },
    });
    assert.equal(okTask.status, 204);

    // List personal items & archive list
    const itemsRes = await fetch(`${baseUrl}/api/v1/me/personal-items/notification`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.equal(itemsRes.status, 200);
    const itemsBody = await itemsRes.json();
    assert.equal(itemsBody.length, 1);
    assert.equal(itemsBody[0].archived, true);

    const archList = await fetch(`${baseUrl}/api/v1/me/archive`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.equal(archList.status, 200);
    assert.deepEqual(await archList.json(), [{ item_type: 'notification', item_id: notifId }]);

    // Unarchive
    const unarch = await fetch(`${baseUrl}/api/v1/me/archive/notification/${notifId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.equal(unarch.status, 204);

    const archListAfter = await fetch(`${baseUrl}/api/v1/me/archive`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.deepEqual(await archListAfter.json(), []);
  });
});
