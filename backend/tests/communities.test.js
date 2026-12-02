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
  return { userId, token };
}

describe('M2a Communities & Membership Management API', () => {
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
      SECRET_KEY: 'test-secret-key-for-communities-suite-only',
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

  it('supports community application draft->submit, org-scoped creation, discover LIKE escaping, and analytics', async () => {
    const unverified = await createUser(db, testEnv, {
      email: 'unverified@example.com',
      username: 'unver',
      displayName: 'Unverified',
      verified: false,
    });
    const founder = await createUser(db, testEnv, {
      email: 'founder@example.com',
      username: 'founder',
      displayName: 'Founder User',
    });
    const superAdmin = await createUser(db, testEnv, {
      email: 'sa@example.com',
      username: 'superadmin',
      displayName: 'Super Admin',
      role: 'super_admin',
    });

    // Unverified user cannot create community
    const unvRes = await fetch(`${baseUrl}/api/v1/communities`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${unverified.token}`,
      },
      body: JSON.stringify({ name: 'Blocked Comm', slug: 'blocked-comm' }),
    });
    assert.equal(unvRes.status, 403);

    // Create draft application then submit for review
    const draftRes = await fetch(`${baseUrl}/api/v1/communities`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${founder.token}`,
      },
      body: JSON.stringify({
        name: 'Youth Builders',
        slug: 'youth-builders',
        membership_access: 'request_to_join',
        submit_for_review: false,
      }),
    });
    assert.equal(draftRes.status, 201);
    const draftBody = await draftRes.json();
    assert.equal(draftBody.lifecycle_status, 'draft');
    assert.equal(draftBody.is_active, false);

    const submitRes = await fetch(
      `${baseUrl}/api/v1/communities/${draftBody.id}/application/submit`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${founder.token}` },
      }
    );
    assert.equal(submitRes.status, 200);
    const submitted = await submitRes.json();
    assert.equal(submitted.lifecycle_status, 'pending_review');

    // Approve via governance review
    const approveRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${draftBody.id}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdmin.token}`,
        },
        body: JSON.stringify({ approve: true, reason: 'Verified community application' }),
      }
    );
    assert.equal(approveRes.status, 200);
    const approved = await approveRes.json();
    assert.equal(approved.lifecycle_status, 'active');
    assert.equal(approved.is_active, true);

    // Org-scoped direct creation by founder
    const directRes = await fetch(`${baseUrl}/api/v1/communities`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${founder.token}`,
      },
      body: JSON.stringify({
        name: 'Youth Builders Chapter 2',
        slug: 'youth-builders-ch2',
        organization_id: draftBody.organization_id,
        membership_access: 'open',
      }),
    });
    assert.equal(directRes.status, 201);
    const directBody = await directRes.json();
    assert.equal(directBody.lifecycle_status, 'active');
    assert.equal(directBody.is_active, true);

    // Discover communities & LIKE wildcard escaping ('%' should not match 'Youth Builders')
    const discAll = await fetch(`${baseUrl}/api/v1/communities/discover?q=Youth`, {
      headers: { Authorization: `Bearer ${founder.token}` },
    });
    assert.equal(discAll.status, 200);
    assert.equal((await discAll.json()).length, 2);

    const discWildcard = await fetch(`${baseUrl}/api/v1/communities/discover?q=%25`, {
      headers: { Authorization: `Bearer ${founder.token}` },
    });
    assert.equal(discWildcard.status, 200);
    assert.equal((await discWildcard.json()).length, 0);

    // PATCH community rejects unknown fields (422) and updates valid fields
    const badPatch = await fetch(`${baseUrl}/api/v1/communities/${draftBody.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${founder.token}`,
      },
      body: JSON.stringify({ unknown_field: 'nope' }),
    });
    assert.equal(badPatch.status, 422);

    const okPatch = await fetch(`${baseUrl}/api/v1/communities/${draftBody.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${founder.token}`,
      },
      body: JSON.stringify({ description: 'Updated description' }),
    });
    assert.equal(okPatch.status, 200);
    assert.equal((await okPatch.json()).description, 'Updated description');

    // Detail, analytics, organizer dashboard & events
    const detailRes = await fetch(`${baseUrl}/api/v1/communities/${draftBody.id}`, {
      headers: { Authorization: `Bearer ${founder.token}` },
    });
    assert.equal(detailRes.status, 200);
    assert.equal((await detailRes.json()).counts.members, 1);

    const analyticsRes = await fetch(`${baseUrl}/api/v1/communities/${draftBody.id}/analytics`, {
      headers: { Authorization: `Bearer ${founder.token}` },
    });
    assert.equal(analyticsRes.status, 200);
    assert.equal((await analyticsRes.json()).active_members, 1);

    const dashRes = await fetch(`${baseUrl}/api/v1/communities/organizer/dashboard`, {
      headers: { Authorization: `Bearer ${founder.token}` },
    });
    assert.equal(dashRes.status, 200);
    assert.equal((await dashRes.json()).total_events, 0);

    const orgEventsRes = await fetch(`${baseUrl}/api/v1/communities/organizer/events`, {
      headers: { Authorization: `Bearer ${founder.token}` },
    });
    assert.equal(orgEventsRes.status, 200);
    assert.deepEqual(await orgEventsRes.json(), []);
  });

  it('enforces membership lifecycle and privacy-preserving organizer member search', async () => {
    const admin = await createUser(db, testEnv, {
      email: 'cadmin@example.com',
      username: 'cadmin',
      displayName: 'Comm Admin',
    });
    const organizer = await createUser(db, testEnv, {
      email: 'corganizer@example.com',
      username: 'corganizer',
      displayName: 'Comm Organizer',
    });
    const member = await createUser(db, testEnv, {
      email: 'cmember@example.com',
      username: 'cmember',
      displayName: 'Alice SecretName',
      visibility: 'private',
    });
    const applicant = await createUser(db, testEnv, {
      email: 'capplicant@example.com',
      username: 'capplicant',
      displayName: 'Bob Applicant',
    });

    const now = new Date();
    const orgId = crypto.randomUUID();
    const commId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Mem Org', 'mem-org', 1, 1, ?, ?)`,
      [orgId, admin.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Mem Comm', 'mem-comm', 1, 1, 'active', 'request_to_join', ?, ?)`,
      [commId, orgId, now, now]
    );
    await db.execute(
      `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'admin', 'active', ?, ?, ?)`,
      [crypto.randomUUID(), commId, admin.userId, now, now, now]
    );
    await db.execute(
      `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'organizer', 'active', ?, ?, ?)`,
      [crypto.randomUUID(), commId, organizer.userId, now, now, now]
    );

    // Admin invites private member by username
    const invRes = await fetch(`${baseUrl}/api/v1/communities/${commId}/members/invite`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ identifier: '@cmember', role: 'member' }),
    });
    assert.equal(invRes.status, 201);

    // Member accepts invitation
    const accRes = await fetch(`${baseUrl}/api/v1/communities/${commId}/membership/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member.token}` },
    });
    assert.equal(accRes.status, 200);
    assert.equal((await accRes.json()).status, 'active');

    // Applicant requests to join, then admin approves
    const joinRes = await fetch(`${baseUrl}/api/v1/communities/${commId}/membership/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${applicant.token}` },
    });
    assert.equal(joinRes.status, 200);
    const joinBody = await joinRes.json();
    assert.equal(joinBody.status, 'pending');

    const approveJoin = await fetch(
      `${baseUrl}/api/v1/communities/${commId}/membership-requests/${joinBody.id}/approved`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ reason: 'Welcome aboard' }),
      }
    );
    assert.equal(approveJoin.status, 200);
    assert.equal((await approveJoin.json()).status, 'active');

    // Organizer searches members by name -> private member display_name redacted, no email leaked
    const nameSearch = await fetch(
      `${baseUrl}/api/v1/communities/${commId}/members/search?q=Alice`,
      { headers: { Authorization: `Bearer ${organizer.token}` } }
    );
    assert.equal(nameSearch.status, 200);
    const nameResults = (await nameSearch.json()).members;
    assert.equal(nameResults.length, 1);
    assert.equal(nameResults[0].display_name, 'Private member');
    assert.equal(nameResults[0].username, null);
    assert.equal('email' in nameResults[0], false);

    // Organizer searches by exact email -> email echoed ONLY on exact email lookup
    const emailSearch = await fetch(
      `${baseUrl}/api/v1/communities/${commId}/members/search?q=cmember@example.com`,
      { headers: { Authorization: `Bearer ${organizer.token}` } }
    );
    assert.equal(emailSearch.status, 200);
    const emailResults = (await emailSearch.json()).members;
    assert.equal(emailResults.length, 1);
    assert.equal(emailResults[0].email, 'cmember@example.com');

    // Wildcard '%' search returns empty
    const pctSearch = await fetch(
      `${baseUrl}/api/v1/communities/${commId}/members/search?q=%25%25`,
      { headers: { Authorization: `Bearer ${organizer.token}` } }
    );
    assert.equal(pctSearch.status, 200);
    assert.equal((await pctSearch.json()).members.length, 0);

    // Admin directory includes emails & excludes left members
    const dirRes = await fetch(`${baseUrl}/api/v1/communities/${commId}/members`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(dirRes.status, 200);
    assert.equal((await dirRes.json()).members.length, 4);

    // Applicant leaves
    const leaveRes = await fetch(`${baseUrl}/api/v1/communities/${commId}/membership/leave`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${applicant.token}` },
    });
    assert.equal(leaveRes.status, 200);
    assert.equal((await leaveRes.json()).status, 'left');
  });
});
