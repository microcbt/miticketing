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

  it('forbids ops_admin from moderating privileged platform accounts', async () => {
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
