import { z } from 'zod';
import { getDb } from '../config/db.js';
import { env } from '../config/env.js';
import { HttpError } from '../utils/http.js';
import { requireAvailable } from '../services/availability.service.js';
import {
  createEntitlement,
  redemptionHistory,
  redeemEntitlement,
  updateEntitlement,
  validateRedemption,
} from '../services/entitlement.service.js';
import {
  cancelSingleTicket,
  createOrder,
  createTicketType,
  deleteTicketType,
  getTicketDetail,
  getTicketWallet,
  listEventTicketTypes,
  updateTicketType,
  validateTicket,
} from '../services/ticket.service.js';
import {
  requireEventStaff,
  selfCheckIn,
  selfCheckOut,
} from '../services/ticketAttendance.service.js';
import {
  cancelTransfer,
  claimTransfer,
  createTransfer,
  transferPreview,
} from '../services/ticketTransfer.service.js';
import { EVENT_MANAGEMENT_STAFF_ROLES } from '../middleware/role.middleware.js';
import { toIsoUtc } from '../utils/datetime.js';

const uuidSchema = z.string().uuid();

export const eventIdParamSchema = z.object({ eventId: uuidSchema });
export const ticketTypeParamsSchema = z.object({ eventId: uuidSchema, ticketTypeId: uuidSchema });
export const ticketIdParamSchema = z.object({ ticketId: uuidSchema });
export const eventTicketParamsSchema = z.object({ eventId: uuidSchema, ticketId: uuidSchema });
export const transferTokenParamSchema = z.object({ token: z.string().min(1).max(200) });
export const entitlementParamsSchema = z.object({ eventId: uuidSchema, entitlementId: uuidSchema });
export const ticketEntitlementParamsSchema = z.object({
  ticketId: uuidSchema,
  entitlementId: uuidSchema,
});

export const ticketTypeCreateSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).nullable().optional(),
  price: z.coerce.number().min(0).max(9999999999.99),
  currency: z.string().min(3).max(3).default('NGN'),
  quantity: z.coerce.number().int().min(0).max(10_000_000),
  sales_start: z.string().datetime({ offset: true }).nullable().optional(),
  sales_end: z.string().datetime({ offset: true }).nullable().optional(),
  visibility: z.enum(['public', 'hidden', 'invite_only']).default('public'),
  max_per_user: z.coerce.number().int().min(1).max(100).default(1),
  max_per_order: z.coerce.number().int().min(1).max(100).default(4),
});

export const ticketTypeUpdateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  price: z.coerce.number().min(0).max(9999999999.99).optional(),
  currency: z.string().min(3).max(3).optional(),
  quantity: z.coerce.number().int().min(0).max(10_000_000).optional(),
  sales_start: z.string().datetime({ offset: true }).nullable().optional(),
  sales_end: z.string().datetime({ offset: true }).nullable().optional(),
  visibility: z.enum(['public', 'hidden', 'invite_only']).optional(),
  max_per_user: z.coerce.number().int().min(1).max(100).optional(),
  max_per_order: z.coerce.number().int().min(1).max(100).optional(),
});

export const orderCreateSchema = z.object({
  ticket_type_id: uuidSchema,
  quantity: z.coerce.number().int().min(1).max(100).default(1),
  idempotency_key: z.string().min(16).max(128),
});

export const ticketValidationSchema = z.object({
  qr_token: z.string().min(32).max(128),
});

export const ticketDetailQuerySchema = z.object({
  latitude: z.coerce.number().min(-90).max(90).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
  accuracy_meters: z.coerce.number().min(0).max(999999).optional(),
});

export const attendanceCheckInBodySchema = z.object({
  latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
  longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
  accuracy_meters: z.coerce.number().min(0).max(999999).nullable().optional(),
  ticket_id: uuidSchema.nullable().optional(),
});

export const optionalAttendanceCheckInBodySchema = attendanceCheckInBodySchema.optional().default({});

export const transferCreateSchema = z.object({
  recipient_email: z.string().max(320).nullable().optional(),
});

