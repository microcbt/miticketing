import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { createAccessToken, hashPassword, hashToken } from '../src/utils/crypto.js';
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

async function seedUser(db, testEnv, { email, username, role = 'participant', verified = true }) {
  const userId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const now = new Date();
  const hash = await hashPassword('StrongPassword!2026');
  await db.execute(
    `INSERT INTO users (id, email, password_hash, role, is_active, email_verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
    [userId, email, hash, role, verified ? now : null, now, now]
  );
  await db.execute(
    `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
     VALUES (?, ?, ?, ?, '[]', '[]', 'public', ?, ?)`,
    [crypto.randomUUID(), userId, username, username.toUpperCase(), now, now]
  );
  await db.execute(
    `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sessionId, userId, hashToken(crypto.randomUUID()), addDays(now, 7), now, now]
  );
  const token = createAccessToken(userId, role, {
    sessionId,
    secretKey: testEnv.secretKey,
    expiresInMinutes: 60,
    environment: 'test',
  });
  return { id: userId, email, username, role, token };
}

async function seedCommunity(db, ownerId, slug = 'adm-comm') {
  const orgId = crypto.randomUUID();
  const commId = crypto.randomUUID();
  const now = new Date();
  await db.execute(
    `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
     VALUES (?, ?, 'Adm Org', ?, 1, 1, ?, ?)`,
    [orgId, ownerId, `${slug}-org`, now, now]
  );
  await db.execute(
    `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
     VALUES (?, ?, 'Adm Community', ?, 1, 1, 'active', 'open', ?, ?)`,
    [commId, orgId, slug, now, now]
  );
  return commId;
}

