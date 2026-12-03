import crypto from 'node:crypto';
import { parseJsonColumn } from '../config/db.js';
import { toIsoUtc } from '../utils/datetime.js';
import { formatDecimal, fromMinorUnits, toMinorUnits } from '../utils/decimal.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.service.js';

export function mapRefundRow(row) {
  if (!row) return null;
  return {
    ...row,
    amount: formatDecimal(row.amount, 2),
    ticket_states: parseJsonColumn(row.ticket_states, {}),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
  };
}

export function purchasedUnitAmount(order, tickets) {
  if (!tickets || tickets.length === 0) {
    throw new HttpError(409, 'Original ticket allocation requires financial review');
  }
  const typeIds = new Set(tickets.map((t) => t.ticket_type_id));
  if (typeIds.size !== 1) {
    throw new HttpError(409, 'Original ticket allocation requires financial review');
  }
  const totalMinor = toMinorUnits(order.total_amount);
  const count = BigInt(tickets.length);
  if (totalMinor % count !== 0n) {
    throw new HttpError(409, 'Original ticket amount cannot be allocated safely');
  }
  return fromMinorUnits(totalMinor / count);
}

/**
 * Acquire row locks strictly in Payment -> Order -> Ticket order inside an active transaction.
 */
async function lockPaymentOrderTickets(conn, orderId) {
  const payments = await conn.query(
    `SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE`,
    [orderId]
  );
  const order = await conn.queryOne(
    `SELECT * FROM orders WHERE id = ? FOR UPDATE`,
    [orderId]
  );
  if (!order) {
    throw new HttpError(404, 'Order not found');
  }
  const tickets = await conn.query(
    `SELECT * FROM tickets WHERE order_id = ? ORDER BY id FOR UPDATE`,
    [orderId]
  );
  const paid = payments.filter((p) => p.status === 'successful' || p.status === 'refunded');
  if (paid.length > 1) {
    throw new HttpError(409, 'Multiple successful payments require financial review');
  }
  return {
    payment: paid[0] || null,
    order,
    tickets,
  };
}

async function applyRefundResult(conn, payment, order, tickets, intent, result) {
  const rawStatus = String(result?.status || 'pending');
  const nextStatus =
    rawStatus === 'success' || rawStatus === 'processed'
      ? 'processed'
      : rawStatus === 'failed'
        ? 'failed'
        : 'pending';
  const reference =
    result?.reference !== undefined && result?.reference !== null
      ? String(result.reference)
      : intent.provider_reference;

  const now = new Date();
  await conn.execute(
    `UPDATE payment_refunds
     SET status = ?, provider_reference = ?, updated_at = ?
     WHERE id = ?`,
    [nextStatus, reference, now, intent.id]
  );

  const ticketStates = parseJsonColumn(intent.ticket_states, {});
  for (const ticket of tickets) {
    const previous = ticketStates[String(ticket.id)];
    if (previous !== undefined) {
      if (nextStatus === 'processed') {
        await conn.execute(
          `UPDATE tickets SET status = 'refunded', updated_at = ? WHERE id = ?`,
          [now, ticket.id]
        );
        ticket.status = 'refunded';
      } else if (nextStatus === 'failed' && ticket.status === 'refund_pending') {
        await conn.execute(
          `UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?`,
          [previous, now, ticket.id]
        );
        ticket.status = previous;
      }
    }
  }

  const processedRefunds = await conn.query(
    `SELECT amount FROM payment_refunds WHERE payment_id = ? AND status = 'processed'`,
    [payment.id]
  );
  const refundedMinor = processedRefunds.reduce(
    (acc, item) => acc + toMinorUnits(item.amount),
    0n
  );

  if (refundedMinor >= toMinorUnits(payment.amount)) {
    await conn.execute(
      `UPDATE payments SET status = 'refunded', refunded_at = ?, updated_at = ? WHERE id = ?`,
      [now, now, payment.id]
    );
    await conn.execute(
      `UPDATE orders SET status = 'refunded', updated_at = ? WHERE id = ?`,
      [now, order.id]
    );
    order.status = 'refunded';
  }

  const meta = { ...parseJsonColumn(payment.provider_metadata, {}) };
  meta.refund_reference = reference ?? null;
  meta.refund_status = nextStatus;
  await conn.execute(
    `UPDATE payments SET provider_metadata = ?, updated_at = ? WHERE id = ?`,
    [JSON.stringify(meta), now, payment.id]
  );

  const event = await conn.queryOne(`SELECT id, community_id FROM events WHERE id = ?`, [
    order.event_id,
  ]);
  await audit(conn, {
    actorId: intent.requested_by_id,
    communityId: event ? event.community_id : null,
    action: 'refund.status_updated',
    targetType: 'payment_refund',
    targetId: intent.id,
    metadata: { status: nextStatus, amount: formatDecimal(intent.amount, 2) },
  });

  const updatedIntent = await conn.queryOne(`SELECT * FROM payment_refunds WHERE id = ?`, [
    intent.id,
  ]);
  return updatedIntent;
}

