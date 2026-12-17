import crypto from 'node:crypto';
import { isUniqueConstraintError } from '../config/db.js';
import {
  EVENT_ADMISSION_STAFF_ROLES,
  EVENT_MANAGEMENT_STAFF_ROLES,
  requireCommunityRole,
  requireEventStaffAuthority,
} from '../middleware/role.middleware.js';
import { createOpaqueToken } from '../utils/crypto.js';
import { addMinutes, parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { formatDecimal, multiplyDecimal, toMinorUnits } from '../utils/decimal.js';
import { HttpError } from '../utils/http.js';
import { emit } from '../utils/logger.js';
import {
  awardQualifiedAttendance,
  calculateAttendanceConfidence,
  recordQrAttendance,
} from './attendance.service.js';
import { audit } from './audit.service.js';
import { requireAvailable } from './availability.service.js';
import { listTicketEntitlements, syncTicketEntitlements } from './entitlement.service.js';
import { eventAudienceFilter, getEventWithVenue } from './event.service.js';
import { notify } from './notification.service.js';
import { requestRefund, purchasedUnitAmount } from './refund.service.js';
import { checkInState, redemptionLimitReached } from './ticketAttendance.service.js';
import { transferState } from './ticketTransfer.service.js';

export const CAPACITY_HOLDING_TICKET_STATUSES = [
  'reserved',
  'pending_payment',
  'paid',
  'active',
  'used',
  'refund_pending',
];

export const FREE_TICKET_MAX_PER_ORDER = 1;

const RELEASABLE_PAYMENT_STATUSES = ['pending', 'failed'];

export function perOrderCeiling(price, maxPerOrder) {
  return toMinorUnits(price) === 0n ? FREE_TICKET_MAX_PER_ORDER : Number(maxPerOrder);
}

export function resolveEffectiveSalesEnd(price, salesEnd, eventEndsAt = null) {
  const explicitEnd = salesEnd ? parseUtcDate(salesEnd) : null;
  const eventEnd = eventEndsAt ? parseUtcDate(eventEndsAt) : null;
  const isFree = toMinorUnits(price) === 0n;
  if (!isFree) {
    return explicitEnd;
  }
  if (!explicitEnd) {
    return eventEnd;
  }
  if (eventEnd && explicitEnd > eventEnd) {
    return eventEnd;
  }
  return explicitEnd;
}

export function mapTicketTypeRow(row, event = null) {
  if (!row) return null;
  const effectiveSalesEnd = event
    ? resolveEffectiveSalesEnd(row.price, row.sales_end, event.ends_at)
    : row.sales_end;
  return {
    id: String(row.id),
    event_id: String(row.event_id),
    name: row.name,
    description: row.description ?? null,
    price: formatDecimal(row.price, 2),
    currency: row.currency,
    quantity: Number(row.quantity),
    sales_start: toIsoUtc(row.sales_start),
    sales_end: toIsoUtc(effectiveSalesEnd),
    visibility: row.visibility,
    max_per_user: Number(row.max_per_user),
    max_per_order: Number(row.max_per_order),
  };
}

export function mapOrderRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    reference: row.reference,
    user_id: String(row.user_id),
    event_id: String(row.event_id),
    status: row.status,
    total_amount: formatDecimal(row.total_amount, 2),
    currency: row.currency,
    expires_at: toIsoUtc(row.expires_at),
  };
}

export function mapTicketRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    public_id: row.public_id,
    qr_token: row.qr_token,
    event_id: String(row.event_id),
    ticket_type_id: String(row.ticket_type_id),
    attendee_id: String(row.attendee_id),
    order_id: row.order_id ? String(row.order_id) : null,
    status: row.status,
    used_at: toIsoUtc(row.used_at),
  };
}

