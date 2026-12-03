import { z } from 'zod';
import { getDb } from '../config/db.js';
import { env } from '../config/env.js';
import { coverDeliveryUrl } from '../integrations/storage/index.js';
import {
  EVENT_MANAGEMENT_STAFF_ROLES,
  requireEventStaffAuthority,
} from '../middleware/role.middleware.js';
import { toIsoUtc } from '../utils/datetime.js';
import { formatDecimal, toMinorUnits } from '../utils/decimal.js';
import { HttpError } from '../utils/http.js';
import { escapeLike } from '../utils/slug.js';
import { audit } from '../services/audit.service.js';
import { requireAvailable } from '../services/availability.service.js';
import { syncTicketEntitlements } from '../services/entitlement.service.js';
import { expirePendingOrders } from '../services/ticket.service.js';

const uuidSchema = z.string().uuid();

const ORDER_STATUSES = ['pending', 'confirmed', 'cancelled', 'refunded', 'expired'];

export const orderIdParamSchema = z.object({ orderId: uuidSchema });
export const eventIdParamSchema = z.object({ eventId: uuidSchema });
export const eventBookingParamsSchema = z.object({
  eventId: uuidSchema,
  orderId: uuidSchema,
});

export const myOrdersQuerySchema = z.object({
  status: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined))
    .refine((v) => v === undefined || ORDER_STATUSES.includes(v), {
      message: 'Invalid order status filter',
    }),
  q: z
    .string()
    .max(200)
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined)),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const eventBookingsQuerySchema = z.object({
  status: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined))
    .refine((v) => v === undefined || ORDER_STATUSES.includes(v), {
      message: 'Invalid order status filter',
    }),
  ticket_type_id: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined))
    .refine(
      (v) =>
        v === undefined ||
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
      { message: 'Invalid ticket_type_id' }
    ),
  q: z
    .string()
    .max(200)
    .optional()
    .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined)),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const updateEventBookingSchema = z.object({
  status: z.enum(['confirmed', 'cancelled']),
  reason: z.string().max(500).nullable().optional(),
});

async function batchLoadTicketsAndPayments(db, orderIds) {
  const ticketsByOrder = new Map();
  const paymentByOrder = new Map();
  if (!orderIds || orderIds.length === 0) {
    return { ticketsByOrder, paymentByOrder };
  }

  const placeholders = orderIds.map(() => '?').join(', ');
  const ticketRows = await db.query(
    `SELECT t.id, t.order_id, t.public_id, t.status, t.ticket_type_id, t.attendee_id,
            t.assignment_state, t.used_at, tt.name AS ticket_type_name
     FROM tickets t
     LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id
     WHERE t.order_id IN (${placeholders})
     ORDER BY t.created_at ASC, t.id ASC`,
    orderIds
  );
  for (const t of ticketRows) {
    if (!ticketsByOrder.has(t.order_id)) {
      ticketsByOrder.set(t.order_id, []);
    }
    ticketsByOrder.get(t.order_id).push(t);
  }

  const paymentRows = await db.query(
    `SELECT id, order_id, status, provider, provider_reference, amount, currency,
            verified_at, refunded_at, created_at
     FROM payments
     WHERE order_id IN (${placeholders})
     ORDER BY created_at DESC, id DESC`,
    orderIds
  );
  for (const p of paymentRows) {
    if (!paymentByOrder.has(p.order_id)) {
      paymentByOrder.set(p.order_id, p);
    }
  }

  return { ticketsByOrder, paymentByOrder };
}