export async function requestRefund(db, orderId, user, provider, { ticketId = null } = {}) {
  // Phase 1: Under Payment -> Order -> Ticket (-> PaymentRefund) lock, validate and persist durable intent
  const phase1 = await db.transaction(async (conn) => {
    const { payment, order, tickets } = await lockPaymentOrderTickets(conn, orderId);
    const selected = ticketId ? tickets.filter((t) => t.id === ticketId) : tickets;
    if (ticketId && selected.length === 0) {
      throw new HttpError(404, 'Ticket not found');
    }
    const ownerId = ticketId ? selected[0].attendee_id : order.user_id;
    if (user.id !== ownerId && user.role !== 'super_admin') {
      throw new HttpError(403, 'Refund ownership required');
    }

    const scope = ticketId ? String(ticketId) : 'order';
    if (payment) {
      const existing = await conn.queryOne(
        `SELECT * FROM payment_refunds WHERE payment_id = ? AND scope_key = ? FOR UPDATE`,
        [payment.id, scope]
      );
      if (existing) {
        return { done: true, intent: existing, order, selected };
      }
    }

    if (selected.some((t) => t.status === 'used' || t.used_at !== null)) {
      throw new HttpError(409, 'A checked-in ticket cannot be refunded automatically');
    }
    if (selected.some((t) => t.status === 'refund_pending')) {
      throw new HttpError(409, 'A refund is already pending for this ticket');
    }

    const eligibleSelected = selected.filter((t) => t.status !== 'refunded');
    if (!['confirmed', 'pending', 'cancelled'].includes(order.status)) {
      throw new HttpError(409, 'Order cannot be refunded');
    }

    const now = new Date();
    const event = await conn.queryOne(`SELECT id, community_id FROM events WHERE id = ?`, [
      order.event_id,
    ]);

    if (!payment) {
      if (toMinorUnits(order.total_amount) !== 0n) {
        throw new HttpError(409, 'No settled payment is available to refund');
      }
      for (const ticket of eligibleSelected) {
        await conn.execute(
          `UPDATE tickets SET status = 'refunded', updated_at = ? WHERE id = ?`,
          [now, ticket.id]
        );
        ticket.status = 'refunded';
      }
      const allRefunded = tickets.every(
        (t) => t.status === 'refunded' || eligibleSelected.some((s) => s.id === t.id)
      );
      if (allRefunded) {
        await conn.execute(
          `UPDATE orders SET status = 'refunded', updated_at = ? WHERE id = ?`,
          [now, order.id]
        );
        order.status = 'refunded';
      }
      await audit(conn, {
        actorId: user.id,
        communityId: event ? event.community_id : null,
        action: 'refund.free_tickets_released',
        targetType: 'order',
        targetId: order.id,
        metadata: {
          ticket_ids: eligibleSelected.map((t) => String(t.id)),
          amount: '0',
        },
      });
      return { done: true, intent: null, order, selected: eligibleSelected };
    }

    const prior = await conn.query(
      `SELECT * FROM payment_refunds WHERE payment_id = ? FOR UPDATE`,
      [payment.id]
    );
    const meta = parseJsonColumn(payment.provider_metadata, {});
    if (prior.length === 0 && (meta?.refund_reference || meta?.ticket_refunds)) {
      throw new HttpError(
        409,
        'Historical refund requires provider reconciliation before another refund'
      );
    }
    if (payment.provider !== provider.name) {
      throw new HttpError(409, 'The original payment provider must process this refund');
    }
    if (
      typeof provider.submitRefund !== 'function' &&
      typeof provider.refund !== 'function'
    ) {
      throw new HttpError(409, 'Automatic refunds are not supported by this payment provider');
    }

    const reservedMinor = prior
      .filter((item) => item.status !== 'failed')
      .reduce((acc, item) => acc + toMinorUnits(item.amount), 0n);

    const amountStr = ticketId
      ? purchasedUnitAmount(order, tickets)
      : fromMinorUnits(toMinorUnits(payment.amount) - reservedMinor);
    const amountMinor = toMinorUnits(amountStr);
    const paymentMinor = toMinorUnits(payment.amount);

    if (
      amountMinor <= 0n ||
      amountMinor + reservedMinor > paymentMinor ||
      payment.currency !== order.currency
    ) {
      throw new HttpError(409, 'Refund exceeds the remaining original payment');
    }

    const ticketStates = {};
    for (const ticket of eligibleSelected) {
      ticketStates[String(ticket.id)] = ticket.status;
    }

    const intentId = crypto.randomUUID();
    await conn.execute(
      `INSERT INTO payment_refunds
         (id, payment_id, requested_by_id, scope_key, amount, currency, status, provider_reference,
          ticket_states, error_code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'requesting', NULL, ?, NULL, ?, ?)`,
      [
        intentId,
        payment.id,
        user.id,
        scope,
        amountStr,
        payment.currency,
        JSON.stringify(ticketStates),
        now,
        now,
      ]
    );

    for (const ticket of eligibleSelected) {
      await conn.execute(
        `UPDATE tickets SET status = 'refund_pending', updated_at = ? WHERE id = ?`,
        [now, ticket.id]
      );
      ticket.status = 'refund_pending';
    }

    await audit(conn, {
      actorId: user.id,
      communityId: event ? event.community_id : null,
      action: 'refund.requested',
      targetType: 'payment_refund',
      targetId: intentId,
      metadata: { amount: amountStr, currency: payment.currency },
    });

    const intent = await conn.queryOne(`SELECT * FROM payment_refunds WHERE id = ?`, [intentId]);
    return { done: false, intent, payment, order };
  });

  if (phase1.done) {
    return {
      intent: mapRefundRow(phase1.intent),
      order: phase1.order,
      tickets: phase1.selected,
    };
  }

  // Phase 2: Durable intent committed before contacting provider
  const intentId = phase1.intent.id;
  let result;
  try {
    if (typeof provider.submitRefund === 'function') {
      result = await provider.submitRefund(
        phase1.payment.provider_reference,
        formatDecimal(phase1.intent.amount, 2),
        String(intentId)
      );
    } else {
      result = await provider.refund(
        phase1.payment.provider_reference,
        formatDecimal(phase1.intent.amount, 2)
      );
    }
  } catch (err) {
    const recovery = await db.transaction(async (conn) => {
      const { order, tickets } = await lockPaymentOrderTickets(conn, orderId);
      const lockedIntent = await conn.queryOne(
        `SELECT * FROM payment_refunds WHERE id = ? FOR UPDATE`,
        [intentId]
      );
      if (
        lockedIntent.status === 'processed' ||
        lockedIntent.status === 'failed' ||
        lockedIntent.provider_reference
      ) {
        const states = parseJsonColumn(lockedIntent.ticket_states, {});
        return {
          recovered: true,
          intent: lockedIntent,
          order,
          tickets: tickets.filter((t) => String(t.id) in states),
        };
      }
      await conn.execute(
        `UPDATE payment_refunds
         SET status = 'needs_review', error_code = ?, updated_at = ?
         WHERE id = ?`,
        [String(err?.name || 'Error').slice(0, 64), new Date(), intentId]
      );
      return { recovered: false };
    });

    if (recovery.recovered) {
      return {
        intent: mapRefundRow(recovery.intent),
        order: recovery.order,
        tickets: recovery.tickets,
      };
    }
    throw new HttpError(
      502,
      'Refund result is uncertain. Reconcile it; do not submit another refund.'
    );
  }

  // Phase 3: Re-lock Payment -> Order -> Ticket -> PaymentRefund and apply result
  const finalState = await db.transaction(async (conn) => {
    const { payment, order, tickets } = await lockPaymentOrderTickets(conn, orderId);
    let lockedIntent = await conn.queryOne(
      `SELECT * FROM payment_refunds WHERE id = ? FOR UPDATE`,
      [intentId]
    );
    if (lockedIntent.status !== 'processed' && lockedIntent.status !== 'failed') {
      lockedIntent = await applyRefundResult(conn, payment, order, tickets, lockedIntent, result);
    }
    const states = parseJsonColumn(lockedIntent.ticket_states, {});
    const refreshedOrder = await conn.queryOne(`SELECT * FROM orders WHERE id = ?`, [order.id]);
    const refreshedTickets = await conn.query(
      `SELECT * FROM tickets WHERE order_id = ? ORDER BY id`,
      [order.id]
    );
    return {
      intent: lockedIntent,
      order: refreshedOrder,
      tickets: refreshedTickets.filter((t) => String(t.id) in states),
    };
  });

  return {
    intent: mapRefundRow(finalState.intent),
    order: finalState.order,
    tickets: finalState.tickets,
  };
}

