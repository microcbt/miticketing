import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { createAccessToken } from '../src/utils/crypto.js';
import { addDays, addHours } from '../src/utils/datetime.js';

async function startServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function seedUser(db, env, { email, username, role = 'participant' }) {
  const userId = crypto.randomUUID();
  const profileId = crypto.randomUUID();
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
    [profileId, userId, username, username, now, now]
  );
  await db.execute(
    `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sessionId, userId, crypto.randomBytes(32).toString('hex'), addDays(now, 7), now, now]
  );
  const token = createAccessToken(userId, role, {
    sessionId,
    secretKey: env.secretKey,
    expiresInMinutes: 60,
    environment: env.environment,
  });
  return { userId, token, email, username };
}

async function seedEventFixture(db, env) {
  const organizer = await seedUser(db, env, {
    email: 'org@tickets.test',
    username: 'ticketorg',
  });
  const doorStaff = await seedUser(db, env, {
    email: 'door@tickets.test',
    username: 'doorstaff',
  });
  const buyer1 = await seedUser(db, env, {
    email: 'buyer1@tickets.test',
    username: 'buyer1',
  });
  const buyer2 = await seedUser(db, env, {
    email: 'buyer2@tickets.test',
    username: 'buyer2',
  });

  const now = new Date();
  const orgId = crypto.randomUUID();
  const commId = crypto.randomUUID();
  const venueId = crypto.randomUUID();
  const eventId = crypto.randomUUID();

  await db.execute(
    `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
     VALUES (?, ?, 'Ticket Org', ?, 1, 1, ?, ?)`,
    [orgId, organizer.userId, `org-${crypto.randomUUID().slice(0, 6)}`, now, now]
  );
  await db.execute(
    `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
     VALUES (?, ?, 'Ticket Comm', ?, 1, 1, 'active', 'open', ?, ?)`,
    [commId, orgId, `comm-${crypto.randomUUID().slice(0, 6)}`, now, now]
  );
  for (const [uid, role] of [
    [organizer.userId, 'organizer'],
    [doorStaff.userId, 'member'],
    [buyer1.userId, 'member'],
    [buyer2.userId, 'member'],
  ]) {
    await db.execute(
      `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
      [crypto.randomUUID(), commId, uid, role, now, now, now]
    );
  }
  await db.execute(
    `INSERT INTO venues (id, name, address, city, country_code, latitude, longitude, created_at, updated_at)
     VALUES (?, 'Main Hall', '10 Marina Rd', 'Lagos', 'NG', 6.4541, 3.3947, ?, ?)`,
    [venueId, now, now]
  );
  await db.execute(
    `INSERT INTO events
       (id, community_id, organizer_id, venue_id, title, slug, description, category, tags,
        starts_at, ends_at, timezone, location_type, status, published_at,
        geofence_enabled, geofence_radius_meters, geofence_max_accuracy_meters,
        self_check_in_enabled, self_checkout_enabled, organizer_verification_enabled,
        qr_attendance_enabled, required_verification_methods, peer_eligibility_statuses,
        is_suspended, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'Ticketing Summit', ?, 'Summit desc', 'tech', '[]',
             ?, ?, 'Africa/Lagos', 'physical', 'published', ?,
             1, 200, 100,
             1, 1, 1,
             1, '["gps"]', '[]',
             0, ?, ?)`,
    [
      eventId,
      commId,
      organizer.userId,
      venueId,
      `summit-${crypto.randomUUID().slice(0, 6)}`,
      addHours(now, -1),
      addHours(now, 4),
      now,
      now,
      now,
    ]
  );
  await db.execute(
    `INSERT INTO event_staff (id, event_id, user_id, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 'ticket_validator', 1, ?, ?)`,
    [crypto.randomUUID(), eventId, doorStaff.userId, now, now]
  );

  return { organizer, doorStaff, buyer1, buyer2, commId, eventId };
}

