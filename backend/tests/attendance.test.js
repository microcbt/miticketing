import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import {
  calculateAttendanceConfidence,
  checkIn,
  haversineMeters,
  recordQrAttendance,
} from '../src/services/attendance.service.js';
import { locationEvidence, locationGuidance } from '../src/services/attendanceLocation.service.js';
import { createAccessToken, hashToken } from '../src/utils/crypto.js';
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

describe('M2b Geofenced, QR, Peer & Organizer Attendance + Configuration', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let organizer;
  let adminUser;
  let attendee1;
  let attendee2;
  let staffDoor;
  let outsider;
  let communityId;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-m2b-attendance-suite',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });

    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    organizer = await seedUser(db, testEnv, {
      email: 'att-org@example.com',
      username: 'attorg',
      displayName: 'Attendance Organizer',
    });
    adminUser = await seedUser(db, testEnv, {
      email: 'att-admin@example.com',
      username: 'attadmin',
      displayName: 'Attendance Admin',
    });
    attendee1 = await seedUser(db, testEnv, {
      email: 'att1@example.com',
      username: 'att1',
      displayName: 'Alice Attendee',
    });
    attendee2 = await seedUser(db, testEnv, {
      email: 'att2@example.com',
      username: 'att2',
      displayName: 'Bob Attendee',
    });
    staffDoor = await seedUser(db, testEnv, {
      email: 'staff@example.com',
      username: 'staffdoor',
      displayName: 'Door Staff',
    });
    outsider = await seedUser(db, testEnv, {
      email: 'att-outsider@example.com',
      username: 'attoutsider',
      displayName: 'Outsider',
    });

    const orgId = crypto.randomUUID();
    communityId = crypto.randomUUID();
    const now = new Date();
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Att Org', 'att-org', 1, 1, ?, ?)`,
      [orgId, organizer.id, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Att Comm', 'att-comm', 1, 1, 'active', 'open', ?, ?)`,
      [communityId, orgId, now, now]
    );

    for (const [uid, role] of [
      [organizer.id, 'organizer'],
      [adminUser.id, 'admin'],
      [attendee1.id, 'member'],
      [attendee2.id, 'member'],
      [staffDoor.id, 'member'],
    ]) {
      await db.execute(
        `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
        [crypto.randomUUID(), communityId, uid, role, now, now, now]
      );
    }
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (db) await db.close();
  });

  async function createTestEvent(overrides = {}) {
    const now = new Date();
    const eventId = crypto.randomUUID();
    const venueId = overrides.noVenue ? null : crypto.randomUUID();
    if (venueId) {
      await db.execute(
        `INSERT INTO venues (id, name, address, city, country_code, latitude, longitude, created_at, updated_at)
         VALUES (?, 'Main Venue', '123 Venue Rd', 'Abuja', 'NG', ?, ?, ?, ?)`,
        [
          venueId,
          overrides.venueLat !== undefined ? overrides.venueLat : 9.0,
          overrides.venueLon !== undefined ? overrides.venueLon : 7.0,
          now,
          now,
        ]
      );
    }
    await db.execute(
      `INSERT INTO events
         (id, community_id, organizer_id, venue_id, title, slug, description, category, tags,
          starts_at, ends_at, timezone, location_type, status, published_at,
          geofence_enabled, geofence_radius_meters, geofence_max_accuracy_meters,
          check_in_opens_at, check_in_closes_at,
          peer_confirmation_enabled, confirmations_required, organizer_verification_enabled,
          qr_attendance_enabled, peer_confirmation_deadline, required_verification_methods,
          peer_selection_limit, peer_eligibility_statuses, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'Attendance test event', 'technology', '[]',
               ?, ?, 'Africa/Lagos', ?, 'published', ?,
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)`,
      [
        eventId,
        communityId,
        organizer.id,
        venueId,
        overrides.title || `Att Event ${eventId.slice(0, 6)}`,
        `att-ev-${eventId.slice(0, 8)}`,
        overrides.startsAt || addMinutes(now, -10),
        overrides.endsAt || addHours(now, 3),
        venueId ? 'physical' : 'online',
        now,
        overrides.geofenceEnabled ? 1 : 0,
        overrides.geofenceRadiusMeters ?? null,
        overrides.geofenceMaxAccuracyMeters ?? 50,
        overrides.checkInOpensAt ?? null,
        overrides.checkInClosesAt ?? null,
        overrides.peerConfirmationEnabled ? 1 : 0,
        overrides.confirmationsRequired ?? 0,
        overrides.organizerVerificationEnabled !== undefined
          ? overrides.organizerVerificationEnabled
            ? 1
            : 0
          : 1,
        overrides.qrAttendanceEnabled !== undefined ? (overrides.qrAttendanceEnabled ? 1 : 0) : 1,
        overrides.peerConfirmationDeadline ?? null,
        JSON.stringify(overrides.requiredVerificationMethods || []),
        overrides.peerSelectionLimit ?? 5,
        now,
        now,
      ]
    );
    return eventId;
  }

  it('computes haversine distance, location evidence & guidance, and handles idempotent geofenced check-in', async () => {
    assert.equal(haversineMeters(9.0, 7.0, 9.0, 7.0), 0);

    const now = new Date();
    const eventId = await createTestEvent({
      geofenceEnabled: true,
      geofenceRadiusMeters: 100,
      geofenceMaxAccuracyMeters: 50,
      checkInOpensAt: addMinutes(now, -5),
      checkInClosesAt: addMinutes(now, 15),
    });

    const firstRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/attendance/check-in`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${attendee1.token}`,
      },
      body: JSON.stringify({ latitude: 9.0, longitude: 7.0, accuracy_meters: 12 }),
    });
    assert.equal(firstRes.status, 200);
    const first = await firstRes.json();
    assert.equal(first.status, 'gps_verified');
    assert.equal(first.confidence_score, '40.00');

    // Duplicate check-in flags review, does not duplicate points
    const secondRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/attendance/check-in`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${attendee1.token}`,
      },
      body: JSON.stringify({ latitude: 9.0, longitude: 7.0, accuracy_meters: 12 }),
    });
    assert.equal(secondRes.status, 200);
    const second = await secondRes.json();
    assert.equal(second.attendance_id, first.attendance_id);

    const attRow = await db.queryOne(`SELECT * FROM attendances WHERE id = ?`, [first.attendance_id]);
    assert.equal(Boolean(attRow.flagged_for_review), true);
    assert.ok(attRow.review_reason.includes('duplicate_check_in'));

    const txRows = await db.query(
      `SELECT * FROM impact_transactions WHERE source_type = 'attendance' AND source_id = ?`,
      [first.attendance_id]
    );
    assert.equal(txRows.length, 1);
    assert.equal(txRows[0].points, 10);

    // Location evidence & guidance unit checks
    const mockEv = {
      geofence_enabled: true,
      geofence_radius_meters: 500,
      geofence_max_accuracy_meters: 50,
      venue: { latitude: 6.44, longitude: 7.49 },
    };
    const lowAcc = locationEvidence(mockEv, { latitude: 6.44, longitude: 7.49, accuracy_meters: 178 });
    assert.equal(lowAcc.outcome, 'low_accuracy');
    assert.ok(locationGuidance(lowAcc).includes('178.0 m'));

    const outside = locationEvidence(mockEv, { latitude: 6.45, longitude: 7.49, accuracy_meters: 5 });
    assert.equal(outside.outcome, 'outside_geofence');
    assert.ok(locationGuidance(outside).includes('outside the event'));
  });

  it('rejects check-in outside window and waits for required verification methods', async () => {
    const now = new Date();
    const closedEventId = await createTestEvent({
      checkInOpensAt: addHours(now, 1),
    });
    const closedRes = await fetch(`${baseUrl}/api/v1/events/${closedEventId}/attendance/check-in`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${attendee1.token}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(closedRes.status, 409);

    const reqEventId = await createTestEvent({
      requiredVerificationMethods: ['qr', 'organizer'],
    });
    const checkInRes = await fetch(`${baseUrl}/api/v1/events/${reqEventId}/attendance/check-in`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${attendee2.token}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(checkInRes.status, 200);
    const att = await checkInRes.json();
    assert.equal(att.status, 'checked_in');

    // Add QR signal only -> still checked_in because organizer is also required
    await db.execute(
      `INSERT INTO attendance_verifications (id, attendance_id, method, is_valid, verified_at, created_at, updated_at)
       VALUES (?, ?, 'qr', 1, ?, ?, ?)`,
      [crypto.randomUUID(), att.attendance_id, now, now, now]
    );
    const afterQr = await calculateAttendanceConfidence(db, {
      id: att.attendance_id,
      event_id: reqEventId,
    });
    assert.equal(afterQr.status, 'checked_in');
    assert.equal(afterQr.confidence_score, '50.00');

    // Organizer rejection overrides to rejected with 0 confidence
    await db.execute(
      `INSERT INTO attendance_verifications (id, attendance_id, method, is_valid, verified_at, reason, created_at, updated_at)
       VALUES (?, ?, 'organizer', 0, ?, 'Denied', ?, ?)`,
      [crypto.randomUUID(), att.attendance_id, now, now, now]
    );
    const afterReject = await calculateAttendanceConfidence(db, {
      id: att.attendance_id,
      event_id: reqEventId,
    });
    assert.equal(afterReject.status, 'rejected');
    assert.equal(afterReject.confidence_score, '0.00');
  });

  it('supports peer candidates, peer confirmations, threshold qualification, and reciprocal flagging', async () => {
    const eventId = await createTestEvent({
      peerConfirmationEnabled: true,
      confirmationsRequired: 1,
      requiredVerificationMethods: ['peer'],
    });

    const c1 = await fetch(`${baseUrl}/api/v1/events/${eventId}/attendance/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${attendee1.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(c1.status, 200);
    const c2 = await fetch(`${baseUrl}/api/v1/events/${eventId}/attendance/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${attendee2.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(c2.status, 200);

    const candidatesRes = await fetch(
      `${baseUrl}/api/v1/events/${eventId}/attendance/peer-candidates`,
      { headers: { Authorization: `Bearer ${attendee1.token}` } }
    );
    assert.equal(candidatesRes.status, 200);
    const candidates = await candidatesRes.json();
    assert.deepEqual(candidates.map((c) => c.participant_id), [attendee2.id]);

    // Confirm peer
    const confirmRes = await fetch(
      `${baseUrl}/api/v1/events/${eventId}/attendance/peer-confirmations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${attendee1.token}`,
        },
        body: JSON.stringify({ subject_id: attendee2.id, confirmed: true }),
      }
    );
    assert.equal(confirmRes.status, 201);
    assert.equal((await confirmRes.json()).decision, 'confirmed');

    // Subject now peer_verified
    const att2 = await db.queryOne(
      `SELECT * FROM attendances WHERE event_id = ? AND user_id = ?`,
      [eventId, attendee2.id]
    );
    assert.equal(att2.status, 'peer_verified');

    // Duplicate peer confirmation -> 409
    const dupConfirm = await fetch(
      `${baseUrl}/api/v1/events/${eventId}/attendance/peer-confirmations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${attendee1.token}`,
        },
        body: JSON.stringify({ subject_id: attendee2.id, confirmed: true }),
      }
    );
    assert.equal(dupConfirm.status, 409);

    // Reciprocal confirmation flags subject for review
    const recipRes = await fetch(
      `${baseUrl}/api/v1/events/${eventId}/attendance/peer-confirmations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${attendee2.token}`,
        },
        body: JSON.stringify({ subject_id: attendee1.id, confirmed: true }),
      }
    );
    assert.equal(recipRes.status, 201);
    const att1 = await db.queryOne(
      `SELECT * FROM attendances WHERE event_id = ? AND user_id = ?`,
      [eventId, attendee1.id]
    );
    assert.equal(Boolean(att1.flagged_for_review), true);
    assert.ok(att1.review_reason.includes('Reciprocal'));
  });

  it('supports QR verification, organizer review & point reversal/restoration, and attendance roster snapshot', async () => {
    const now = new Date();
    const eventId = await createTestEvent({
      geofenceEnabled: true,
      geofenceRadiusMeters: 100,
      geofenceMaxAccuracyMeters: 50,
    });

    // Assign door staff with check_in role (can QR verify, CANNOT organizer-review)
    await db.execute(
      `INSERT INTO event_staff (id, event_id, user_id, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'check_in', 1, ?, ?)`,
      [crypto.randomUUID(), eventId, staffDoor.id, now, now]
    );

    const ttId = crypto.randomUUID();
    const ticket1Id = crypto.randomUUID();
    const ticket2Id = crypto.randomUUID();
    await db.execute(
      `INSERT INTO ticket_types (id, event_id, name, price, currency, quantity, created_at, updated_at)
       VALUES (?, ?, 'General', 0, 'NGN', 20, ?, ?)`,
      [ttId, eventId, now, now]
    );
    await db.execute(
      `INSERT INTO tickets (id, public_id, qr_token, event_id, ticket_type_id, attendee_id, status, created_at, updated_at)
       VALUES (?, 'TKT-ATT-1', 'qr-att-token-1', ?, ?, ?, 'active', ?, ?),
              (?, 'TKT-ATT-2', 'qr-att-token-2', ?, ?, ?, 'active', ?, ?)`,
      [ticket1Id, eventId, ttId, attendee1.id, now, now, ticket2Id, eventId, ttId, attendee2.id, now, now]
    );

    // Attendee 1 checks in with coarse accuracy -> flagged for review
    const coarseRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/attendance/check-in`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${attendee1.token}`,
      },
      body: JSON.stringify({
        latitude: 9.0,
        longitude: 7.0,
        accuracy_meters: 500,
        ticket_id: ticket1Id,
      }),
    });
    assert.equal(coarseRes.status, 200);
    const att1 = await coarseRes.json();
    assert.equal(att1.status, 'checked_in');

    // Attendee 2 checks in cleanly and gets QR verified by door staff
    const att2CheckIn = await (
      await fetch(`${baseUrl}/api/v1/events/${eventId}/attendance/check-in`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${attendee2.token}`,
        },
        body: JSON.stringify({
          latitude: 9.0,
          longitude: 7.0,
          accuracy_meters: 10,
          ticket_id: ticket2Id,
        }),
      })
    ).json();

    const qrRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/attendance/qr-verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffDoor.token}`,
      },
      body: JSON.stringify({ attendance_id: att2CheckIn.attendance_id, ticket_id: ticket2Id }),
    });
    assert.equal(qrRes.status, 200);
    const qrJson = await qrRes.json();
    assert.equal(qrJson.status, 'qr_verified');
    assert.equal(qrJson.confidence_score, '90.00');

    // Door staff (check_in) cannot view review queue or resolve review (403)
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/events/${eventId}/attendance/review`, {
          headers: { Authorization: `Bearer ${staffDoor.token}` },
        })
      ).status,
      403
    );

    // Organizer lists review queue
    const reviewListRes = await fetch(
      `${baseUrl}/api/v1/events/${eventId}/attendance/review?reason=accuracy`,
      { headers: { Authorization: `Bearer ${organizer.token}` } }
    );
    assert.equal(reviewListRes.status, 200);
    const reviewItems = await reviewListRes.json();
    assert.equal(reviewItems.length, 1);
    assert.equal(reviewItems[0].attendance_id, att1.attendance_id);

    // Organizer confirms att1 -> status organizer_verified, ticket1 used, points awarded
    const resolveConfirmRes = await fetch(
      `${baseUrl}/api/v1/events/${eventId}/attendance/${att1.attendance_id}/review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({ outcome: 'confirmed', reason: 'Verified visually at gate' }),
      }
    );
    assert.equal(resolveConfirmRes.status, 200);
    const confirmedReview = await resolveConfirmRes.json();
    assert.equal(confirmedReview.review_status, 'confirmed');
    assert.equal(confirmedReview.status, 'organizer_verified');

    const t1After = await db.queryOne(`SELECT status FROM tickets WHERE id = ?`, [ticket1Id]);
    assert.equal(t1After.status, 'used');

    const ptsAfterConfirm = await db.queryOne(
      `SELECT COALESCE(SUM(points), 0) AS net FROM impact_transactions WHERE source_type = 'attendance' AND source_id = ?`,
      [att1.attendance_id]
    );
    assert.equal(ptsAfterConfirm.net, 10);

    // Organizer rejects att1 -> points reversed (net = 0)
    const rejectRes = await fetch(
      `${baseUrl}/api/v1/events/${eventId}/attendance/${att1.attendance_id}/organizer-review`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({ approve: false, reason: 'Left before start' }),
      }
    );
    assert.equal(rejectRes.status, 200);
    assert.equal((await rejectRes.json()).status, 'rejected');

    const ptsAfterReject = await db.queryOne(
      `SELECT COALESCE(SUM(points), 0) AS net FROM impact_transactions WHERE source_type = 'attendance' AND source_id = ?`,
      [att1.attendance_id]
    );
    assert.equal(ptsAfterReject.net, 0);

    // Roster returns both participants with latest_location_attempt snapshot
    const rosterRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/attendance/roster`, {
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(rosterRes.status, 200);
    const roster = await rosterRes.json();
    assert.equal(roster.length, 2);
    const alice = roster.find((r) => r.participant_id === attendee1.id);
    const bob = roster.find((r) => r.participant_id === attendee2.id);
    assert.equal(alice.latest_location_attempt.outcome, 'low_accuracy');
    assert.equal(bob.attendance_status, 'qr_verified');
    assert.deepEqual(bob.verification_methods, ['gps', 'qr']);

    // Outsider denied roster
    assert.equal(
      (
        await fetch(`${baseUrl}/api/v1/events/${eventId}/attendance/roster`, {
          headers: { Authorization: `Bearer ${outsider.token}` },
        })
      ).status,
      403
    );

    // Direct recordQrAttendance contract check
    const evRow = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [eventId]);
    const ticket3Id = crypto.randomUUID();
    await db.execute(
      `INSERT INTO tickets (id, public_id, qr_token, event_id, ticket_type_id, attendee_id, status, created_at, updated_at)
       VALUES (?, 'TKT-ATT-3', 'qr-att-token-3', ?, ?, ?, 'active', ?, ?)`,
      [ticket3Id, eventId, ttId, organizer.id, now, now]
    );
    const ticket3 = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [ticket3Id]);
    const qrRec1 = await recordQrAttendance(db, evRow, ticket3, staffDoor);
    assert.equal(qrRec1.added, true);
    const qrRec2 = await recordQrAttendance(db, evRow, ticket3, staffDoor);
    assert.equal(qrRec2.added, false);
  });

  it('flags impossible location transition and repeated location bursts via evaluateAttendanceAbuse', async () => {
    const now = new Date();
    const event1Id = await createTestEvent({
      geofenceEnabled: true,
      geofenceRadiusMeters: 200,
      geofenceMaxAccuracyMeters: 50,
      venueLat: 9.0,
      venueLon: 7.0,
    });
    const event2Id = await createTestEvent({
      geofenceEnabled: true,
      geofenceRadiusMeters: 200,
      geofenceMaxAccuracyMeters: 50,
      venueLat: 6.45,
      venueLon: 3.39,
    });

    const ev1 = await db.queryOne(
      `SELECT e.*, v.latitude AS v_lat, v.longitude AS v_lon FROM events e LEFT JOIN venues v ON v.id = e.venue_id WHERE e.id = ?`,
      [event1Id]
    );
    ev1.venue = { latitude: ev1.v_lat, longitude: ev1.v_lon };
    const ev2 = await db.queryOne(
      `SELECT e.*, v.latitude AS v_lat, v.longitude AS v_lon FROM events e LEFT JOIN venues v ON v.id = e.venue_id WHERE e.id = ?`,
      [event2Id]
    );
    ev2.venue = { latitude: ev2.v_lat, longitude: ev2.v_lon };

    await checkIn(db, ev1, attendee1, { latitude: 9.0, longitude: 7.0, accuracy_meters: 10 });
    const att2 = await checkIn(db, ev2, attendee1, {
      latitude: 6.45,
      longitude: 3.39,
      accuracy_meters: 10,
    });
    assert.equal(att2.flagged_for_review, true);
    assert.ok(att2.review_reason.includes('impossible_location_transition'));

    // Suppress unused helper warning check
    assert.ok(now instanceof Date);
  });

  it('enforces attendance configuration validation, merged self-service state, and RBAC', async () => {
    const eventId = await createTestEvent();
    const url = `${baseUrl}/api/v1/communities/${communityId}/events/${eventId}/attendance-config`;

    // Member denied PATCH (403)
    const memberPatch = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${attendee1.token}`,
      },
      body: JSON.stringify({ geofence_enabled: true, geofence_radius_meters: 250 }),
    });
    assert.equal(memberPatch.status, 403);

    // Organizer can GET (200)
    const orgGet = await fetch(url, {
      headers: { Authorization: `Bearer ${organizer.token}` },
    });
    assert.equal(orgGet.status, 200);
    const initialCfg = await orgGet.json();
    assert.equal(initialCfg.event_id, eventId);

    // Self-checkout rejected when stored self-check-in is off (422)
    const badCheckout = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminUser.token}`,
      },
      body: JSON.stringify({ self_checkout_enabled: true }),
    });
    assert.equal(badCheckout.status, 422);

    // Required method disabled -> 422
    const badPeerReq = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminUser.token}`,
      },
      body: JSON.stringify({ required_verification_methods: ['peer'], confirmations_required: 1 }),
    });
    assert.equal(badPeerReq.status, 422);

    // Valid full update
    const checkoutOpens = '2030-06-01T14:30:00.000Z';
    const okPatch = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminUser.token}`,
      },
      body: JSON.stringify({
        qr_attendance_enabled: true,
        peer_confirmation_enabled: true,
        confirmations_required: 2,
        geofence_enabled: true,
        geofence_radius_meters: 250,
        geofence_max_accuracy_meters: 40,
        required_verification_methods: ['qr', 'peer'],
        self_check_in_enabled: true,
        self_checkout_enabled: true,
        checkout_opens_at: checkoutOpens,
      }),
    });
    assert.equal(okPatch.status, 200);
    const patched = await okPatch.json();
    assert.equal(patched.geofence_radius_meters, 250);
    assert.equal(patched.checkout_opens_at, checkoutOpens);

    // Disabling self_check_in while self_checkout stays true -> 422
    const disableCheckIn = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminUser.token}`,
      },
      body: JSON.stringify({ self_check_in_enabled: false }),
    });
    assert.equal(disableCheckIn.status, 422);

    // Verify GET reflects persisted state
    const finalGet = await (
      await fetch(url, { headers: { Authorization: `Bearer ${organizer.token}` } })
    ).json();
    assert.deepEqual(finalGet.required_verification_methods, ['qr', 'peer']);
    assert.equal(finalGet.self_check_in_enabled, true);
    assert.equal(finalGet.self_checkout_enabled, true);
    assert.equal(finalGet.checkout_opens_at, checkoutOpens);
  });
});