export async function reconcileRefund(db, refundId, user, provider, { providerReference = null } = {}) {
  const intent = await db.queryOne(`SELECT * FROM payment_refunds WHERE id = ?`, [refundId]);
  if (!intent) {
    throw new HttpError(404, 'Refund not found');
  }
  const payment = await db.queryOne(`SELECT * FROM payments WHERE id = ?`, [intent.payment_id]);
  if (!payment) {
    throw new HttpError(404, 'Refund not found');
  }
  const order = await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [payment.order_id]);
  if (!order) {
    throw new HttpError(404, 'Refund not found');
  }
  if (
    user.id !== order.user_id &&
    user.id !== intent.requested_by_id &&
    user.role !== 'super_admin'
  ) {
    throw new HttpError(404, 'Refund not found');
  }

  const reference = providerReference || intent.provider_reference;
  if (intent.status === 'processed' || intent.status === 'failed') {
    return mapRefundRow(intent);
  }
  if (
    !reference ||
    typeof provider.fetchRefund !== 'function' ||
    provider.name !== payment.provider
  ) {
    throw new HttpError(409, 'Provider refund reference is required for reconciliation');
  }

  let result;
  try {
    result = await provider.fetchRefund(reference);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, 'Payment provider unavailable during refund reconciliation');
  }
  if (
    String(result?.reference ?? '') !== String(reference) ||
    toMinorUnits(result?.amount ?? -1) !== toMinorUnits(intent.amount) ||
    result?.currency !== intent.currency ||
    (providerReference && result?.merchant_note !== `miticketing-refund:${intent.id}`)
  ) {
    throw new HttpError(409, 'Provider refund evidence does not match this request');
  }

  const updated = await db.transaction(async (conn) => {
    const { payment: lockedPay, order: lockedOrder, tickets } = await lockPaymentOrderTickets(
      conn,
      order.id
    );
    const lockedIntent = await conn.queryOne(
      `SELECT * FROM payment_refunds WHERE id = ? FOR UPDATE`,
      [refundId]
    );
    if (lockedIntent.status === 'processed' || lockedIntent.status === 'failed') {
      return lockedIntent;
    }
    return applyRefundResult(conn, lockedPay, lockedOrder, tickets, lockedIntent, result);
  });

  return mapRefundRow(updated);
}
