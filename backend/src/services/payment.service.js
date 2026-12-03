import crypto from 'node:crypto';
import { parseJsonColumn } from '../config/db.js';
import { toIsoUtc } from '../utils/datetime.js';
import { formatDecimal, toMinorUnits } from '../utils/decimal.js';
import { HttpError } from '../utils/http.js';
import { emit } from '../utils/logger.js';
import { audit } from './audit.service.js';
import { notify } from './notification.service.js';
import { releasePendingOrder } from './ticket.service.js';

export const ENDED_CHECKOUT_STATUSES = new Set(['failed', 'abandoned', 'cancelled', 'reversed']);
export const RELEASABLE_PAYMENT_STATUSES = new Set(['pending', 'failed']);

function mapPaymentRow(row) {
  if (!row) return null;
  return {
    ...row,
    amount: formatDecimal(row.amount, 2),
    provider_metadata: parseJsonColumn(row.provider_metadata, {}),
    verified_at: toIsoUtc(row.verified_at),
    refunded_at: toIsoUtc(row.refunded_at),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
  };
}

export async function initializePayment(db, order, userEmail, idempotencyKey, provider) {
  const existing = await db.queryOne(
    `SELECT * FROM payments WHERE idempotency_key = ?`,
    [idempotencyKey]
  );
  if (existing) {
    if (
      existing.order_id !== order.id ||
      existing.provider !== provider.name ||
      toMinorUnits(existing.amount) !== toMinorUnits(order.total_amount) ||
      existing.currency !== order.currency
    ) {
      throw new HttpError(409, 'Payment idempotency key conflict');
    }
    const meta = parseJsonColumn(existing.provider_metadata, {});
    const checkoutUrl = String(meta?.checkout_url || '');
    if (!checkoutUrl) {
      throw new HttpError(409, 'Original payment checkout is unavailable');
    }
    return {
      payment: mapPaymentRow(existing),
      initialization: {
        provider_reference: existing.provider_reference,
        checkout_url: checkoutUrl,
      },
    };
  }

  if (order.status !== 'pending' || toMinorUnits(order.total_amount) <= 0n) {
    throw new HttpError(409, 'Order is not payable');
  }

  let initialization;
  try {
    initialization = await provider.initialize(
      order.reference,
      formatDecimal(order.total_amount, 2),
      order.currency,
      userEmail
    );
  } catch (err) {
    const diagnostic = {
      provider: provider.name,
      order_id: String(order.id),
      order_reference: order.reference,
      error_type: err?.name || 'Error',
      failure_kind: err?.kind || 'unexpected',
    };
    if (err?.kind) {
      diagnostic.provider_http_status = err.httpStatus ?? null;
      diagnostic.provider_message = err.safeMessage ?? null;
    }
    emit('payment_initialization_failure', diagnostic);
    await releasePendingOrder(db, order, {
      reason: 'payment_provider_initialization_failed',
      actorId: order.user_id,
    });
    throw new HttpError(
      502,
      'Payment checkout could not be started. Your ticket reservation was released; please try again.'
    );
  }

  if (
    !initialization ||
    initialization.provider_reference !== order.reference ||
    !String(initialization.checkout_url || '').startsWith('http://') &&
      !String(initialization.checkout_url || '').startsWith('https://')
  ) {
    await releasePendingOrder(db, order, {
      reason: 'invalid_payment_provider_initialization',
      actorId: order.user_id,
    });
    throw new HttpError(
      502,
      'Payment provider returned an invalid checkout response. Your ticket reservation was released.'
    );
  }

  const now = new Date();
  const paymentId = crypto.randomUUID();
  const metadata = { checkout_url: initialization.checkout_url };
  await db.execute(
    `INSERT INTO payments
       (id, order_id, provider, provider_reference, idempotency_key, status, amount, currency,
        verified_at, refunded_at, failure_reason, provider_metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
    [
      paymentId,
      order.id,
      provider.name,
      initialization.provider_reference,
      idempotencyKey,
      formatDecimal(order.total_amount, 2),
      order.currency,
      JSON.stringify(metadata),
      now,
      now,
    ]
  );

  const created = await db.queryOne(`SELECT * FROM payments WHERE id = ?`, [paymentId]);
  return {
    payment: mapPaymentRow(created),
    initialization,
  };
}

export async function applySuccessfulPayment(db, payment, provider) {
  // Check status under Payment lock, then call provider.verify outside or before finalizing,
  // preserving strict lock order: Payment -> Order -> Ticket.
  const preLocked = await db.queryOne(`SELECT * FROM payments WHERE id = ?`, [payment.id]);
  if (!preLocked) {
    throw new HttpError(404, 'Payment not found');
  }
  if (preLocked.status === 'successful') {
    return mapPaymentRow(preLocked);
  }

  let verification;
  try {
    verification = await provider.verify(preLocked.provider_reference);
  } catch (err) {
    emit('payment_verification_failure', {
      provider: provider.name,
      payment_id: String(preLocked.id),
      error_type: err?.name || 'Error',
    });
    throw new HttpError(
      502,
      'Payment provider verification is temporarily unavailable. Please try again.'
    );
  }

  const outcome = await db.transaction(async (conn) => {
    const lockedPayment = await conn.queryOne(
      `SELECT * FROM payments WHERE id = ? FOR UPDATE`,
      [preLocked.id]
    );
    if (!lockedPayment) {
      return { error: new HttpError(404, 'Payment not found') };
    }
    if (lockedPayment.status === 'successful') {
      return { payment: lockedPayment };
    }

    const now = new Date();
    if (!verification?.successful) {
      if (ENDED_CHECKOUT_STATUSES.has(verification?.status)) {
        await conn.execute(
          `UPDATE payments SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?`,
          [`Provider reported ${verification.status}`, now, lockedPayment.id]
        );
      }
      return { error: new HttpError(409, 'Payment status is not successful') };
    }

    const order = await conn.queryOne(
      `SELECT * FROM orders WHERE id = ? FOR UPDATE`,
      [lockedPayment.order_id]
    );
    if (!order) {
      return { error: new HttpError(409, 'Payment order is unavailable') };
    }
    if (verification.provider_reference !== lockedPayment.provider_reference) {
      return { error: new HttpError(409, 'Payment reference mismatch') };
    }
    if (
      toMinorUnits(verification.amount) !== toMinorUnits(lockedPayment.amount) ||
      toMinorUnits(verification.amount) !== toMinorUnits(order.total_amount)
    ) {
      return { error: new HttpError(409, 'Payment amount mismatch') };
    }
    if (
      verification.currency !== lockedPayment.currency ||
      verification.currency !== order.currency
    ) {
      return { error: new HttpError(409, 'Payment currency mismatch') };
    }

    const event = await conn.queryOne(`SELECT id, community_id FROM events WHERE id = ?`, [
      order.event_id,
    ]);

    if (order.status !== 'pending' && order.status !== 'confirmed') {
      await conn.execute(
        `UPDATE payments
         SET status = 'successful', verified_at = ?, failure_reason = ?, updated_at = ?
         WHERE id = ?`,
        [
          now,
          'Payment confirmed after ticket reservation ended; refund review required',
          now,
          lockedPayment.id,
        ]
      );
      await audit(conn, {
        actorId: order.user_id,
        communityId: event ? event.community_id : null,
        action: 'payment.late_confirmation',
        targetType: 'payment',
        targetId: lockedPayment.id,
        metadata: { order_status: order.status },
      });
      return {
        error: new HttpError(
          409,
          'Payment was confirmed after the reservation ended. No ticket was activated; contact support for refund review.'
        ),
      };
    }

    const firstConfirmation = order.status === 'pending';
    await conn.execute(
      `UPDATE payments SET status = 'successful', verified_at = ?, updated_at = ? WHERE id = ?`,
      [now, now, lockedPayment.id]
    );
    await conn.execute(
      `UPDATE orders SET status = 'confirmed', updated_at = ? WHERE id = ?`,
      [now, order.id]
    );

    const tickets = await conn.query(
      `SELECT * FROM tickets WHERE order_id = ? ORDER BY id FOR UPDATE`,
      [order.id]
    );
    for (const ticket of tickets) {
      if (ticket.status === 'pending_payment' || ticket.status === 'reserved') {
        await conn.execute(
          `UPDATE tickets SET status = 'active', updated_at = ? WHERE id = ?`,
          [now, ticket.id]
        );
      }
    }

    if (firstConfirmation) {
      await audit(conn, {
        actorId: order.user_id,
        communityId: event ? event.community_id : null,
        action: 'payment.verified',
        targetType: 'payment',
        targetId: lockedPayment.id,
        metadata: { order_id: String(order.id), provider: lockedPayment.provider },
      });
      await notify(conn, {
        userId: order.user_id,
        notificationType: 'ticket_confirmed',
        title: 'Ticket confirmed',
        message: 'Your payment was verified and your ticket is now active.',
        payload: { event_id: String(order.event_id), order_id: String(order.id) },
        communityId: event ? event.community_id : null,
        deduplicationKey: `paid-ticket-confirmed:${order.id}`,
      });
    }

    const updated = await conn.queryOne(`SELECT * FROM payments WHERE id = ?`, [lockedPayment.id]);
    return { payment: updated };
  });

  if (outcome.error) {
    throw outcome.error;
  }
  return mapPaymentRow(outcome.payment);
}

export async function cancelPendingCheckout(db, payment, provider, actor) {
  if (!RELEASABLE_PAYMENT_STATUSES.has(payment.status)) {
    return false;
  }

  if (payment.status === 'pending') {
    let verification;
    try {
      verification = await provider.verify(payment.provider_reference);
    } catch (err) {
      emit('payment_verification_failure', {
        provider: provider.name,
        payment_id: String(payment.id),
        error_type: err?.name || 'Error',
      });
      throw new HttpError(
        502,
        'Payment status could not be confirmed with the provider, so the reservation was not released. It is released automatically if the payment never completes.'
      );
    }
    if (verification.successful) {
      throw new HttpError(
        409,
        'This payment has completed; your ticket reservation was not released.'
      );
    }
    if (!ENDED_CHECKOUT_STATUSES.has(verification.status)) {
      throw new HttpError(
        409,
        'This payment is still in progress, so the reservation was not released. It is released automatically if the payment never completes.'
      );
    }
  }

  const released = await db.transaction(async (conn) => {
    const locked = await conn.queryOne(
      `SELECT * FROM payments WHERE id = ? FOR UPDATE`,
      [payment.id]
    );
    if (!locked || !RELEASABLE_PAYMENT_STATUSES.has(locked.status)) {
      return false;
    }
    const order = await conn.queryOne(
      `SELECT * FROM orders WHERE id = ? FOR UPDATE`,
      [locked.order_id]
    );
    if (!order || order.status !== 'pending') {
      return false;
    }

    const now = new Date();
    await conn.execute(
      `UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?`,
      [now, order.id]
    );
    const tickets = await conn.query(
      `SELECT * FROM tickets WHERE order_id = ? ORDER BY id FOR UPDATE`,
      [order.id]
    );
    for (const ticket of tickets) {
      if (ticket.status === 'reserved' || ticket.status === 'pending_payment') {
        await conn.execute(
          `UPDATE tickets SET status = 'cancelled', updated_at = ? WHERE id = ?`,
          [now, ticket.id]
        );
      }
    }
    await conn.execute(
      `UPDATE payments SET status = 'cancelled', failure_reason = ?, updated_at = ? WHERE id = ?`,
      ['Checkout cancelled by the buyer before payment', now, locked.id]
    );

    const event = await conn.queryOne(`SELECT id, community_id FROM events WHERE id = ?`, [
      order.event_id,
    ]);
    await audit(conn, {
      actorId: actor.id,
      communityId: event ? event.community_id : null,
      action: 'order.cancelled',
      targetType: 'order',
      targetId: order.id,
      metadata: { reason: 'checkout_cancelled_by_buyer', payment_id: String(locked.id) },
    });
    return { orderId: order.id, paymentId: locked.id };
  });

  if (!released) {
    return false;
  }
  emit('payment_checkout_cancelled', {
    payment_id: String(released.paymentId),
    order_id: String(released.orderId),
  });
  return true;
}

export async function reconcilePayment(db, payment, provider, actor) {
  const order = await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [payment.order_id]);
  if (!order || (order.user_id !== actor.id && actor.role !== 'super_admin')) {
    throw new HttpError(404, 'Payment not found');
  }
  let verification;
  try {
    verification = await provider.verify(payment.provider_reference);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, 'Payment provider unavailable during reconciliation');
  }
  const mismatches = [];
  if (verification.provider_reference !== payment.provider_reference) {
    mismatches.push('reference');
  }
  if (toMinorUnits(verification.amount) !== toMinorUnits(payment.amount)) {
    mismatches.push('amount');
  }
  if (verification.currency !== payment.currency) {
    mismatches.push('currency');
  }
  const expected = payment.status === 'successful' ? 'success' : payment.status;
  if (verification.status !== expected) {
    mismatches.push('status');
  }
  const result = {
    payment_id: String(payment.id),
    provider_status: verification.status,
    local_status: payment.status,
    mismatches,
  };
  const event = await db.queryOne(`SELECT id, community_id FROM events WHERE id = ?`, [
    order.event_id,
  ]);
  await audit(db, {
    actorId: actor.id,
    communityId: event ? event.community_id : null,
    action: 'payment.reconciled',
    targetType: 'payment',
    targetId: payment.id,
    metadata: result,
  });
  return result;
}
