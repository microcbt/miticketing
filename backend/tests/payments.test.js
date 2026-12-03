import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import {
  FlutterwaveProvider,
  PaystackProvider,
  StripeProvider,
} from '../src/integrations/payments/index.js';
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

describe('M2c Payments, Idempotency, Cancellation, Reconciliation & Webhook HMAC', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let organizer;
  let buyer;
  let otherBuyer;
  let eventId;
  let ticketTypeId;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-m2c-payments-suite-only',
      PAYMENT_PROVIDER: 'test',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });
    const started = await startServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    organizer = await seedUser(db, testEnv, { email: 'org@pay.test', username: 'orgpay' });
    buyer = await seedUser(db, testEnv, { email: 'buyer@pay.test', username: 'buyerpay' });
    otherBuyer = await seedUser(db, testEnv, { email: 'other@pay.test', username: 'otherpay' });

    const now = new Date();
    const orgId = crypto.randomUUID();
    const commId = crypto.randomUUID();
    eventId = crypto.randomUUID();
    ticketTypeId = crypto.randomUUID();

    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Pay Org', 'pay-org', 1, 1, ?, ?)`,
      [orgId, organizer.userId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Pay Comm', 'pay-comm', 1, 1, 'active', 'open', ?, ?)`,
      [commId, orgId, now, now]
    );
    await db.execute(
      `INSERT INTO events
         (id, community_id, organizer_id, title, slug, description, category, tags,
          starts_at, ends_at, timezone, location_type, status, published_at,
          required_verification_methods, peer_eligibility_statuses, is_suspended, created_at, updated_at)
       VALUES (?, ?, ?, 'Pay Conference', 'pay-conf', 'Paid conf', 'tech', '[]',
               ?, ?, 'Africa/Lagos', 'online', 'published', ?, '[]', '[]', 0, ?, ?)`,
      [eventId, commId, organizer.userId, addHours(now, 2), addHours(now, 5), now, now, now]
    );
    await db.execute(
      `INSERT INTO ticket_types (id, event_id, name, price, currency, quantity, visibility, max_per_user, max_per_order, created_at, updated_at)
       VALUES (?, ?, 'Standard', 100.00, 'NGN', 20, 'public', 1, 4, ?, ?)`,
      [ticketTypeId, eventId, now, now]
    );
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.close();
  });

  it('initializes payment idempotently, rejects IDOR, verifies payment, and activates tickets', async () => {
    const orderRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: ticketTypeId,
        quantity: 1,
        idempotency_key: `pay-order-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(orderRes.status, 201);
    const order = await orderRes.json();

    // Update order reference so TestPaymentProvider.verify returns success
    const successRef = `success-${order.reference}`;
    await db.execute(`UPDATE orders SET reference = ? WHERE id = ?`, [successRef, order.id]);

    const payKey = `pay-init-${crypto.randomUUID()}`;
    const initRes = await fetch(`${baseUrl}/api/v1/payments/initialize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({ order_id: order.id, idempotency_key: payKey }),
    });
    assert.equal(initRes.status, 200);
    const initBody = await initRes.json();
    assert.equal(initBody.provider_reference, successRef);

    // Idempotent replay returns same payment_id
    const replayRes = await fetch(`${baseUrl}/api/v1/payments/initialize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({ order_id: order.id, idempotency_key: payKey }),
    });
    assert.equal(replayRes.status, 200);
    assert.equal((await replayRes.json()).payment_id, initBody.payment_id);

    // Other user cannot view or verify -> 404
    const idorRes = await fetch(`${baseUrl}/api/v1/payments/${initBody.payment_id}`, {
      headers: { Authorization: `Bearer ${otherBuyer.token}` },
    });
    assert.equal(idorRes.status, 404);

    // Verify via verify-reference
    const verifyRes = await fetch(`${baseUrl}/api/v1/payments/verify-reference`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({ provider_reference: successRef }),
    });
    assert.equal(verifyRes.status, 200);
    const verified = await verifyRes.json();
    assert.equal(verified.status, 'successful');
    assert.equal(verified.order_status, 'confirmed');

    // Ticket is now active in wallet
    const wallet = await fetch(`${baseUrl}/api/v1/tickets/me`, {
      headers: { Authorization: `Bearer ${buyer.token}` },
    }).then((r) => r.json());
    assert.ok(wallet.some((t) => t.order_id === order.id && t.status === 'active'));

    // Reconcile reports 0 mismatches
    const recRes = await fetch(`${baseUrl}/api/v1/payments/${initBody.payment_id}/reconcile`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${buyer.token}` },
    });
    assert.equal(recRes.status, 200);
    assert.deepEqual((await recRes.json()).mismatches, []);
  });

  it('releases abandoned checkout via /payments/cancel and verifies Paystack/Flutterwave/Stripe rawBody webhook HMAC', async () => {
    const orderRes = await fetch(`${baseUrl}/api/v1/events/${eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${otherBuyer.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: ticketTypeId,
        quantity: 1,
        idempotency_key: `cancel-order-${crypto.randomUUID()}`,
      }),
    });
    assert.equal(orderRes.status, 201);
    const order = await orderRes.json();

    const initRes = await fetch(`${baseUrl}/api/v1/payments/initialize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${otherBuyer.token}`,
      },
      body: JSON.stringify({
        order_id: order.id,
        idempotency_key: `cancel-init-${crypto.randomUUID()}`,
      }),
    });
    const initBody = await initRes.json();

    // TestPaymentProvider.verify returns 'failed' (abandoned) for non-'success-' references
    const cancelRes = await fetch(`${baseUrl}/api/v1/payments/cancel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${otherBuyer.token}`,
      },
      body: JSON.stringify({ order_id: order.id }),
    });
    assert.equal(cancelRes.status, 200);
    const cancelJson = await cancelRes.json();
    assert.equal(cancelJson.released, true);
    assert.equal(cancelJson.order_status, 'cancelled');
    assert.equal(cancelJson.status, 'cancelled');

    // Test provider webhook verification via rawBody
    const order2 = await fetch(`${baseUrl}/api/v1/events/${eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${otherBuyer.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: ticketTypeId,
        quantity: 1,
        idempotency_key: `wh-order-${crypto.randomUUID()}`,
      }),
    }).then((r) => r.json());
    const whRef = `success-${order2.reference}`;
    await db.execute(`UPDATE orders SET reference = ? WHERE id = ?`, [whRef, order2.id]);
    await fetch(`${baseUrl}/api/v1/payments/initialize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${otherBuyer.token}`,
      },
      body: JSON.stringify({
        order_id: order2.id,
        idempotency_key: `wh-init-${crypto.randomUUID()}`,
      }),
    });

    const badWh = await fetch(`${baseUrl}/api/v1/payments/webhooks/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-payment-signature': 'wrong-sig',
      },
      body: JSON.stringify({ provider_reference: whRef }),
    });
    assert.equal(badWh.status, 400);

    const goodWh = await fetch(`${baseUrl}/api/v1/payments/webhooks/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-payment-signature': 'test-signature',
      },
      body: JSON.stringify({ provider_reference: whRef }),
    });
    assert.equal(goodWh.status, 200);
    assert.equal((await goodWh.json()).status, 'processed');

    // Verify PaystackProvider, FlutterwaveProvider, StripeProvider HMAC over exact raw bytes
    const paystack = new PaystackProvider('sk_test_123', 'whsec_paystack');
    const rawPaystack = Buffer.from(
      JSON.stringify({ event: 'charge.success', data: { reference: 'ref_1' } }),
      'utf8'
    );
    const sigPaystack = crypto
      .createHmac('sha512', 'whsec_paystack')
      .update(rawPaystack)
      .digest('hex');
    assert.equal(paystack.verifyWebhook(rawPaystack, sigPaystack).provider_reference, 'ref_1');
    assert.throws(() => paystack.verifyWebhook(rawPaystack, 'bad'));

    const flw = new FlutterwaveProvider('flw_sec', 'flw_wh_secret');
    assert.equal(
      flw.verifyWebhook(Buffer.from('{"event":"charge.completed","data":{"tx_ref":"tx1"}}'), 'flw_wh_secret')
        .provider_reference,
      'tx1'
    );
    assert.throws(() => flw.verifyWebhook(Buffer.from('{}'), 'bad'));

    const stripe = new StripeProvider('sk_stripe', 'whsec_stripe', 'https://miticketing.example');
    const rawStripe = Buffer.from(
      JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_1' } } }),
      'utf8'
    );
    const ts = String(Math.floor(Date.now() / 1000));
    const v1 = crypto
      .createHmac('sha256', 'whsec_stripe')
      .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), rawStripe]))
      .digest('hex');
    assert.equal(
      stripe.verifyWebhook(rawStripe, `t=${ts},v1=deadbeef,v1=${v1}`).provider_reference,
      'cs_1'
    );
    assert.throws(() => stripe.verifyWebhook(rawStripe, `t=${ts},v1=wrong`));
    const staleTs = '1700000000';
    const staleV1 = crypto
      .createHmac('sha256', 'whsec_stripe')
      .update(Buffer.concat([Buffer.from(`${staleTs}.`, 'utf8'), rawStripe]))
      .digest('hex');
    assert.throws(
      () => stripe.verifyWebhook(rawStripe, `t=${staleTs},v1=${staleV1}`),
      /outside tolerance/
    );
  });

  it('verifies Express rawBody Paystack HMAC end-to-end when PaystackProvider is active on app.locals', async () => {
    const paystackSecret = 'whsec_live_raw_body_check';
    const customProvider = new PaystackProvider('sk_test_dummy', paystackSecret);
    customProvider.verify = async (ref) => ({
      provider_reference: ref,
      amount: '100.00',
      currency: 'NGN',
      status: 'success',
      successful: true,
    });

    const order = await fetch(`${baseUrl}/api/v1/events/${eventId}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyer.token}`,
      },
      body: JSON.stringify({
        ticket_type_id: ticketTypeId,
        quantity: 1,
        idempotency_key: `ps-order-${crypto.randomUUID()}`,
      }),
    }).then((r) => r.json());

    const payId = crypto.randomUUID();
    const now = new Date();
    await db.execute(
      `INSERT INTO payments (id, order_id, provider, provider_reference, idempotency_key, status, amount, currency, provider_metadata, created_at, updated_at)
       VALUES (?, ?, 'paystack', ?, ?, 'pending', '100.00', 'NGN', '{}', ?, ?)`,
      [payId, order.id, order.reference, `ps-pay-${order.id}`, now, now]
    );

    app.locals.paymentProvider = customProvider;
    try {
      // Formatting with extra spaces/newlines would fail if re-serialized instead of using req.rawBody!
      const rawJson = `{\n  "event": "charge.success",\n  "data": { "reference": "${order.reference}" }\n}`;
      const sig = crypto
        .createHmac('sha512', paystackSecret)
        .update(Buffer.from(rawJson, 'utf8'))
        .digest('hex');

      const res = await fetch(`${baseUrl}/api/v1/payments/webhooks/paystack`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': sig,
        },
        body: rawJson,
      });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).status, 'processed');

      const refreshedOrder = await db.queryOne(`SELECT status FROM orders WHERE id = ?`, [order.id]);
      assert.equal(refreshedOrder.status, 'confirmed');
    } finally {
      delete app.locals.paymentProvider;
    }
  });
});
