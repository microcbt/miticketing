import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { createAccessToken, hashToken } from '../src/utils/crypto.js';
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

async function createTestPng(width = 24, height = 24) {
  return sharp({
    create: { width, height, channels: 4, background: { r: 20, g: 130, b: 200, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

async function seedUser(db, testEnv, { email, role = 'participant', username, displayName }) {
  const userId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const now = new Date();

  await db.execute(
    `INSERT INTO users (id, email, password_hash, role, is_active, email_verified_at, created_at, updated_at)
     VALUES (?, ?, 'hash', ?, 1, ?, ?, ?)`,
    [userId, email, role, now, now, now]
  );
  await db.execute(
    `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
     VALUES (?, ?, ?, ?, '[]', '[]', 'public', ?, ?)`,
    [crypto.randomUUID(), userId, username, displayName, now, now]
  );
  await db.execute(
    `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sessionId, userId, hashToken(`rt-${sessionId}`), addDays(now, 7), now, now]
  );

  const token = createAccessToken(userId, role, {
    sessionId,
    secretKey: testEnv.secretKey,
    expiresInMinutes: 60,
    environment: 'test',
  });
  return { id: userId, email, token };
}

describe('M2b Events, Media, Locations, Bookmarks, Staff & Analytics API', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let tmpUploadDir;
  let organizer;
  let adminUser;
  let memberUser;
  let outsider;
  let superAdmin;
  let communityId;
  let privateCommunityId;

  before(async () => {
    tmpUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-m2b-uploads-'));
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-m2b-events-suite',
      STORAGE_PROVIDER: 'local',
      STORAGE_LOCAL_ROOT: tmpUploadDir,
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });

    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    organizer = await seedUser(db, testEnv, {
      email: 'org@example.com',
      username: 'orguser',
      displayName: 'Event Organizer',
    });
    adminUser = await seedUser(db, testEnv, {
      email: 'comm-admin@example.com',
      username: 'commadmin',
      displayName: 'Community Admin',
    });
    memberUser = await seedUser(db, testEnv, {
      email: 'member@example.com',
      username: 'memberuser',
      displayName: 'Community Member',
    });
    outsider = await seedUser(db, testEnv, {
      email: 'outsider@example.com',
      username: 'outsider',
      displayName: 'Outsider User',
    });
    superAdmin = await seedUser(db, testEnv, {
      email: 'super@example.com',
      role: 'super_admin',
      username: 'superadmin',
      displayName: 'Super Admin',
    });

    const orgId = crypto.randomUUID();
    communityId = crypto.randomUUID();
    privateCommunityId = crypto.randomUUID();
    const now = new Date();

    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'M2b Org', 'm2b-org', 1, 1, ?, ?)`,
      [orgId, organizer.id, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Public Tech', 'public-tech', 1, 1, 'active', 'open', ?, ?)`,
      [communityId, orgId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Private Club', 'private-club', 0, 1, 'active', 'invite_only', ?, ?)`,
      [privateCommunityId, orgId, now, now]
    );

    for (const [cid, uid, role] of [
      [communityId, organizer.id, 'organizer'],
      [communityId, adminUser.id, 'admin'],
      [communityId, memberUser.id, 'member'],
      [privateCommunityId, organizer.id, 'organizer'],
      [privateCommunityId, memberUser.id, 'member'],
    ]) {
      await db.execute(
        `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
        [crypto.randomUUID(), cid, uid, role, now, now, now]
      );
    }
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (db) await db.close();
    fs.rmSync(tmpUploadDir, { recursive: true, force: true });
  });

  it('returns Nigeria LGA locations and active/inactive event categories', async () => {
    const locRes = await fetch(`${baseUrl}/api/v1/events/locations/nigeria`);
    assert.equal(locRes.status, 200);
    const locations = await locRes.json();
    assert.ok(Array.isArray(locations.Lagos));
    assert.ok(locations.Lagos.includes('Ikeja'));

    await db.execute(
      `INSERT INTO event_categories (id, slug, name, is_active, created_at, updated_at)
       VALUES (?, 'inactive-cat', 'Inactive Cat', 0, ?, ?)`,
      [crypto.randomUUID(), new Date(), new Date()]
    );

    const activeRes = await fetch(`${baseUrl}/api/v1/events/categories`);
    assert.equal(activeRes.status, 200);
    const activeCats = await activeRes.json();
    assert.equal(activeCats.some((c) => c.slug === 'technology'), true);
    assert.equal(activeCats.some((c) => c.slug === 'inactive-cat'), false);

    const allRes = await fetch(`${baseUrl}/api/v1/events/categories?active_only=false`);
    assert.equal(allRes.status, 200);
    const allCats = await allRes.json();
    assert.equal(allCats.some((c) => c.slug === 'inactive-cat'), true);
  });

  it('enforces Nigeria LGA validation, create, publish/unpublish, discovery filters, update & cross-tenant denial', async () => {
    const starts = addDays(new Date(), 2);
    const ends = addHours(starts, 3);

    // Invalid Nigerian LGA rejected with 422
    const badLgaRes = await fetch(`${baseUrl}/api/v1/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({
        community_id: communityId,
        title: 'Bad LGA Event',
        description: 'Testing Nigerian state and LGA validation.',
        category: 'technology',
        starts_at: starts.toISOString(),
        ends_at: ends.toISOString(),
        location_type: 'physical',
        venue: {
          name: 'Hall',
          address: '1 Main St',
          city: 'Lagos',
          region: 'Lagos',
          lga: 'NotARealLGA',
          country_code: 'NG',
        },
      }),
    });
    assert.equal(badLgaRes.status, 422);

    // Member cannot create events (403)
    const memberCreateRes = await fetch(`${baseUrl}/api/v1/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memberUser.token}`,
      },
      body: JSON.stringify({
        community_id: communityId,
        title: 'Member Event',
        description: 'Members should not be able to create events.',
        category: 'technology',
        starts_at: starts.toISOString(),
        ends_at: ends.toISOString(),
        location_type: 'online',
        online_url: 'https://example.com/meet',
      }),
    });
    assert.equal(memberCreateRes.status, 403);

    // Valid event creation
    const createRes = await fetch(`${baseUrl}/api/v1/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({
        community_id: communityId,
        title: 'MiTicketing 100% Summit',
        description: 'A detailed technology community event in Ikeja.',
        category: 'technology',
        tags: ['tech', 'lagos'],
        starts_at: starts.toISOString(),
        ends_at: ends.toISOString(),
        location_type: 'physical',
        venue: {
          name: 'Tech Hub',
          address: '10 Obafemi Awolowo Way',
          city: 'Abuja',
          region: 'Lagos',
          lga: 'Ikeja',
          country_code: 'NG',
          latitude: 6.6018,
          longitude: 3.3515,
        },
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.status, 'draft');
    assert.equal(created.venue.lga, 'Ikeja');

    // Draft not discoverable publicly
    const draftList = await fetch(`${baseUrl}/api/v1/events?search=100%25`);
    assert.deepEqual(await draftList.json(), []);

    // Outsider cannot update or publish
    const patchDenied = await fetch(`${baseUrl}/api/v1/events/${created.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${outsider.token}`,
      },
      body: JSON.stringify({ title: 'Hijacked' }),
    });
    assert.equal(patchDenied.status, 403);

    // Publish event
    const pubRes = await fetch(`${baseUrl}/api/v1/events/${created.id}/publish`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(pubRes.status, 200);
    assert.equal((await pubRes.json()).status, 'published');

    // LIKE escaping check: searching "%" must match literal "%", not every event
    const pctMatch = await fetch(`${baseUrl}/api/v1/events?search=100%25&category=technology&city=Abuja&price=free`);
    assert.equal(pctMatch.status, 200);
    const pctEvents = await pctMatch.json();
    assert.equal(pctEvents.length, 1);
    assert.equal(pctEvents[0].id, created.id);

    const detail = await fetch(`${baseUrl}/api/v1/events/${created.id}`);
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).venue.city, 'Abuja');

    // Update title
    const updRes = await fetch(`${baseUrl}/api/v1/events/${created.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({ title: 'MiTicketing Updated Summit' }),
    });
    assert.equal(updRes.status, 200);
    assert.equal((await updRes.json()).title, 'MiTicketing Updated Summit');

    // Unpublish and repeat unpublish -> 409
    const unpubRes = await fetch(`${baseUrl}/api/v1/events/${created.id}/publish`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(unpubRes.status, 204);
    const repeatUnpub = await fetch(`${baseUrl}/api/v1/events/${created.id}/publish`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(repeatUnpub.status, 409);

    // Re-publish for private-community isolation check
    const privCreate = await fetch(`${baseUrl}/api/v1/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({
        community_id: privateCommunityId,
        title: 'Secret Private Gathering',
        description: 'Private community event only for members.',
        category: 'community',
        starts_at: starts.toISOString(),
        ends_at: ends.toISOString(),
        location_type: 'online',
        online_url: 'https://example.com/private',
      }),
    });
    const privEvent = await privCreate.json();
    await fetch(`${baseUrl}/api/v1/events/${privEvent.id}/publish`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });

    // Guest and outsider get 404; member sees it
    assert.equal((await fetch(`${baseUrl}/api/v1/events/${privEvent.id}`)).status, 404);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/events/${privEvent.id}`, {
          headers: { Authorization: `Bearer ${outsider.token}` },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/events/${privEvent.id}`, {
          headers: { Authorization: `Bearer ${memberUser.token}` },
        })
      ).status,
      200
    );
  });

  it('soft deletes events with 403 for outsider, 204 for owner, and 409 on repeat authorized delete', async () => {
    const starts = addDays(new Date(), 3);
    const ends = addHours(starts, 2);
    const res = await fetch(`${baseUrl}/api/v1/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({
        community_id: communityId,
        title: 'Disposable Event',
        description: 'This event will be soft-deleted safely.',
        category: 'technology',
        starts_at: starts.toISOString(),
        ends_at: ends.toISOString(),
        location_type: 'online',
        online_url: 'https://example.com/disposable',
      }),
    });
    const created = await res.json();

    const denyRes = await fetch(`${baseUrl}/api/v1/events/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(denyRes.status, 403);

    const delRes = await fetch(`${baseUrl}/api/v1/events/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(delRes.status, 204);

    // Repeat authorized delete -> 409
    const repeatRes = await fetch(`${baseUrl}/api/v1/events/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(repeatRes.status, 409);

    // Non-existent event -> 404
    const missingRes = await fetch(`${baseUrl}/api/v1/events/${crypto.randomUUID()}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(missingRes.status, 404);
  });

  it('filters and sorts nearby events using Haversine distance', async () => {
    const now = new Date();
    const starts = addDays(now, 1);
    const ends = addDays(now, 2);
    const nearVenueId = crypto.randomUUID();
    const farVenueId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO venues (id, name, address, city, country_code, latitude, longitude, created_at, updated_at)
       VALUES (?, 'Near Venue', 'Near Addr', 'Abuja', 'NG', 9.001, 7.0, ?, ?),
              (?, 'Far Venue', 'Far Addr', 'Kaduna', 'NG', 10.0, 7.0, ?, ?)`,
      [nearVenueId, now, now, farVenueId, now, now]
    );
    await db.execute(
      `INSERT INTO events (id, community_id, organizer_id, venue_id, title, slug, description, category, tags, starts_at, ends_at, timezone, location_type, status, published_at, required_verification_methods, peer_eligibility_statuses, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Near Event', 'near-event-1', 'Nearby event description', 'community', '[]', ?, ?, 'Africa/Lagos', 'physical', 'published', ?, '[]', '[]', ?, ?),
              (?, ?, ?, ?, 'Far Event', 'far-event-1', 'Far away event description', 'community', '[]', ?, ?, 'Africa/Lagos', 'physical', 'published', ?, '[]', '[]', ?, ?)`,
      [
        crypto.randomUUID(), communityId, organizer.id, nearVenueId, starts, ends, now, now, now,
        crypto.randomUUID(), communityId, organizer.id, farVenueId, starts, ends, now, now, now,
      ]
    );

    const nearbyRes = await fetch(
      `${baseUrl}/api/v1/events/nearby?latitude=9.0&longitude=7.0&radius_km=5`
    );
    assert.equal(nearbyRes.status, 200);
    const nearby = await nearbyRes.json();
    assert.deepEqual(nearby.map((e) => e.title), ['Near Event']);
    assert.ok(nearby[0].distance_km < 1);

    const badLatRes = await fetch(`${baseUrl}/api/v1/events/nearby?latitude=91&longitude=7.0`);
    assert.equal(badLatRes.status, 422);
  });

  it('handles event bookmarks and EventStaff delegation cleanly', async () => {
    const starts = addDays(new Date(), 4);
    const ends = addHours(starts, 2);
    const createRes = await fetch(`${baseUrl}/api/v1/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({
        community_id: communityId,
        title: 'Staffed Bookmarkable Event',
        description: 'Event for testing bookmarks and staff delegation.',
        category: 'workshop',
        starts_at: starts.toISOString(),
        ends_at: ends.toISOString(),
        location_type: 'online',
        online_url: 'https://example.com/staffed',
      }),
    });
    const ev = await createRes.json();

    // Unpublished event cannot be bookmarked (404)
    const unpubBookmark = await fetch(`${baseUrl}/api/v1/events/${ev.id}/bookmark`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${memberUser.token}` },
    });
    assert.equal(unpubBookmark.status, 404);

    await fetch(`${baseUrl}/api/v1/events/${ev.id}/publish`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });

    // Save bookmark idempotently
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/events/${ev.id}/bookmark`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${memberUser.token}` },
        })
      ).status,
      204
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/events/${ev.id}/bookmark`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${memberUser.token}` },
        })
      ).status,
      204
    );

    const statusJson = await (
      await fetch(`${baseUrl}/api/v1/events/${ev.id}/bookmark`, {
        headers: { Authorization: `Bearer ${memberUser.token}` },
      })
    ).json();
    assert.equal(statusJson.saved, true);

    const mine = await (
      await fetch(`${baseUrl}/api/v1/events/bookmarks/mine`, {
        headers: { Authorization: `Bearer ${memberUser.token}` },
      })
    ).json();
    assert.equal(mine.some((e) => e.id === ev.id), true);

    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/events/${ev.id}/bookmark`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${memberUser.token}` },
        })
      ).status,
      204
    );

    // Staff delegation
    const assignOutsider = await fetch(`${baseUrl}/api/v1/events/${ev.id}/staff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({ user_id: outsider.id, role: 'manager' }),
    });
    assert.equal(assignOutsider.status, 404);

    const assignMember = await fetch(`${baseUrl}/api/v1/events/${ev.id}/staff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({ user_id: memberUser.id, role: 'manager' }),
    });
    assert.equal(assignMember.status, 201);
    const staffItem = await assignMember.json();
    assert.equal(staffItem.role, 'manager');
    assert.equal(staffItem.is_active, true);

    // Delegated staff member CANNOT re-delegate (403)
    const redelegate = await fetch(`${baseUrl}/api/v1/events/${ev.id}/staff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memberUser.token}`,
      },
      body: JSON.stringify({ user_id: adminUser.id, role: 'check_in' }),
    });
    assert.equal(redelegate.status, 403);

    // staff/mine shows delegated event
    const staffMine = await (
      await fetch(`${baseUrl}/api/v1/events/staff/mine`, {
        headers: { Authorization: `Bearer ${memberUser.token}` },
      })
    ).json();
    assert.equal(staffMine.some((e) => e.id === ev.id && e.role === 'manager'), true);

    // Event analytics accessible by manager EventStaff, owner, admin, super_admin
    const analyticsRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/analytics`, {
      headers: { Authorization: `Bearer ${memberUser.token}` },
    });
    assert.equal(analyticsRes.status, 200);
    const analytics = await analyticsRes.json();
    assert.equal(analytics.event_id, ev.id);
    assert.equal(analytics.contribution_amount, '0.00');

    // Outsider denied analytics
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/events/${ev.id}/analytics`, {
          headers: { Authorization: `Bearer ${outsider.token}` },
        })
      ).status,
      403
    );

    // Revoke staff
    const revokeRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/staff/${staffItem.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(revokeRes.status, 200);
    assert.equal((await revokeRes.json()).is_active, false);

    // Revoked manager can no longer access analytics
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/events/${ev.id}/analytics`, {
          headers: { Authorization: `Bearer ${memberUser.token}` },
        })
      ).status,
      403
    );
  });

  it('uploads, signs, serves (with private no-store), replaces, and deletes event cover images', async () => {
    const starts = addDays(new Date(), 5);
    const ends = addHours(starts, 2);
    const createRes = await fetch(`${baseUrl}/api/v1/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({
        community_id: communityId,
        title: 'Cover Image Event',
        description: 'Testing local signed cover image upload.',
        category: 'technology',
        starts_at: starts.toISOString(),
        ends_at: ends.toISOString(),
        location_type: 'online',
        online_url: 'https://example.com/cover',
      }),
    });
    const ev = await createRes.json();
    const png = await createTestPng();

    // Spoofed content rejected with 422
    const spoofForm = new FormData();
    spoofForm.append('upload', new Blob([Buffer.from('not-a-png')], { type: 'image/png' }), 'bad.png');
    const spoofRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/cover-image`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizer.token}` },
      body: spoofForm,
    });
    assert.equal(spoofRes.status, 422);

    // Unauthorized outsider rejected with 403
    const denyForm = new FormData();
    denyForm.append('upload', new Blob([png], { type: 'image/png' }), 'cover.png');
    const denyRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/cover-image`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${outsider.token}` },
      body: denyForm,
    });
    assert.equal(denyRes.status, 403);

    // Valid upload
    const okForm = new FormData();
    okForm.append('upload', new Blob([png], { type: 'image/png' }), 'cover.png');
    const uploadRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/cover-image`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizer.token}` },
      body: okForm,
    });
    assert.equal(uploadRes.status, 200);
    const { cover_image_url: deliveryUrl } = await uploadRes.json();
    assert.ok(deliveryUrl.startsWith('/api/v1/events/media/local?'));

    const mediaRes = await fetch(`${baseUrl}${deliveryUrl}`);
    assert.equal(mediaRes.status, 200);
    assert.equal(mediaRes.headers.get('cache-control'), 'private, no-store');
    const downloaded = Buffer.from(await mediaRes.arrayBuffer());
    assert.equal(downloaded.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

    // Forged signature rejected with 403
    const forgedUrl = deliveryUrl.replace(/signature=[^&]+/, 'signature=forged');
    assert.equal((await fetch(`${baseUrl}${forgedUrl}`)).status, 403);

    const parsed = new URL(`http://localhost${deliveryUrl}`);
    const firstKey = parsed.searchParams.get('key');
    assert.ok(fs.existsSync(path.join(tmpUploadDir, firstKey)));

    // Replace cover -> first key removed
    const replaceForm = new FormData();
    replaceForm.append('upload', new Blob([png], { type: 'image/png' }), 'cover2.png');
    const replaceRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/cover-image`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${organizer.token}` },
      body: replaceForm,
    });
    assert.equal(replaceRes.status, 200);
    assert.equal(fs.existsSync(path.join(tmpUploadDir, firstKey)), false);
    const { cover_image_url: secondDeliveryUrl } = await replaceRes.json();

    // Delete cover -> 204 and local file gone
    const delRes = await fetch(`${baseUrl}/api/v1/events/${ev.id}/cover-image`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(delRes.status, 204);
    assert.equal((await fetch(`${baseUrl}${secondDeliveryUrl}`)).status, 404);

    // S3 storage upload + delivery + delete via app.locals.objectStorage + 'file' field fallback
    const fakeDeletes = [];
    const fakePuts = [];
    const s3Env = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: testEnv.secretKey,
      STORAGE_PROVIDER: 's3',
      STORAGE_BUCKET: 'private-media',
    });
    const s3App = await createApp({ db, env: s3Env });
    s3App.locals.objectStorage = {
      async put(key, data, contentType) {
        fakePuts.push({ key, bytes: data.length, contentType });
        return { key, url: `s3://private-media/${key}` };
      },
      async getUrl(key) {
        return `https://private.example/${key}?signed=1`;
      },
      async delete(key) {
        fakeDeletes.push(key);
      },
    };
    const s3Started = await startTestServer(s3App);
    try {
      const s3Form = new FormData();
      s3Form.append('file', new Blob([png], { type: 'image/png' }), 's3cover.png');
      const s3Upload = await fetch(`${s3Started.baseUrl}/api/v1/events/${ev.id}/cover-image`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${organizer.token}` },
        body: s3Form,
      });
      assert.equal(s3Upload.status, 200);
      const s3Json = await s3Upload.json();
      assert.ok(s3Json.cover_image_url.startsWith('https://private.example/communities/'));
      assert.equal(fakePuts.length, 1);

      const dbRow = await db.queryOne(`SELECT cover_image_url FROM events WHERE id = ?`, [ev.id]);
      assert.equal(dbRow.cover_image_url, `s3://private-media/${fakePuts[0].key}`);

      const s3Del = await fetch(`${s3Started.baseUrl}/api/v1/events/${ev.id}/cover-image`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${organizer.token}` },
      });
      assert.equal(s3Del.status, 204);
      assert.deepEqual(fakeDeletes, [fakePuts[0].key]);
    } finally {
      await new Promise((resolve) => s3Started.server.close(resolve));
    }
  });

  it('computes event analytics summary including tickets, verified attendance, contributions, badges, and points', async () => {
    const now = new Date();
    const starts = addDays(now, 1);
    const ends = addHours(starts, 2);
    const eventId = crypto.randomUUID();
    const ticketTypeId = crypto.randomUUID();
    const badgeId = crypto.randomUUID();

    await db.execute(
      `INSERT INTO events (id, community_id, organizer_id, title, slug, description, category, tags, starts_at, ends_at, timezone, location_type, status, published_at, required_verification_methods, peer_eligibility_statuses, created_at, updated_at)
       VALUES (?, ?, ?, 'Analytics Event', 'analytics-ev-1', 'Event analytics test', 'technology', '[]', ?, ?, 'Africa/Lagos', 'online', 'published', ?, '[]', '[]', ?, ?)`,
      [eventId, communityId, organizer.id, starts, ends, now, now, now]
    );
    await db.execute(
      `INSERT INTO ticket_types (id, event_id, name, price, currency, quantity, created_at, updated_at)
       VALUES (?, ?, 'Free Pass', 0.00, 'NGN', 50, ?, ?)`,
      [ticketTypeId, eventId, now, now]
    );
    await db.execute(
      `INSERT INTO tickets (id, public_id, qr_token, event_id, ticket_type_id, attendee_id, status, created_at, updated_at)
       VALUES (?, 'TKT-ANALYTICS-1', 'qr-analytics-1', ?, ?, ?, 'active', ?, ?)`,
      [crypto.randomUUID(), eventId, ticketTypeId, memberUser.id, now, now]
    );
    await db.execute(
      `INSERT INTO attendances (id, event_id, user_id, status, confidence_score, created_at, updated_at)
       VALUES (?, ?, ?, 'gps_verified', 40.00, ?, ?)`,
      [crypto.randomUUID(), eventId, memberUser.id, now, now]
    );
    await db.execute(
      `INSERT INTO badges (id, community_id, name, slug, category, requirements, created_at, updated_at)
       VALUES (?, ?, 'Event Badge', 'ev-badge-1', 'attendance', '{}', ?, ?)`,
      [badgeId, communityId, now, now]
    );
    await db.execute(
      `INSERT INTO badge_awards (id, badge_id, user_id, event_id, idempotency_key, awarded_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'ev-badge-award-1', ?, ?, ?)`,
      [crypto.randomUUID(), badgeId, memberUser.id, eventId, now, now, now]
    );
    await db.execute(
      `INSERT INTO contributions (id, community_id, event_id, contributor_id, contribution_type, amount, currency, purpose, occurred_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'monetary', 2500.00, 'NGN', 'Support', ?, 'verified', ?, ?)`,
      [crypto.randomUUID(), communityId, eventId, memberUser.id, now, now, now]
    );
    await db.execute(
      `INSERT INTO impact_transactions (id, idempotency_key, user_id, community_id, points, source_type, event_id, reason, status, created_at, updated_at)
       VALUES (?, 'analytics-pts-1', ?, ?, 10, 'attendance', ?, 'Attended', 'posted', ?, ?)`,
      [crypto.randomUUID(), memberUser.id, communityId, eventId, now, now]
    );

    const res = await fetch(`${baseUrl}/api/v1/events/${eventId}/analytics`, {
      headers: { Authorization: `Bearer ${superAdmin.token}` },
    });
    assert.equal(res.status, 200);
    const summary = await res.json();
    assert.equal(summary.tickets, 1);
    assert.equal(summary.checked_in, 1);
    assert.equal(summary.verified, 1);
    assert.equal(summary.contribution_amount, '2500.00');
    assert.equal(summary.badges_earned, 1);
    assert.equal(summary.impact_points, 10);
  });
});
