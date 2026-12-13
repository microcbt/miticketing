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

async function createUser(db, testEnv, { email, username, displayName, visibility = 'public', verified = true }) {
  const userId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const now = new Date();
  await db.execute(
    `INSERT INTO users (id, email, role, is_active, email_verified_at, created_at, updated_at)
     VALUES (?, ?, 'participant', 1, ?, ?, ?)`,
    [userId, email, verified ? now : null, now, now]
  );
  await db.execute(
    `INSERT INTO profiles (id, user_id, username, display_name, bio, interests, skills, visibility, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'Bio text', '["tech"]', '["js"]', ?, ?, ?)`,
    [crypto.randomUUID(), userId, username, displayName, visibility, now, now]
  );
  await db.execute(
    `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sessionId, userId, hashToken(crypto.randomUUID()), addDays(now, 7), now, now]
  );
  const token = createAccessToken(userId, 'participant', {
    sessionId,
    secretKey: testEnv.secretKey,
    expiresInMinutes: 30,
    environment: 'test',
  });
  return { userId, token };
}

describe('M2a Profiles & Organiser Profiles API', () => {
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
      SECRET_KEY: 'test-secret-key-for-profiles-suite-only',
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

  it('supports organiser_profiles GET/PUT /profiles/organiser/me and enriched /profiles/organizers/:userId', async () => {
    const organiser = await createUser(db, testEnv, {
      email: 'org@example.com',
      username: 'orgone',
      displayName: 'Organiser One',
    });
    const viewer = await createUser(db, testEnv, {
      email: 'viewer@example.com',
      username: 'viewerone',
      displayName: 'Viewer One',
    });

    // 1. Before creation -> 404
    const beforeGet = await fetch(`${baseUrl}/api/v1/profiles/organiser/me`, {
      headers: { Authorization: `Bearer ${organiser.token}` },
    });
    assert.equal(beforeGet.status, 404);
    assert.deepEqual(await beforeGet.json(), { detail: 'Organiser profile not found' });

    // 2. Public organizer endpoint before events or organiser_profile -> 404
    const publicBefore = await fetch(
      `${baseUrl}/api/v1/profiles/organizers/${organiser.userId}`
    );
    assert.equal(publicBefore.status, 404);

    // 3. PUT /profiles/organiser/me creates 1:1 row and audits
    const put1 = await fetch(`${baseUrl}/api/v1/profiles/organiser/me`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organiser.token}`,
      },
      body: JSON.stringify({
        organisation_name: 'Abuja Community Hub',
        tagline: 'Building digital skills',
        bio: 'Community tech hub',
        website_url: 'https://abujacommunity.example.com',
        contact_email: 'hello@abujacommunity.example.com',
        contact_phone: '+2348000000000',
        social_links: { twitter: 'https://x.com/abujacommunity' },
      }),
    });
    assert.equal(put1.status, 200);
    const put1Body = await put1.json();
    assert.equal(put1Body.organisation_name, 'Abuja Community Hub');
    assert.equal(put1Body.user_id, organiser.userId);
    assert.deepEqual(put1Body.social_links, { twitter: 'https://x.com/abujacommunity' });

    // 4. Second PUT updates the same 1:1 row cleanly
    const put2 = await fetch(`${baseUrl}/api/v1/profiles/organiser/me`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organiser.token}`,
      },
      body: JSON.stringify({
        organisation_name: 'Nigeria Community Hub',
        tagline: '',
      }),
    });
    assert.equal(put2.status, 200);
    const put2Body = await put2.json();
    assert.equal(put2Body.id, put1Body.id);
    assert.equal(put2Body.organisation_name, 'Nigeria Community Hub');
    assert.equal(put2Body.tagline, null);

    const auditCount = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'organiser_profile.updated' AND target_id = ?`,
      [put1Body.id]
    );
    assert.equal(auditCount.cnt, 2);

    // 4b. Reject javascript: / data: XSS URLs on organiser and personal profiles
    for (const badPayload of [
      { organisation_name: 'XSS Org', website_url: 'javascript:alert(1)' },
      { organisation_name: 'XSS Org', logo_url: 'data:text/html,<script>alert(1)</script>' },
      { organisation_name: 'XSS Org', social_links: { twitter: 'javascript:alert(1)' } },
    ]) {
      const badRes = await fetch(`${baseUrl}/api/v1/profiles/organiser/me`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organiser.token}`,
        },
        body: JSON.stringify(badPayload),
      });
      assert.equal(badRes.status, 422);
    }

    const badPhoto = await fetch(`${baseUrl}/api/v1/profiles/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organiser.token}`,
      },
      body: JSON.stringify({ photo_url: 'javascript:alert(1)' }),
    });
    assert.equal(badPhoto.status, 422);

    // 5. Add one public past event, one public upcoming event, and one private community event
    const now = new Date();
    const orgId = crypto.randomUUID();
    const pubCommId = crypto.randomUUID();
    const privCommId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Org', 'org-fix', 1, 1, ?, ?)`,
      [orgId, organiser.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Public Comm', 'pub-comm-fix', 1, 1, 'active', 'open', ?, ?)`,
      [pubCommId, orgId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Private Comm', 'priv-comm-fix', 0, 1, 'active', 'invite_only', ?, ?)`,
      [privCommId, orgId, now, now]
    );
    const pastStart = new Date(now.getTime() - 48 * 3600 * 1000);
    const pastEnd = new Date(now.getTime() - 24 * 3600 * 1000);
    const futStart = new Date(now.getTime() + 24 * 3600 * 1000);
    const futEnd = new Date(now.getTime() + 48 * 3600 * 1000);

    await db.execute(
      `INSERT INTO events (id, community_id, organizer_id, title, slug, description, category, tags, starts_at, ends_at, location_type, status, required_verification_methods, peer_eligibility_statuses, created_at, updated_at)
       VALUES (?, ?, ?, 'Past Public Event', 'past-pub-fix', 'Desc 1', 'technology', '[]', ?, ?, 'online', 'published', '[]', '[]', ?, ?)`,
      [crypto.randomUUID(), pubCommId, organiser.userId, pastStart, pastEnd, now, now]
    );
    await db.execute(
      `INSERT INTO events (id, community_id, organizer_id, title, slug, description, category, tags, starts_at, ends_at, location_type, status, required_verification_methods, peer_eligibility_statuses, created_at, updated_at)
       VALUES (?, ?, ?, 'Upcoming Public Event', 'up-pub-fix', 'Desc 2', 'technology', '[]', ?, ?, 'online', 'published', '[]', '[]', ?, ?)`,
      [crypto.randomUUID(), pubCommId, organiser.userId, futStart, futEnd, now, now]
    );
    await db.execute(
      `INSERT INTO events (id, community_id, organizer_id, title, slug, description, category, tags, starts_at, ends_at, location_type, status, required_verification_methods, peer_eligibility_statuses, created_at, updated_at)
       VALUES (?, ?, ?, 'Private Event', 'priv-fix', 'Desc 3', 'technology', '[]', ?, ?, 'online', 'published', '[]', '[]', ?, ?)`,
      [crypto.randomUUID(), privCommId, organiser.userId, futStart, futEnd, now, now]
    );

    // Non-member viewer sees organiser_profile + only public past/upcoming events
    const publicRes = await fetch(
      `${baseUrl}/api/v1/profiles/organizers/${organiser.userId}`,
      { headers: { Authorization: `Bearer ${viewer.token}` } }
    );
    assert.equal(publicRes.status, 200);
    const pubBody = await publicRes.json();
    assert.equal(pubBody.name, 'Organiser One');
    assert.equal(pubBody.verification_status, 'verified');
    assert.equal(pubBody.organiser_profile.organisation_name, 'Nigeria Community Hub');
    assert.equal(pubBody.past_events.length, 1);
    assert.equal(pubBody.upcoming_events.length, 1);
    assert.equal(pubBody.events.length, 2);
  });

  it('enforces profile visibility, PATCH /profiles/me validation, and community-scoped /profiles/me', async () => {
    const memberA = await createUser(db, testEnv, {
      email: 'membera@example.com',
      username: 'membera',
      displayName: 'Member A',
      visibility: 'members',
    });
    const privateUser = await createUser(db, testEnv, {
      email: 'priv@example.com',
      username: 'privuser',
      displayName: 'Priv User',
      visibility: 'private',
    });
    const outsider = await createUser(db, testEnv, {
      email: 'outsider@example.com',
      username: 'outsider',
      displayName: 'Outsider',
    });

    // Anonymous cannot view members-only profile
    const anonRes = await fetch(`${baseUrl}/api/v1/profiles/${memberA.userId}`);
    assert.equal(anonRes.status, 404);

    // Outsider cannot view private profile
    const privRes = await fetch(`${baseUrl}/api/v1/profiles/${privateUser.userId}`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(privRes.status, 404);

    // PATCH /profiles/me updates bio & rejects null display_name
    const badPatch = await fetch(`${baseUrl}/api/v1/profiles/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memberA.token}`,
      },
      body: JSON.stringify({ display_name: null }),
    });
    assert.equal(badPatch.status, 422);

    const okPatch = await fetch(`${baseUrl}/api/v1/profiles/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memberA.token}`,
      },
      body: JSON.stringify({ bio: 'Updated bio', location: 'Lagos', interests: ['civic'] }),
    });
    assert.equal(okPatch.status, 200);
    const okPatchBody = await okPatch.json();
    assert.equal(okPatchBody.bio, 'Updated bio');
    assert.deepEqual(okPatchBody.interests, ['civic']);

    // Global /profiles/me
    const globalMe = await fetch(`${baseUrl}/api/v1/profiles/me`, {
      headers: { Authorization: `Bearer ${memberA.token}` },
    });
    assert.equal(globalMe.status, 200);
    const globalBody = await globalMe.json();
    assert.equal(globalBody.rank, null);
    assert.equal(globalBody.impact_points, 0);

    // Community-scoped /profiles/me requires active membership
    const now = new Date();
    const orgId = crypto.randomUUID();
    const commId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Prof Org', 'prof-org', 1, 1, ?, ?)`,
      [orgId, memberA.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Prof Comm', 'prof-comm', 1, 1, 'active', 'open', ?, ?)`,
      [commId, orgId, now, now]
    );

    const nonMemberMe = await fetch(`${baseUrl}/api/v1/profiles/me?community_id=${commId}`, {
      headers: { Authorization: `Bearer ${memberA.token}` },
    });
    assert.equal(nonMemberMe.status, 403);

    await db.execute(
      `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, 'member', 'active', ?, ?, ?)`,
      [crypto.randomUUID(), commId, memberA.userId, now, now, now]
    );
    const memberMe = await fetch(`${baseUrl}/api/v1/profiles/me?community_id=${commId}`, {
      headers: { Authorization: `Bearer ${memberA.token}` },
    });
    assert.equal(memberMe.status, 200);
    const memberMeBody = await memberMe.json();
    assert.ok(Array.isArray(memberMeBody.achievement_timeline));
    assert.equal(memberMeBody.achievement_timeline[0].type, 'joined_community');
  });
});
