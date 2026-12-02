import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { createAccessToken, hashPassword, hashToken } from '../src/utils/crypto.js';
import { addDays, addHours } from '../src/utils/datetime.js';

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function seedUser(db, testEnv, { email, username, role = 'participant' }) {
  const userId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const now = new Date();
  const hash = await hashPassword('StrongPassword!2026');
  await db.execute(
    `INSERT INTO users (id, email, password_hash, role, is_active, email_verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
    [userId, email, hash, role, now, now, now]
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

async function seedCommunity(db, ownerId, slug = 'eng-comm') {
  const orgId = crypto.randomUUID();
  const commId = crypto.randomUUID();
  const now = new Date();
  await db.execute(
    `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
     VALUES (?, ?, 'Eng Org', ?, 1, 1, ?, ?)`,
    [orgId, ownerId, `${slug}-org`, now, now]
  );
  await db.execute(
    `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
     VALUES (?, ?, 'Eng Community', ?, 1, 1, 'active', 'open', ?, ?)`,
    [commId, orgId, slug, now, now]
  );
  return commId;
}

async function addMember(db, communityId, userId, role = 'member') {
  const now = new Date();
  await db.execute(
    `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
    [crypto.randomUUID(), communityId, userId, role, now, now, now]
  );
}

describe('M2d Engagement (Cycles, Contributions, Activities, Bands) & Opportunities API', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let superAdmin;
  let commAdmin;
  let organizer;
  let member;
  let outsider;
  let communityId;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-m2d-engagement-suite',
      BCRYPT_ROUNDS: '12',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    superAdmin = await seedUser(db, testEnv, {
      email: 'super@eng.test',
      username: 'super_eng',
      role: 'super_admin',
    });
    commAdmin = await seedUser(db, testEnv, {
      email: 'admin@eng.test',
      username: 'admin_eng',
    });
    organizer = await seedUser(db, testEnv, {
      email: 'org@eng.test',
      username: 'org_eng',
    });
    member = await seedUser(db, testEnv, {
      email: 'member@eng.test',
      username: 'member_eng',
    });
    outsider = await seedUser(db, testEnv, {
      email: 'outsider@eng.test',
      username: 'outsider_eng',
    });

    communityId = await seedCommunity(db, commAdmin.id);
    await addMember(db, communityId, commAdmin.id, 'admin');
    await addMember(db, communityId, organizer.id, 'organizer');
    await addMember(db, communityId, member.id, 'member');

    // Add service_activity global point rule (seed has volunteer_activity & leadership_activity)
    const now = new Date();
    await db.execute(
      `INSERT INTO point_rules (id, community_id, source_type, points, is_active, created_at, updated_at)
       VALUES (?, NULL, 'service_activity', 12, 1, ?, ?)`,
      [crypto.randomUUID(), now, now]
    );
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (db) await db.close();
  });

  it('restricts cycle creation/update to SuperAdmin, enforces cycle caps, and blocks self-verification (403)', async () => {
    // Community admin cannot create cycle -> 403
    const forbiddenCycle = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/cycles`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({ name: 'Q1 Cycle', points_cap: 12 }),
      }
    );
    assert.equal(forbiddenCycle.status, 403);

    // SuperAdmin creates cycle with points_cap = 12
    const cycleRes = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/cycles`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdmin.token}`,
        },
        body: JSON.stringify({ name: 'Q1 Cycle', points_cap: 12 }),
      }
    );
    assert.equal(cycleRes.status, 201);
    const cycle = await cycleRes.json();
    assert.equal(cycle.points_cap, 12);

    // Member lists cycles
    const listCycles = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/cycles`,
      { headers: { Authorization: `Bearer ${member.token}` } }
    );
    assert.equal(listCycles.status, 200);
    assert.equal((await listCycles.json()).length, 1);

    // Band administration + overlap conflict
    const bandRes = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/contribution-bands`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          currency: 'NGN',
          minimum_amount: 1000,
          maximum_amount: 5000,
          points: 8,
          is_active: true,
        }),
      }
    );
    assert.equal(bandRes.status, 201);

    const overlapRes = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/contribution-bands`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          currency: 'NGN',
          minimum_amount: 4000,
          maximum_amount: 8000,
          points: 10,
          is_active: true,
        }),
      }
    );
    assert.equal(overlapRes.status, 409);

    // Organizer submits a contribution and tries to self-verify -> 403
    const orgContribRes = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/contributions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({
          submission_key: crypto.randomUUID(),
          cycle_id: cycle.id,
          contribution_type: 'monetary',
          amount: 2500,
          currency: 'NGN',
          purpose: 'Venue sponsorship',
          occurred_at: new Date().toISOString(),
        }),
      }
    );
    assert.equal(orgContribRes.status, 201);
    const orgContrib = await orgContribRes.json();

    const selfVerifyContrib = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/contributions/${orgContrib.id}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({ approve: true }),
      }
    );
    assert.equal(selfVerifyContrib.status, 403);

    // Member submits two monetary contributions of 2500 NGN (band = 8 pts each, cap = 12 pts)
    const c1Res = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/contributions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${member.token}`,
        },
        body: JSON.stringify({
          submission_key: crypto.randomUUID(),
          cycle_id: cycle.id,
          contribution_type: 'monetary',
          amount: 2500,
          currency: 'NGN',
          purpose: 'First donation',
          occurred_at: new Date().toISOString(),
        }),
      }
    );
    const c1 = await c1Res.json();

    const c2Res = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/contributions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${member.token}`,
        },
        body: JSON.stringify({
          submission_key: crypto.randomUUID(),
          cycle_id: cycle.id,
          contribution_type: 'monetary',
          amount: 2500,
          currency: 'NGN',
          purpose: 'Second donation',
          occurred_at: new Date().toISOString(),
        }),
      }
    );
    const c2 = await c2Res.json();

    // Organizer verifies both
    const v1 = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/contributions/${c1.id}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({ approve: true }),
      }
    );
    assert.equal(v1.status, 200);
    assert.equal((await v1.json()).status, 'verified');

    const v2 = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/contributions/${c2.id}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({ approve: true }),
      }
    );
    assert.equal(v2.status, 200);

    // Total contribution points awarded to member in cycle capped at 12 (8 + 4)
    const txSum = await db.queryOne(
      `SELECT COALESCE(SUM(points), 0) AS total
       FROM impact_transactions
       WHERE user_id = ? AND community_id = ? AND source_type = 'contribution'`,
      [member.id, communityId]
    );
    assert.equal(txSum.total, 12);

    // Activity submission & self-verification block
    const actKey = crypto.randomUUID();
    const actRes = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/activities`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({
          submission_key: actKey,
          activity_type: 'mentoring',
          dimension: 'leadership',
          description: 'Led new member onboarding',
          occurred_at: new Date().toISOString(),
        }),
      }
    );
    assert.equal(actRes.status, 201);
    const act = await actRes.json();

    // Idempotent replay returns same id
    const actReplay = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/activities`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({
          submission_key: actKey,
          activity_type: 'mentoring',
          dimension: 'leadership',
          description: 'Led new member onboarding',
          occurred_at: new Date().toISOString(),
        }),
      }
    );
    assert.equal((await actReplay.json()).id, act.id);

    // Self-verification blocked -> 403
    const selfVerifyAct = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/activities/${act.id}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({ approve: true }),
      }
    );
    assert.equal(selfVerifyAct.status, 403);

    // Admin verifies organizer's activity -> 30 leadership_activity points
    const adminVerifyAct = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/engagement/activities/${act.id}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({ approve: true }),
      }
    );
    assert.equal(adminVerifyAct.status, 200);
    assert.equal((await adminVerifyAct.json()).status, 'verified');
  });

  it('handles opportunities create, update draft, publish, discover, join, complete, and verify', async () => {
    const startsAt = addHours(new Date(), 2).toISOString();
    const endsAt = addHours(new Date(), 6).toISOString();

    const createRes = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/activity-opportunities`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          title: 'Community Cleanup Drive',
          description: 'Help clean the local park and sort recyclables',
          activity_type: 'cleanup',
          dimension: 'service',
          starts_at: startsAt,
          ends_at: endsAt,
          location: 'Central Park',
          capacity: 1,
          members_only: true,
        }),
      }
    );
    assert.equal(createRes.status, 201);
    const opp = await createRes.json();
    assert.equal(opp.status, 'draft');

    // Edit draft
    const patchRes = await fetch(`${baseUrl}/api/v1/activity-opportunities/${opp.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${commAdmin.token}`,
      },
      body: JSON.stringify({ location: 'Freedom Park' }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal((await patchRes.json()).location, 'Freedom Park');

    // Publish
    const pubRes = await fetch(`${baseUrl}/api/v1/activity-opportunities/${opp.id}/publish`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${commAdmin.token}` },
    });
    assert.equal(pubRes.status, 200);
    assert.equal((await pubRes.json()).status, 'published');

    // Outsider cannot see members_only opportunity
    const outsiderDetail = await fetch(`${baseUrl}/api/v1/activity-opportunities/${opp.id}`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(outsiderDetail.status, 404);

    // Member joins (capacity = 1)
    const joinRes = await fetch(`${baseUrl}/api/v1/activity-opportunities/${opp.id}/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member.token}` },
    });
    assert.equal(joinRes.status, 201);
    const reg = await joinRes.json();
    assert.equal(reg.status, 'registered');

    // Second member hits capacity -> 409
    const capRes = await fetch(`${baseUrl}/api/v1/activity-opportunities/${opp.id}/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(capRes.status, 409);

    // Member checks registration & marks complete
    const myReg = await fetch(
      `${baseUrl}/api/v1/activity-opportunities/${opp.id}/registration/me`,
      { headers: { Authorization: `Bearer ${member.token}` } }
    );
    assert.equal(myReg.status, 200);
    assert.equal((await myReg.json()).id, reg.id);

    const compRes = await fetch(`${baseUrl}/api/v1/activity-opportunities/${opp.id}/complete`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member.token}` },
    });
    assert.equal(compRes.status, 200);
    assert.equal((await compRes.json()).status, 'completed');

    // Admin verifies registration -> awards service_activity points (12)
    const verifyRes = await fetch(
      `${baseUrl}/api/v1/activity-opportunities/${opp.id}/registrations/${reg.id}/verify?approve=true`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${commAdmin.token}` },
      }
    );
    assert.equal(verifyRes.status, 200);
    assert.equal((await verifyRes.json()).status, 'verified');

    const svcTx = await db.queryOne(
      `SELECT points FROM impact_transactions WHERE user_id = ? AND source_type = 'service_activity'`,
      [member.id]
    );
    assert.equal(svcTx.points, 12);

    // Admin lists registrations
    const regsList = await fetch(
      `${baseUrl}/api/v1/activity-opportunities/${opp.id}/registrations`,
      { headers: { Authorization: `Bearer ${commAdmin.token}` } }
    );
    assert.equal(regsList.status, 200);
    assert.equal((await regsList.json()).length, 1);
  });
});
