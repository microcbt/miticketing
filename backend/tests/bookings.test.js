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

async function seedUser(db, env, { email, username, displayName, role = 'participant' }) {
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
    [profileId, userId, username, displayName || username, now, now]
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

describe('M2c Project 5 Bookings & Orders Endpoints', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;

  let organizer;
  let managerStaff;
  let doorStaff;
  let buyerA;
  let buyerB;
  let superAdmin;
  let eventId;
  let paidTypeId;
  let freeTypeId;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-m2c-bookings-suite-only',
      PAYMENT_PROVIDER: 'test',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });
    const started = await startServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    organizer = await seedUser(db, testEnv, {
      email: 'org@bookings.test',
      username: 'orgbook',
      displayName: 'Organiser Book',
    });
    managerStaff = await seedUser(db, testEnv, {
      email: 'mgr@bookings.test',
      username: 'mgrbook',
      displayName: 'Manager Staff',
    });
    doorStaff = await seedUser(db, testEnv, {
      email: 'door@bookings.test',
      username: 'doorbook',
      displayName: 'Door Staff',
    });
    buyerA = await seedUser(db, testEnv, {
      email: 'alice@bookings.test',
      username: 'aliceb',
      displayName: 'Alice Buyer',
    });
    buyerB = await seedUser(db, testEnv, {
      email: 'bob@bookings.test',
      username: 'bobb',
      displayName: 'Bob Buyer',
    });
    superAdmin = await seedUser(db, testEnv, {
      email: 'admin@bookings.test',
      username: 'superb',
      displayName: 'Super Admin',
      role: 'super_admin',
    });

    const now = new Date();
    const orgId = crypto.randomUUID();
    const commId = crypto.randomUUID();
    const venueId = crypto.randomUUID();
    eventId = crypto.randomUUID();

    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Bookings Org', 'bookings-org', 1, 1, ?, ?)`,
      [orgId, organizer.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Bookings Comm', 'bookings-comm', 1, 1, 'active', 'open', ?, ?)`,
      [commId, orgId, now, now]
    );
    for (const [uid, role] of [
      [organizer.userId, 'organizer'],
      [managerStaff.userId, 'member'],
      [doorStaff.userId, 'member'],
      [buyerA.userId, 'member'],
      [buyerB.userId, 'member'],
    ]) {
      await db.execute(
        `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
        [crypto.randomUUID(), commId, uid, role, now, now, now]
      );
    }
    await db.execute(
      `INSERT INTO venues (id, name, address, city, country_code, created_at, updated_at)
       VALUES (?, 'Civic Center', '22 Broad St', 'Lagos', 'NG', ?, ?)`,
      [venueId, now, now]
    );
    await db.execute(
      `INSERT INTO events
         (id, community_id, organizer_id, venue_id, title, slug, description, category, tags,
          starts_at, ends_at, timezone, location_type, status, published_at,
          required_verification_methods, peer_eligibility_statuses, is_suspended, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'TechExpo 100% Live', 'techexpo-100', 'Expo', 'tech', '[]',
               ?, ?, 'Africa/Lagos', 'physical', 'published', ?, '[]', '[]', 0, ?, ?)`,
      [eventId, commId, organizer.userId, venueId, addHours(now, 2), addHours(now, 6), now, now, now]
    );
    await db.execute(
      `INSERT INTO event_staff (id, event_id, user_id, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'manager', 1, ?, ?)`,
      [crypto.randomUUID(), eventId, managerStaff.userId, now, now]
    );
    await db.execute(
      `INSERT INTO event_staff (id, event_id, user_id, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'check_in', 1, ?, ?)`,
      [crypto.randomUUID(), eventId, doorStaff.userId, now, now]
    );

    paidTypeId = crypto.randomUUID();
    freeTypeId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO ticket_types (id, event_id, name, price, currency, quantity, visibility, max_per_user, max_per_order, created_at, updated_at)
       VALUES (?, ?, 'VIP Paid', 150.00, 'NGN', 50, 'public', 1, 5, ?, ?)`,
      [paidTypeId, eventId, now, now]
    );
    await db.execute(
      `INSERT INTO ticket_types (id, event_id, name, price, currency, quantity, visibility, max_per_user, max_per_order, created_at, updated_at)
       VALUES (?, ?, 'Free GA', 0.00, 'NGN', 50, 'public', 1, 1, ?, ?)`,
      [freeTypeId, eventId, now, now]
    );
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.close();
  });

  it('paginates /orders/me & /reservations/me without join row multiplication and enforces /orders/:orderId ownership', async () => {
    // Alice buys 3 paid VIP tickets (1 order with 3 tickets) + 1 free GA ticket (confirmed)
    const paidRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerA.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: paidTypeId,
        quantity: 3,
        idempotency_key: `alice-vip-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(paidRes.status, 201);
    const paidOrder = await paidRes.json();

    const freeRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerA.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: freeTypeId,
        quantity: 1,
        idempotency_key: `alice-free-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(freeRes.status, 201);
    const freeOrder = await freeRes.json();

    // GET /orders/me -> total is 2 distinct orders (NOT 4 tickets)
    const myOrdersRes = await fetch(`${baseUrl}/api/v1/orders/me?limit=10&offset=0`, {
      headers: { Authorization: `Bearer ${buyerA.token}` },
    });
    assert.equal(myOrdersRes.status, 200);
    const myOrders = await myOrdersRes.json();
    assert.equal(myOrders.total, 2);
    assert.equal(myOrders.items.length, 2);
    const vipItem = myOrders.items.find((i) => i.order_id === paidOrder.id);
    assert.equal(vipItem.ticket_count, 3);
    assert.equal(vipItem.tickets.length, 3);
    assert.equal(vipItem.total_amount, '450.00');

    // Alias /reservations/me + status filter + ESCAPE '!' literal % search
    const aliasRes = await fetch(
      `${baseUrl}/api/v1/reservations/me?status=confirmed&q=${encodeURIComponent('100%')}`,
      { headers: { Authorization: `Bearer ${buyerA.token}` } }
    );
    assert.equal(aliasRes.status, 200);
    const aliasBody = await aliasRes.json();
    assert.equal(aliasBody.total, 1);
    assert.equal(aliasBody.items[0].order_id, freeOrder.id);

    // /orders/:orderId owner + SuperAdmin allowed; Bob gets 404
    const ownerDetail = await fetch(`${baseUrl}/api/v1/orders/${paidOrder.id}`, {
      headers: { Authorization: `Bearer ${buyerA.token}` },
    });
    assert.equal(ownerDetail.status, 200);
    const detailJson = await ownerDetail.json();
    assert.equal(detailJson.event.venue.name, 'Civic Center');
    assert.equal(detailJson.tickets.length, 3);

    const adminDetail = await fetch(`${baseUrl}/api/v1/orders/${paidOrder.id}`, {
      headers: { Authorization: `Bearer ${superAdmin.token}` },
    });
    assert.equal(adminDetail.status, 200);

    const bobDetail = await fetch(`${baseUrl}/api/v1/orders/${paidOrder.id}`, {
      headers: { Authorization: `Bearer ${buyerB.token}` },
    });
    assert.equal(bobDetail.status, 404);
  });

  it('serves /events/:eventId/bookings with isolated SQL aggregates and enforces RBAC & PATCH state guards', async () => {
    // Bob places a paid order (pending) and we insert a successful payment for a second paid order
    const bobPaidRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerB.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: paidTypeId,
        quantity: 2,
        idempotency_key: `bob-vip-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(bobPaidRes.status, 201);
    const bobOrder = await bobPaidRes.json();

    // Door staff (check_in) & buyerB cannot access organiser bookings -> 403
    const doorRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/bookings`, {
      headers: { Authorization: `Bearer ${doorStaff.token}` },
    });
    assert.equal(doorRes.status, 403);

    const buyerRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/bookings`, {
      headers: { Authorization: `Bearer ${buyerB.token}` },
    });
    assert.equal(buyerRes.status, 403);

    // Manager staff CAN access bookings + SQL aggregates
    const mgrRes = await fetch(
      `${baseUrl}/api/v1/events/${eventId}/bookings?ticket_type_id=${paidTypeId}`,
      { headers: { Authorization: `Bearer ${managerStaff.token}` } }
    );
    assert.equal(mgrRes.status, 200);
    const bookingsBody = await mgrRes.json();
    assert.equal(bookingsBody.total, 2); // Alice VIP + Bob VIP
    // Summary aggregates across ALL orders for the event:
    // Alice VIP: 450.00 (pending), Alice Free: 0.00 (confirmed), Bob VIP: 300.00 (pending)
    assert.equal(bookingsBody.summary.total_bookings, 3);
    assert.equal(bookingsBody.summary.total_revenue, '0.00'); // only confirmed counts toward revenue
    assert.equal(bookingsBody.summary.average_order_amount, '250.00');
    assert.equal(bookingsBody.summary.min_order_amount, '0.00');
    assert.equal(bookingsBody.summary.max_order_amount, '450.00');
    assert.equal(bookingsBody.summary.confirmed_count, 1);
    assert.equal(bookingsBody.summary.pending_count, 2);

    // PATCH pending paid order to confirmed WITHOUT successful payment -> 409
    const badConfirm = await fetch(`${baseUrl}/api/v1/events/${eventId}/bookings/${bobOrder.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({ status: 'confirmed' }),
    });
    assert.equal(badConfirm.status, 409);

    // Insert a successful payment on Bob's order, then PATCH to confirmed -> 200 & activates tickets!
    const now = new Date();
    const bobPaymentId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO payments (id, order_id, provider, provider_reference, idempotency_key, status, amount, currency, verified_at, provider_metadata, created_at, updated_at)
       VALUES (?, ?, 'test', ?, ?, 'successful', 300.00, 'NGN', ?, '{}', ?, ?)`,
      [bobPaymentId, bobOrder.id, `success-${bobOrder.reference}`, `pay-${bobOrder.id}`, now, now, now]
    );

    const goodConfirm = await fetch(`${baseUrl}/api/v1/events/${eventId}/bookings/${bobOrder.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({ status: 'confirmed', reason: 'Payment reconciled' }),
    });
    assert.equal(goodConfirm.status, 200);
    const confirmedBody = await goodConfirm.json();
    assert.equal(confirmedBody.status, 'confirmed');
    assert.ok(confirmedBody.tickets.every((t) => t.status === 'active'));

    // Try cancelling paid confirmed booking via PATCH -> 409 directing to refund endpoint
    const paidCancel = await fetch(`${baseUrl}/api/v1/events/${eventId}/bookings/${bobOrder.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizer.token}`,
      },
      body: JSON.stringify({ status: 'cancelled' }),
    });
    assert.equal(paidCancel.status, 409);
    const paidCancelJson = await paidCancel.json();
    assert.match(paidCancelJson.detail, /\/api\/v1\/payments\/.*\/refund/);

    // Verify SQL revenue updated to 300.00
    const afterConfirmList = await fetch(`${baseUrl}/api/v1/events/${eventId}/bookings`, {
      headers: { Authorization: `Bearer ${organizer.token}` },
    }).then((r) => r.json());
    assert.equal(afterConfirmList.event.id, eventId);
    assert.equal(afterConfirmList.summary.total_revenue, '300.00');
    assert.equal(afterConfirmList.summary.confirmed_count, 2);

    // Check audit log recorded order.booking_updated
    const auditRow = await db.queryOne(
      `SELECT * FROM audit_logs WHERE action = 'order.booking_updated' AND target_id = ?`,
      [bobOrder.id]
    );
    assert.ok(auditRow);

    // Cancel Alice's free confirmed order -> 200 & cancels ticket; cancel unpaid pending order -> 200
    const aliceOrders = await fetch(`${baseUrl}/api/v1/orders/me`, {
      headers: { Authorization: `Bearer ${buyerA.token}` },
    }).then((r) => r.json());
    const aliceFree = aliceOrders.items.find((i) => i.total_amount === '0.00');
    const cancelFree = await fetch(
      `${baseUrl}/api/v1/events/${eventId}/bookings/${aliceFree.order_id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({ status: 'cancelled', reason: 'Duplicate registration' }),
      }
    );
    assert.equal(cancelFree.status, 200);
    assert.equal((await cancelFree.json()).status, 'cancelled');

    // Mark an order expired and verify PATCH returns 409
    await db.execute(`UPDATE orders SET status = 'expired' WHERE id = ?`, [aliceFree.order_id]);
    const expiredPatch = await fetch(
      `${baseUrl}/api/v1/events/${eventId}/bookings/${aliceFree.order_id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${organizer.token}`,
        },
        body: JSON.stringify({ status: 'confirmed' }),
      }
    );
    assert.equal(expiredPatch.status, 409);
  });
});