export async function expirePendingOrders(
  db,
  { now = new Date(), eventId = null, userId = null } = {}
) {
  const conditions = [`status = 'pending'`, `expires_at IS NOT NULL`, `expires_at <= ?`];
  const params = [now];
  if (eventId !== null && eventId !== undefined) {
    conditions.push(`event_id = ?`);
    params.push(eventId);
  }
  if (userId !== null && userId !== undefined) {
    conditions.push(`user_id = ?`);
    params.push(userId);
  }

  const candidates = await db.query(
    `SELECT id FROM orders WHERE ${conditions.join(' AND ')}`,
    params
  );
  if (candidates.length === 0) {
    return 0;
  }

  const expired = await db.transaction(async (conn) => {
    let count = 0;
    const txNow = new Date();
    for (const candidate of candidates) {
      // Strict lock order: Payment -> Order -> Ticket
      const pendingPayments = await conn.query(
        `SELECT id FROM payments WHERE order_id = ? AND status = 'pending' FOR UPDATE`,
        [candidate.id]
      );
      for (const p of pendingPayments) {
        await conn.execute(
          `UPDATE payments
           SET status = 'cancelled', failure_reason = ?, updated_at = ?
           WHERE id = ?`,
          ['Ticket reservation expired before payment confirmation', txNow, p.id]
        );
      }

      const order = await conn.queryOne(
        `SELECT * FROM orders WHERE id = ? AND status = 'pending' FOR UPDATE`,
        [candidate.id]
      );
      if (!order) continue;

      await conn.execute(
        `UPDATE orders SET status = 'expired', updated_at = ? WHERE id = ?`,
        [txNow, order.id]
      );

      const tickets = await conn.query(
        `SELECT id, status FROM tickets WHERE order_id = ? ORDER BY id FOR UPDATE`,
        [order.id]
      );
      for (const ticket of tickets) {
        if (ticket.status === 'reserved' || ticket.status === 'pending_payment') {
          await conn.execute(
            `UPDATE tickets SET status = 'expired', updated_at = ? WHERE id = ?`,
            [txNow, ticket.id]
          );
        }
      }

      const event = await conn.queryOne(`SELECT id, community_id FROM events WHERE id = ?`, [
        order.event_id,
      ]);
      await audit(conn, {
        actorId: null,
        communityId: event ? event.community_id : null,
        action: 'order.expired',
        targetType: 'order',
        targetId: order.id,
        metadata: { reason: 'payment_reservation_timeout' },
      });
      count += 1;
    }
    return count;
  });

  emit('ticket_reservations_expired', { count: expired });
  return expired;
}

export async function releasePendingOrder(db, order, { reason, actorId = null } = {}) {
  await db.transaction(async (conn) => {
    // Strict lock order: Payment -> Order -> Ticket
    await conn.query(`SELECT id FROM payments WHERE order_id = ? FOR UPDATE`, [order.id]);
    const lockedOrder = await conn.queryOne(
      `SELECT * FROM orders WHERE id = ? FOR UPDATE`,
      [order.id]
    );
    if (!lockedOrder || lockedOrder.status !== 'pending') {
      return;
    }
    const now = new Date();
    await conn.execute(
      `UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?`,
      [now, lockedOrder.id]
    );
    const tickets = await conn.query(
      `SELECT id, status FROM tickets WHERE order_id = ? ORDER BY id FOR UPDATE`,
      [lockedOrder.id]
    );
    for (const ticket of tickets) {
      if (ticket.status === 'reserved' || ticket.status === 'pending_payment') {
        await conn.execute(
          `UPDATE tickets SET status = 'cancelled', updated_at = ? WHERE id = ?`,
          [now, ticket.id]
        );
      }
    }
    const event = await conn.queryOne(`SELECT id, community_id FROM events WHERE id = ?`, [
      lockedOrder.event_id,
    ]);
    await audit(conn, {
      actorId,
      communityId: event ? event.community_id : null,
      action: 'order.cancelled',
      targetType: 'order',
      targetId: lockedOrder.id,
      metadata: { reason },
    });
  });
}

export async function manageEvent(db, eventId, user) {
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [eventId]);
  await requireAvailable(db, event);
  const membership = await requireCommunityRole(db, event.community_id, user, 'organizer');
  if (
    user.role !== 'super_admin' &&
    membership.role !== 'admin' &&
    event.organizer_id !== user.id
  ) {
    throw new HttpError(403, 'Event ownership required');
  }
  return event;
}

async function maintainsEvent(db, event, user) {
  if (!user) return false;
  try {
    await manageEvent(db, event.id, user);
    return true;
  } catch (err) {
    if (err instanceof HttpError) return false;
    throw err;
  }
}