export const entitlementCreateSchema = z
  .object({
    ticket_type_id: uuidSchema,
    name: z.string().min(1).max(120),
    description: z.string().max(2000).nullable().optional(),
    quantity: z.coerce.number().int().min(0).max(1000).default(1),
    is_active: z.boolean().default(true),
    redemption_mode: z.enum(['code', 'qr', 'either']).default('either'),
    redemption_starts_at: z.string().datetime({ offset: true }).nullable().optional(),
    redemption_ends_at: z.string().datetime({ offset: true }).nullable().optional(),
    requires_check_in: z.boolean().default(true),
    requires_checkout: z.boolean().default(false),
    min_attendance_minutes: z.coerce.number().int().min(0).max(10080).nullable().optional(),
    requires_geofence: z.boolean().default(false),
    requires_staff_validation: z.boolean().default(true),
    one_time: z.boolean().default(true),
    max_redemptions_per_ticket: z.coerce.number().int().min(1).max(100).default(1),
  })
  .refine(
    (data) => {
      if (data.redemption_starts_at && data.redemption_ends_at) {
        return new Date(data.redemption_ends_at) > new Date(data.redemption_starts_at);
      }
      return true;
    },
    { message: 'redemption_ends_at must be after redemption_starts_at' }
  );

export const entitlementUpdateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  quantity: z.coerce.number().int().min(0).max(1000).optional(),
  is_active: z.boolean().optional(),
  redemption_mode: z.enum(['code', 'qr', 'either']).optional(),
  redemption_starts_at: z.string().datetime({ offset: true }).nullable().optional(),
  redemption_ends_at: z.string().datetime({ offset: true }).nullable().optional(),
  requires_check_in: z.boolean().optional(),
  requires_checkout: z.boolean().optional(),
  min_attendance_minutes: z.coerce.number().int().min(0).max(10080).nullable().optional(),
  requires_geofence: z.boolean().optional(),
  requires_staff_validation: z.boolean().optional(),
  one_time: z.boolean().optional(),
  max_redemptions_per_ticket: z.coerce.number().int().min(1).max(100).optional(),
});

export const redemptionValidateSchema = z
  .object({
    code: z.string().min(4).max(4).nullable().optional(),
    qr_payload: z.string().min(8).max(200).nullable().optional(),
    latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
    longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
    accuracy_meters: z.coerce.number().min(0).max(10000).nullable().optional(),
  })
  .refine((data) => Boolean(data.code || data.qr_payload), {
    message: 'Enter a redemption code or scan a redemption QR',
  });

function shareUrl(token, config = env) {
  const base = String(config.frontendUrl || config.canonicalUrl || '').replace(/\/+$/, '');
  return `${base}/claim/${token}`;
}

export async function listTicketTypesHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const items = await listEventTicketTypes(db, req.params.eventId, req.user || null);
  res.json(items);
}

export async function createTicketTypeHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const created = await createTicketType(db, req.params.eventId, req.body, req.user);
  res.status(201).json(created);
}

export async function updateTicketTypeHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const updated = await updateTicketType(
    db,
    req.params.eventId,
    req.params.ticketTypeId,
    req.body,
    req.user
  );
  res.json(updated);
}

export async function deleteTicketTypeHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  await deleteTicketType(db, req.params.eventId, req.params.ticketTypeId, req.user);
  res.status(204).send();
}

export async function createOrderHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const order = await createOrder(db, req.params.eventId, req.body, req.user);
  res.status(201).json(order);
}

export async function myTicketsHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const wallet = await getTicketWallet(db, req.user);
  res.json(wallet);
}

export async function ticketDetailHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const q = req.validatedQuery || req.query;
  const point =
    q.latitude !== undefined && q.longitude !== undefined
      ? {
          latitude: q.latitude,
          longitude: q.longitude,
          accuracy_meters: q.accuracy_meters ?? null,
        }
      : null;
  const detail = await getTicketDetail(db, req.params.ticketId, req.user, point);
  res.json(detail);
}

export async function validateTicketHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const outcome = await validateTicket(db, req.params.eventId, req.body.qr_token, req.user);
  res.json(outcome);
}

export async function checkInHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const state = await selfCheckIn(
    db,
    req.params.eventId,
    req.params.ticketId,
    req.user,
    req.body
  );
  res.json(state);
}

export async function checkOutHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const state = await selfCheckOut(
    db,
    req.params.eventId,
    req.params.ticketId,
    req.user,
    req.body || null
  );
  res.json(state);
}

export async function startTransferHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const ticket = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [req.params.ticketId]);
  if (!ticket || ticket.attendee_id !== req.user.id) {
    throw new HttpError(404, 'Ticket not found');
  }
  const { transfer, token } = await createTransfer(db, ticket, req.user, {
    recipientEmail: req.body?.recipient_email ?? null,
  });
  res.status(201).json({
    id: String(transfer.id),
    ticket_id: String(transfer.ticket_id),
    status: transfer.status,
    expires_at: transfer.expires_at,
    claimed_at: transfer.claimed_at ?? null,
    share_url: shareUrl(token, config),
  });
}

