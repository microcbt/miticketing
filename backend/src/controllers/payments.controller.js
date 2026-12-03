import { z } from 'zod';
import { getDb, parseJsonColumn } from '../config/db.js';
import { env } from '../config/env.js';
import { getPaymentProvider } from '../integrations/payments/index.js';
import {
  applySuccessfulPayment,
  cancelPendingCheckout,
  initializePayment,
  reconcilePayment,
} from '../services/payment.service.js';
import { reconcileRefund } from '../services/refund.service.js';
import { refundOrder, refundSingleTicket } from '../services/ticket.service.js';
import { toIsoUtc } from '../utils/datetime.js';
import { formatDecimal } from '../utils/decimal.js';
import { HttpError } from '../utils/http.js';
import { emit } from '../utils/logger.js';

const uuidSchema = z.string().uuid();

export const paymentIdParamSchema = z.object({ paymentId: uuidSchema });
export const refundIdParamSchema = z.object({ refundId: uuidSchema });
export const ticketIdParamSchema = z.object({ ticketId: uuidSchema });
export const providerNameParamSchema = z.object({ providerName: z.string().min(1).max(64) });

export const paymentInitializeSchema = z.object({
  order_id: uuidSchema,
  idempotency_key: z.string().min(16).max(128),
});

export const paymentVerifySchema = z.object({
  payment_id: uuidSchema,
});

export const paymentReferenceVerifySchema = z.object({
  provider_reference: z.string().min(1).max(128),
});

export const paymentCancelSchema = z
  .object({
    payment_id: uuidSchema.nullable().optional(),
    provider_reference: z.string().min(1).max(128).nullable().optional(),
    order_id: uuidSchema.nullable().optional(),
  })
  .refine(
    (data) => {
      const count = [data.payment_id, data.provider_reference, data.order_id].filter(
        (v) => v !== null && v !== undefined
      ).length;
      return count === 1;
    },
    { message: 'Provide exactly one of payment_id, provider_reference or order_id' }
  );

export const refundReconcileSchema = z.object({
  provider_reference: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[0-9A-Za-z_-]+$/)
    .nullable()
    .optional(),
});

function formatRefundResponse(item) {
  const states = parseJsonColumn(item.ticket_states, {});
  return {
    id: String(item.id),
    payment_id: String(item.payment_id),
    amount: formatDecimal(item.amount, 2),
    currency: item.currency,
    status: item.status,
    created_at: toIsoUtc(item.created_at),
    ticket_ids: Object.keys(states),
  };
}

function resolveProvider(req) {
  if (req.app?.locals?.paymentProvider) {
    return req.app.locals.paymentProvider;
  }
  return getPaymentProvider(req.app?.locals?.env || env);
}

export async function myRefundsHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  let rows;
  if (req.user.role === 'super_admin') {
    rows = await db.query(
      `SELECT pr.*
       FROM payment_refunds pr
       JOIN payments p ON p.id = pr.payment_id
       JOIN orders o ON o.id = p.order_id
       ORDER BY pr.created_at DESC
       LIMIT 100`
    );
  } else {
    rows = await db.query(
      `SELECT pr.*
       FROM payment_refunds pr
       JOIN payments p ON p.id = pr.payment_id
       JOIN orders o ON o.id = p.order_id
       WHERE o.user_id = ? OR pr.requested_by_id = ?
       ORDER BY pr.created_at DESC
       LIMIT 100`,
      [req.user.id, req.user.id]
    );
  }
  res.json(rows.map(formatRefundResponse));
}

export async function reconcileRefundHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const provider = resolveProvider(req);
  const updated = await reconcileRefund(db, req.params.refundId, req.user, provider, {
    providerReference: req.body?.provider_reference ?? null,
  });
  res.json(formatRefundResponse(updated));
}

export async function initializePaymentHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const provider = resolveProvider(req);
  const order = await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [req.body.order_id]);
  if (!order || order.user_id !== req.user.id) {
    throw new HttpError(404, 'Order not found');
  }
  const { payment, initialization } = await initializePayment(
    db,
    order,
    req.user.email,
    req.body.idempotency_key,
    provider
  );
  res.json({
    payment_id: String(payment.id),
    provider_reference: initialization.provider_reference,
    checkout_url: initialization.checkout_url,
  });
}

export async function verifyReferenceHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const provider = resolveProvider(req);
  const payment = await db.queryOne(
    `SELECT * FROM payments WHERE provider = ? AND provider_reference = ?`,
    [provider.name, req.body.provider_reference]
  );
  if (!payment) {
    throw new HttpError(404, 'Payment not found');
  }
  const order = await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [payment.order_id]);
  if (!order || order.user_id !== req.user.id) {
    throw new HttpError(404, 'Payment not found');
  }
  const updatedPayment = await applySuccessfulPayment(db, payment, provider);
  const updatedOrder = await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [order.id]);
  res.json({
    payment_id: String(updatedPayment.id),
    order_id: String(updatedOrder.id),
    order_reference: updatedOrder.reference,
    status: updatedPayment.status,
    order_status: updatedOrder.status,
    provider_reference: updatedPayment.provider_reference,
  });
}

