import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { TestPaymentProvider } from '../src/integrations/payments/index.js';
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
  return { userId, token, email };
}

describe('M2c Refunds, Partial Ticket Refunds & Fail-Closed Reconciliation', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let organizer;
  let buyer;
  let otherUser;
  let eventId;
  let paidTypeId;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-m2c-refunds-suite-only',
      PAYMENT_PROVIDER: 'test',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });
    const started = await startServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    organizer = await seedUser(db, testEnv, { email: 'org@ref.test', username: 'orgref' });
    buyer = await seedUser(db, testEnv, { email: 'buyer@ref.test', username: 'buyerref' });
    otherUser = await seedUser(db, testEnv, { email: 'other@ref.test', username: 'otherref' });

    const now = new Date();
    const orgId = crypto.randomUUID();
    const commId = crypto.randomUUID();
    eventId = crypto.randomUUID();
    paidTypeId = crypto.randomUUID();

    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Ref Org', 'ref-org', 1, 1, ?, ?)`,
      [orgId, organizer.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Ref Comm', 'ref-comm', 1, 1, 'active', 'open', ?, ?)`,
      [commId, orgId, now, now]
    );
    await db.execute(
      `INSERT INTO events
         (id, community_id, organizer_id, title, slug, description, category, tags,
          starts_at, ends_at, timezone, location_type, status, published_at,
          required_verification_methods, peer_eligibility_statuses, is_suspended, created_at, updated_at)
       VALUES (?, ?, ?, 'Refund Event', 'refund-event', 'Refundable', 'tech', '[]',
               ?, ?, 'Africa/Lagos', 'online', 'published', ?, '[]', '[]', 0, ?, ?)`,
      [eventId, commId, organizer.userId, addHours(now, 2), addHours(now, 6), now, now, now]
    );
    await db.execute(
      `INSERT INTO ticket_types (id, event_id, name, price, currency, quantity, visibility, max_per_user, max_per_order, created_at, updated_at)
       VALUES (?, ?, 'Standard', 50.00, 'NGN', 20, 'public', 1, 4, ?, ?)`,
      [paidTypeId, eventId, now, now]
    );
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.close();
  });

  async function createPaidConfirmedOrder(quantity = 2) {
    const order = await fetch(`${baseUrl}/api/v1/events/${eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: paidTypeId,
        quantity,
        idempotency_key: `ref-order-${crypto.randomUUID()}`,
      }),
    }).then((r) => r.json());

    const paymentId = crypto.randomUUID();
    const now = new Date();
    const ref = `success-${order.reference}`;
    await db.execute(
      `INSERT INTO payments (id, order_id, provider, provider_reference, idempotency_key, status, amount, currency, verified_at, provider_metadata, created_at, updated_at)
       VALUES (?, ?, 'test', ?, ?, 'successful', ?, 'NGN', ?, '{}', ?, ?)`,
      [paymentId, order.id, ref, `pay-${order.id}`, order.total_amount, now, now, now]
    );
    await db.execute(`UPDATE orders SET status = 'confirmed' WHERE id = ?`, [order.id]);
    await db.execute(`UPDATE tickets SET status = 'active' WHERE order_id = ?`, [order.id]);
    const tickets = await db.query(`SELECT * FROM tickets WHERE order_id = ? ORDER BY id`, [
      order.id,
    ]);
    return { order, paymentId, tickets };
  }

  it('refunds a single ticket of a multi-ticket order without affecting sibling tickets, then refunds remaining order', async () => {
    const { order, paymentId, tickets } = await createPaidConfirmedOrder(2);
    assert.equal(tickets.length, 2);

    // Other user cannot refund -> 403
    const forbidden = await fetch(`${baseUrl}/api/v1/payments/tickets/${tickets[0].id}/refund`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${otherUser.token}` },
    });
    assert.equal(forbidden.status, 403);

    // Refund first ticket -> 50.00 refunded, second ticket stays active, order stays confirmed
    const singleRes = await fetch(`${baseUrl}/api/v1/payments/tickets/${tickets[0].id}/refund`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${buyer.token}` },
    });
    assert.equal(singleRes.status, 200);
    const singleBody = await singleRes.json();
    assert.equal(singleBody.status, 'refunded');
    assert.equal(singleBody.completed, true);

    const sibling = await db.queryOne(`SELECT status FROM tickets WHERE id = ?`, [tickets[1].id]);
    assert.equal(sibling.status, 'active');
    const midOrder = await db.queryOne(`SELECT status FROM orders WHERE id = ?`, [order.id]);
    assert.equal(midOrder.status, 'confirmed');

    // Refund second ticket via full order refund -> refunds remaining 50.00 and transitions payment & order to refunded
    const orderRes = await fetch(`${baseUrl}/api/v1/payments/${paymentId}/refund`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${buyer.token}` },
    });
    assert.equal(orderRes.status, 200);
    const refundedOrder = await orderRes.json();
    assert.equal(refundedOrder.status, 'refunded');

    const finalPay = await db.queryOne(`SELECT status FROM payments WHERE id = ?`, [paymentId]);
    assert.equal(finalPay.status, 'refunded');

    // GET /payments/refunds/me lists buyer's refunds
    const myRefunds = await fetch(`${baseUrl}/api/v1/payments/refunds/me`, {
      headers: { Authorization: `Bearer ${buyer.token}` },
    }).then((r) => r.json());
    assert.ok(myRefunds.some((r) => r.payment_id === paymentId && r.amount === '50.00'));
  });

  it('blocks refund on checked-in/used ticket (409) and handles fail-closed provider errors + reconciliation', async () => {
    const { paymentId, tickets } = await createPaidConfirmedOrder(1);

    // Used ticket cannot be refunded -> 409
    await db.execute(`UPDATE tickets SET status = 'used', used_at = ? WHERE id = ?`, [
      new Date(),
      tickets[0].id,
    ]);
    const usedRes = await fetch(`${baseUrl}/api/v1/payments/tickets/${tickets[0].id}/refund`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${buyer.token}` },
    });
    assert.equal(usedRes.status, 409);

    // Create another paid order for fail-closed uncertain refund test
    const { order: order2, paymentId: paymentId2, tickets: tickets2 } =
      await createPaidConfirmedOrder(1);

    const flakyProvider = new TestPaymentProvider();
    flakyProvider.submitRefund = async () => {
      throw new Error('Gateway timeout');
    };
    flakyProvider.fetchRefund = async (reference) => ({
      reference,
      status: 'processed',
      amount: '50.00',
      currency: 'NGN',
      merchant_note: `miticketing-refund:${intentId}`,
    });

    app.locals.paymentProvider = flakyProvider;
    let intentId;
    try {
      const failRes = await fetch(`${baseUrl}/api/v1/payments/${paymentId2}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${buyer.token}` },
      });
      assert.equal(failRes.status, 502);

      // Durable intent is marked needs_review and ticket is refund_pending
      const intentRow = await db.queryOne(
        `SELECT * FROM payment_refunds WHERE payment_id = ?`,
        [paymentId2]
      );
      assert.ok(intentRow);
      assert.equal(intentRow.status, 'needs_review');
      intentId = intentRow.id;

      const tRow = await db.queryOne(`SELECT status FROM tickets WHERE id = ?`, [tickets2[0].id]);
      assert.equal(tRow.status, 'refund_pending');

      // Reconcile refund using provider_reference + merchant_note binding
      const recRes = await fetch(
        `${baseUrl}/api/v1/payments/refunds/${intentId}/reconcile`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${buyer.token}`,
          },
          body: JSON.stringify({ provider_reference: '991234' }),
        }
      );
      assert.equal(recRes.status, 200);
      const recBody = await recRes.json();
      assert.equal(recBody.status, 'processed');

      const finalOrder = await db.queryOne(`SELECT status FROM orders WHERE id = ?`, [order2.id]);
      assert.equal(finalOrder.status, 'refunded');
    } finally {
      delete app.locals.paymentProvider;
    }
  });
});