async function addMember(db, communityId, userId, role = 'member') {
  const id = crypto.randomUUID();
  const now = new Date();
  await db.execute(
    `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
    [id, communityId, userId, role, now, now, now]
  );
  return id;
}

describe('M2d Admin Configuration, Point Ceilings/Rules, Recognition Definitions & Audit Logs API', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let superAdmin;
  let commAdmin;
  let member1;
  let communityId;
  let memberMembershipId;
  let adminMembershipId;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-m2d-admin-suite-only',
      BCRYPT_ROUNDS: '12',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    superAdmin = await seedUser(db, testEnv, {
      email: 'super@adm.test',
      username: 'super_adm',
      role: 'super_admin',
    });
    commAdmin = await seedUser(db, testEnv, {
      email: 'admin@adm.test',
      username: 'admin_adm',
    });
    member1 = await seedUser(db, testEnv, {
      email: 'mem@adm.test',
      username: 'mem_adm',
    });

    communityId = await seedCommunity(db, commAdmin.id);
    adminMembershipId = await addMember(db, communityId, commAdmin.id, 'admin');
    memberMembershipId = await addMember(db, communityId, member1.id, 'member');
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (db) await db.close();
  });

  it('manages categories, platform users/communities, point ceilings, point rules, and manual point adjustments', async () => {
    // Public categories list
    const catsPublic = await fetch(`${baseUrl}/api/v1/admin/categories`);
    assert.equal(catsPublic.status, 200);
    assert.equal((await catsPublic.json()).length, 13);

    // CommAdmin cannot create category -> 403
    const forbiddenCat = await fetch(`${baseUrl}/api/v1/admin/categories`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${commAdmin.token}`,
      },
      body: JSON.stringify({ slug: 'robotics', name: 'Robotics' }),
    });
    assert.equal(forbiddenCat.status, 403);

    // SuperAdmin creates & updates category
    const catRes = await fetch(`${baseUrl}/api/v1/admin/categories`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdmin.token}`,
      },
      body: JSON.stringify({ slug: 'robotics', name: 'Robotics', is_active: true }),
    });
    assert.equal(catRes.status, 201);
    const cat = await catRes.json();

    const patchCat = await fetch(`${baseUrl}/api/v1/admin/categories/${cat.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdmin.token}`,
      },
      body: JSON.stringify({ name: 'Robotics & AI', is_active: false }),
    });
    assert.equal(patchCat.status, 200);

    // Platform listings (SuperAdmin only)
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/admin/platform/users`, {
          headers: { Authorization: `Bearer ${commAdmin.token}` },
        })
      ).status,
      403
    );
    const platUsers = await fetch(`${baseUrl}/api/v1/admin/platform/users`, {
      headers: { Authorization: `Bearer ${superAdmin.token}` },
    });
    assert.equal(platUsers.status, 200);
    assert.ok((await platUsers.json()).length >= 3);

    const platComms = await fetch(`${baseUrl}/api/v1/admin/platform/communities`, {
      headers: { Authorization: `Bearer ${superAdmin.token}` },
    });
    assert.equal(platComms.status, 200);
    assert.equal((await platComms.json()).length, 1);

    // Point ceilings & point rules
    // Community rule before ceiling -> 422
    const noCeilRes = await fetch(`${baseUrl}/api/v1/admin/communities/${communityId}/point-rules`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${commAdmin.token}`,
      },
      body: JSON.stringify({ source_type: 'attendance', points: 15, is_active: true }),
    });
    assert.equal(noCeilRes.status, 422);

    // SuperAdmin sets ceiling = 25
    const ceilPut = await fetch(`${baseUrl}/api/v1/point-ceilings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdmin.token}`,
      },
      body: JSON.stringify({
        source_type: 'attendance',
        maximum_points: 25,
        reason: 'Platform cap for attendance',
      }),
    });
    assert.equal(ceilPut.status, 200);

    const ceilGet = await fetch(`${baseUrl}/api/v1/point-ceilings`, {
      headers: { Authorization: `Bearer ${member1.token}` },
    });
    assert.equal(ceilGet.status, 200);
    assert.equal((await ceilGet.json())[0].maximum_points, 25);

    // Exceeding ceiling -> 422
    const overCeil = await fetch(`${baseUrl}/api/v1/admin/communities/${communityId}/point-rules`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${commAdmin.token}`,
      },
      body: JSON.stringify({ source_type: 'attendance', points: 30, is_active: true }),
    });
    assert.equal(overCeil.status, 422);

    // Within ceiling -> 200
    const ruleOk = await fetch(`${baseUrl}/api/v1/admin/communities/${communityId}/point-rules`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${commAdmin.token}`,
      },
      body: JSON.stringify({ source_type: 'attendance', points: 20, is_active: true }),
    });
    assert.equal(ruleOk.status, 200);
    assert.equal((await ruleOk.json()).points, 20);

    // Manual point adjustment
    const zeroAdj = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/point-adjustments`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          target_user_id: member1.id,
          amount: 0,
          reason: 'Invalid zero',
        }),
      }
    );
    assert.equal(zeroAdj.status, 422);

    const adjRes = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/point-adjustments`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          target_user_id: member1.id,
          amount: 45,
          reason: 'Special volunteer award',
        }),
      }
    );
    assert.equal(adjRes.status, 200);
    assert.equal((await adjRes.json()).points, 45);
  });

  it('manages milestones, ranks, badges, achievement rules, definitions replacement, badge revocation, roles, and redacted audit logs', async () => {
    // Create milestone
    const msRes = await fetch(`${baseUrl}/api/v1/admin/communities/${communityId}/milestones`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${commAdmin.token}`,
      },
      body: JSON.stringify({
        name: 'First 100',
        slug: 'first-100',
        reward_points: 10,
        requirements: [{ metric: 'impact_points', operator: '>=', threshold: 100 }],
      }),
    });
    assert.equal(msRes.status, 201);
    const ms = await msRes.json();

    // Create badge
    const badgeRes = await fetch(`${baseUrl}/api/v1/admin/communities/${communityId}/badges`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${commAdmin.token}`,
      },
      body: JSON.stringify({
        name: 'Star Helper',
        slug: 'star-helper',
        category: 'service',
        requirements: { operator: '>=', metric: 'service_activities', value: 2 },
        reward_points: 15,
      }),
    });
    assert.equal(badgeRes.status, 201);
    const badge = await badgeRes.json();

    // Create rank referencing badge
    const rankRes = await fetch(`${baseUrl}/api/v1/admin/communities/${communityId}/ranks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${commAdmin.token}`,
      },
      body: JSON.stringify({
        name: 'Gold Helper',
        slug: 'gold-helper',
        minimum_points: 50,
        sort_order: 2,
        requirements: [{ requirement_type: 'badge', reference_id: badge.id, threshold: 1 }],
      }),
    });
    assert.equal(rankRes.status, 201);
    const rank = await rankRes.json();

    const rankPatch = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/ranks/${rank.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({ minimum_points: 60 }),
      }
    );
    assert.equal(rankPatch.status, 200);

    // Create achievement rule referencing badge
    const achRes = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/achievement-rules`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          name: 'Streak Hero',
          slug: 'streak-hero',
          condition_tree: {
            operator: 'Streak',
            metric: 'weekly_activity',
            value: 3,
            comparison: '>=',
          },
          reward_definition: { impact_points: 25, badge: 'star-helper' },
        }),
      }
    );
    assert.equal(achRes.status, 201);
    const ach = await achRes.json();

    // Definition GET & PUT
    const defGet = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/definitions/milestones/${ms.id}`,
      { headers: { Authorization: `Bearer ${commAdmin.token}` } }
    );
    assert.equal(defGet.status, 200);
    assert.equal((await defGet.json()).requirements[0].threshold, 100);

    const defPut = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/definitions/milestones/${ms.id}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          name: 'First 150',
          slug: 'first-100',
          reward_points: 20,
          requirements: [{ metric: 'impact_points', operator: '>=', threshold: 150 }],
        }),
      }
    );
    assert.equal(defPut.status, 200);
    assert.equal((await defPut.json()).requirements[0].threshold, 150);

    // Renaming badge slug while referenced by achievement rule -> 409
    const renameConflict = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/definitions/badges/${badge.id}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          name: 'Star Helper',
          slug: 'star-helper-v2',
          category: 'service',
          requirements: { operator: '>=', metric: 'service_activities', value: 2 },
          reward_points: 15,
        }),
      }
    );
    assert.equal(renameConflict.status, 409);

    // Toggle achievement rule
    const achPatch = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/achievement-rules/${ach.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({ is_active: false }),
      }
    );
    assert.equal(achPatch.status, 200);
    assert.equal((await achPatch.json()).is_active, false);

    // Badge award & revoke
    const awardId = crypto.randomUUID();
    const now = new Date();
    await db.execute(
      `INSERT INTO badge_awards
         (id, badge_id, user_id, idempotency_key, awarded_at, created_at, updated_at)
       VALUES (?, ?, ?, 'adm-award-1', ?, ?, ?)`,
      [awardId, badge.id, member1.id, now, now, now]
    );
    const awardsList = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/badge-awards`,
      { headers: { Authorization: `Bearer ${commAdmin.token}` } }
    );
    assert.equal(awardsList.status, 200);
    assert.equal((await awardsList.json()).length, 1);

    const revokeRes = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/badge-awards/${awardId}/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({ reason: 'Awarded in error' }),
      }
    );
    assert.equal(revokeRes.status, 204);

    // Double revoke -> 409
    const doubleRevoke = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/badge-awards/${awardId}/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({ reason: 'Already revoked' }),
      }
    );
    assert.equal(doubleRevoke.status, 409);

    // Membership role management
    const rolePromote = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/memberships/${memberMembershipId}/role`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({ role: 'organizer', reason: 'Trusted event helper' }),
      }
    );
    assert.equal(rolePromote.status, 200);
    assert.equal((await rolePromote.json()).role, 'organizer');

    // Community admin cannot demote last admin (or self) -> 403
    const selfDemote = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/memberships/${adminMembershipId}/role`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({ role: 'member', reason: 'Stepping down' }),
      }
    );
    assert.equal(selfDemote.status, 403);

    // Audit log query + secret metadata redaction
    await db.execute(
      `INSERT INTO audit_logs (id, actor_id, community_id, action, target_type, target_id, metadata_json, occurred_at)
       VALUES (?, ?, ?, 'secret.probe', 'user', ?, ?, ?)`,
      [
        crypto.randomUUID(),
        commAdmin.id,
        communityId,
        member1.id,
        JSON.stringify({ password: 'leaked', nested: { access_token: 'tok123', safe: 'ok' } }),
        new Date(),
      ]
    );

    const auditRes = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/audit-logs?action=secret.probe`,
      { headers: { Authorization: `Bearer ${commAdmin.token}` } }
    );
    assert.equal(auditRes.status, 200);
    const logs = await auditRes.json();
    assert.equal(logs.length, 1);
    assert.equal(logs[0].metadata.password, '[REDACTED]');
    assert.equal(logs[0].metadata.nested.access_token, '[REDACTED]');
    assert.equal(logs[0].metadata.nested.safe, 'ok');
  });
});