export async function cancelCheckoutHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const provider = resolveProvider(req);
  let payment = null;
  if (req.body.payment_id) {
    payment = await db.queryOne(`SELECT * FROM payments WHERE id = ?`, [req.body.payment_id]);
  } else if (req.body.order_id) {
    payment = await db.queryOne(
      `SELECT * FROM payments WHERE order_id = ? ORDER BY created_at DESC LIMIT 1`,
      [req.body.order_id]
    );
  } else if (req.body.provider_reference) {
    payment = await db.queryOne(
      `SELECT * FROM payments WHERE provider = ? AND provider_reference = ?`,
      [provider.name, req.body.provider_reference]
    );
  }

  const order = payment
    ? await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [payment.order_id])
    : null;
  if (!payment || !order || order.user_id !== req.user.id) {
    throw new HttpError(404, 'Payment not found');
  }

  const released = await cancelPendingCheckout(db, payment, provider, req.user);
  const refreshedPayment = await db.queryOne(`SELECT * FROM payments WHERE id = ?`, [payment.id]);
  const refreshedOrder = await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [order.id]);
  res.json({
    payment_id: String(refreshedPayment.id),
    order_id: String(refreshedOrder.id),
    event_id: String(refreshedOrder.event_id),
    status: refreshedPayment.status,
    order_status: refreshedOrder.status,
    released,
  });
}

export async function paymentStatusHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const payment = await db.queryOne(`SELECT * FROM payments WHERE id = ?`, [req.params.paymentId]);
  if (!payment) {
    throw new HttpError(404, 'Payment not found');
  }
  const order = await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [payment.order_id]);
  if (!order || order.user_id !== req.user.id) {
    throw new HttpError(404, 'Payment not found');
  }
  res.json({
    payment_id: String(payment.id),
    order_id: String(order.id),
    order_reference: order.reference,
    status: payment.status,
    order_status: order.status,
    provider_reference: payment.provider_reference,
  });
}

export async function verifyPaymentHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const provider = resolveProvider(req);
  const payment = await db.queryOne(`SELECT * FROM payments WHERE id = ?`, [req.body.payment_id]);
  if (!payment) {
    throw new HttpError(404, 'Payment not found');
  }
  const order = await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [payment.order_id]);
  if (!order || order.user_id !== req.user.id) {
    throw new HttpError(404, 'Payment not found');
  }
  const updated = await applySuccessfulPayment(db, payment, provider);
  res.json({ status: updated.status });
}

export async function refundPaymentHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const provider = resolveProvider(req);
  const payment = await db.queryOne(`SELECT * FROM payments WHERE id = ?`, [req.params.paymentId]);
  if (!payment) {
    throw new HttpError(404, 'Payment not found');
  }
  const order = await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [payment.order_id]);
  if (!order) {
    throw new HttpError(404, 'Payment not found');
  }
  const updatedOrder = await refundOrder(db, order, req.user, provider);
  res.json(updatedOrder);
}

export async function reconcilePaymentHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const provider = resolveProvider(req);
  const payment = await db.queryOne(`SELECT * FROM payments WHERE id = ?`, [req.params.paymentId]);
  if (!payment) {
    throw new HttpError(404, 'Payment not found');
  }
  const result = await reconcilePayment(db, payment, provider, req.user);
  res.json(result);
}

export async function refundTicketHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const provider = resolveProvider(req);
  const ticket = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [req.params.ticketId]);
  if (!ticket) {
    throw new HttpError(404, 'Ticket not found');
  }
  const { ticket: updated, completed } = await refundSingleTicket(db, ticket, req.user, provider);
  res.json({
    ticket_id: String(updated.id),
    status: updated.status,
    completed,
  });
}

export async function webhookHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const provider = resolveProvider(req);
  const { providerName } = req.params;
  if (providerName !== provider.name) {
    throw new HttpError(404, 'Provider not configured');
  }

  const signature =
    provider.name === 'paystack'
      ? req.get('x-paystack-signature')
      : provider.name === 'flutterwave'
      ? req.get('verif-hash') || req.get('x-payment-signature')
      : provider.name === 'stripe'
      ? req.get('stripe-signature') || req.get('x-payment-signature')
      : req.get('x-payment-signature');
  const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');

  let event;
  try {
    event = provider.verifyWebhook(rawBody, signature ?? null);
  } catch (err) {
    emit('payment_webhook_failure', {
      provider: providerName,
      error_type: err?.name || 'Error',
    });
    throw new HttpError(400, 'Invalid webhook signature');
  }

  if (provider.name === 'paystack' && String(event?.event || '').startsWith('refund.')) {
    const reference = String(event.refund_reference || '');
    let intent = await db.queryOne(
      `SELECT pr.*
       FROM payment_refunds pr
       JOIN payments p ON p.id = pr.payment_id
       WHERE pr.provider_reference = ? AND p.provider = ?`,
      [reference, provider.name]
    );
    let recoveryReference = null;
    const merchantNote = String(event.merchant_note || '');
    if (!intent && merchantNote.startsWith('miticketing-refund:')) {
      const candidateId = merchantNote.slice('miticketing-refund:'.length);
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidateId)) {
        intent = await db.queryOne(`SELECT * FROM payment_refunds WHERE id = ?`, [candidateId]);
        recoveryReference = reference;
      }
    }
    if (!intent) {
      return res.json({ status: 'unmatched_refund' });
    }
    const requester = await db.queryOne(`SELECT * FROM users WHERE id = ?`, [
      intent.requested_by_id,
    ]);
    await reconcileRefund(db, intent.id, requester, provider, {
      providerReference: recoveryReference,
    });
    return res.json({ status: 'processed' });
  }

  if (provider.name === 'paystack' && event?.event !== 'charge.success') {
    return res.json({ status: 'ignored' });
  }

  const reference = String(event?.provider_reference || '');
  const payment = await db.queryOne(
    `SELECT * FROM payments WHERE provider = ? AND provider_reference = ?`,
    [provider.name, reference]
  );
  if (!payment) {
    throw new HttpError(404, 'Payment not found');
  }
  await applySuccessfulPayment(db, payment, provider);
  return res.json({ status: 'processed' });
}
