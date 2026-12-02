import crypto from 'node:crypto';
import { isUniqueConstraintError, parseJsonColumn } from '../config/db.js';
import {
  EVENT_ADMISSION_STAFF_ROLES,
  EVENT_MANAGEMENT_STAFF_ROLES,
  requireEventStaffAuthority,
} from '../middleware/role.middleware.js';
import { createOpaqueToken, hashToken } from '../utils/crypto.js';
import { addMinutes, parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.service.js';
import { notify } from './notification.service.js';

export const REDEMPTION_TTL_MINUTES = 10;
export const CODE_ALPHABET = 'ACDEFGHJKLMNPQRTUVWXY34679';
const INVALID_TICKET_STATUSES = new Set(['cancelled', 'refunded', 'expired']);

function generateCode() {
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return out;
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dphi = toRad(Number(lat2) - Number(lat1));
  const dlambda = toRad(Number(lon2) - Number(lon1));
  const a =
    Math.sin(dphi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlambda / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(a));
}

async function displayNameForUser(db, userId) {
  const profile = await db.queryOne(
    `SELECT display_name, username FROM profiles WHERE user_id = ?`,
    [userId]
  );
  if (!profile) return 'Community member';
  return `${profile.display_name} (@${profile.username})`;
}

export function mapEntitlementRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    event_id: row.event_id,
    ticket_type_id: row.ticket_type_id,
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
  };
}

