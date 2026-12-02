import crypto from 'node:crypto';
import { requireEventStaffAuthority } from '../middleware/role.middleware.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import {
  awardQualifiedAttendance,
  calculateAttendanceConfidence,
} from './attendance.service.js';
import {
  locationEvidence,
  locationGuidance,
  recordLocation,
} from './attendanceLocation.service.js';
import { audit } from './audit.service.js';
import { requireAvailable } from './availability.service.js';
import { getEventWithVenue } from './event.service.js';
import { notify } from './notification.service.js';

const BLOCKED_TICKET_STATUSES = new Set([
  'cancelled',
  'refunded',
  'expired',
  'reserved',
  'pending_payment',
]);

export async function requireEventStaff(db, event, user, { staffRoles = null } = {}) {
  return requireEventStaffAuthority(db, event, user, { staffRoles });
}

export async function redemptionLimitReached(dbOrConn, ticket, holderId) {
  const ticketType = await dbOrConn.queryOne(
    `SELECT id, max_per_user FROM ticket_types WHERE id = ?`,
    [ticket.ticket_type_id]
  );
  if (!ticketType) return false;
  const row = await dbOrConn.queryOne(
    `SELECT COUNT(*) AS cnt
     FROM tickets
     WHERE event_id = ? AND ticket_type_id = ? AND attendee_id = ? AND id <> ? AND status = 'used'`,
    [ticket.event_id, ticket.ticket_type_id, holderId, ticket.id]
  );
  return Number(row?.cnt || 0) >= Number(ticketType.max_per_user);
}

export async function enforceRedemptionLimit(dbOrConn, ticket, holderId) {
  if (await redemptionLimitReached(dbOrConn, ticket, holderId)) {
    throw new HttpError(
      409,
      'One attendee may only redeem one admission of this ticket type; transfer or share the other tickets'
    );
  }
}

export async function checkInState(dbOrConn, attendance) {
  const methodRows = await dbOrConn.query(
    `SELECT method FROM attendance_verifications WHERE attendance_id = ? AND is_valid = 1`,
    [attendance.id]
  );
  const organizerDecision = await dbOrConn.queryOne(
    `SELECT reason FROM attendance_verifications WHERE attendance_id = ? AND method = 'organizer'`,
    [attendance.id]
  );
  const viableMethods = [...new Set(methodRows.map((r) => String(r.method)))].sort();
  return {
    attendance_id: String(attendance.id),
    event_id: String(attendance.event_id),
    ticket_id: attendance.ticket_id ? String(attendance.ticket_id) : null,
    status: attendance.status,
    checked_in_at: toIsoUtc(attendance.checked_in_at),
    checked_out_at: toIsoUtc(attendance.checked_out_at),
    duration_seconds:
      attendance.duration_seconds !== null && attendance.duration_seconds !== undefined
        ? Number(attendance.duration_seconds)
        : null,
    viable_methods: viableMethods,
    pending_review: Boolean(attendance.flagged_for_review),
    decision_reason: organizerDecision ? organizerDecision.reason ?? null : null,
  };
}

async function checkGeofencePoint(conn, user, event, payload, { label }) {
  if (!Boolean(event.geofence_enabled)) {
    await recordLocation(conn, event, user, locationEvidence(event, payload), {
      operation: label,
    });
    return { point: null };
  }
  if (event.geofence_radius_meters === null || event.geofence_radius_meters === undefined) {
    throw new HttpError(
      409,
      "This event's geofence is not fully configured; ask the organizer to set a radius"
    );
  }
  if (
    !payload ||
    payload.latitude === null ||
    payload.latitude === undefined ||
    payload.longitude === null ||
    payload.longitude === undefined
  ) {
    throw new HttpError(422, `Location is required for ${label}`);
  }
  if (
    !event.venue ||
    event.venue.latitude === null ||
    event.venue.latitude === undefined ||
    event.venue.longitude === null ||
    event.venue.longitude === undefined
  ) {
    throw new HttpError(
      409,
      'This event has no venue coordinates; ask the organizer to set them'
    );
  }
  const evidence = locationEvidence(event, payload);
  const outside = evidence.outcome === 'outside_geofence';
  await recordLocation(conn, event, user, evidence, {
    operation: label,
    commit: outside,
  });
  if (outside) {
    return { outsideError: new HttpError(422, locationGuidance(evidence)) };
  }
  return {
    point: {
      latitude: payload.latitude,
      longitude: payload.longitude,
      accuracy_meters: payload.accuracy_meters ?? null,
      distance: evidence.distance_meters,
      outcome: evidence.outcome,
      evidence,
    },
  };
}

