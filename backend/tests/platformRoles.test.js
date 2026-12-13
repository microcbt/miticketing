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

async function createUser(db, testEnv, {
  email, username, displayName, role = 'participant', verified = true,
}) {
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
     VALUES (?, ?, ?, ?, '[]', '[]', 'public', ?, ?)`,
    [crypto.randomUUID(), userId, username, displayName, now, now]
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

async function grantRole(baseUrl, superToken, userId, role, reason = 'Granting ops access') {
  return fetch(`${baseUrl}/api/v1/admin/platform/users/${userId}/role`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${superToken}`,
    },
    body: JSON.stringify({ role, reason }),
  });
}

describe('Platform staff roles - ops_admin', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let superAdmin;
  let officer;
  let regularUser;
  let unverifiedUser;
  let communityId;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-platform-roles-suite-only',
      CORS_ORIGINS: 'http://localhost:5173',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv, rateLimiters: createRateLimiters(testEnv) });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    superAdmin = await createUser(db, testEnv, {
      email: 'pr-sa@example.com', username: 'prsa', displayName: 'PR Super', role: 'super_admin',
    });
    officer = await createUser(db, testEnv, {
      email: 'pr-ops@example.com', username: 'props', displayName: 'PR Ops',
    });
    regularUser = await createUser(db, testEnv, {
      email: 'pr-user@example.com', username: 'pruser', displayName: 'PR User',
    });
    unverifiedUser = await createUser(db, testEnv, {
      email: 'pr-unverified@example.com', username: 'prunverified', displayName: 'PR Unverified', verified: false,
    });

    const now = new Date();
    const orgId = crypto.randomUUID();
    communityId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'PR Org', 'pr-org', 1, 1, ?, ?)`,
      [orgId, officer.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'PR Comm', 'pr-comm', 1, 1, 'active', 'open', ?, ?)`,
      [communityId, orgId, now, now]
    );
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (db) await db.close();
  });

  it('lets a Super Admin grant and revoke ops_admin, and audits the change', async () => {
    const granted = await grantRole(baseUrl, superAdmin.token, officer.userId, 'ops_admin');
    assert.equal(granted.status, 200);
    const body = await granted.json();
    assert.equal(body.role, 'ops_admin');

    const audit = await db.queryOne(
      `SELECT * FROM audit_logs WHERE action = 'platform.role_granted' AND target_id = ?`,
      [officer.userId]
    );
    assert.ok(audit, 'grant should be audited');

    const revoked = await grantRole(baseUrl, superAdmin.token, officer.userId, 'participant');
    assert.equal(revoked.status, 200);
    assert.equal((await revoked.json()).role, 'participant');

    const historyRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/history?target_id=${officer.userId}`,
      { headers: { Authorization: `Bearer ${superAdmin.token}` } }
    );
    assert.equal(historyRes.status, 200);
    const historyItems = await historyRes.json();
    const actions = historyItems.map((item) => item.action);
    assert.ok(actions.includes('platform role granted'));
    assert.ok(actions.includes('platform role revoked'));
  });

  it('refuses to grant ops_admin to an unverified account', async () => {
    const res = await grantRole(baseUrl, superAdmin.token, unverifiedUser.userId, 'ops_admin');
    assert.equal(res.status, 422);
  });

  it('forbids a non-Super-Admin from granting platform roles', async () => {
    const res = await grantRole(baseUrl, officer.token, regularUser.userId, 'ops_admin');
    assert.equal(res.status, 403);
  });

  it('forbids a Super Admin from changing their own role or another Super Admin', async () => {
    const self = await grantRole(baseUrl, superAdmin.token, superAdmin.userId, 'participant');
    assert.equal(self.status, 403);
    const other = await grantRole(baseUrl, superAdmin.token, superAdmin.userId, 'ops_admin');
    assert.equal(other.status, 403);
  });

  it('gives ops_admin read and act access to governance, but not configuration', async () => {
    await grantRole(baseUrl, superAdmin.token, officer.userId, 'ops_admin');

    const directory = await fetch(`${baseUrl}/api/v1/admin/platform/governance/user`, {
      headers: { Authorization: `Bearer ${officer.token}` },
    });
    assert.equal(directory.status, 200);

    const moderate = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/user/${regularUser.userId}/moderation`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${officer.token}`,
        },
        body: JSON.stringify({ suspended: true, reason: 'Ops moderation test' }),
      }
    );
    assert.equal(moderate.status, 200);
    assert.equal((await moderate.json()).suspended, true);

    const restore = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/user/${regularUser.userId}/moderation`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${officer.token}`,
        },
        body: JSON.stringify({ suspended: false, reason: 'Ops moderation restore' }),
      }
    );
    assert.equal(restore.status, 200);

    const category = await fetch(`${baseUrl}/api/v1/admin/categories`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${officer.token}`,
      },
      body: JSON.stringify({ name: 'Ops Cat', slug: 'ops-cat' }),
    });
    assert.equal(category.status, 403);

    const assignAdmin = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${communityId}/administrators`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${officer.token}`,
        },
        body: JSON.stringify({ user_id: regularUser.userId, reason: 'Ops should not assign admins' }),
      }
    );
    assert.equal(assignAdmin.status, 403);
  });

  it('forbids ops_admin from moderating privileged platform accounts and super_admin from suspending another super_admin', async () => {
    await grantRole(baseUrl, superAdmin.token, officer.userId, 'ops_admin');
    const res = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/user/${superAdmin.userId}/moderation`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${officer.token}`,
        },
        body: JSON.stringify({ suspended: true, reason: 'Ops must not suspend Super Admin' }),
      }
    );
    assert.equal(res.status, 403);

    const peerSuper = await createUser(db, testEnv, {
      email: 'pr-sa2@example.com',
      username: 'prsa2',
      displayName: 'PR Super Two',
      role: 'super_admin',
    });
    const peerRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/user/${peerSuper.userId}/moderation`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdmin.token}`,
        },
        body: JSON.stringify({ suspended: true, reason: 'Super Admin must not suspend peer Super Admin' }),
      }
    );
    assert.equal(peerRes.status, 403);
  });

  it('blocks ops_admin self-approval and self-assignment while allowing third-party initial_admin_user_id override', async () => {
    await grantRole(baseUrl, superAdmin.token, officer.userId, 'ops_admin');
    const applicant = await createUser(db, testEnv, {
      email: 'pr-app@example.com',
      username: 'prapp',
      displayName: 'PR Applicant',
    });
    const designatedAdmin = await createUser(db, testEnv, {
      email: 'pr-desig@example.com',
      username: 'prdesig',
      displayName: 'PR Designated',
    });

    const now = new Date();
    const selfOrgId = crypto.randomUUID();
    const selfCommId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Ops Own Org', 'ops-own-org', 0, 0, ?, ?)`,
      [selfOrgId, officer.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, submitted_by_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, ?, 'Ops Own Comm', 'ops-own-comm', 1, 0, 'pending_review', 'open', ?, ?)`,
      [selfCommId, selfOrgId, officer.userId, now, now]
    );

    // 1. Self-approval blocked (403)
    const selfReview = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${selfCommId}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${officer.token}`,
        },
        body: JSON.stringify({ approve: true, reason: 'Trying to approve my own community' }),
      }
    );
    assert.equal(selfReview.status, 403);

    // 2. Third-party application: self-assignment blocked (403), third-party override allowed (200)
    const thirdOrgId = crypto.randomUUID();
    const thirdCommId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Third Org', 'third-org', 0, 0, ?, ?)`,
      [thirdOrgId, applicant.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, submitted_by_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, ?, 'Third Comm', 'third-comm', 1, 0, 'pending_review', 'open', ?, ?)`,
      [thirdCommId, thirdOrgId, applicant.userId, now, now]
    );

    const selfAssign = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${thirdCommId}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${officer.token}`,
        },
        body: JSON.stringify({
          approve: true,
          initial_admin_user_id: officer.userId,
          reason: 'Trying to assign myself as initial admin',
        }),
      }
    );
    assert.equal(selfAssign.status, 403);

    const validOverride = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${thirdCommId}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${officer.token}`,
        },
        body: JSON.stringify({
          approve: true,
          initial_admin_user_id: designatedAdmin.userId,
          reason: 'Verified initial admin appointed during review',
        }),
      }
    );
    assert.equal(validOverride.status, 200);
    const adminMem = await db.queryOne(
      `SELECT role, status FROM memberships WHERE community_id = ? AND user_id = ?`,
      [thirdCommId, designatedAdmin.userId]
    );
    assert.equal(adminMem.role, 'admin');
    assert.equal(adminMem.status, 'active');
  });

  it('allows super_admin to self-review and approve own super_admin community application', async () => {
    const now = new Date();
    const saOrgId = crypto.randomUUID();
    const saCommId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'SA Own Org', 'sa-own-org', 0, 0, ?, ?)`,
      [saOrgId, superAdmin.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, submitted_by_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, ?, 'SA Own Comm', 'sa-own-comm', 1, 0, 'pending_review', 'open', ?, ?)`,
      [saCommId, saOrgId, superAdmin.userId, now, now]
    );

    const res = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${saCommId}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdmin.token}`,
        },
        body: JSON.stringify({
          approve: true,
          reason: 'Super Admin approving own community application',
        }),
      }
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.lifecycle_status, 'active');
    assert.equal(body.is_active, true);

    const saMem = await db.queryOne(
      `SELECT role, status FROM memberships WHERE community_id = ? AND user_id = ?`,
      [saCommId, superAdmin.userId]
    );
    assert.equal(saMem.role, 'admin');
    assert.equal(saMem.status, 'active');
  });

  it('forbids ops_admin from denying super_admin application while allowing super_admin to deny ops_admin application', async () => {
    await grantRole(baseUrl, superAdmin.token, officer.userId, 'ops_admin');
    const now = new Date();

    const saOrgId = crypto.randomUUID();
    const saCommId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'SA Pending Org', 'sa-pending-org', 0, 0, ?, ?)`,
      [saOrgId, superAdmin.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, submitted_by_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, ?, 'SA Pending Comm', 'sa-pending-comm', 1, 0, 'pending_review', 'open', ?, ?)`,
      [saCommId, saOrgId, superAdmin.userId, now, now]
    );

    const denySaRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${saCommId}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${officer.token}`,
        },
        body: JSON.stringify({
          approve: false,
          reason: 'Ops Admin attempting to deny Super Admin application',
        }),
      }
    );
    assert.equal(denySaRes.status, 403);

    const opsOrgId = crypto.randomUUID();
    const opsCommId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Ops Pending Org', 'ops-pending-org', 0, 0, ?, ?)`,
      [opsOrgId, officer.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, submitted_by_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, ?, 'Ops Pending Comm', 'ops-pending-comm', 1, 0, 'pending_review', 'open', ?, ?)`,
      [opsCommId, opsOrgId, officer.userId, now, now]
    );

    const denyOpsRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${opsCommId}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdmin.token}`,
        },
        body: JSON.stringify({
          approve: false,
          reason: 'Super Admin denying Ops Admin application',
        }),
      }
    );
    assert.equal(denyOpsRes.status, 200);
    const rejected = await denyOpsRes.json();
    assert.equal(rejected.lifecycle_status, 'rejected');
    assert.equal(rejected.is_active, false);

    // Rejected application can be reviewed again and approved
    const reconsiderRes = await fetch(
      `${baseUrl}/api/v1/admin/platform/governance/community/${opsCommId}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdmin.token}`,
        },
        body: JSON.stringify({
          approve: true,
          reason: 'Reconsidering and approving previously rejected application',
        }),
      }
    );
    assert.equal(reconsiderRes.status, 200);
    const reconsidered = await reconsiderRes.json();
    assert.equal(reconsidered.lifecycle_status, 'active');
    assert.equal(reconsidered.is_active, true);
  });

  it('still forbids ordinary participants from governance', async () => {
    const outsider = await createUser(db, testEnv, {
      email: 'pr-outsider@example.com', username: 'proutsider', displayName: 'PR Outsider',
    });
    const res = await fetch(`${baseUrl}/api/v1/admin/platform/governance/user`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(res.status, 403);
  });
});