export async function createEntitlement(db, event, payload, user) {
  const ticketType = await db.queryOne(
    `SELECT * FROM ticket_types WHERE id = ?`,
    [payload.ticket_type_id]
  );
  if (!ticketType || ticketType.event_id !== event.id) {
    throw new HttpError(404, 'Ticket type not found');
  }
  await requireEventStaffAuthority(db, event, user, {
    staffRoles: EVENT_MANAGEMENT_STAFF_ROLES,
  });

  const entitlementId = crypto.randomUUID();
  const now = new Date();
  await db.execute(
    `INSERT INTO entitlements
       (id, event_id, ticket_type_id, name, description, quantity, is_active, redemption_mode,
        redemption_starts_at, redemption_ends_at, requires_check_in, requires_checkout,
        min_attendance_minutes, requires_geofence, requires_staff_validation, one_time,
        max_redemptions_per_ticket, eligibility, created_by_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entitlementId,
      event.id,
      payload.ticket_type_id,
      payload.name,
      payload.description ?? null,
      payload.quantity ?? 1,
      payload.is_active ?? true,
      payload.redemption_mode ?? 'either',
      payload.redemption_starts_at ? parseUtcDate(payload.redemption_starts_at) : null,
      payload.redemption_ends_at ? parseUtcDate(payload.redemption_ends_at) : null,
      payload.requires_check_in ?? true,
      payload.requires_checkout ?? false,
      payload.min_attendance_minutes ?? null,
      payload.requires_geofence ?? false,
      payload.requires_staff_validation ?? true,
      payload.one_time ?? true,
      payload.max_redemptions_per_ticket ?? 1,
      JSON.stringify({}),
      user.id,
      now,
      now,
    ]
  );

  await audit(db, {
    actorId: user.id,
    communityId: event.community_id,
    action: 'entitlement.created',
    targetType: 'entitlement',
    targetId: entitlementId,
    metadata: { event_id: String(event.id), ticket_type_id: String(ticketType.id) },
  });

  await syncTypeEntitlements(db, ticketType.id);
  const created = await db.queryOne(`SELECT * FROM entitlements WHERE id = ?`, [entitlementId]);
  return mapEntitlementRow(created);
}

export async function updateEntitlement(db, event, entitlement, payload, user) {
  if (!entitlement || entitlement.event_id !== event.id) {
    throw new HttpError(404, 'Benefit not found');
  }
  await requireEventStaffAuthority(db, event, user, {
    staffRoles: EVENT_MANAGEMENT_STAFF_ROLES,
  });

  const editable = [
    'name',
    'description',
    'quantity',
    'is_active',
    'redemption_mode',
    'redemption_starts_at',
    'redemption_ends_at',
    'requires_check_in',
    'requires_checkout',
    'min_attendance_minutes',
    'requires_geofence',
    'requires_staff_validation',
    'one_time',
    'max_redemptions_per_ticket',
  ];

  const changes = {};
  for (const key of editable) {
    if (payload[key] !== undefined) {
      changes[key] = payload[key];
    }
  }

  const mergedStart =
    changes.redemption_starts_at !== undefined
      ? changes.redemption_starts_at
      : entitlement.redemption_starts_at;
  const mergedEnd =
    changes.redemption_ends_at !== undefined
      ? changes.redemption_ends_at
      : entitlement.redemption_ends_at;
  if (mergedStart && mergedEnd && parseUtcDate(mergedEnd) <= parseUtcDate(mergedStart)) {
    throw new HttpError(422, 'redemption_ends_at must be after redemption_starts_at');
  }

  const now = new Date();
  if (Object.keys(changes).length > 0) {
    const setParts = [];
    const params = [];
    for (const [k, v] of Object.entries(changes)) {
      setParts.push(`${k} = ?`);
      if (k === 'redemption_starts_at' || k === 'redemption_ends_at') {
        params.push(v ? parseUtcDate(v) : null);
      } else {
        params.push(v);
      }
    }
    setParts.push('updated_at = ?');
    params.push(now, entitlement.id);

    await db.execute(
      `UPDATE entitlements SET ${setParts.join(', ')} WHERE id = ?`,
      params
    );

    await audit(db, {
      actorId: user.id,
      communityId: event.community_id,
      action: 'entitlement.updated',
      targetType: 'entitlement',
      targetId: entitlement.id,
      metadata: { fields: Object.keys(changes).sort() },
    });
  }

  const updated = await db.queryOne(`SELECT * FROM entitlements WHERE id = ?`, [entitlement.id]);
  if (!updated.is_active) {
    await db.execute(
      `UPDATE ticket_entitlements
       SET status = 'revoked', updated_at = ?
       WHERE entitlement_id = ? AND status = 'available'`,
      [now, updated.id]
    );
  }
  return mapEntitlementRow(updated);
}

async function syncTypeEntitlements(db, ticketTypeId) {
  const entitlements = await db.query(
    `SELECT * FROM entitlements WHERE ticket_type_id = ? AND is_active = 1`,
    [ticketTypeId]
  );
  if (entitlements.length === 0) return 0;
  const tickets = await db.query(
    `SELECT * FROM tickets WHERE ticket_type_id = ?`,
    [ticketTypeId]
  );
  let created = 0;
  for (const ticket of tickets) {
    created += await syncTicketEntitlements(db, ticket);
  }
  return created;
}

export async function syncTicketEntitlements(connOrDb, ticket) {
  const entitlements = await connOrDb.query(
    `SELECT * FROM entitlements WHERE ticket_type_id = ? AND is_active = 1`,
    [ticket.ticket_type_id]
  );
  if (entitlements.length === 0) return 0;
  const existingRows = await connOrDb.query(
    `SELECT entitlement_id FROM ticket_entitlements WHERE ticket_id = ?`,
    [ticket.id]
  );
  const existing = new Set(existingRows.map((r) => r.entitlement_id));
  const now = new Date();
  let created = 0;
  for (const entitlement of entitlements) {
    if (existing.has(entitlement.id)) continue;
    const id = crypto.randomUUID();
    const total = Math.max(1, Number(entitlement.quantity));
    const insertSql = `INSERT INTO ticket_entitlements
      (id, ticket_id, entitlement_id, quantity_total, quantity_redeemed, status, last_redeemed_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, 'available', NULL, ?, ?)`;
    const params = [id, ticket.id, entitlement.id, total, now, now];
    try {
      if (typeof connOrDb.savepoint === 'function') {
        await connOrDb.savepoint('sp_sync_te', async (c) => {
          await c.execute(insertSql, params);
        });
      } else {
        await connOrDb.execute(insertSql, params);
      }
      created += 1;
    } catch (err) {
      if (!isUniqueConstraintError(err)) {
        throw err;
      }
    }
  }
  return created;
}

async function geofenceCheck(db, eventId, point) {
  const event = await db.queryOne(
    `SELECT e.geofence_radius_meters, v.latitude, v.longitude
     FROM events e
     LEFT JOIN venues v ON v.id = e.venue_id
     WHERE e.id = ?`,
    [eventId]
  );
  if (
    !event ||
    event.geofence_radius_meters === null ||
    event.geofence_radius_meters === undefined ||
    event.latitude === null ||
    event.latitude === undefined ||
    event.longitude === null ||
    event.longitude === undefined
  ) {
    return 'Must be inside venue';
  }
  if (
    !point ||
    point.latitude === null ||
    point.latitude === undefined ||
    point.longitude === null ||
    point.longitude === undefined
  ) {
    return 'Location is required; allow location access and try again';
  }
  const distance = haversineMeters(
    point.latitude,
    point.longitude,
    event.latitude,
    event.longitude
  );
  if (distance > Number(event.geofence_radius_meters)) {
    return 'Must be inside venue';
  }
  return null;
}

export async function evaluateEligibility(
  db,
  ticket,
  entitlement,
  state,
  { point = null, now = new Date() } = {}
) {
  if (state.status === 'revoked') {
    return { status: 'revoked', reason: 'This benefit is no longer offered' };
  }
  if (INVALID_TICKET_STATUSES.has(ticket.status)) {
    return { status: 'locked', reason: 'Ticket is no longer valid' };
  }
  if (!entitlement.is_active) {
    return { status: 'locked', reason: 'This benefit is not available' };
  }
  if (
    Number(state.quantity_redeemed) >=
    Math.max(1, Number(entitlement.max_redemptions_per_ticket))
  ) {
    return { status: 'redeemed', reason: 'Already redeemed' };
  }
  if (state.status === 'expired') {
    return { status: 'expired', reason: 'This benefit has expired' };
  }
  const attendance = await db.queryOne(
    `SELECT * FROM attendances WHERE event_id = ? AND user_id = ?`,
    [ticket.event_id, ticket.attendee_id]
  );
  if (Boolean(entitlement.requires_check_in)) {
    if (!attendance || !attendance.checked_in_at) {
      return { status: 'locked', reason: 'Check in first' };
    }
    if (attendance.status === 'rejected') {
      return { status: 'locked', reason: 'Your attendance was rejected' };
    }
  }
  if (entitlement.redemption_starts_at) {
    const startsAt = parseUtcDate(entitlement.redemption_starts_at);
    if (now < startsAt) {
      const hh = String(startsAt.getUTCHours()).padStart(2, '0');
      const mm = String(startsAt.getUTCMinutes()).padStart(2, '0');
      return { status: 'locked', reason: `Available from ${hh}:${mm}` };
    }
  }
  if (entitlement.redemption_ends_at && now > parseUtcDate(entitlement.redemption_ends_at)) {
    return { status: 'expired', reason: 'The redemption window has closed' };
  }
  if (Boolean(entitlement.requires_checkout) && (!attendance || !attendance.checked_out_at)) {
    return { status: 'locked', reason: 'Available after checkout' };
  }
  if (entitlement.min_attendance_minutes) {
    if (!attendance || !attendance.checked_in_at) {
      return { status: 'locked', reason: 'Check in first' };
    }
    let elapsed = attendance.duration_seconds;
    if (elapsed === null || elapsed === undefined) {
      elapsed = Math.floor(
        (now.getTime() - parseUtcDate(attendance.checked_in_at).getTime()) / 1000
      );
    }
    if (elapsed < Number(entitlement.min_attendance_minutes) * 60) {
      return { status: 'locked', reason: 'Minimum attendance not yet reached' };
    }
  }
  if (Boolean(entitlement.requires_geofence)) {
    const reason = await geofenceCheck(db, ticket.event_id, point);
    if (reason) {
      return { status: 'locked', reason };
    }
  }
  return { status: 'available', reason: null };
}

export async function entitlementState(db, ticket, entitlement, state, { point = null } = {}) {
  const { status, reason } = await evaluateEligibility(db, ticket, entitlement, state, { point });
  return {
    id: String(entitlement.id),
    name: entitlement.name,
    description: entitlement.description ?? null,
    quantity: Number(entitlement.quantity),
    redemption_mode: entitlement.redemption_mode,
    redemption_starts_at: toIsoUtc(entitlement.redemption_starts_at),
    redemption_ends_at: toIsoUtc(entitlement.redemption_ends_at),
    requires_check_in: Boolean(entitlement.requires_check_in),
    requires_checkout: Boolean(entitlement.requires_checkout),
    min_attendance_minutes:
      entitlement.min_attendance_minutes !== null &&
      entitlement.min_attendance_minutes !== undefined
        ? Number(entitlement.min_attendance_minutes)
        : null,
    requires_geofence: Boolean(entitlement.requires_geofence),
    requires_staff_validation: Boolean(entitlement.requires_staff_validation),
    remaining: Math.max(
      0,
      Math.max(1, Number(entitlement.max_redemptions_per_ticket)) - Number(state.quantity_redeemed)
    ),
    status,
    locked_reason: reason,
    last_redeemed_at: toIsoUtc(state.last_redeemed_at),
  };
}

export async function listTicketEntitlements(db, ticket, { point = null } = {}) {
  await syncTicketEntitlements(db, ticket);
  const rows = await db.query(
    `SELECT te.*, e.id AS e_id, e.event_id AS e_event_id, e.ticket_type_id AS e_ticket_type_id,
            e.name AS e_name, e.description AS e_description, e.quantity AS e_quantity,
            e.is_active AS e_is_active, e.redemption_mode AS e_redemption_mode,
            e.redemption_starts_at AS e_redemption_starts_at, e.redemption_ends_at AS e_redemption_ends_at,
            e.requires_check_in AS e_requires_check_in, e.requires_checkout AS e_requires_checkout,
            e.min_attendance_minutes AS e_min_attendance_minutes, e.requires_geofence AS e_requires_geofence,
            e.requires_staff_validation AS e_requires_staff_validation,
            e.one_time AS e_one_time, e.max_redemptions_per_ticket AS e_max_redemptions_per_ticket
     FROM ticket_entitlements te
     JOIN entitlements e ON e.id = te.entitlement_id
     WHERE te.ticket_id = ?
     ORDER BY e.name ASC`,
    [ticket.id]
  );

  const items = [];
  for (const row of rows) {
    const ent = {
      id: row.e_id,
      event_id: row.e_event_id,
      ticket_type_id: row.e_ticket_type_id,
      name: row.e_name,
      description: row.e_description,
      quantity: row.e_quantity,
      is_active: row.e_is_active,
      redemption_mode: row.e_redemption_mode,
      redemption_starts_at: row.e_redemption_starts_at,
      redemption_ends_at: row.e_redemption_ends_at,
      requires_check_in: row.requires_check_in ?? row.e_requires_check_in,
      requires_checkout: row.e_requires_checkout,
      min_attendance_minutes: row.e_min_attendance_minutes,
      requires_geofence: row.e_requires_geofence,
      requires_staff_validation: row.e_requires_staff_validation,
      one_time: row.e_one_time,
      max_redemptions_per_ticket: row.e_max_redemptions_per_ticket,
    };
    items.push(await entitlementState(db, ticket, ent, row, { point }));
  }
  return items;
}

async function applyRedemptionState(conn, state, entitlement, now) {
  const nextRedeemed = Number(state.quantity_redeemed) + 1;
  const maxRedemptions = Math.max(1, Number(entitlement.max_redemptions_per_ticket));
  const nextStatus = nextRedeemed >= maxRedemptions ? 'redeemed' : state.status;
  await conn.execute(
    `UPDATE ticket_entitlements
     SET quantity_redeemed = ?, last_redeemed_at = ?, status = ?, updated_at = ?
     WHERE id = ?`,
    [nextRedeemed, now, nextStatus, now, state.id]
  );
  state.quantity_redeemed = nextRedeemed;
  state.last_redeemed_at = now;
  state.status = nextStatus;
}

export async function redeemEntitlement(db, eventId, ticket, entitlementId, user, { point = null } = {}) {
  const outcome = await db.transaction(async (conn) => {
    const lockedTicket = await conn.queryOne(
      `SELECT * FROM tickets WHERE id = ? FOR UPDATE`,
      [ticket.id]
    );
    if (!lockedTicket || lockedTicket.event_id !== eventId) {
      throw new HttpError(404, 'Ticket not found');
    }
    if (lockedTicket.attendee_id !== user.id) {
      throw new HttpError(404, 'Ticket not found');
    }
    if (lockedTicket.assignment_state !== 'claimed') {
      throw new HttpError(409, 'This ticket has no assigned attendee yet');
    }
    const event = await conn.queryOne(`SELECT * FROM events WHERE id = ?`, [eventId]);
    if (!event || event.status !== 'published') {
      throw new HttpError(404, 'Event not found');
    }

    await syncTicketEntitlements(conn, lockedTicket);
    const state = await conn.queryOne(
      `SELECT * FROM ticket_entitlements
       WHERE ticket_id = ? AND entitlement_id = ? FOR UPDATE`,
      [lockedTicket.id, entitlementId]
    );
    if (!state) {
      throw new HttpError(404, 'Benefit not found');
    }
    const entitlement = await conn.queryOne(
      `SELECT * FROM entitlements WHERE id = ?`,
      [entitlementId]
    );
    const now = new Date();
    const { status, reason } = await evaluateEligibility(conn, lockedTicket, entitlement, state, {
      point,
      now,
    });

    if (!Boolean(entitlement.requires_staff_validation)) {
      if (status !== 'available') {
        return { error: new HttpError(409, reason || 'This benefit is not available yet') };
      }
      await applyRedemptionState(conn, state, entitlement, now);
      await audit(conn, {
        actorId: user.id,
        communityId: event.community_id,
        action: 'entitlement.redeemed',
        targetType: 'entitlement',
        targetId: entitlement.id,
        metadata: { ticket_id: String(lockedTicket.id), method: 'self' },
      });
      await notify(conn, {
        userId: lockedTicket.attendee_id,
        notificationType: 'benefit_redeemed',
        title: 'Benefit redeemed',
        message: `${entitlement.name} was redeemed for ${event.title}.`,
        payload: { ticket_id: String(lockedTicket.id), entitlement_id: String(entitlement.id) },
        communityId: event.community_id,
      });
      return {
        result: {
          status: 'redeemed',
          entitlement: entitlement.name,
          remaining: Math.max(
            0,
            Math.max(1, Number(entitlement.max_redemptions_per_ticket)) -
              Number(state.quantity_redeemed)
          ),
        },
      };
    }

    if (status !== 'available') {
      return { error: new HttpError(409, reason || 'This benefit is not available yet') };
    }

    const pendingRows = await conn.query(
      `SELECT id, expires_at FROM entitlement_redemptions
       WHERE ticket_entitlement_id = ? AND status = 'issued' FOR UPDATE`,
      [state.id]
    );
    for (const row of pendingRows) {
      const nextSt = parseUtcDate(row.expires_at) > now ? 'cancelled' : 'expired';
      await conn.execute(
        `UPDATE entitlement_redemptions SET status = ?, updated_at = ? WHERE id = ?`,
        [nextSt, now, row.id]
      );
    }

    const code = generateCode();
    const qrPayload = `${crypto.randomUUID().replace(/-/g, '')}.${createOpaqueToken(24)}`;
    const redemptionId = crypto.randomUUID();
    const expiresAt = addMinutes(now, REDEMPTION_TTL_MINUTES);

    await conn.execute(
      `INSERT INTO entitlement_redemptions
         (id, ticket_entitlement_id, event_id, ticket_id, entitlement_id, holder_id,
          code_hash, qr_token_hash, status, expires_at, redeemed_at, redeemed_by_id,
          redeemed_method, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, NULL, NULL, NULL, ?, ?)`,
      [
        redemptionId,
        state.id,
        eventId,
        lockedTicket.id,
        entitlement.id,
        lockedTicket.attendee_id,
        hashToken(code),
        hashToken(qrPayload),
        expiresAt,
        now,
        now,
      ]
    );

    await audit(conn, {
      actorId: user.id,
      communityId: event.community_id,
      action: 'entitlement.credential_issued',
      targetType: 'entitlement',
      targetId: entitlement.id,
      metadata: { ticket_id: String(lockedTicket.id), redemption_id: String(redemptionId) },
    });

    const mode = entitlement.redemption_mode;
    return {
      result: {
        status: 'issued',
        entitlement: entitlement.name,
        code: mode === 'code' || mode === 'either' ? code : null,
        qr_payload: mode === 'qr' || mode === 'either' ? qrPayload : null,
        expires_at: toIsoUtc(expiresAt),
      },
    };
  });

  if (outcome.error) {
    throw outcome.error;
  }
  return outcome.result;
}

export async function validateRedemption(
  db,
  eventId,
  staff,
  { code = null, qrPayload = null, point = null } = {}
) {
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [eventId]);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  await requireEventStaffAuthority(db, event, staff, {
    staffRoles: EVENT_ADMISSION_STAFF_ROLES,
  });

  if (!code && !qrPayload) {
    throw new HttpError(422, 'Enter a redemption code or scan a redemption QR');
  }

  const outcome = await db.transaction(async (conn) => {
    let redemption;
    if (code) {
      const digest = hashToken(String(code).trim().toUpperCase());
      redemption = await conn.queryOne(
        `SELECT * FROM entitlement_redemptions
         WHERE event_id = ? AND code_hash = ? FOR UPDATE`,
        [eventId, digest]
      );
    } else {
      const digest = hashToken(String(qrPayload).trim());
      redemption = await conn.queryOne(
        `SELECT * FROM entitlement_redemptions
         WHERE event_id = ? AND qr_token_hash = ? FOR UPDATE`,
        [eventId, digest]
      );
    }

    if (!redemption) {
      throw new HttpError(404, 'Invalid or unknown redemption credential');
    }
    const now = new Date();
    if (redemption.status === 'redeemed') {
      throw new HttpError(409, 'This benefit has already been redeemed');
    }
    if (redemption.status === 'cancelled') {
      throw new HttpError(409, 'This redemption credential was replaced');
    }
    if (parseUtcDate(redemption.expires_at) <= now) {
      await conn.execute(
        `UPDATE entitlement_redemptions SET status = 'expired', updated_at = ? WHERE id = ?`,
        [now, redemption.id]
      );
      return { error: new HttpError(409, 'This redemption credential has expired') };
    }

    const state = await conn.queryOne(
      `SELECT * FROM ticket_entitlements WHERE id = ? FOR UPDATE`,
      [redemption.ticket_entitlement_id]
    );
    const entitlement = await conn.queryOne(
      `SELECT * FROM entitlements WHERE id = ?`,
      [redemption.entitlement_id]
    );
    const ticket = await conn.queryOne(`SELECT * FROM tickets WHERE id = ?`, [redemption.ticket_id]);
    if (!state || !entitlement || !ticket) {
      throw new HttpError(404, 'Invalid or unknown redemption credential');
    }

    const { status, reason } = await evaluateEligibility(conn, ticket, entitlement, state, {
      point,
      now,
    });
    if (status !== 'available') {
      throw new HttpError(409, reason || 'This benefit is not redeemable');
    }

    const method = qrPayload ? 'qr' : 'code';
    await conn.execute(
      `UPDATE entitlement_redemptions
       SET status = 'redeemed', redeemed_at = ?, redeemed_by_id = ?, redeemed_method = ?, updated_at = ?
       WHERE id = ?`,
      [now, staff.id, method, now, redemption.id]
    );
    await applyRedemptionState(conn, state, entitlement, now);

    const ticketType = await conn.queryOne(`SELECT id, name FROM ticket_types WHERE id = ?`, [
      ticket.ticket_type_id,
    ]);
    await audit(conn, {
      actorId: staff.id,
      communityId: event.community_id,
      action: 'entitlement.redeemed',
      targetType: 'entitlement',
      targetId: entitlement.id,
      metadata: {
        ticket_id: String(ticket.id),
        redemption_id: String(redemption.id),
        staff_id: String(staff.id),
        method,
      },
    });
    await notify(conn, {
      userId: ticket.attendee_id,
      notificationType: 'benefit_redeemed',
      title: 'Benefit redeemed',
      message: `${entitlement.name} was redeemed at ${event.title}.`,
      payload: { ticket_id: String(ticket.id), entitlement_id: String(entitlement.id) },
      communityId: event.community_id,
      deduplicationKey: `benefit:${redemption.id}`,
    });

    return {
      result: {
        result: 'redeemed',
        entitlement: entitlement.name,
        event: event.title,
        ticket: ticketType ? ticketType.name : 'Ticket',
        public_id: ticket.public_id,
        attendee: await displayNameForUser(conn, ticket.attendee_id),
        status: state.status,
        remaining: Math.max(
          0,
          Math.max(1, Number(entitlement.max_redemptions_per_ticket)) -
            Number(state.quantity_redeemed)
        ),
        redeemed_at: toIsoUtc(now),
      },
    };
  });

  if (outcome.error) {
    throw outcome.error;
  }
  return outcome.result;
}

export async function redemptionHistory(db, eventId) {
  const rows = await db.query(
    `SELECT r.id, r.holder_id, r.status, r.redeemed_method, r.redeemed_at, r.expires_at,
            e.name AS entitlement_name, t.public_id AS ticket_public_id,
            p.display_name, p.username
     FROM entitlement_redemptions r
     JOIN entitlements e ON e.id = r.entitlement_id
     JOIN tickets t ON t.id = r.ticket_id
     LEFT JOIN profiles p ON p.user_id = r.holder_id
     WHERE r.event_id = ?
     ORDER BY r.created_at DESC
     LIMIT 200`,
    [eventId]
  );

  return rows.map((row) => ({
    id: String(row.id),
    entitlement: row.entitlement_name,
    ticket_public_id: row.ticket_public_id,
    attendee:
      row.display_name && row.username
        ? `${row.display_name} (@${row.username})`
        : 'Community member',
    status: row.status,
    method: row.redeemed_method ?? null,
    redeemed_at: toIsoUtc(row.redeemed_at),
    expires_at: toIsoUtc(row.expires_at),
  }));
}