export async function selfCheckIn(db, eventId, ticketId, user, payload = null) {
  const outcome = await db.transaction(async (conn) => {
    const ticket = await conn.queryOne(
      `SELECT * FROM tickets WHERE id = ? FOR UPDATE`,
      [ticketId]
    );
    if (!ticket || ticket.event_id !== eventId || ticket.attendee_id !== user.id) {
      throw new HttpError(404, 'Ticket not found');
    }
    const event = await getEventWithVenue(conn, eventId);
    await requireAvailable(conn, event);

    if (event.status !== 'published') {
      throw new HttpError(409, 'This event is not open for check-in');
    }
    if (!Boolean(event.self_check_in_enabled)) {
      throw new HttpError(409, 'Self check-in is not enabled for this event');
    }
    if (BLOCKED_TICKET_STATUSES.has(ticket.status)) {
      throw new HttpError(409, 'This ticket is no longer valid');
    }
    if (ticket.assignment_state !== 'claimed') {
      throw new HttpError(
        409,
        'Claim or transfer this ticket to an attendee before check-in'
      );
    }
    const now = new Date();
    if (event.check_in_opens_at && now < parseUtcDate(event.check_in_opens_at)) {
      throw new HttpError(409, 'Check-in is not open yet');
    }
    if (event.check_in_closes_at && now > parseUtcDate(event.check_in_closes_at)) {
      throw new HttpError(409, 'Check-in has closed');
    }

    let attendance = await conn.queryOne(
      `SELECT * FROM attendances WHERE event_id = ? AND user_id = ? FOR UPDATE`,
      [eventId, user.id]
    );
    if (attendance && attendance.checked_in_at !== null && attendance.checked_in_at !== undefined) {
      if (attendance.ticket_id !== null && attendance.ticket_id !== ticket.id) {
        throw new HttpError(409, 'You have already checked in to this event');
      }
      if (attendance.status === 'rejected') {
        throw new HttpError(
          409,
          'Your attendance was rejected by the organizer. Ask the organizer to reconsider the decision.'
        );
      }
      return { state: await checkInState(conn, attendance) };
    }

    await enforceRedemptionLimit(conn, ticket, user.id);
    const geo = await checkGeofencePoint(conn, user, event, payload, { label: 'self check-in' });
    if (geo.outsideError) {
      return { error: geo.outsideError };
    }
    const point = geo.point;

    if (!attendance) {
      const attendanceId = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO attendances
           (id, event_id, user_id, ticket_id, status, checked_in_at, checked_out_at,
            duration_seconds, confidence_score, flagged_for_review, review_reason,
            review_status, reviewed_by_id, reviewed_at, review_resolution, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'checked_in', ?, NULL, NULL, 0.00, 0, NULL, 'open', NULL, NULL, NULL, ?, ?)`,
        [attendanceId, eventId, user.id, ticket.id, now, now, now]
      );
      attendance = await conn.queryOne(`SELECT * FROM attendances WHERE id = ?`, [attendanceId]);
    } else {
      const nextStatus =
        attendance.status === 'not_checked_in' || attendance.status === 'rejected'
          ? 'checked_in'
          : attendance.status;
      await conn.execute(
        `UPDATE attendances SET ticket_id = ?, checked_in_at = ?, status = ?, updated_at = ? WHERE id = ?`,
        [ticket.id, now, nextStatus, now, attendance.id]
      );
      attendance = await conn.queryOne(`SELECT * FROM attendances WHERE id = ?`, [attendance.id]);
    }

    let flaggedForReview = Boolean(attendance.flagged_for_review);
    if (point !== null) {
      const pendingReview = point.outcome !== 'verified';
      await conn.execute(
        `INSERT INTO attendance_verifications
           (id, attendance_id, method, is_valid, verified_at, verifier_id,
            latitude, longitude, accuracy_meters, reason, created_at, updated_at)
         VALUES (?, ?, 'gps', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          attendance.id,
          !pendingReview,
          now,
          user.id,
          point.latitude,
          point.longitude,
          point.accuracy_meters,
          `distance_meters=${Number(point.distance).toFixed(2)}`,
          now,
          now,
        ]
      );
      if (pendingReview) {
        flaggedForReview = true;
        await conn.execute(
          `UPDATE attendances SET flagged_for_review = 1, review_reason = ?, updated_at = ? WHERE id = ?`,
          [locationGuidance(point.evidence), now, attendance.id]
        );
      } else {
        await conn.execute(
          `UPDATE attendances SET status = 'gps_verified', updated_at = ? WHERE id = ?`,
          [now, attendance.id]
        );
      }
      attendance = await conn.queryOne(`SELECT * FROM attendances WHERE id = ?`, [attendance.id]);
    }

    if (!flaggedForReview) {
      await conn.execute(
        `UPDATE tickets SET status = 'used', used_at = ?, validated_by_id = ?, updated_at = ? WHERE id = ?`,
        [now, user.id, now, ticket.id]
      );
    }

    if (point !== null) {
      attendance = await calculateAttendanceConfidence(conn, attendance, { conn });
    }

    await audit(conn, {
      actorId: user.id,
      communityId: event.community_id,
      action: 'attendance.checked_in',
      targetType: 'attendance',
      targetId: attendance.id,
      metadata: {
        event_id: String(eventId),
        ticket_id: String(ticket.id),
        method: 'self',
        gps_submitted: point !== null,
      },
    });

    await awardQualifiedAttendance(conn, attendance, { conn });

    await notify(conn, {
      userId: user.id,
      notificationType: flaggedForReview ? 'check_in_pending' : 'check_in_confirmed',
      title: flaggedForReview ? 'Check-in awaiting review' : 'Check-in successful',
      message: flaggedForReview
        ? `Your location for ${event.title} was sent to the organizer for verification.`
        : `You are checked in to ${event.title}.`,
      payload: { event_id: String(eventId), ticket_id: String(ticket.id) },
      communityId: event.community_id,
      deduplicationKey: `checkin:${attendance.id}`,
    });

    const refreshed = await conn.queryOne(`SELECT * FROM attendances WHERE id = ?`, [attendance.id]);
    return { state: await checkInState(conn, refreshed) };
  });

  if (outcome.error) {
    throw outcome.error;
  }
  return outcome.state;
}

