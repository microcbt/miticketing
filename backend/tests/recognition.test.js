import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { runOnce } from '../scripts/notification-worker.js';
import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { generateScheduledNotifications } from '../src/services/notificationScheduler.service.js';
import { processScheduledNotifications } from '../src/services/notificationWorker.service.js';
import { createAccessToken, hashPassword, hashToken } from '../src/utils/crypto.js';
import { addDays, addHours, addMinutes } from '../src/utils/datetime.js';

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function seedUser(db, testEnv, { email, username, role = 'participant', visibility = 'public' }) {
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
     VALUES (?, ?, ?, ?, '[]', '[]', ?, ?, ?)`,
    [crypto.randomUUID(), userId, username, username.toUpperCase(), visibility, now, now]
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

async function seedCommunity(db, ownerId, slug, isPublic = true) {
  const orgId = crypto.randomUUID();
  const commId = crypto.randomUUID();
  const now = new Date();
  await db.execute(
    `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
     VALUES (?, ?, 'Rec Org', ?, 1, 1, ?, ?)`,
    [orgId, ownerId, `${slug}-org`, now, now]
  );
  await db.execute(
    `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, 'active', 'open', ?, ?)`,
    [commId, orgId, `Comm ${slug}`, slug, isPublic, now, now]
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

describe('M2d Leaderboards, Notifications (+Worker) & Promotions API', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let superAdmin;
  let commAdmin;
  let memberPublic;
  let memberPrivate;
  let outsider;
  let communityId;
  let privateCommId;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-m2d-recognition-suite',
      BCRYPT_ROUNDS: '12',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    superAdmin = await seedUser(db, testEnv, {
      email: 'super@rec.test',
      username: 'super_rec',
      role: 'super_admin',
    });
    commAdmin = await seedUser(db, testEnv, {
      email: 'admin@rec.test',
      username: 'admin_rec',
    });
    memberPublic = await seedUser(db, testEnv, {
      email: 'pub@rec.test',
      username: 'pub_rec',
      visibility: 'public',
    });
    memberPrivate = await seedUser(db, testEnv, {
      email: 'priv@rec.test',
      username: 'priv_rec',
      visibility: 'private',
    });
    outsider = await seedUser(db, testEnv, {
      email: 'out@rec.test',
      username: 'out_rec',
    });

    communityId = await seedCommunity(db, commAdmin.id, 'rec-public', true);
    privateCommId = await seedCommunity(db, commAdmin.id, 'rec-private', false);
    await addMember(db, communityId, commAdmin.id, 'admin');
    await addMember(db, communityId, memberPublic.id, 'member');
    await addMember(db, communityId, memberPrivate.id, 'member');
    await addMember(db, privateCommId, commAdmin.id, 'admin');
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (db) await db.close();
  });

  it('configures and queries leaderboards while hiding private profiles', async () => {
    const now = new Date();
    // Award points to both public and private members
    await db.execute(
      `INSERT INTO impact_transactions
         (id, idempotency_key, user_id, community_id, points, source_type, reason, status, created_at, updated_at)
       VALUES (?, 'lb-pub-1', ?, ?, 80, 'attendance', 'Attended', 'posted', ?, ?)`,
      [crypto.randomUUID(), memberPublic.id, communityId, now, now]
    );
    await db.execute(
      `INSERT INTO impact_transactions
         (id, idempotency_key, user_id, community_id, points, source_type, reason, status, created_at, updated_at)
       VALUES (?, 'lb-priv-1', ?, ?, 200, 'attendance', 'Attended', 'posted', ?, ?)`,
      [crypto.randomUUID(), memberPrivate.id, communityId, now, now]
    );

    const createRes = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/leaderboards`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          name: 'Overall Impact',
          slug: 'overall-impact',
          metric: 'overall',
          period: 'all_time',
          max_entries: 50,
          is_enabled: false,
        }),
      }
    );
    assert.equal(createRes.status, 201);
    const board = await createRes.json();

    // Disabled leaderboard returns empty entries
    const disabledRes = await fetch(`${baseUrl}/api/v1/leaderboards/${communityId}`, {
      headers: { Authorization: `Bearer ${memberPublic.token}` },
    });
    assert.equal(disabledRes.status, 200);
    assert.deepEqual((await disabledRes.json()).entries, []);

    // Enable leaderboard
    const patchRes = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/leaderboards/${board.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          name: 'Overall Impact',
          slug: 'overall-impact',
          metric: 'overall',
          period: 'all_time',
          max_entries: 50,
          is_enabled: true,
        }),
      }
    );
    assert.equal(patchRes.status, 200);

    const enabledRes = await fetch(`${baseUrl}/api/v1/leaderboards/${communityId}`, {
      headers: { Authorization: `Bearer ${memberPublic.token}` },
    });
    assert.equal(enabledRes.status, 200);
    const data = await enabledRes.json();
    assert.equal(data.entries.length, 1);
    assert.equal(data.entries[0].username, 'pub_rec');
    assert.equal(data.entries[0].score, 80);
  });

  it('manages notification preferences, rules, inbox read state, scheduler, and worker retries', async () => {
    // Preferences auto-create and update
    const prefGet = await fetch(`${baseUrl}/api/v1/notifications/preferences`, {
      headers: { Authorization: `Bearer ${memberPublic.token}` },
    });
    assert.equal(prefGet.status, 200);
    assert.equal((await prefGet.json()).in_app_enabled, true);

    const prefPut = await fetch(`${baseUrl}/api/v1/notifications/preferences`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memberPublic.token}`,
      },
      body: JSON.stringify({ muted_types: ['marketing'] }),
    });
    assert.equal(prefPut.status, 200);

    // Community notification rule
    const rulePut = await fetch(
      `${baseUrl}/api/v1/admin/communities/${communityId}/notification-rules`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${commAdmin.token}`,
        },
        body: JSON.stringify({
          notification_type: 'event_reminder',
          in_app_enabled: true,
          email_enabled: false,
          push_enabled: false,
          is_active: true,
        }),
      }
    );
    assert.equal(rulePut.status, 200);

    // Seed upcoming event + active ticket for event reminder scheduler
    const now = new Date();
    const eventId = crypto.randomUUID();
    const ttId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO events
         (id, community_id, organizer_id, title, slug, description, category, tags, starts_at, ends_at,
          location_type, status, check_in_opens_at, required_verification_methods, peer_eligibility_statuses,
          created_at, updated_at)
       VALUES (?, ?, ?, 'Tomorrow Summit', 'tomorrow-summit', 'Summit desc', 'technology', '[]', ?, ?,
               'online', 'published', ?, '[]', '[]', ?, ?)`,
      [
        eventId,
        communityId,
        commAdmin.id,
        addHours(now, 12),
        addHours(now, 15),
        addHours(now, -1),
        now,
        now,
      ]
    );
    await db.execute(
      `INSERT INTO ticket_types (id, event_id, name, price, currency, quantity, created_at, updated_at)
       VALUES (?, ?, 'Free', 0.00, 'NGN', 100, ?, ?)`,
      [ttId, eventId, now, now]
    );
    await db.execute(
      `INSERT INTO tickets (id, public_id, qr_token, event_id, ticket_type_id, attendee_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [
        crypto.randomUUID(),
        `TCK-${crypto.randomBytes(4).toString('hex')}`,
        `QR-${crypto.randomBytes(8).toString('hex')}`,
        eventId,
        ttId,
        memberPublic.id,
        now,
        now,
      ]
    );

    const createdCount = await generateScheduledNotifications(db, now);
    assert.equal(createdCount, 2); // event_reminder + attendance_open
    // Idempotent second run
    assert.equal(await generateScheduledNotifications(db, now), 0);

    // List unread & mark read
    const listRes = await fetch(`${baseUrl}/api/v1/notifications?unread_only=true`, {
      headers: { Authorization: `Bearer ${memberPublic.token}` },
    });
    assert.equal(listRes.status, 200);
    const notifs = await listRes.json();
    assert.equal(notifs.length, 2);

    const readRes = await fetch(`${baseUrl}/api/v1/notifications/${notifs[0].id}/read`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${memberPublic.token}` },
    });
    assert.equal(readRes.status, 204);

    // Worker retry & delivery via processScheduledNotifications + runOnce
    const schedId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO scheduled_notifications
         (id, user_id, community_id, notification_type, title, message, payload, idempotency_key,
          scheduled_at, status, attempt_count, max_attempts, created_at, updated_at)
       VALUES (?, ?, ?, 'task_assigned', 'Task', 'Do work', ?, 'sched-retry-1', ?, 'pending', 0, 2, ?, ?)`,
      [schedId, memberPublic.id, communityId, JSON.stringify({ community_id: communityId }), now, now, now]
    );

    const failingSender = {
      async send() {
        throw new Error('SMTP timeout');
      },
    };
    await processScheduledNotifications(db, failingSender, { now });
    const afterFail1 = await db.queryOne(`SELECT status, attempt_count FROM scheduled_notifications WHERE id = ?`, [
      schedId,
    ]);
    assert.equal(afterFail1.status, 'retryable');
    assert.equal(afterFail1.attempt_count, 1);

    // Run worker script runOnce at +10m with real ConfiguredSender -> delivers notification
    const delivered = await runOnce({ db, config: testEnv, now: addMinutes(now, 10) });
    assert.equal(delivered, 1);
    const afterSuccess = await db.queryOne(`SELECT status FROM scheduled_notifications WHERE id = ?`, [
      schedId,
    ]);
    assert.equal(afterSuccess.status, 'delivered');
  });

  it('delivers promotions with UTC normalization, deduplication, live visibility check, and Cache-Control headers', async () => {
    const now = new Date();
    const publicEventId = crypto.randomUUID();
    const taskId = crypto.randomUUID();

    await db.execute(
      `INSERT INTO events
         (id, community_id, organizer_id, title, slug, description, category, tags, starts_at, ends_at,
          location_type, status, is_suspended, required_verification_methods, peer_eligibility_statuses,
          created_at, updated_at)
       VALUES (?, ?, ?, 'Featured Tech Fest', 'featured-tech-fest', 'Big event', 'technology', '[]', ?, ?,
               'online', 'published', 0, '[]', '[]', ?, ?)`,
      [publicEventId, communityId, commAdmin.id, addHours(now, 1), addDays(now, 2), now, now]
    );

    await db.execute(
      `INSERT INTO tasks
         (id, community_id, created_by_id, title, description, due_at, priority, impact_point_reward,
          reward_mode, verification_required, is_active, is_suspended, attachments, task_type, task_config,
          required_evidence_types, created_at, updated_at)
       VALUES (?, ?, ?, 'Promoted Member Task', 'For members only', ?, 'normal', 0, 'explicit', 1, 1, 0,
               '[]', 'general', '{}', '["text"]', ?, ?)`,
      [taskId, communityId, commAdmin.id, addDays(now, 2), now, now]
    );

    // Task placement rejected on discover surface -> 422
    const badSurface = await fetch(`${baseUrl}/api/v1/admin/promotions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdmin.token}`,
      },
      body: JSON.stringify({
        content_type: 'task',
        content_id: taskId,
        classification: 'featured',
        surface: 'discover',
        starts_at: addHours(now, -1).toISOString(),
        ends_at: addDays(now, 1).toISOString(),
        priority: 10,
        is_active: true,
        reason: 'Invalid surface test',
      }),
    });
    assert.equal(badSurface.status, 422);

    // Private community ineligible -> 422
    const privPromo = await fetch(`${baseUrl}/api/v1/admin/promotions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdmin.token}`,
      },
      body: JSON.stringify({
        content_type: 'community',
        content_id: privateCommId,
        classification: 'sponsored',
        surface: 'home',
        starts_at: addHours(now, -1).toISOString(),
        ends_at: addDays(now, 1).toISOString(),
        priority: 10,
        is_active: true,
        reason: 'Private community test',
      }),
    });
    assert.equal(privPromo.status, 422);

    // Create two active promotions for the same event on 'home' (with +01:00 offset to test UTC normalization)
    const startOffset = new Date(now.getTime() - 3600_000).toISOString().replace('Z', '+00:00');
    const endOffset = new Date(now.getTime() + 86400_000 + 3600_000).toISOString().replace('Z', '+01:00');
    const p1Res = await fetch(`${baseUrl}/api/v1/admin/promotions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdmin.token}`,
      },
      body: JSON.stringify({
        content_type: 'event',
        content_id: publicEventId,
        classification: 'featured',
        surface: 'home',
        starts_at: startOffset,
        ends_at: endOffset,
        priority: 10,
        is_active: true,
        reason: 'Higher priority placement',
      }),
    });
    assert.equal(p1Res.status, 201);
    const p1 = await p1Res.json();
    assert.ok(p1.ends_at.endsWith('Z'));

    const p2Res = await fetch(`${baseUrl}/api/v1/admin/promotions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdmin.token}`,
      },
      body: JSON.stringify({
        content_type: 'event',
        content_id: publicEventId,
        classification: 'sponsored',
        surface: 'home',
        starts_at: startOffset,
        ends_at: endOffset,
        priority: 5,
        is_active: true,
        reason: 'Duplicate lower priority placement',
      }),
    });
    assert.equal(p2Res.status, 201);

    // Create task promotion on 'home'
    const taskPromoRes = await fetch(`${baseUrl}/api/v1/admin/promotions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdmin.token}`,
      },
      body: JSON.stringify({
        content_type: 'task',
        content_id: taskId,
        classification: 'featured',
        surface: 'home',
        starts_at: startOffset,
        ends_at: endOffset,
        priority: 1,
        is_active: true,
        reason: 'Task placement',
      }),
    });
    assert.equal(taskPromoRes.status, 201);

    // Public delivery: deduplicated event only (no task), Cache-Control: no-store
    const pubRes = await fetch(`${baseUrl}/api/v1/promotions/public?surface=home`);
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.headers.get('cache-control'), 'no-store');
    const pubItems = await pubRes.json();
    assert.equal(pubItems.length, 1);
    assert.equal(pubItems[0].id, p1.id);

    // Outsider /promotions/me: still sees only event (not member of task's community)
    const outMe = await fetch(`${baseUrl}/api/v1/promotions/me?surface=home`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(outMe.status, 200);
    assert.equal(outMe.headers.get('cache-control'), 'private, no-store');
    assert.equal((await outMe.json()).length, 1);

    // Member /promotions/me: sees deduplicated event AND task
    const memMe = await fetch(`${baseUrl}/api/v1/promotions/me?surface=home`, {
      headers: { Authorization: `Bearer ${memberPublic.token}` },
    });
    assert.equal(memMe.status, 200);
    assert.equal((await memMe.json()).length, 2);

    // Live re-check: suspending event immediately hides it from delivery
    await db.execute(`UPDATE events SET is_suspended = 1 WHERE id = ?`, [publicEventId]);
    const afterSuspend = await fetch(`${baseUrl}/api/v1/promotions/public?surface=home`);
    assert.deepEqual(await afterSuspend.json(), []);

    // Deactivate task promotion
    const deactRes = await fetch(
      `${baseUrl}/api/v1/admin/promotions/${(await taskPromoRes.json()).id}/deactivate`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdmin.token}`,
        },
        body: JSON.stringify({ reason: 'Campaign ended early' }),
      }
    );
    assert.equal(deactRes.status, 200);
    assert.equal((await deactRes.json()).is_active, false);
  });
});