export async function listMyOrdersHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const q = req.validatedQuery || req.query;

  await expirePendingOrders(db, { userId: req.user.id });

  const whereParts = [`orders.user_id = ?`];
  const whereParams = [req.user.id];
  if (q.status) {
    whereParts.push(`orders.status = ?`);
    whereParams.push(q.status);
  }
  if (q.q) {
    const pattern = `%${escapeLike(q.q.toLowerCase())}%`;
    whereParts.push(
      `(LOWER(events.title) LIKE ? ESCAPE '!' OR LOWER(orders.reference) LIKE ? ESCAPE '!')`
    );
    whereParams.push(pattern, pattern);
  }
  const whereSql = whereParts.join(' AND ');

  // Step 1: Two-step pagination — count & paginate distinct orders without 1-to-many join
  const countRow = await db.queryOne(
    `SELECT COUNT(DISTINCT orders.id) AS total
     FROM orders
     INNER JOIN events ON events.id = orders.event_id
     WHERE ${whereSql}`,
    whereParams
  );
  const total = Number(countRow?.total || 0);

  const orderRows = await db.query(
    `SELECT orders.id, orders.reference, orders.status, orders.total_amount, orders.currency,
            orders.expires_at, orders.created_at,
            events.id AS event_id, events.community_id AS event_community_id,
            events.title AS event_title, events.starts_at AS event_starts_at,
            events.ends_at AS event_ends_at, events.cover_image_url AS event_cover_image_url
     FROM orders
     INNER JOIN events ON events.id = orders.event_id
     WHERE ${whereSql}
     ORDER BY orders.created_at DESC, orders.id DESC
     LIMIT ? OFFSET ?`,
    [...whereParams, q.limit, q.offset]
  );

  // Step 2: Batch-load tickets and latest payments WHERE order_id IN (...)
  const orderIds = orderRows.map((o) => o.id);
  const { ticketsByOrder, paymentByOrder } = await batchLoadTicketsAndPayments(db, orderIds);

  const items = [];
  for (const row of orderRows) {
    const orderTickets = ticketsByOrder.get(row.id) || [];
    const payment = paymentByOrder.get(row.id) || null;
    const coverUrl = await coverDeliveryUrl(
      row.event_cover_image_url,
      row.event_community_id,
      row.event_id,
      config
    );
    items.push({
      order_id: String(row.id),
      reference: row.reference,
      status: row.status,
      total_amount: formatDecimal(row.total_amount, 2),
      currency: row.currency,
      expires_at: toIsoUtc(row.expires_at),
      created_at: toIsoUtc(row.created_at),
      event: {
        id: String(row.event_id),
        title: row.event_title,
        starts_at: toIsoUtc(row.event_starts_at),
        ends_at: toIsoUtc(row.event_ends_at),
        cover_image_url: coverUrl,
      },
      payment: payment
        ? {
            id: String(payment.id),
            status: payment.status,
            provider: payment.provider,
            provider_reference: payment.provider_reference,
          }
        : null,
      ticket_count: orderTickets.length,
      tickets: orderTickets.map((t) => ({
        id: String(t.id),
        public_id: t.public_id,
        status: t.status,
        ticket_type_name: t.ticket_type_name || 'Ticket',
      })),
    });
  }

  res.json({
    items,
    total,
    limit: q.limit,
    offset: q.offset,
  });
}