export async function selfCheckOut(db, eventId, ticketId, user, payload = null) {
  const outcome = await db.transaction(async (conn) => {
    const ticket = await conn.queryOne(
      `SELECT * FROM tickets WHERE id = ? FOR UPDATE`,
      [ticketId]
    );
    if (!ticket || ticket.event_id !== eventId || ticket.attendee_id !== user.id) {
      throw new HttpError(404, 'Ticket not found');
    }
    const event = await getEventWithVenue(conn, eventId);
    await requireAvailable(conn, event);

    if (event.status !== 'published') {
      throw new HttpError(409, 'This event is not open for checkout');
    }
    if (!Boolean(event.self_checkout_enabled)) {
      throw new HttpError(409, 'Self checkout is not enabled for this event');
    }
    if (BLOCKED_TICKET_STATUSES.has(ticket.status)) {
      throw new HttpError(409, 'This ticket is no longer valid');
    }

    let attendance = await conn.queryOne(
      `SELECT * FROM attendances WHERE event_id = ? AND user_id = ? FOR UPDATE`,
      [eventId, user.id]
    );
    if (!attendance || !attendance.checked_in_at) {
      throw new HttpError(409, 'You must check in before checking out');
    }
    if (attendance.status === 'rejected') {
      throw new HttpError(
        409,
        'Your attendance was rejected by the organizer. Ask the organizer to reconsider the decision before checkout.'
      );
    }
    if (attendance.checked_out_at !== null && attendance.checked_out_at !== undefined) {
      return { state: await checkInState(conn, attendance) };
    }

    const now = new Date();
    if (event.checkout_opens_at && now < parseUtcDate(event.checkout_opens_at)) {
      throw new HttpError(409, 'Checkout is not open yet');
    }

    const geo = await checkGeofencePoint(conn, user, event, payload, { label: 'checkout' });
    if (geo.outsideError) {
      return { error: geo.outsideError };
    }
    const point = geo.point;

    let flaggedForReview = Boolean(attendance.flagged_for_review);
    if (point !== null) {
      const pendingReview = point.outcome !== 'verified';
      await conn.execute(
        `INSERT INTO attendance_verifications
           (id, attendance_id, method, is_valid, verified_at, verifier_id,
            latitude, longitude, accuracy_meters, reason, created_at, updated_at)
         VALUES (?, ?, 'gps_checkout', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          attendance.id,
          !pendingReview,
          now,
          user.id,
          point.latitude,
          point.longitude,
          point.accuracy_meters,
          `distance_meters=${Number(point.distance).toFixed(2)}`,
          now,
          now,
        ]
      );
      if (pendingReview) {
        flaggedForReview = true;
        await conn.execute(
          `UPDATE attendances SET flagged_for_review = 1, review_reason = ?, updated_at = ? WHERE id = ?`,
          [locationGuidance(point.evidence), now, attendance.id]
        );
      }
    }

    const checkedIn = parseUtcDate(attendance.checked_in_at);
    const durationSeconds = Math.max(0, Math.floor((now.getTime() - checkedIn.getTime()) / 1000));
    await conn.execute(
      `UPDATE attendances SET checked_out_at = ?, duration_seconds = ?, updated_at = ? WHERE id = ?`,
      [now, durationSeconds, now, attendance.id]
    );

    await audit(conn, {
      actorId: user.id,
      communityId: event.community_id,
      action: 'attendance.checked_out',
      targetType: 'attendance',
      targetId: attendance.id,
      metadata: {
        event_id: String(eventId),
        ticket_id: String(ticket.id),
        duration_seconds: durationSeconds,
        gps_submitted: point !== null,
      },
    });

    await notify(conn, {
      userId: user.id,
      notificationType: flaggedForReview ? 'check_out_pending' : 'check_out_confirmed',
      title: flaggedForReview ? 'Checkout awaiting review' : 'Checkout recorded',
      message: flaggedForReview
        ? `Your checkout location for ${event.title} was sent to the organizer for verification.`
        : `Your attendance at ${event.title} was finalized.`,
      payload: { event_id: String(eventId), ticket_id: String(ticket.id) },
      communityId: event.community_id,
      deduplicationKey: `checkout:${attendance.id}`,
    });

    const refreshed = await conn.queryOne(`SELECT * FROM attendances WHERE id = ?`, [attendance.id]);
    return { state: await checkInState(conn, refreshed) };
  });

  if (outcome.error) {
    throw outcome.error;
  }
  return outcome.state;
}