export async function listEventTicketTypes(db, eventId, user = null) {
  await expirePendingOrders(db, { eventId });
  const audience = eventAudienceFilter(user, 'events');
  const event = await db.queryOne(
    `SELECT * FROM events WHERE id = ? AND ${audience.sql}`,
    [eventId, ...audience.params]
  );
  await requireAvailable(db, event);

  const isMaintainer = await maintainsEvent(db, event, user);
  const conditions = [`event_id = ?`];
  const params = [eventId];
  if (!isMaintainer) {
    conditions.push(`visibility = 'public'`);
  }

  const rows = await db.query(
    `SELECT * FROM ticket_types WHERE ${conditions.join(' AND ')} ORDER BY created_at ASC`,
    params
  );

  const reservations = new Map();
  if (user && rows.length > 0) {
    const held = await db.query(
      `SELECT t.ticket_type_id, o.id AS order_id, o.expires_at, o.created_at, COUNT(t.id) AS quantity
       FROM tickets t
       JOIN orders o ON o.id = t.order_id
       WHERE o.user_id = ? AND o.event_id = ? AND o.status = 'pending' AND t.status = 'pending_payment'
       GROUP BY t.ticket_type_id, o.id, o.expires_at, o.created_at
       ORDER BY o.created_at DESC`,
      [user.id, eventId]
    );
    if (held.length > 0) {
      const orderIds = [...new Set(held.map((h) => h.order_id))];
      const orderPlaceholders = orderIds.map(() => '?').join(', ');
      const statusPlaceholders = RELEASABLE_PAYMENT_STATUSES.map(() => '?').join(', ');
      const releasableRows = await db.query(
        `SELECT DISTINCT order_id FROM payments
         WHERE order_id IN (${orderPlaceholders}) AND status IN (${statusPlaceholders})`,
        [...orderIds, ...RELEASABLE_PAYMENT_STATUSES]
      );
      const releasable = new Set(releasableRows.map((r) => r.order_id));
      for (const h of held) {
        if (releasable.has(h.order_id) && !reservations.has(h.ticket_type_id)) {
          reservations.set(h.ticket_type_id, {
            order_id: String(h.order_id),
            quantity: Number(h.quantity),
            expires_at: toIsoUtc(h.expires_at),
          });
        }
      }
    }
  }

  const capPlaceholders = CAPACITY_HOLDING_TICKET_STATUSES.map(() => '?').join(', ');
  const results = [];
  for (const item of rows) {
    const soldRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM tickets
       WHERE ticket_type_id = ? AND status NOT IN ('cancelled', 'refunded', 'expired')`,
      [item.id]
    );
    const heldRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM tickets
       WHERE ticket_type_id = ? AND status IN (${capPlaceholders})`,
      [item.id, ...CAPACITY_HOLDING_TICKET_STATUSES]
    );
    const sold = Number(soldRow?.cnt || 0);
    const heldCount = Number(heldRow?.cnt || 0);

    results.push({
      ...mapTicketTypeRow(item, event),
      sold,
      availability: Math.max(0, Number(item.quantity) - heldCount),
      pending_reservation: reservations.get(item.id) || null,
    });
  }
  return results;
}