export async function getOrderDetailHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const orderId = req.params.orderId;

  await expirePendingOrders(db, { userId: req.user.id });

  const row = await db.queryOne(
    `SELECT o.*,
            e.id AS e_id, e.community_id AS e_community_id, e.title AS e_title, e.slug AS e_slug,
            e.starts_at AS e_starts_at, e.ends_at AS e_ends_at, e.location_type AS e_location_type,
            e.online_url AS e_online_url, e.cover_image_url AS e_cover_image_url,
            v.id AS v_id, v.name AS v_name, v.address AS v_address, v.city AS v_city,
            v.region AS v_region, v.lga AS v_lga, v.country_code AS v_country_code,
            v.latitude AS v_latitude, v.longitude AS v_longitude
     FROM orders o
     INNER JOIN events e ON e.id = o.event_id
     LEFT JOIN venues v ON v.id = e.venue_id
     WHERE o.id = ?`,
    [orderId]
  );

  if (!row || (row.user_id !== req.user.id && req.user.role !== 'super_admin')) {
    throw new HttpError(404, 'Order not found');
  }

  const tickets = await db.query(
    `SELECT t.*, tt.name AS ticket_type_name
     FROM tickets t
     LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id
     WHERE t.order_id = ?
     ORDER BY t.created_at ASC, t.id ASC`,
    [row.id]
  );
  const payment = await db.queryOne(
    `SELECT * FROM payments WHERE order_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
    [row.id]
  );

  const coverUrl = await coverDeliveryUrl(
    row.e_cover_image_url,
    row.e_community_id,
    row.e_id,
    config
  );

  res.json({
    order_id: String(row.id),
    id: String(row.id),
    reference: row.reference,
    user_id: String(row.user_id),
    event_id: String(row.event_id),
    status: row.status,
    total_amount: formatDecimal(row.total_amount, 2),
    currency: row.currency,
    expires_at: toIsoUtc(row.expires_at),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
    event: {
      id: String(row.e_id),
      community_id: String(row.e_community_id),
      title: row.e_title,
      slug: row.e_slug,
      starts_at: toIsoUtc(row.e_starts_at),
      ends_at: toIsoUtc(row.e_ends_at),
      location_type: row.e_location_type,
      online_url: row.e_online_url ?? null,
      cover_image_url: coverUrl,
      venue: row.v_id
        ? {
            id: String(row.v_id),
            name: row.v_name,
            address: row.v_address,
            city: row.v_city ?? null,
            region: row.v_region ?? null,
            lga: row.v_lga ?? null,
            country_code: row.v_country_code,
            latitude: row.v_latitude !== null && row.v_latitude !== undefined ? String(row.v_latitude) : null,
            longitude: row.v_longitude !== null && row.v_longitude !== undefined ? String(row.v_longitude) : null,
          }
        : null,
    },
    payment: payment
      ? {
          id: String(payment.id),
          status: payment.status,
          provider: payment.provider,
          provider_reference: payment.provider_reference,
          amount: formatDecimal(payment.amount, 2),
          currency: payment.currency,
          verified_at: toIsoUtc(payment.verified_at),
          refunded_at: toIsoUtc(payment.refunded_at),
        }
      : null,
    ticket_count: tickets.length,
    tickets: tickets.map((t) => ({
      id: String(t.id),
      public_id: t.public_id,
      qr_token: t.qr_token,
      ticket_type_id: String(t.ticket_type_id),
      ticket_type_name: t.ticket_type_name || 'Ticket',
      attendee_id: String(t.attendee_id),
      assignment_state: t.assignment_state,
      status: t.status,
      used_at: toIsoUtc(t.used_at),
    })),
  });
}

async function authorizeBookingManagement(db, eventId, user) {
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [eventId]);
  await requireAvailable(db, event);
  await requireEventStaffAuthority(db, event, user, {
    staffRoles: EVENT_MANAGEMENT_STAFF_ROLES,
  });
  return event;
}

export async function listEventBookingsHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const eventId = req.params.eventId;
  const event = await authorizeBookingManagement(db, eventId, req.user);
  await expirePendingOrders(db, { eventId });

  const q = req.validatedQuery || req.query;

  const whereParts = [`orders.event_id = ?`];
  const whereParams = [eventId];
  if (q.status) {
    whereParts.push(`orders.status = ?`);
    whereParams.push(q.status);
  }
  if (q.ticket_type_id) {
    whereParts.push(
      `EXISTS (SELECT 1 FROM tickets t WHERE t.order_id = orders.id AND t.ticket_type_id = ?)`
    );
    whereParams.push(q.ticket_type_id);
  }
  if (q.q) {
    const pattern = `%${escapeLike(q.q.toLowerCase())}%`;
    whereParts.push(
      `(LOWER(COALESCE(profiles.display_name, '')) LIKE ? ESCAPE '!' OR LOWER(COALESCE(profiles.username, '')) LIKE ? ESCAPE '!' OR LOWER(users.email) LIKE ? ESCAPE '!' OR LOWER(orders.reference) LIKE ? ESCAPE '!')`
    );
    whereParams.push(pattern, pattern, pattern, pattern);
  }
  const whereSql = whereParts.join(' AND ');

  // Step 1: Two-step pagination on distinct orders
  const countRow = await db.queryOne(
    `SELECT COUNT(DISTINCT orders.id) AS total
     FROM orders
     INNER JOIN users ON users.id = orders.user_id
     LEFT JOIN profiles ON profiles.user_id = users.id
     WHERE ${whereSql}`,
    whereParams
  );
  const total = Number(countRow?.total || 0);

  const orderRows = await db.query(
    `SELECT orders.id, orders.reference, orders.user_id, orders.event_id, orders.status,
            orders.total_amount, orders.currency, orders.expires_at, orders.created_at, orders.updated_at,
            users.email AS buyer_email,
            profiles.display_name AS buyer_name,
            profiles.username AS buyer_username
     FROM orders
     INNER JOIN users ON users.id = orders.user_id
     LEFT JOIN profiles ON profiles.user_id = users.id
     WHERE ${whereSql}
     ORDER BY orders.created_at DESC, orders.id DESC
     LIMIT ? OFFSET ?`,
    [...whereParams, q.limit, q.offset]
  );

  // Step 2: Batch-load tickets + ticket_types and latest payments WHERE order_id IN (...)
  const orderIds = orderRows.map((o) => o.id);
  const { ticketsByOrder, paymentByOrder } = await batchLoadTicketsAndPayments(db, orderIds);

  const items = orderRows.map((row) => {
    const orderTickets = ticketsByOrder.get(row.id) || [];
    const payment = paymentByOrder.get(row.id) || null;
    return {
      order_id: String(row.id),
      reference: row.reference,
      status: row.status,
      total_amount: formatDecimal(row.total_amount, 2),
      currency: row.currency,
      expires_at: toIsoUtc(row.expires_at),
      created_at: toIsoUtc(row.created_at),
      updated_at: toIsoUtc(row.updated_at),
      buyer: {
        id: String(row.user_id),
        email: row.buyer_email,
        display_name: row.buyer_name ?? null,
        username: row.buyer_username ?? null,
      },
      payment: payment
        ? {
            id: String(payment.id),
            status: payment.status,
            provider: payment.provider,
            provider_reference: payment.provider_reference,
          }
        : null,
      ticket_count: orderTickets.length,
      tickets: orderTickets.map((t) => ({
        id: String(t.id),
        public_id: t.public_id,
        ticket_type_id: String(t.ticket_type_id),
        ticket_type_name: t.ticket_type_name || 'Ticket',
        status: t.status,
        assignment_state: t.assignment_state,
        used_at: toIsoUtc(t.used_at),
      })),
    };
  });

  // Step 3: Dedicated SQL aggregate query directly on orders (no 1-to-many joins)
  const agg = await db.queryOne(
    `SELECT COUNT(*) AS total_bookings,
            COALESCE(SUM(CASE WHEN status = 'confirmed' THEN total_amount ELSE 0 END), 0) AS total_revenue,
            COALESCE(AVG(total_amount), 0) AS average_order_amount,
            COALESCE(MIN(total_amount), 0) AS min_order_amount,
            COALESCE(MAX(total_amount), 0) AS max_order_amount,
            COALESCE(SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END), 0) AS confirmed_count,
            COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_count,
            COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelled_count,
            COALESCE(SUM(CASE WHEN status = 'refunded' THEN 1 ELSE 0 END), 0) AS refunded_count,
            COALESCE(SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END), 0) AS expired_count
     FROM orders
     WHERE orders.event_id = ?`,
    [eventId]
  );

  res.json({
    event: {
      id: String(event.id),
      title: event.title,
      status: event.status,
      starts_at: toIsoUtc(event.starts_at),
      ends_at: toIsoUtc(event.ends_at),
    },
    items,
    total,
    limit: q.limit,
    offset: q.offset,
    summary: {
      total_bookings: Number(agg?.total_bookings || 0),
      total_revenue: formatDecimal(agg?.total_revenue ?? 0, 2),
      average_order_amount: formatDecimal(agg?.average_order_amount ?? 0, 2),
      min_order_amount: formatDecimal(agg?.min_order_amount ?? 0, 2),
      max_order_amount: formatDecimal(agg?.max_order_amount ?? 0, 2),
      confirmed_count: Number(agg?.confirmed_count || 0),
      pending_count: Number(agg?.pending_count || 0),
      cancelled_count: Number(agg?.cancelled_count || 0),
      refunded_count: Number(agg?.refunded_count || 0),
      expired_count: Number(agg?.expired_count || 0),
    },
  });
}

export async function updateEventBookingHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { eventId, orderId } = req.params;
  const event = await authorizeBookingManagement(db, eventId, req.user);
  const targetStatus = req.body.status;
  const reason = req.body.reason ?? null;

  const updated = await db.transaction(async (conn) => {
    // Strict lock order: Payment -> Order -> Ticket
    const payments = await conn.query(
      `SELECT * FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE`,
      [orderId]
    );
    const order = await conn.queryOne(
      `SELECT * FROM orders WHERE id = ? AND event_id = ? FOR UPDATE`,
      [orderId, eventId]
    );
    if (!order) {
      throw new HttpError(404, 'Booking not found');
    }
    const tickets = await conn.query(
      `SELECT * FROM tickets WHERE order_id = ? ORDER BY id FOR UPDATE`,
      [order.id]
    );

    if (order.status === 'refunded' || order.status === 'expired') {
      throw new HttpError(409, `Booking in '${order.status}' status cannot be transitioned`);
    }

    const successfulPayment = payments.find((p) => p.status === 'successful');
    const isFree = toMinorUnits(order.total_amount) === 0n;
    const now = new Date();
    const previousStatus = order.status;

    if (targetStatus === 'confirmed') {
      if (order.status === 'confirmed') {
        // Idempotent confirmation
      } else if (order.status === 'pending') {
        if (!isFree && !successfulPayment) {
          throw new HttpError(
            409,
            'Paid booking cannot be confirmed without a successful payment'
          );
        }
        await conn.execute(
          `UPDATE orders SET status = 'confirmed', expires_at = NULL, updated_at = ? WHERE id = ?`,
          [now, order.id]
        );
        for (const ticket of tickets) {
          if (ticket.status === 'reserved' || ticket.status === 'pending_payment') {
            await conn.execute(
              `UPDATE tickets SET status = 'active', updated_at = ? WHERE id = ?`,
              [now, ticket.id]
            );
            await syncTicketEntitlements(conn, ticket);
          }
        }
      } else {
        throw new HttpError(409, `Booking in '${order.status}' status cannot be confirmed`);
      }
    } else if (targetStatus === 'cancelled') {
      if (successfulPayment) {
        throw new HttpError(
          409,
          `Paid bookings must be refunded via POST /api/v1/payments/${successfulPayment.id}/refund`
        );
      }
      if (order.status === 'pending') {
        await conn.execute(
          `UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?`,
          [now, order.id]
        );
        for (const payment of payments) {
          if (payment.status === 'pending') {
            await conn.execute(
              `UPDATE payments SET status = 'cancelled', failure_reason = ?, updated_at = ? WHERE id = ?`,
              [reason || 'Booking cancelled by event organizer', now, payment.id]
            );
          }
        }
        for (const ticket of tickets) {
          if (ticket.status === 'reserved' || ticket.status === 'pending_payment') {
            await conn.execute(
              `UPDATE tickets SET status = 'cancelled', updated_at = ? WHERE id = ?`,
              [now, ticket.id]
            );
          }
        }
      } else if (order.status === 'confirmed' && isFree) {
        await conn.execute(
          `UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?`,
          [now, order.id]
        );
        for (const ticket of tickets) {
          if (
            ticket.status === 'reserved' ||
            ticket.status === 'pending_payment' ||
            ticket.status === 'active'
          ) {
            await conn.execute(
              `UPDATE tickets SET status = 'cancelled', updated_at = ? WHERE id = ?`,
              [now, ticket.id]
            );
          }
        }
      } else if (order.status === 'cancelled') {
        // Idempotent cancellation
      } else {
        throw new HttpError(409, 'Only pending or free confirmed bookings can be cancelled here');
      }
    }

    await audit(conn, {
      actorId: req.user.id,
      communityId: event.community_id,
      action: 'order.booking_updated',
      targetType: 'order',
      targetId: order.id,
      metadata: {
        event_id: String(event.id),
        previous_status: previousStatus,
        status: targetStatus,
        reason,
      },
    });

    const refreshedOrder = await conn.queryOne(`SELECT * FROM orders WHERE id = ?`, [order.id]);
    const refreshedTickets = await conn.query(
      `SELECT t.*, tt.name AS ticket_type_name
       FROM tickets t
       LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id
       WHERE t.order_id = ?
       ORDER BY t.created_at ASC, t.id ASC`,
      [order.id]
    );
    const latestPayment = await conn.queryOne(
      `SELECT * FROM payments WHERE order_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
      [order.id]
    );
    return {
      order: refreshedOrder,
      tickets: refreshedTickets,
      payment: latestPayment,
    };
  });

  res.json({
    order_id: String(updated.order.id),
    reference: updated.order.reference,
    status: updated.order.status,
    total_amount: formatDecimal(updated.order.total_amount, 2),
    currency: updated.order.currency,
    expires_at: toIsoUtc(updated.order.expires_at),
    created_at: toIsoUtc(updated.order.created_at),
    updated_at: toIsoUtc(updated.order.updated_at),
    payment: updated.payment
      ? {
          id: String(updated.payment.id),
          status: updated.payment.status,
          provider: updated.payment.provider,
          provider_reference: updated.payment.provider_reference,
        }
      : null,
    ticket_count: updated.tickets.length,
    tickets: updated.tickets.map((t) => ({
      id: String(t.id),
      public_id: t.public_id,
      ticket_type_id: String(t.ticket_type_id),
      ticket_type_name: t.ticket_type_name || 'Ticket',
      status: t.status,
      assignment_state: t.assignment_state,
      used_at: toIsoUtc(t.used_at),
    })),
  });
}