describe('M2c Ticketing, Transfers, Entitlements & Ticket Type Delete', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let fix;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-m2c-tickets-suite-only',
      PAYMENT_PROVIDER: 'test',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });
    const started = await startServer(app);
    server = started.server;
    baseUrl = started.baseUrl;
    fix = await seedEventFixture(db, testEnv);
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.close();
  });

  it('creates, updates, enforces visibility & free-ticket ceiling, and deletes unreferenced ticket types (204) vs 409 when tickets exist', async () => {
    // Create hidden type & public free type
    const hiddenRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/ticket-types`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.organizer.token}`,
      },
      body: JSON.stringify({
        name: 'VIP Hidden',
        price: 5000,
        quantity: 10,
        visibility: 'hidden',
      }),
    });
    assert.equal(hiddenRes.status, 201);
    const hiddenType = await hiddenRes.json();

    const freeRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/ticket-types`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.organizer.token}`,
      },
      body: JSON.stringify({
        name: 'Free Pass',
        price: 0,
        quantity: 20,
        max_per_order: 4, // should be clamped to 1
      }),
    });
    assert.equal(freeRes.status, 201);
    const freeType = await freeRes.json();
    assert.equal(freeType.price, '0.00');
    assert.equal(freeType.max_per_order, 1);

    // Public listing hides hiddenType, maintainer sees both
    const publicList = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/ticket-types`).then(
      (r) => r.json()
    );
    assert.equal(publicList.some((t) => t.id === hiddenType.id), false);
    assert.equal(publicList.some((t) => t.id === freeType.id), true);

    const orgList = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/ticket-types`, {
      headers: { Authorization: `Bearer ${fix.organizer.token}` },
    }).then((r) => r.json());
    assert.equal(orgList.some((t) => t.id === hiddenType.id), true);

    // Delete unreferenced hidden ticket type -> 204 + audit log
    const delHidden = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/ticket-types/${hiddenType.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${fix.organizer.token}` },
      }
    );
    assert.equal(delHidden.status, 204);
    const delAudit = await db.queryOne(
      `SELECT * FROM audit_logs WHERE action = 'ticket_type.deleted' AND target_id = ?`,
      [hiddenType.id]
    );
    assert.ok(delAudit);

    // Order a free ticket -> confirms immediately
    const orderRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.buyer1.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: freeType.id,
        quantity: 1,
        idempotency_key: `free-order-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(orderRes.status, 201);
    const order = await orderRes.json();
    assert.equal(order.status, 'confirmed');
    assert.equal(order.total_amount, '0.00');

    // PATCH price after ticket issued -> 409
    const patchPrice = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/ticket-types/${freeType.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fix.organizer.token}`,
        },
        body: JSON.stringify({ price: 100 }),
      }
    );
    assert.equal(patchPrice.status, 409);

    // DELETE ticket type with tickets referencing it -> 409 Conflict
    const delFree = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/ticket-types/${freeType.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${fix.organizer.token}` },
      }
    );
    assert.equal(delFree.status, 409);

    // Even if ticket is cancelled, DELETE still returns 409 (ON DELETE RESTRICT parity)
    const wallet = await fetch(`${baseUrl}/api/v1/tickets/me`, {
      headers: { Authorization: `Bearer ${fix.buyer1.token}` },
    }).then((r) => r.json());
    const freeTicket = wallet.find((t) => t.ticket_type_id === freeType.id);
    assert.ok(freeTicket);
    const cancelRes = await fetch(`${baseUrl}/api/v1/tickets/${freeTicket.id}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fix.buyer1.token}` },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).status, 'cancelled');

    const delAfterCancel = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/ticket-types/${freeType.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${fix.organizer.token}` },
      }
    );
    assert.equal(delAfterCancel.status, 409);
  });

  it('prevents overselling under concurrent reservations', async () => {
    const typeRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/ticket-types`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.organizer.token}`,
      },
      body: JSON.stringify({
        name: 'Scarce Tier',
        price: 100,
        quantity: 2,
        max_per_order: 1,
      }),
    });
    assert.equal(typeRes.status, 201);
    const scarce = await typeRes.json();

    const concurrentUsers = [];
    for (let i = 0; i < 5; i += 1) {
      concurrentUsers.push(
        await seedUser(db, testEnv, {
          email: `race-${i}@tickets.test`,
          username: `raceuser${i}`,
        })
      );
    }

    const responses = await Promise.all(
      concurrentUsers.map((u, idx) =>
        fetch(`${baseUrl}/api/v1/events/${fix.eventId}/orders`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${u.token}`,
          },
          body: JSON.stringify({
            ticket_type_id: scarce.id,
            quantity: 1,
            idempotency_key: `race-key-${idx}-${crypto.randomUUID()}`,
          }),
        })
      )
    );

    const statuses = responses.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 201, 409, 409, 409]);

    const heldCount = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM tickets WHERE ticket_type_id = ?`,
      [scarce.id]
    );
    assert.equal(Number(heldCount.cnt), 2);
  });

  it('supports QR validation, transfer lifecycle, self check-in/out, and entitlement redemption', async () => {
    const typeRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/ticket-types`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.organizer.token}`,
      },
      body: JSON.stringify({
        name: 'Summit Pass',
        price: 0,
        quantity: 10,
      }),
    });
    const passType = await typeRes.json();

    // Create entitlement requiring check-in & staff validation
    const entRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/entitlements`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.organizer.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: passType.id,
        name: 'Lunch Voucher',
        requires_check_in: true,
        requires_staff_validation: true,
      }),
    });
    assert.equal(entRes.status, 201);
    const entitlement = await entRes.json();

    // Buyer1 gets free ticket
    const orderRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.buyer1.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: passType.id,
        quantity: 1,
        idempotency_key: `pass-order-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(orderRes.status, 201);

    let wallet1 = await fetch(`${baseUrl}/api/v1/tickets/me`, {
      headers: { Authorization: `Bearer ${fix.buyer1.token}` },
    }).then((r) => r.json());
    const ticket = wallet1.find((t) => t.ticket_type_id === passType.id);
    assert.ok(ticket);

    // Transfer ticket to Buyer2
    const transferRes = await fetch(`${baseUrl}/api/v1/tickets/${ticket.id}/transfers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.buyer1.token}`,
      },
      body: JSON.stringify({ recipient_email: fix.buyer2.email }),
    });
    assert.equal(transferRes.status, 201);
    const transfer = await transferRes.json();
    const token = transfer.share_url.split('/claim/')[1];

    // Anonymous preview
    const previewRes = await fetch(`${baseUrl}/api/v1/tickets/transfers/${token}`);
    assert.equal(previewRes.status, 200);
    const preview = await previewRes.json();
    assert.equal(preview.claimable, true);
    assert.equal(preview.event_title, 'Ticketing Summit');

    // Claim by Buyer2
    const claimRes = await fetch(`${baseUrl}/api/v1/tickets/transfers/${token}/claim`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fix.buyer2.token}` },
    });
    assert.equal(claimRes.status, 200);
    const claimed = await claimRes.json();
    assert.equal(claimed.attendee_id, fix.buyer2.userId);

    // Duplicate claim -> 409
    const dupClaim = await fetch(`${baseUrl}/api/v1/tickets/transfers/${token}/claim`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fix.buyer1.token}` },
    });
    assert.equal(dupClaim.status, 409);

    // Outside geofence check-in -> 422 + location audit persisted
    const badCheckIn = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/tickets/${ticket.id}/check-in`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fix.buyer2.token}`,
        },
        body: JSON.stringify({ latitude: 9.0, longitude: 7.0, accuracy_meters: 10 }),
      }
    );
    assert.equal(badCheckIn.status, 422);

    // Inside geofence check-in -> 200
    const goodCheckIn = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/tickets/${ticket.id}/check-in`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fix.buyer2.token}`,
        },
        body: JSON.stringify({ latitude: 6.4541, longitude: 3.3947, accuracy_meters: 10 }),
      }
    );
    assert.equal(goodCheckIn.status, 200);
    const checkInBody = await goodCheckIn.json();
    assert.equal(checkInBody.status, 'gps_verified');

    // Issue redemption credential
    const issueRes = await fetch(
      `${baseUrl}/api/v1/tickets/${ticket.id}/entitlements/${entitlement.id}/redemption`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fix.buyer2.token}`,
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(issueRes.status, 200);
    const issued = await issueRes.json();
    assert.equal(issued.status, 'issued');
    assert.equal(issued.code.length, 4);

    // Door staff validates redemption
    const valRedeem = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/redemptions/validate`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fix.doorStaff.token}`,
        },
        body: JSON.stringify({ code: issued.code }),
      }
    );
    assert.equal(valRedeem.status, 200);
    assert.equal((await valRedeem.json()).result, 'redeemed');

    // Self check-out without coordinates on geofenced event -> 422
    const emptyCheckOutRes = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/tickets/${ticket.id}/check-out`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fix.buyer2.token}`,
        },
      }
    );
    assert.equal(emptyCheckOutRes.status, 422);

    // Self check-out with venue coordinates -> 200
    const checkOutRes = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/tickets/${ticket.id}/check-out`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fix.buyer2.token}`,
        },
        body: JSON.stringify({ latitude: 6.4541, longitude: 3.3947, accuracy_meters: 10 }),
      }
    );
    assert.equal(checkOutRes.status, 200);
    assert.ok((await checkOutRes.json()).checked_out_at);

    // Ticket detail & redemption history
    const detailRes = await fetch(`${baseUrl}/api/v1/tickets/${ticket.id}`, {
      headers: { Authorization: `Bearer ${fix.buyer2.token}` },
    });
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.entitlements.length, 1);
    assert.equal(detail.entitlements[0].status, 'redeemed');

    const redemptionsRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/redemptions`, {
      headers: { Authorization: `Bearer ${fix.organizer.token}` },
    });
    assert.equal(redemptionsRes.status, 200);
    assert.equal((await redemptionsRes.json()).length, 1);

    // QR admission scan on already used ticket -> already_used
    const qrScan = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/tickets/validate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.doorStaff.token}`,
      },
      body: JSON.stringify({ qr_token: claimed.qr_token }),
    });
    assert.equal(qrScan.status, 200);
    assert.equal((await qrScan.json()).result, 'already_used');

    // Fresh ticket QR admission scan -> valid + records QR attendance
    const freshOrderRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.buyer1.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: passType.id,
        quantity: 1,
        idempotency_key: `fresh-qr-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(freshOrderRes.status, 201);
    const freshWallet = await fetch(`${baseUrl}/api/v1/tickets/me`, {
      headers: { Authorization: `Bearer ${fix.buyer1.token}` },
    }).then((r) => r.json());
    const freshTicket = freshWallet.find((t) => t.ticket_type_id === passType.id);
    assert.ok(freshTicket);

    const validQrScan = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/tickets/validate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.doorStaff.token}`,
      },
      body: JSON.stringify({ qr_token: freshTicket.qr_token }),
    });
    assert.equal(validQrScan.status, 200);
    const validQrJson = await validQrScan.json();
    assert.equal(validQrJson.result, 'valid');
    assert.equal(validQrJson.ticket.status, 'used');
  });

  it('allows extending or removing sales_end on a ticket type with prior sales after sales_end expires', async () => {
    const now = new Date();
    const createRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/ticket-types`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.organizer.token}`,
      },
      body: JSON.stringify({
        name: 'Extendable VIP',
        price: 5000,
        currency: 'NGN',
        quantity: 50,
        max_per_user: 2,
        max_per_order: 2,
        sales_start: addHours(now, -24).toISOString(),
        sales_end: addHours(now, 2).toISOString(),
      }),
    });
    assert.equal(createRes.status, 201);
    const vipType = await createRes.json();

    // Buyer1 reserves 1 ticket while sales are open (so sold/held > 0)
    const firstOrderRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.buyer1.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: vipType.id,
        quantity: 1,
        idempotency_key: `vip-open-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(firstOrderRes.status, 201);

    // Simulate sales_end having expired in the past
    const expiredEnd = addHours(now, -2).toISOString();
    const closeRes = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/ticket-types/${vipType.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fix.organizer.token}`,
        },
        body: JSON.stringify({ sales_end: expiredEnd }),
      }
    );
    assert.equal(closeRes.status, 200);

    // Buyer2 cannot buy while sales_end is in the past -> 409 'Ticket sales have ended'
    const blockedRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.buyer2.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: vipType.id,
        quantity: 1,
        idempotency_key: `vip-blocked-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(blockedRes.status, 409);
    assert.equal((await blockedRes.json()).detail, 'Ticket sales have ended');

    // Organiser extends sales_end by +7 days despite existing issued ticket -> 200
    const extendedEnd = addDays(now, 7).toISOString();
    const extendRes = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/ticket-types/${vipType.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fix.organizer.token}`,
        },
        body: JSON.stringify({ sales_end: extendedEnd }),
      }
    );
    assert.equal(extendRes.status, 200);
    const extendedType = await extendRes.json();
    assert.equal(extendedType.sales_end, extendedEnd);

    // Buyer2 can now reserve a ticket immediately -> 201
    const reopenedRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.buyer2.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: vipType.id,
        quantity: 1,
        idempotency_key: `vip-reopened-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(reopenedRes.status, 201);

    // Free ticket without explicit sales_end resolves sales_end to event.ends_at,
    // rejects sales_end beyond event.ends_at (422), and ends when event.ends_at passes (409)
    const freeAutoRes = await fetch(`${baseUrl}/api/v1/events/${fix.eventId}/ticket-types`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.organizer.token}`,
      },
      body: JSON.stringify({
        name: 'Auto-End Free Pass',
        price: 0,
        currency: 'NGN',
        quantity: 20,
      }),
    });
    assert.equal(freeAutoRes.status, 201);
    const freeAuto = await freeAutoRes.json();
    const evRow = await db.queryOne(`SELECT ends_at FROM events WHERE id = ?`, [fix.eventId]);
    assert.equal(freeAuto.sales_end, new Date(evRow.ends_at).toISOString());

    // Setting free ticket sales_end past event.ends_at is rejected (422)
    const pastEventEndRes = await fetch(
      `${baseUrl}/api/v1/events/${fix.eventId}/ticket-types/${freeAuto.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fix.organizer.token}`,
        },
        body: JSON.stringify({ sales_end: addDays(new Date(evRow.ends_at), 3).toISOString() }),
      }
    );
    assert.equal(pastEventEndRes.status, 422);

    // Once the event has ended, free ticket claiming is blocked with 409 'Ticket sales have ended'
    const endedEventId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO events
         (id, community_id, organizer_id, title, slug, description, category, tags,
          starts_at, ends_at, timezone, location_type, status, published_at,
          required_verification_methods, peer_eligibility_statuses, is_suspended, created_at, updated_at)
       VALUES (?, ?, ?, 'Ended Event', ?, 'Already finished', 'tech', '[]',
               ?, ?, 'Africa/Lagos', 'online', 'published', ?,
               '["qr"]', '[]', 0, ?, ?)`,
      [
        endedEventId,
        fix.commId,
        fix.organizer.userId,
        `ended-${crypto.randomUUID().slice(0, 6)}`,
        addHours(now, -5),
        addHours(now, -1),
        addHours(now, -6),
        now,
        now,
      ]
    );
    const endedFreeId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO ticket_types
         (id, event_id, name, price, currency, quantity, sales_start, sales_end,
          visibility, max_per_user, max_per_order, created_at, updated_at)
       VALUES (?, ?, 'Ended Free Tier', '0.00', 'NGN', 50, NULL, NULL, 'public', 1, 1, ?, ?)`,
      [endedFreeId, endedEventId, now, now]
    );
    const claimAfterEndRes = await fetch(`${baseUrl}/api/v1/events/${endedEventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fix.buyer1.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: endedFreeId,
        quantity: 1,
        idempotency_key: `ended-free-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(claimAfterEndRes.status, 409);
    assert.equal((await claimAfterEndRes.json()).detail, 'Ticket sales have ended');
  });
});