export async function stopTransferHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const ticket = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [req.params.ticketId]);
  if (!ticket || ticket.attendee_id !== req.user.id) {
    throw new HttpError(404, 'Ticket not found');
  }
  await cancelTransfer(db, ticket, req.user);
  res.status(204).send();
}

export async function previewTransferHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const preview = await transferPreview(db, req.params.token);
  res.json(preview);
}

export async function claimTransferHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const ticket = await claimTransfer(db, req.params.token, req.user);
  res.json({
    id: String(ticket.id),
    public_id: ticket.public_id,
    qr_token: ticket.qr_token,
    event_id: String(ticket.event_id),
    ticket_type_id: String(ticket.ticket_type_id),
    attendee_id: String(ticket.attendee_id),
    order_id: ticket.order_id ? String(ticket.order_id) : null,
    status: ticket.status,
    used_at: toIsoUtc(ticket.used_at),
  });
}

export async function cancelTicketHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const ticket = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [req.params.ticketId]);
  if (!ticket) {
    throw new HttpError(404, 'Ticket not found');
  }
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [ticket.event_id]);
  await requireAvailable(db, event);
  const cancelled = await cancelSingleTicket(db, ticket, req.user);
  res.json(cancelled);
}

export async function listEntitlementsHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [req.params.eventId]);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  await requireEventStaff(db, event, req.user, {
    staffRoles: EVENT_MANAGEMENT_STAFF_ROLES,
  });
  const rows = await db.query(
    `SELECT * FROM entitlements WHERE event_id = ? ORDER BY name ASC`,
    [req.params.eventId]
  );
  res.json(
    rows.map((row) => ({
      id: String(row.id),
      event_id: String(row.event_id),
      ticket_type_id: String(row.ticket_type_id),
      name: row.name,
      description: row.description ?? null,
      quantity: Number(row.quantity),
      is_active: Boolean(row.is_active),
      redemption_mode: row.redemption_mode,
      redemption_starts_at: toIsoUtc(row.redemption_starts_at),
      redemption_ends_at: toIsoUtc(row.redemption_ends_at),
      requires_check_in: Boolean(row.requires_check_in),
      requires_checkout: Boolean(row.requires_checkout),
      min_attendance_minutes:
        row.min_attendance_minutes !== null && row.min_attendance_minutes !== undefined
          ? Number(row.min_attendance_minutes)
          : null,
      requires_geofence: Boolean(row.requires_geofence),
      requires_staff_validation: Boolean(row.requires_staff_validation),
      one_time: Boolean(row.one_time),
      max_redemptions_per_ticket: Number(row.max_redemptions_per_ticket),
    }))
  );
}

export async function createEntitlementHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [req.params.eventId]);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  const created = await createEntitlement(db, event, req.body, req.user);
  res.status(201).json(created);
}

export async function updateEntitlementHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [req.params.eventId]);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  const entitlement = await db.queryOne(`SELECT * FROM entitlements WHERE id = ?`, [
    req.params.entitlementId,
  ]);
  const updated = await updateEntitlement(db, event, entitlement, req.body, req.user);
  res.json(updated);
}

export async function redeemEntitlementHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const ticket = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [req.params.ticketId]);
  if (!ticket || ticket.attendee_id !== req.user.id) {
    throw new HttpError(404, 'Ticket not found');
  }
  const result = await redeemEntitlement(
    db,
    ticket.event_id,
    ticket,
    req.params.entitlementId,
    req.user,
    { point: req.body || null }
  );
  res.json(result);
}

export async function validateRedemptionHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [req.params.eventId]);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  const point =
    req.body.latitude !== null &&
    req.body.latitude !== undefined &&
    req.body.longitude !== null &&
    req.body.longitude !== undefined
      ? {
          latitude: req.body.latitude,
          longitude: req.body.longitude,
          accuracy_meters: req.body.accuracy_meters ?? null,
        }
      : null;
  const result = await validateRedemption(db, event.id, req.user, {
    code: req.body.code ?? null,
    qrPayload: req.body.qr_payload ?? null,
    point,
  });
  res.json(result);
}

export async function listRedemptionsHandler(req, res) {
  const db = req.app?.locals?.db || getDb();
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [req.params.eventId]);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  await requireEventStaff(db, event, req.user, {
    staffRoles: EVENT_MANAGEMENT_STAFF_ROLES,
  });
  const rows = await redemptionHistory(db, req.params.eventId);
  res.json(rows);
}