export async function createTicketType(db, eventId, payload, user) {
  const event = await manageEvent(db, eventId, user);
  const priceStr = formatDecimal(payload.price, 2);
  const isFree = toMinorUnits(priceStr) === 0n;
  if (
    isFree &&
    payload.sales_end &&
    event.ends_at &&
    parseUtcDate(payload.sales_end) > parseUtcDate(event.ends_at)
  ) {
    throw new HttpError(422, 'Free ticket sales cannot extend past the event end time');
  }
  const effectiveEnd = resolveEffectiveSalesEnd(priceStr, payload.sales_end, event.ends_at);
  if (
    payload.sales_start &&
    effectiveEnd &&
    effectiveEnd <= parseUtcDate(payload.sales_start)
  ) {
    throw new HttpError(422, 'sales_end must be after sales_start');
  }

  const id = crypto.randomUUID();
  const now = new Date();
  const maxPerOrder = perOrderCeiling(priceStr, payload.max_per_order ?? 4);

  await db.execute(
    `INSERT INTO ticket_types
       (id, event_id, name, description, price, currency, quantity, sales_start, sales_end,
        visibility, max_per_user, max_per_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      eventId,
      payload.name,
      payload.description ?? null,
      priceStr,
      payload.currency ?? 'NGN',
      Number(payload.quantity),
      payload.sales_start ? parseUtcDate(payload.sales_start) : null,
      payload.sales_end ? parseUtcDate(payload.sales_end) : null,
      payload.visibility ?? 'public',
      Number(payload.max_per_user ?? 1),
      maxPerOrder,
      now,
      now,
    ]
  );

  const created = await db.queryOne(`SELECT * FROM ticket_types WHERE id = ?`, [id]);
  return mapTicketTypeRow(created, event);
}

const EDITABLE_TICKET_TYPE_FIELDS = [
  'name',
  'description',
  'price',
  'currency',
  'quantity',
  'sales_start',
  'sales_end',
  'visibility',
  'max_per_user',
  'max_per_order',
];

export async function updateTicketType(db, eventId, ticketTypeId, payload, user) {
  const event = await manageEvent(db, eventId, user);

  return db.transaction(async (conn) => {
    const ticketType = await conn.queryOne(
      `SELECT * FROM ticket_types WHERE id = ? AND event_id = ? FOR UPDATE`,
      [ticketTypeId, event.id]
    );
    if (!ticketType) {
      throw new HttpError(404, 'Ticket type not found');
    }

    const changes = {};
    for (const field of EDITABLE_TICKET_TYPE_FIELDS) {
      if (payload[field] !== undefined) {
        changes[field] = payload[field];
      }
    }
    if (Object.keys(changes).length === 0) {
      return mapTicketTypeRow(ticketType, event);
    }

    const effectivePrice = changes.price !== undefined ? changes.price : ticketType.price;
    const effectiveMaxPerOrder =
      changes.max_per_order !== undefined ? changes.max_per_order : ticketType.max_per_order;
    const ceiling = perOrderCeiling(effectivePrice, effectiveMaxPerOrder);
    if (Number(effectiveMaxPerOrder) !== ceiling) {
      changes.max_per_order = ceiling;
    }

    const capPlaceholders = CAPACITY_HOLDING_TICKET_STATUSES.map(() => '?').join(', ');
    const issuedRow = await conn.queryOne(
      `SELECT COUNT(*) AS cnt FROM tickets
       WHERE ticket_type_id = ? AND status IN (${capPlaceholders})`,
      [ticketType.id, ...CAPACITY_HOLDING_TICKET_STATUSES]
    );
    const issued = Number(issuedRow?.cnt || 0);

    if (('price' in changes || 'currency' in changes) && issued > 0) {
      throw new HttpError(
        409,
        'Price and currency cannot change once tickets have been issued; create a new ticket type instead'
      );
    }
    if ('quantity' in changes && Number(changes.quantity) < issued) {
      throw new HttpError(
        409,
        `${issued} tickets already hold this inventory; quantity cannot drop below that`
      );
    }

    const mergedStart =
      'sales_start' in changes ? changes.sales_start : ticketType.sales_start;
    const mergedEnd = 'sales_end' in changes ? changes.sales_end : ticketType.sales_end;
    const isFree = toMinorUnits(effectivePrice) === 0n;
    if (
      isFree &&
      mergedEnd &&
      event.ends_at &&
      parseUtcDate(mergedEnd) > parseUtcDate(event.ends_at)
    ) {
      throw new HttpError(422, 'Free ticket sales cannot extend past the event end time');
    }
    const effectiveEnd = resolveEffectiveSalesEnd(effectivePrice, mergedEnd, event.ends_at);
    if (
      mergedStart &&
      effectiveEnd &&
      effectiveEnd <= parseUtcDate(mergedStart)
    ) {
      throw new HttpError(422, 'sales_end must be after sales_start');
    }

    const now = new Date();
    const setParts = [];
    const params = [];
    for (const [key, value] of Object.entries(changes)) {
      setParts.push(`${key} = ?`);
      if (key === 'price') {
        params.push(formatDecimal(value, 2));
      } else if (key === 'sales_start' || key === 'sales_end') {
        params.push(value ? parseUtcDate(value) : null);
      } else {
        params.push(value);
      }
    }
    setParts.push('updated_at = ?');
    params.push(now, ticketType.id);

    await conn.execute(
      `UPDATE ticket_types SET ${setParts.join(', ')} WHERE id = ?`,
      params
    );

    await audit(conn, {
      actorId: user.id,
      communityId: event.community_id,
      action: 'ticket_type.updated',
      targetType: 'ticket_type',
      targetId: ticketType.id,
      metadata: { event_id: String(event.id), fields: Object.keys(changes).sort() },
    });

    const updated = await conn.queryOne(`SELECT * FROM ticket_types WHERE id = ?`, [ticketType.id]);
    return mapTicketTypeRow(updated, event);
  });
}

/**
 * Organiser extension: Delete ticket type (409 Conflict if any tickets row references it).
 */
export async function deleteTicketType(db, eventId, ticketTypeId, user) {
  const event = await manageEvent(db, eventId, user);

  await db.transaction(async (conn) => {
    const ticketType = await conn.queryOne(
      `SELECT * FROM ticket_types WHERE id = ? AND event_id = ? FOR UPDATE`,
      [ticketTypeId, event.id]
    );
    if (!ticketType) {
      throw new HttpError(404, 'Ticket type not found');
    }

    const existingTicket = await conn.queryOne(
      `SELECT id FROM tickets WHERE ticket_type_id = ? LIMIT 1 FOR UPDATE`,
      [ticketType.id]
    );
    if (existingTicket) {
      throw new HttpError(
        409,
        'Ticket type cannot be deleted because tickets or reservations already reference it'
      );
    }

    await conn.execute(`DELETE FROM ticket_types WHERE id = ? AND event_id = ?`, [
      ticketType.id,
      event.id,
    ]);

    await audit(conn, {
      actorId: user.id,
      communityId: event.community_id,
      action: 'ticket_type.deleted',
      targetType: 'ticket_type',
      targetId: ticketType.id,
      metadata: { event_id: String(event.id), name: ticketType.name },
    });
  });
}

export async function createOrder(db, eventId, payload, user) {
  const audience = eventAudienceFilter(user, 'events');
  const event = await db.queryOne(
    `SELECT * FROM events WHERE id = ? AND ${audience.sql}`,
    [eventId, ...audience.params]
  );
  await requireAvailable(db, event);
  await expirePendingOrders(db, { eventId });

  const preExisting = await db.queryOne(
    `SELECT * FROM orders WHERE idempotency_key = ?`,
    [payload.idempotency_key]
  );
  if (preExisting) {
    if (preExisting.user_id !== user.id || preExisting.event_id !== eventId) {
      throw new HttpError(409, 'Idempotency key conflict');
    }
    const existingTickets = await db.query(
      `SELECT ticket_type_id FROM tickets WHERE order_id = ?`,
      [preExisting.id]
    );
    if (
      existingTickets.length !== payload.quantity ||
      existingTickets.some((t) => t.ticket_type_id !== payload.ticket_type_id)
    ) {
      throw new HttpError(409, 'Idempotency key conflict');
    }
    return mapOrderRow(preExisting);
  }

  let result;
  try {
    result = await db.transaction(async (conn) => {
      // Re-check idempotency inside transaction
      const existing = await conn.queryOne(
        `SELECT * FROM orders WHERE idempotency_key = ?`,
        [payload.idempotency_key]
      );
      if (existing) {
        if (existing.user_id !== user.id || existing.event_id !== eventId) {
          throw new HttpError(409, 'Idempotency key conflict');
        }
        const existingTickets = await conn.query(
          `SELECT ticket_type_id FROM tickets WHERE order_id = ?`,
          [existing.id]
        );
        if (
          existingTickets.length !== payload.quantity ||
          existingTickets.some((t) => t.ticket_type_id !== payload.ticket_type_id)
        ) {
          throw new HttpError(409, 'Idempotency key conflict');
        }
        return { order: existing, createdFree: false };
      }

      const ticketType = await conn.queryOne(
        `SELECT * FROM ticket_types WHERE id = ? FOR UPDATE`,
        [payload.ticket_type_id]
      );
      const now = new Date();
      if (!event || event.status !== 'published') {
        throw new HttpError(404, 'Published event not found');
      }
      if (!ticketType || ticketType.event_id !== eventId) {
        throw new HttpError(404, 'Ticket type not found');
      }
      if (ticketType.visibility !== 'public') {
        throw new HttpError(403, 'Ticket type is not publicly available');
      }
      if (ticketType.sales_start && parseUtcDate(ticketType.sales_start) > now) {
        throw new HttpError(409, 'Ticket sales have not started');
      }
      const effectiveSalesEnd = resolveEffectiveSalesEnd(
        ticketType.price,
        ticketType.sales_end,
        event.ends_at
      );
      if (effectiveSalesEnd && effectiveSalesEnd < now) {
        throw new HttpError(409, 'Ticket sales have ended');
      }

      const activeReservation = await conn.queryOne(
        `SELECT o.*
         FROM orders o
         JOIN tickets t ON t.order_id = o.id
         WHERE o.user_id = ? AND o.event_id = ? AND o.status = 'pending'
           AND t.ticket_type_id = ? AND t.status = 'pending_payment'
         ORDER BY o.created_at DESC
         LIMIT 1`,
        [user.id, eventId, ticketType.id]
      );
      if (activeReservation) {
        return { order: activeReservation, createdFree: false };
      }

      const capPlaceholders = CAPACITY_HOLDING_TICKET_STATUSES.map(() => '?').join(', ');
      const issuedRow = await conn.queryOne(
        `SELECT COUNT(*) AS cnt FROM tickets
         WHERE ticket_type_id = ? AND status IN (${capPlaceholders})`,
        [ticketType.id, ...CAPACITY_HOLDING_TICKET_STATUSES]
      );
      const issuedCount = Number(issuedRow?.cnt || 0);
      if (issuedCount + payload.quantity > Number(ticketType.quantity)) {
        throw new HttpError(409, 'Insufficient ticket inventory');
      }

      const ceiling = perOrderCeiling(ticketType.price, ticketType.max_per_order);
      if (payload.quantity > ceiling) {
        throw new HttpError(
          409,
          `This ticket type allows at most ${ceiling} tickets per order`
        );
      }

      const isFree = toMinorUnits(ticketType.price) === 0n;
      const orderId = crypto.randomUUID();
      const reference = `TE-${crypto.randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase()}`;
      const orderStatus = isFree ? 'confirmed' : 'pending';
      const totalAmount = multiplyDecimal(ticketType.price, payload.quantity);
      const expiresAt = isFree ? null : addMinutes(now, 15);

      await conn.execute(
        `INSERT INTO orders
           (id, reference, idempotency_key, user_id, event_id, status, total_amount, currency,
            expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orderId,
          reference,
          payload.idempotency_key,
          user.id,
          eventId,
          orderStatus,
          totalAmount,
          ticketType.currency,
          expiresAt,
          now,
          now,
        ]
      );

      const issuedTickets = [];
      for (let index = 0; index < payload.quantity; index += 1) {
        const ticketId = crypto.randomUUID();
        const publicId = crypto.randomUUID().replace(/-/g, '').slice(0, 24).toUpperCase();
        const qrToken = createOpaqueToken(48);
        const assignmentState = index === 0 ? 'claimed' : 'unassigned';
        const ticketStatus = isFree ? 'active' : 'pending_payment';

        await conn.execute(
          `INSERT INTO tickets
             (id, public_id, qr_token, event_id, ticket_type_id, attendee_id, purchaser_id,
              order_id, assignment_state, status, used_at, validated_by_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
          [
            ticketId,
            publicId,
            qrToken,
            eventId,
            ticketType.id,
            user.id,
            user.id,
            orderId,
            assignmentState,
            ticketStatus,
            now,
            now,
          ]
        );
        issuedTickets.push({ id: ticketId, ticket_type_id: ticketType.id });
      }

      for (const ticket of issuedTickets) {
        await syncTicketEntitlements(conn, ticket);
      }

      const createdOrder = await conn.queryOne(`SELECT * FROM orders WHERE id = ?`, [orderId]);
      return { order: createdOrder, createdFree: isFree };
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'Concurrent order conflict; retry safely');
    }
    throw err;
  }

  if (result.createdFree) {
    await notify(db, {
      userId: user.id,
      notificationType: 'ticket_confirmed',
      title: 'Ticket confirmed',
      message: 'Your ticket has been confirmed.',
      payload: { event_id: String(eventId), order_id: String(result.order.id) },
      communityId: event.community_id,
    });
  }

  return mapOrderRow(result.order);
}

export async function getTicketWallet(db, user) {
  await expirePendingOrders(db, { userId: user.id });

  const rows = await db.query(
    `SELECT t.*,
            e.title AS event_title, e.starts_at AS event_starts_at, e.ends_at AS event_ends_at,
            e.self_check_in_enabled, e.self_checkout_enabled,
            v.name AS venue_name, v.address AS venue_address,
            tt.name AS ticket_type_name,
            a.id AS attendance_id, a.checked_in_at, a.checked_out_at,
            a.duration_seconds, a.status AS attendance_status
     FROM tickets t
     JOIN events e ON e.id = t.event_id
     LEFT JOIN venues v ON v.id = e.venue_id
     JOIN ticket_types tt ON tt.id = t.ticket_type_id
     LEFT JOIN orders o ON o.id = t.order_id
     LEFT JOIN attendances a ON a.event_id = t.event_id AND a.user_id = t.attendee_id
     WHERE t.attendee_id = ?
       AND t.status NOT IN ('reserved', 'pending_payment')
       AND (
         t.order_id IS NULL
         OR o.status IN ('confirmed', 'refunded')
         OR (
           o.status = 'cancelled'
           AND (
             o.total_amount = 0
             OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'successful')
           )
         )
       )
     ORDER BY t.created_at DESC`,
    [user.id]
  );

  const attendanceIds = [...new Set(rows.map((r) => r.attendance_id).filter(Boolean))];
  const organizerDecisions = new Map();
  if (attendanceIds.length > 0) {
    const placeholders = attendanceIds.map(() => '?').join(', ');
    const signals = await db.query(
      `SELECT attendance_id, reason FROM attendance_verifications
       WHERE attendance_id IN (${placeholders}) AND method = 'organizer'`,
      attendanceIds
    );
    for (const sig of signals) {
      organizerDecisions.set(sig.attendance_id, sig.reason ?? null);
    }
  }

  return rows.map((row) => {
    const group =
      row.status === 'cancelled' || row.status === 'refunded' || row.status === 'expired'
        ? 'cancelled'
        : row.status === 'used'
          ? 'used'
          : 'upcoming';
    return {
      ...mapTicketRow(row),
      event_title: row.event_title,
      event_starts_at: toIsoUtc(row.event_starts_at),
      event_ends_at: toIsoUtc(row.event_ends_at),
      venue_name: row.venue_name ?? null,
      venue_address: row.venue_address ?? null,
      ticket_type_name: row.ticket_type_name,
      group,
      purchaser_id: row.purchaser_id ? String(row.purchaser_id) : null,
      assignment_state: row.assignment_state || 'claimed',
      transfer_state: transferState(row),
      self_check_in_enabled: Boolean(row.self_check_in_enabled),
      self_checkout_enabled: Boolean(row.self_checkout_enabled),
      checked_in_at: toIsoUtc(row.checked_in_at),
      checked_out_at: toIsoUtc(row.checked_out_at),
      duration_seconds:
        row.duration_seconds !== null && row.duration_seconds !== undefined
          ? Number(row.duration_seconds)
          : null,
      attendance_status: row.attendance_status ?? null,
      attendance_decision_reason: row.attendance_id
        ? organizerDecisions.get(row.attendance_id) ?? null
        : null,
    };
  });
}

export async function getTicketDetail(db, ticketId, user, point = null) {
  const ticket = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [ticketId]);
  if (!ticket || ticket.attendee_id !== user.id) {
    throw new HttpError(404, 'Ticket not found');
  }
  const event = await getEventWithVenue(db, ticket.event_id);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  const ticketType = await db.queryOne(`SELECT id, name FROM ticket_types WHERE id = ?`, [
    ticket.ticket_type_id,
  ]);
  const attendance = await db.queryOne(
    `SELECT * FROM attendances WHERE event_id = ? AND user_id = ?`,
    [ticket.event_id, user.id]
  );

  return {
    ticket: mapTicketRow(ticket),
    event_title: event.title,
    event_starts_at: toIsoUtc(event.starts_at),
    event_ends_at: toIsoUtc(event.ends_at),
    venue_name: event.venue ? event.venue.name : null,
    venue_address: event.venue ? event.venue.address : null,
    ticket_type_name: ticketType ? ticketType.name : 'Ticket',
    self_check_in_enabled: Boolean(event.self_check_in_enabled),
    self_checkout_enabled: Boolean(event.self_checkout_enabled),
    attendance: attendance ? await checkInState(db, attendance) : null,
    entitlements: await listTicketEntitlements(db, ticket, { point }),
  };
}

export async function validateTicket(db, eventId, qrToken, staff) {
  const rawEvent = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [eventId]);
  const event = await requireAvailable(db, rawEvent);
  await requireEventStaffAuthority(db, event, staff, {
    staffRoles: EVENT_ADMISSION_STAFF_ROLES,
  });

  const outcome = await db.transaction(async (conn) => {
    const ticket = await conn.queryOne(
      `SELECT * FROM tickets WHERE qr_token = ? FOR UPDATE`,
      [qrToken]
    );
    if (!ticket) {
      return { result: 'invalid', ticket: null };
    }
    if (ticket.event_id !== eventId) {
      return { result: 'wrong_event', ticket: null };
    }
    if (ticket.status === 'used') {
      return { result: 'already_used', ticket };
    }
    if (ticket.status !== 'active') {
      return { result: 'invalid_status', ticket };
    }
    if (ticket.assignment_state !== 'claimed') {
      return { result: 'unassigned', ticket };
    }
    if (await redemptionLimitReached(conn, ticket, ticket.attendee_id)) {
      return { result: 'duplicate_admission', ticket };
    }

    let attendance = null;
    let qrAdded = false;
    if (Boolean(event.qr_attendance_enabled)) {
      const qrResult = await recordQrAttendance(conn, event, ticket, staff);
      attendance = qrResult.attendance;
      qrAdded = qrResult.added;
    }

    const now = new Date();
    await conn.execute(
      `UPDATE tickets
       SET status = 'used', used_at = ?, validated_by_id = ?, updated_at = ?
       WHERE id = ?`,
      [now, staff.id, now, ticket.id]
    );

    const updatedTicket = await conn.queryOne(`SELECT * FROM tickets WHERE id = ?`, [ticket.id]);
    return {
      result: 'valid',
      ticket: updatedTicket,
      attendance,
      qrAdded,
    };
  });

  let finalAttendance = outcome.attendance || null;
  if (outcome.result === 'valid') {
    if (outcome.attendance && outcome.qrAdded) {
      finalAttendance = await calculateAttendanceConfidence(db, outcome.attendance);
      await awardQualifiedAttendance(db, finalAttendance);
      await audit(db, {
        actorId: staff.id,
        communityId: event.community_id,
        action: 'attendance.verified',
        targetType: 'attendance',
        targetId: outcome.attendance.id,
        metadata: { event_id: String(eventId), method: 'qr' },
      });
    }
    await audit(db, {
      actorId: staff.id,
      communityId: event.community_id,
      action: 'ticket.used',
      targetType: 'ticket',
      targetId: outcome.ticket.id,
      metadata: { event_id: String(eventId) },
    });
  }

  let attendee = null;
  if (outcome.ticket?.attendee_id) {
    const attendeeProfile = await db.queryOne(
      `SELECT username, display_name FROM profiles WHERE user_id = ?`,
      [outcome.ticket.attendee_id]
    );
    if (attendeeProfile) {
      attendee = {
        id: String(outcome.ticket.attendee_id),
        username: attendeeProfile.username,
        display_name: attendeeProfile.display_name,
      };
    }
  }

  return {
    result: outcome.result,
    ticket: outcome.ticket ? mapTicketRow(outcome.ticket) : null,
    attendee,
    attendance: finalAttendance
      ? {
          id: String(finalAttendance.id),
          status: finalAttendance.status,
          checked_in_at: toIsoUtc(finalAttendance.checked_in_at),
        }
      : null,
  };
}

async function recomputeOrderStatus(conn, order) {
  const rows = await conn.query(`SELECT status FROM tickets WHERE order_id = ?`, [order.id]);
  if (rows.length === 0) return;
  const statuses = new Set(rows.map((r) => r.status));
  const terminal = new Set(['cancelled', 'refunded', 'expired']);
  for (const s of statuses) {
    if (!terminal.has(s)) return;
  }
  const nextStatus = statuses.has('refunded') ? 'refunded' : 'cancelled';
  await conn.execute(
    `UPDATE orders SET status = ?, updated_at = ? WHERE id = ?`,
    [nextStatus, new Date(), order.id]
  );
}

export async function cancelSingleTicket(db, ticket, user) {
  const updated = await db.transaction(async (conn) => {
    let order = null;
    if (ticket.order_id) {
      // Strict lock order: Payment -> Order -> Ticket
      await conn.query(
        `SELECT id FROM payments WHERE order_id = ? ORDER BY id FOR UPDATE`,
        [ticket.order_id]
      );
      order = await conn.queryOne(
        `SELECT * FROM orders WHERE id = ? FOR UPDATE`,
        [ticket.order_id]
      );
      await conn.query(
        `SELECT id FROM tickets WHERE order_id = ? ORDER BY id FOR UPDATE`,
        [ticket.order_id]
      );
    }

    const lockedTicket = await conn.queryOne(
      `SELECT * FROM tickets WHERE id = ? FOR UPDATE`,
      [ticket.id]
    );
    if (!lockedTicket) {
      throw new HttpError(404, 'Ticket not found');
    }

    const event = await conn.queryOne(`SELECT * FROM events WHERE id = ?`, [
      lockedTicket.event_id,
    ]);
    if (lockedTicket.attendee_id !== user.id && user.role !== 'super_admin') {
      await requireEventStaffAuthority(conn, event, user, {
        staffRoles: EVENT_MANAGEMENT_STAFF_ROLES,
      });
    }

    if (
      lockedTicket.status !== 'reserved' &&
      lockedTicket.status !== 'pending_payment' &&
      lockedTicket.status !== 'active'
    ) {
      throw new HttpError(409, 'Ticket cannot be cancelled');
    }

    const now = new Date();
    await conn.execute(
      `UPDATE tickets SET status = 'cancelled', updated_at = ? WHERE id = ?`,
      [now, lockedTicket.id]
    );
    if (order) {
      await recomputeOrderStatus(conn, order);
    }

    await audit(conn, {
      actorId: user.id,
      communityId: event ? event.community_id : null,
      action: 'ticket.cancelled',
      targetType: 'ticket',
      targetId: lockedTicket.id,
      metadata: { order_id: order ? String(order.id) : null },
    });

    return conn.queryOne(`SELECT * FROM tickets WHERE id = ?`, [lockedTicket.id]);
  });

  return mapTicketRow(updated);
}

export async function refundSingleTicket(db, ticket, user, provider) {
  if (!ticket.order_id) {
    throw new HttpError(409, 'Original purchase is required for a refund');
  }
  const { intent } = await requestRefund(db, ticket.order_id, user, provider, {
    ticketId: ticket.id,
  });
  const refreshed = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [ticket.id]);
  return {
    ticket: mapTicketRow(refreshed),
    completed: intent === null || intent.status === 'processed',
  };
}

export async function ticketTypePrice(db, ticket) {
  if (!ticket.order_id) {
    throw new HttpError(409, 'Original purchase amount is unavailable');
  }
  const order = await db.queryOne(`SELECT * FROM orders WHERE id = ?`, [ticket.order_id]);
  if (!order) {
    throw new HttpError(409, 'Original purchase amount is unavailable');
  }
  const tickets = await db.query(`SELECT * FROM tickets WHERE order_id = ?`, [order.id]);
  return purchasedUnitAmount(order, tickets);
}

export async function refundOrder(db, order, user, provider) {
  const { order: updatedOrder } = await requestRefund(db, order.id, user, provider);
  return mapOrderRow(updatedOrder);
}
