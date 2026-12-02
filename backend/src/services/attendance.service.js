import crypto from 'node:crypto';
import { isUniqueConstraintError, parseJsonColumn } from '../config/db.js';
import {
  EVENT_ADMISSION_STAFF_ROLES,
  EVENT_ATTENDANCE_STAFF_ROLES,
  requireEventStaffAuthority,
} from '../middleware/role.middleware.js';
import { addMinutes, parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { formatDecimal } from '../utils/decimal.js';
import { HttpError } from '../utils/http.js';
import { emit } from '../utils/logger.js';
import {
  haversineMeters,
  locationEvidence,
  locationGuidance,
  recordLocation,
} from './attendanceLocation.service.js';
import { VerificationMethod, verificationQualifies } from './attendancePolicy.service.js';
import { audit } from './audit.service.js';
import { asUtc, getEventWithVenue } from './event.service.js';
import { awardPoints } from './impact.service.js';
import { notify } from './notification.service.js';
import { evaluateRecognition } from './recognition.service.js';

export { haversineMeters };

export const AttendanceStatus = Object.freeze({
  NOT_CHECKED_IN: 'not_checked_in',
  CHECKED_IN: 'checked_in',
  GPS_VERIFIED: 'gps_verified',
  QR_VERIFIED: 'qr_verified',
  PEER_VERIFIED: 'peer_verified',
  ORGANIZER_VERIFIED: 'organizer_verified',
  REJECTED: 'rejected',
});

export const AttendanceReviewStatus = Object.freeze({
  OPEN: 'open',
  CLEARED: 'cleared',
  CONFIRMED: 'confirmed',
  REJECTED: 'rejected',
});

export const PeerConfirmationDecision = Object.freeze({
  CONFIRMED: 'confirmed',
  CANNOT_CONFIRM: 'cannot_confirm',
});

const WEIGHTS = {
  [VerificationMethod.GPS]: 40,
  [VerificationMethod.QR]: 50,
  [VerificationMethod.PEER]: 30,
  [VerificationMethod.ORGANIZER]: 100,
};

const PRECEDENCE = [
  [VerificationMethod.ORGANIZER, AttendanceStatus.ORGANIZER_VERIFIED],
  [VerificationMethod.QR, AttendanceStatus.QR_VERIFIED],
  [VerificationMethod.GPS, AttendanceStatus.GPS_VERIFIED],
  [VerificationMethod.PEER, AttendanceStatus.PEER_VERIFIED],
];

const DEFAULT_PEER_ELIGIBILITY = new Set([
  AttendanceStatus.CHECKED_IN,
  AttendanceStatus.GPS_VERIFIED,
  AttendanceStatus.QR_VERIFIED,
  AttendanceStatus.PEER_VERIFIED,
  AttendanceStatus.ORGANIZER_VERIFIED,
]);

function formatAttendanceRow(row) {
  if (!row) return null;
  return {
    ...row,
    confidence_score: formatDecimal(row.confidence_score ?? 0, 2),
    flagged_for_review: Boolean(row.flagged_for_review),
    checked_in_at: toIsoUtc(row.checked_in_at),
    checked_out_at: toIsoUtc(row.checked_out_at),
    reviewed_at: toIsoUtc(row.reviewed_at),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
  };
}

export async function calculateAttendanceConfidence(db, attendance, { conn = null } = {}) {
  const executor = conn || db;
  const event = await executor.queryOne(`SELECT * FROM events WHERE id = ?`, [attendance.event_id]);
  const signals = await executor.query(
    `SELECT * FROM attendance_verifications WHERE attendance_id = ?`,
    [attendance.id]
  );

  const organizer = signals.find((s) => s.method === VerificationMethod.ORGANIZER);
  const now = new Date();
  if (organizer && !Boolean(organizer.is_valid)) {
    await executor.execute(
      `UPDATE attendances SET status = ?, confidence_score = ?, updated_at = ? WHERE id = ?`,
      [AttendanceStatus.REJECTED, 0, now, attendance.id]
    );
    const updated = await executor.queryOne(`SELECT * FROM attendances WHERE id = ?`, [
      attendance.id,
    ]);
    return formatAttendanceRow(updated);
  }

  const valid = new Set(signals.filter((s) => Boolean(s.is_valid)).map((s) => s.method));
  const required = parseJsonColumn(event?.required_verification_methods, []);

  let rawScore = 0;
  for (const method of valid) {
    rawScore += WEIGHTS[method] || 0;
  }
  const score = Math.min(100, rawScore);

  const firstPrecedence = PRECEDENCE.find(([method]) => valid.has(method))?.[1];
  let status = firstPrecedence || AttendanceStatus.CHECKED_IN;
  if (valid.has(VerificationMethod.ORGANIZER)) {
    status = AttendanceStatus.ORGANIZER_VERIFIED;
  } else if (!verificationQualifies(required, valid)) {
    status = AttendanceStatus.CHECKED_IN;
  } else if (required.length === 0 && valid.size > 0) {
    status = firstPrecedence || AttendanceStatus.CHECKED_IN;
  }

  await executor.execute(
    `UPDATE attendances SET status = ?, confidence_score = ?, updated_at = ? WHERE id = ?`,
    [status, score, now, attendance.id]
  );
  const updated = await executor.queryOne(`SELECT * FROM attendances WHERE id = ?`, [
    attendance.id,
  ]);
  return formatAttendanceRow(updated);
}

export async function awardQualifiedAttendance(db, attendance, { conn = null } = {}) {
  const executor = conn || db;
  const event = await executor.queryOne(`SELECT * FROM events WHERE id = ?`, [attendance.event_id]);
  if (!event) return;

  const validRows = await executor.query(
    `SELECT method FROM attendance_verifications WHERE attendance_id = ? AND is_valid = 1`,
    [attendance.id]
  );
  const valid = new Set(validRows.map((r) => r.method));
  const required = parseJsonColumn(event.required_verification_methods, []);

  if (
    attendance.status === AttendanceStatus.REJECTED ||
    !verificationQualifies(required, valid)
  ) {
    return;
  }

  const rule = await executor.queryOne(
    `SELECT id FROM point_rules
     WHERE source_type = 'attendance' AND is_active = 1
       AND (community_id = ? OR community_id IS NULL)
     LIMIT 1`,
    [event.community_id]
  );

  if (rule) {
    await awardPoints(executor, {
      userId: attendance.user_id,
      communityId: event.community_id,
      sourceType: 'attendance',
      sourceId: attendance.id,
      idempotencyKey: `attendance:${attendance.id}:verified`,
      reason: `Attendance verified: ${event.title}`,
      eventId: event.id,
    });
  }

  await evaluateRecognition(executor, attendance.user_id, event.community_id);
}

async function compensateAttendancePoints(
  dbOrConn,
  attendance,
  { approve, decisionKey }
) {
  const posted = await dbOrConn.query(
    `SELECT * FROM impact_transactions
     WHERE source_type = 'attendance' AND source_id = ? AND status = 'posted'
     ORDER BY created_at ASC`,
    [attendance.id]
  );
  const net = posted.reduce((acc, item) => acc + Number(item.points), 0);
  const now = new Date();

  if (approve) {
    if (net <= 0) {
      const original = posted.find((item) => Number(item.points) > 0);
      if (original) {
        const key = `attendance:${attendance.id}:decision:${decisionKey}:restore`;
        const existing = await dbOrConn.queryOne(
          `SELECT id FROM impact_transactions WHERE idempotency_key = ?`,
          [key]
        );
        if (!existing) {
          await dbOrConn.execute(
            `INSERT INTO impact_transactions
               (id, idempotency_key, user_id, community_id, points, source_type, source_id,
                event_id, task_id, reason, status, reversed_transaction_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'attendance', ?, ?, NULL, ?, 'posted', ?, ?, ?)`,
            [
              crypto.randomUUID(),
              key,
              attendance.user_id,
              original.community_id,
              Number(original.points),
              attendance.id,
              attendance.event_id,
              'Attendance points restored after organizer reconsideration',
              original.id,
              now,
              now,
            ]
          );
        }
      }
    }
    return;
  }

  if (net > 0) {
    const original = posted.find((item) => Number(item.points) > 0);
    if (original) {
      const key = `attendance:${attendance.id}:decision:${decisionKey}:reversal`;
      const existing = await dbOrConn.queryOne(
        `SELECT id FROM impact_transactions WHERE idempotency_key = ?`,
        [key]
      );
      if (!existing) {
        await dbOrConn.execute(
          `INSERT INTO impact_transactions
             (id, idempotency_key, user_id, community_id, points, source_type, source_id,
              event_id, task_id, reason, status, reversed_transaction_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'attendance', ?, ?, NULL, ?, 'posted', ?, ?, ?)`,
          [
            crypto.randomUUID(),
            key,
            attendance.user_id,
            original.community_id,
            -net,
            attendance.id,
            attendance.event_id,
            'Attendance points reversed after organizer rejection',
            original.id,
            now,
            now,
          ]
        );
      }
    }
  }
}

export async function recordQrAttendance(
  dbOrConn,
  event,
  ticket,
  verifier,
  { verifiedAt = null } = {}
) {
  const now = verifiedAt || new Date();
  let attendance = await dbOrConn.queryOne(
    `SELECT * FROM attendances WHERE event_id = ? AND user_id = ? FOR UPDATE`,
    [event.id, ticket.attendee_id]
  );

  if (!attendance) {
    const attendanceId = crypto.randomUUID();
    await dbOrConn.execute(
      `INSERT INTO attendances
         (id, event_id, user_id, ticket_id, status, checked_in_at, checked_out_at,
          duration_seconds, confidence_score, flagged_for_review, review_reason,
          review_status, reviewed_by_id, reviewed_at, review_resolution, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, 0, NULL, ?, NULL, NULL, NULL, ?, ?)`,
      [
        attendanceId,
        event.id,
        ticket.attendee_id,
        ticket.id,
        AttendanceStatus.CHECKED_IN,
        now,
        AttendanceReviewStatus.OPEN,
        now,
        now,
      ]
    );
    attendance = await dbOrConn.queryOne(`SELECT * FROM attendances WHERE id = ?`, [attendanceId]);
  } else if (!attendance.ticket_id) {
    await dbOrConn.execute(
      `UPDATE attendances SET ticket_id = ?, updated_at = ? WHERE id = ?`,
      [ticket.id, now, attendance.id]
    );
    attendance.ticket_id = ticket.id;
  }

  const existing = await dbOrConn.queryOne(
    `SELECT id FROM attendance_verifications WHERE attendance_id = ? AND method = ?`,
    [attendance.id, VerificationMethod.QR]
  );
  if (existing) {
    return { attendance: formatAttendanceRow(attendance), added: false };
  }

  await dbOrConn.execute(
    `INSERT INTO attendance_verifications
       (id, attendance_id, method, is_valid, verified_at, verifier_id,
        latitude, longitude, accuracy_meters, reason, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?, NULL, NULL, NULL, NULL, ?, ?)`,
    [crypto.randomUUID(), attendance.id, VerificationMethod.QR, now, verifier.id, now, now]
  );

  return { attendance: formatAttendanceRow(attendance), added: true };
}

export async function evaluateAttendanceAbuse(db, attendance) {
  const current = await db.queryOne(
    `SELECT * FROM attendance_verifications
     WHERE attendance_id = ? AND method = ? AND is_valid = 1`,
    [attendance.id, VerificationMethod.GPS]
  );
  if (!current || current.latitude === null || current.longitude === null) {
    return formatAttendanceRow(attendance);
  }

  const previous = await db.queryOne(
    `SELECT av.*
     FROM attendance_verifications av
     INNER JOIN attendances a ON a.id = av.attendance_id
     WHERE a.user_id = ? AND a.id <> ?
       AND av.method = ? AND av.is_valid = 1
       AND av.verified_at < ?
     ORDER BY av.verified_at DESC
     LIMIT 1`,
    [attendance.user_id, attendance.id, VerificationMethod.GPS, parseUtcDate(current.verified_at)]
  );

  let reviewReason = attendance.review_reason || '';
  let flagged = Boolean(attendance.flagged_for_review);

  if (previous && previous.latitude !== null && previous.longitude !== null) {
    const elapsed =
      (parseUtcDate(current.verified_at).getTime() - parseUtcDate(previous.verified_at).getTime()) /
      1000;
    const speedKmh =
      elapsed > 0
        ? (haversineMeters(
            previous.latitude,
            previous.longitude,
            current.latitude,
            current.longitude
          ) /
            elapsed) *
          3.6
        : 0;
    if (speedKmh > 1000 && !reviewReason.includes('impossible_location_transition')) {
      flagged = true;
      reviewReason =
        (reviewReason ? `${reviewReason}; ` : '') +
        `impossible_location_transition:speed_kmh=${speedKmh.toFixed(1)}`;
      await db.execute(
        `UPDATE attendances SET flagged_for_review = 1, review_reason = ?, updated_at = ? WHERE id = ?`,
        [reviewReason, new Date(), attendance.id]
      );
      emit('attendance_abuse_signal', {
        reason: 'impossible_location_transition',
        attendance_id: String(attendance.id),
        event_id: String(attendance.event_id),
      });
    }
  }

  const windowStart = addMinutes(current.verified_at, -15);
  const burstRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt
     FROM attendance_verifications av
     INNER JOIN attendances a ON a.id = av.attendance_id
     WHERE a.user_id = ?
       AND av.method = ?
       AND av.is_valid = 1
       AND av.latitude = ?
       AND av.longitude = ?
       AND av.verified_at BETWEEN ? AND ?`,
    [
      attendance.user_id,
      VerificationMethod.GPS,
      current.latitude,
      current.longitude,
      windowStart,
      parseUtcDate(current.verified_at),
    ]
  );
  const burst = Number(burstRow?.cnt || 0);
  if (burst >= 3 && !reviewReason.includes('repeated_location_pattern')) {
    flagged = true;
    reviewReason =
      (reviewReason ? `${reviewReason}; ` : '') + `repeated_location_pattern:count=${burst}`;
    await db.execute(
      `UPDATE attendances SET flagged_for_review = 1, review_reason = ?, updated_at = ? WHERE id = ?`,
      [reviewReason, new Date(), attendance.id]
    );
    emit('attendance_abuse_signal', {
      reason: 'repeated_location_pattern',
      attendance_id: String(attendance.id),
      event_id: String(attendance.event_id),
    });
  }

  const refreshed = await db.queryOne(`SELECT * FROM attendances WHERE id = ?`, [attendance.id]);
  return formatAttendanceRow(refreshed || { ...attendance, flagged_for_review: flagged, review_reason: reviewReason });
}

export async function checkIn(db, eventInput, user, payload) {
  const event =
    eventInput.venue !== undefined
      ? eventInput
      : await getEventWithVenue(db, eventInput.id);

  const now = new Date();
  if (event.check_in_opens_at && now < asUtc(event.check_in_opens_at)) {
    throw new HttpError(409, 'Check-in is not open');
  }
  if (event.check_in_closes_at && now > asUtc(event.check_in_closes_at)) {
    throw new HttpError(409, 'Check-in is closed');
  }

  const existing = await db.queryOne(
    `SELECT * FROM attendances WHERE event_id = ? AND user_id = ?`,
    [event.id, user.id]
  );
  if (existing) {
    const nextReason =
      (existing.review_reason ? `${existing.review_reason}; ` : '') + 'duplicate_check_in';
    await db.execute(
      `UPDATE attendances SET flagged_for_review = 1, review_reason = ?, updated_at = ? WHERE id = ?`,
      [nextReason, now, existing.id]
    );
    const updated = await db.queryOne(`SELECT * FROM attendances WHERE id = ?`, [existing.id]);
    return formatAttendanceRow(updated);
  }

  let ticket = null;
  if (payload?.ticket_id) {
    ticket = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [payload.ticket_id]);
    if (
      !ticket ||
      ticket.event_id !== event.id ||
      ticket.attendee_id !== user.id ||
      (ticket.status !== 'active' && ticket.status !== 'used')
    ) {
      throw new HttpError(403, 'Ticket is not valid for this attendee and event');
    }
  }

  const evidence = locationEvidence(event, payload);

  if (Boolean(event.geofence_enabled)) {
    if (event.geofence_radius_meters === null || event.geofence_radius_meters === undefined) {
      throw new HttpError(
        409,
        "This event's geofence is not fully configured; ask the organizer to set a check-in radius"
      );
    }
    if (
      payload?.latitude === null ||
      payload?.latitude === undefined ||
      payload?.longitude === null ||
      payload?.longitude === undefined ||
      !event.venue
    ) {
      throw new HttpError(422, 'Location is required for geofence verification');
    }
  }

  const attendanceId = crypto.randomUUID();
  let attendanceStatus = AttendanceStatus.CHECKED_IN;
  let flaggedForReview = 0;
  let reviewReason = null;

  await db.transaction(async (conn) => {
    if (Boolean(event.geofence_enabled)) {
      const valid = evidence.outcome === 'verified';
      if (valid) {
        attendanceStatus = AttendanceStatus.GPS_VERIFIED;
      } else {
        flaggedForReview = 1;
        reviewReason = locationGuidance(evidence);
      }
    }

    await conn.execute(
      `INSERT INTO attendances
         (id, event_id, user_id, ticket_id, status, checked_in_at, checked_out_at,
          duration_seconds, confidence_score, flagged_for_review, review_reason,
          review_status, reviewed_by_id, reviewed_at, review_resolution, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      [
        attendanceId,
        event.id,
        user.id,
        ticket ? ticket.id : null,
        attendanceStatus,
        now,
        flaggedForReview,
        reviewReason,
        AttendanceReviewStatus.OPEN,
        now,
        now,
      ]
    );

    if (Boolean(event.geofence_enabled)) {
      const valid = evidence.outcome === 'verified';
      await conn.execute(
        `INSERT INTO attendance_verifications
           (id, attendance_id, method, is_valid, verified_at, verifier_id,
            latitude, longitude, accuracy_meters, reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          attendanceId,
          VerificationMethod.GPS,
          valid ? 1 : 0,
          now,
          payload.latitude,
          payload.longitude,
          payload.accuracy_meters ?? null,
          `distance_meters=${Number(evidence.distance_meters).toFixed(2)}`,
          now,
          now,
        ]
      );
    }

    await recordLocation(conn, event, user, evidence, { operation: 'attendance check-in' });

    let current = await conn.queryOne(`SELECT * FROM attendances WHERE id = ?`, [attendanceId]);
    if (Boolean(event.geofence_enabled)) {
      current = await calculateAttendanceConfidence(conn, current, { conn });
    }

    await audit(conn, {
      actorId: user.id,
      communityId: event.community_id,
      action: 'attendance.checked_in',
      targetType: 'attendance',
      targetId: attendanceId,
      metadata: {
        event_id: String(event.id),
        gps_submitted: payload?.latitude !== null && payload?.latitude !== undefined,
      },
    });

    await awardQualifiedAttendance(conn, current, { conn });
  });

  const created = await db.queryOne(`SELECT * FROM attendances WHERE id = ?`, [attendanceId]);
  return evaluateAttendanceAbuse(db, created);
}

export async function confirmPeer(db, event, confirmer, subjectId, confirmed) {
  if (!Boolean(event.peer_confirmation_enabled)) {
    throw new HttpError(409, 'Peer confirmation is disabled');
  }
  const now = new Date();
  if (event.peer_confirmation_deadline && now > asUtc(event.peer_confirmation_deadline)) {
    throw new HttpError(409, 'Peer confirmation deadline has passed');
  }

  const confirmerAttendance = await db.queryOne(
    `SELECT * FROM attendances
     WHERE event_id = ? AND user_id = ? AND status NOT IN (?, ?)`,
    [event.id, confirmer.id, AttendanceStatus.NOT_CHECKED_IN, AttendanceStatus.REJECTED]
  );
  const subject = await db.queryOne(
    `SELECT * FROM attendances WHERE event_id = ? AND user_id = ?`,
    [event.id, subjectId]
  );

  const configuredEligibility = parseJsonColumn(event.peer_eligibility_statuses, []);
  const eligibility =
    configuredEligibility && configuredEligibility.length > 0
      ? new Set(configuredEligibility)
      : DEFAULT_PEER_ELIGIBILITY;

  if (
    confirmer.id === subjectId ||
    !confirmerAttendance ||
    !subject ||
    !eligibility.has(confirmerAttendance.status) ||
    !eligibility.has(subject.status)
  ) {
    throw new HttpError(403, 'Peer confirmation is not permitted');
  }

  const duplicate = await db.queryOne(
    `SELECT id FROM peer_confirmations
     WHERE event_id = ? AND confirmer_id = ? AND subject_id = ?`,
    [event.id, confirmer.id, subjectId]
  );
  if (duplicate) {
    throw new HttpError(409, 'Peer confirmation already submitted');
  }

  const decision = confirmed
    ? PeerConfirmationDecision.CONFIRMED
    : PeerConfirmationDecision.CANNOT_CONFIRM;
  const confirmationId = crypto.randomUUID();
  let suspicious = false;
  let subjectFlagReason = null;

  const reciprocal = await db.queryOne(
    `SELECT id FROM peer_confirmations
     WHERE event_id = ? AND confirmer_id = ? AND subject_id = ? AND decision = ?`,
    [event.id, subjectId, confirmer.id, PeerConfirmationDecision.CONFIRMED]
  );
  if (reciprocal) {
    suspicious = true;
    subjectFlagReason = 'Reciprocal peer confirmations require organizer review';
  }

  const recentRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM peer_confirmations
     WHERE event_id = ? AND confirmer_id = ? AND decision = ?`,
    [event.id, confirmer.id, PeerConfirmationDecision.CONFIRMED]
  );
  if (confirmed && Number(recentRow?.cnt || 0) >= 3) {
    suspicious = true;
    subjectFlagReason = 'Repeated peer confirmations require organizer review';
  }

  let confirmedCount = 0;
  try {
    await db.transaction(async (conn) => {
      if (suspicious && subjectFlagReason) {
        await conn.execute(
          `UPDATE attendances SET flagged_for_review = 1, review_reason = ?, updated_at = ? WHERE id = ?`,
          [subjectFlagReason, now, subject.id]
        );
      }

      await conn.execute(
        `INSERT INTO peer_confirmations
           (id, event_id, confirmer_id, subject_id, decision, suspicious, submitted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          confirmationId,
          event.id,
          confirmer.id,
          subjectId,
          decision,
          suspicious ? 1 : 0,
          now,
          now,
          now,
        ]
      );

      if (confirmed) {
        const countRow = await conn.queryOne(
          `SELECT COUNT(*) AS cnt FROM peer_confirmations
           WHERE event_id = ? AND subject_id = ? AND decision = ?`,
          [event.id, subjectId, PeerConfirmationDecision.CONFIRMED]
        );
        confirmedCount = Number(countRow?.cnt || 0);
        if (confirmedCount >= Number(event.confirmations_required ?? 0)) {
          const existingSignal = await conn.queryOne(
            `SELECT id FROM attendance_verifications
             WHERE attendance_id = ? AND method = ?`,
            [subject.id, VerificationMethod.PEER]
          );
          if (!existingSignal) {
            await conn.execute(
              `INSERT INTO attendance_verifications
                 (id, attendance_id, method, is_valid, verified_at, verifier_id,
                  latitude, longitude, accuracy_meters, reason, created_at, updated_at)
               VALUES (?, ?, ?, 1, ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
              [crypto.randomUUID(), subject.id, VerificationMethod.PEER, now, now, now]
            );
          }
          const updatedSubject = await calculateAttendanceConfidence(conn, subject, { conn });
          await awardQualifiedAttendance(conn, updatedSubject, { conn });
        }
      }
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'Peer confirmation already submitted');
    }
    throw err;
  }

  return {
    id: confirmationId,
    event_id: event.id,
    confirmer_id: confirmer.id,
    subject_id: subjectId,
    decision,
    suspicious,
    submitted_at: toIsoUtc(now),
  };
}

export async function organizerVerify(db, attendanceInput, organizer, approve, reason) {
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [attendanceInput.event_id]);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  if (!Boolean(event.organizer_verification_enabled)) {
    throw new HttpError(409, 'Organizer verification is disabled');
  }

  await requireEventStaffAuthority(db, event, organizer, {
    staffRoles: EVENT_ATTENDANCE_STAFF_ROLES,
  });

  return db.transaction(async (conn) => {
    // Match admission's Ticket -> Attendance lock order
    if (attendanceInput.ticket_id) {
      await conn.queryOne(`SELECT * FROM tickets WHERE id = ? FOR UPDATE`, [
        attendanceInput.ticket_id,
      ]);
    }
    let attendance = await conn.queryOne(`SELECT * FROM attendances WHERE id = ? FOR UPDATE`, [
      attendanceInput.id,
    ]);
    if (!attendance) {
      throw new HttpError(404, 'Attendance not found');
    }

    const signal = await conn.queryOne(
      `SELECT * FROM attendance_verifications WHERE attendance_id = ? AND method = ?`,
      [attendance.id, VerificationMethod.ORGANIZER]
    );

    if (signal && Boolean(signal.is_valid) === Boolean(approve) && signal.reason === reason) {
      attendance = await calculateAttendanceConfidence(conn, attendance, { conn });
      await awardQualifiedAttendance(conn, attendance, { conn });
      await compensateAttendancePoints(conn, attendance, {
        approve,
        decisionKey: `repair:${signal.id}:${toIsoUtc(signal.verified_at)}`,
      });
      await evaluateRecognition(conn, attendance.user_id, event.community_id);
      return attendance;
    }

    const priorDecision = signal ? Boolean(signal.is_valid) : null;
    const priorReason = signal ? signal.reason : null;
    const decidedAt = new Date();

    if (!signal) {
      await conn.execute(
        `INSERT INTO attendance_verifications
           (id, attendance_id, method, is_valid, verified_at, verifier_id,
            latitude, longitude, accuracy_meters, reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          attendance.id,
          VerificationMethod.ORGANIZER,
          approve ? 1 : 0,
          decidedAt,
          organizer.id,
          reason,
          decidedAt,
          decidedAt,
        ]
      );
    } else {
      await conn.execute(
        `UPDATE attendance_verifications
         SET is_valid = ?, verified_at = ?, verifier_id = ?, reason = ?, updated_at = ?
         WHERE id = ?`,
        [approve ? 1 : 0, decidedAt, organizer.id, reason, decidedAt, signal.id]
      );
    }

    let ticketWasActivated = false;
    if (approve && attendance.ticket_id) {
      const ticket = await conn.queryOne(`SELECT * FROM tickets WHERE id = ?`, [
        attendance.ticket_id,
      ]);
      if (ticket && ticket.status === 'active') {
        await conn.execute(
          `UPDATE tickets SET status = 'used', used_at = ?, validated_by_id = ?, updated_at = ? WHERE id = ?`,
          [decidedAt, organizer.id, decidedAt, ticket.id]
        );
        ticketWasActivated = true;
      }
    }

    await conn.execute(
      `UPDATE attendances SET flagged_for_review = 0, updated_at = ? WHERE id = ?`,
      [decidedAt, attendance.id]
    );
    attendance.flagged_for_review = 0;

    attendance = await calculateAttendanceConfidence(conn, attendance, { conn });

    const decisionAudit = await audit(conn, {
      actorId: organizer.id,
      communityId: event.community_id,
      action: 'attendance.override',
      targetType: 'attendance',
      targetId: attendance.id,
      metadata: {
        approved: approve,
        reason,
        previous_approved: priorDecision,
        previous_reason: priorReason,
      },
    });

    if (approve) {
      await awardQualifiedAttendance(conn, attendance, { conn });
    }
    await compensateAttendancePoints(conn, attendance, {
      approve,
      decisionKey: String(decisionAudit.id),
    });
    await evaluateRecognition(conn, attendance.user_id, event.community_id);

    await notify(conn, {
      userId: attendance.user_id,
      notificationType: approve ? 'attendance_approved' : 'attendance_rejected',
      title: approve ? 'Attendance verified' : 'Attendance rejected',
      message: approve
        ? `Your attendance at ${event.title} was verified by the organizer.`
        : `Your attendance at ${event.title} was rejected: ${reason}`,
      payload: {
        event_id: String(event.id),
        attendance_id: String(attendance.id),
        reason,
      },
      communityId: event.community_id,
      deduplicationKey: `attendance-decision:${decisionAudit.id}`,
    });

    if (ticketWasActivated) {
      await audit(conn, {
        actorId: organizer.id,
        communityId: event.community_id,
        action: 'ticket.used',
        targetType: 'ticket',
        targetId: attendance.ticket_id,
        metadata: { event_id: String(event.id), method: 'organizer' },
      });
    }

    return attendance;
  });
}

export async function qrVerify(db, attendanceInput, ticketInput, verifier) {
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [attendanceInput.event_id]);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  if (!Boolean(event.qr_attendance_enabled)) {
    throw new HttpError(409, 'QR attendance verification is disabled');
  }

  await requireEventStaffAuthority(db, event, verifier, {
    staffRoles: EVENT_ADMISSION_STAFF_ROLES,
  });

  if (
    ticketInput.event_id !== attendanceInput.event_id ||
    ticketInput.attendee_id !== attendanceInput.user_id
  ) {
    throw new HttpError(403, 'Ticket does not match attendance');
  }
  if (ticketInput.status !== 'active' && ticketInput.status !== 'used') {
    throw new HttpError(409, 'Ticket is not valid for attendance');
  }

  return db.transaction(async (conn) => {
    const ticket = await conn.queryOne(`SELECT * FROM tickets WHERE id = ? FOR UPDATE`, [
      ticketInput.id,
    ]);
    const { attendance: updated, added } = await recordQrAttendance(conn, event, ticket, verifier);
    if (updated.id !== attendanceInput.id) {
      throw new HttpError(409, 'Ticket attendance record conflict');
    }

    const now = new Date();
    if (!added) {
      await conn.execute(
        `UPDATE attendances
         SET flagged_for_review = 1,
             review_reason = 'Duplicate QR verification requires organizer review',
             updated_at = ?
         WHERE id = ?`,
        [now, updated.id]
      );
      const flaggedRow = await conn.queryOne(`SELECT * FROM attendances WHERE id = ?`, [updated.id]);
      return formatAttendanceRow(flaggedRow);
    }

    const ticketWasActive = ticket.status === 'active';
    if (ticketWasActive) {
      await conn.execute(
        `UPDATE tickets SET status = 'used', used_at = ?, validated_by_id = ?, updated_at = ? WHERE id = ?`,
        [now, verifier.id, now, ticket.id]
      );
    }

    const recalculated = await calculateAttendanceConfidence(conn, updated, { conn });
    await awardQualifiedAttendance(conn, recalculated, { conn });

    await audit(conn, {
      actorId: verifier.id,
      communityId: event.community_id,
      action: 'attendance.verified',
      targetType: 'attendance',
      targetId: recalculated.id,
      metadata: { event_id: String(event.id), method: VerificationMethod.QR },
    });

    if (ticketWasActive) {
      await audit(conn, {
        actorId: verifier.id,
        communityId: event.community_id,
        action: 'ticket.used',
        targetType: 'ticket',
        targetId: ticket.id,
        metadata: { event_id: String(event.id) },
      });
    }

    return recalculated;
  });
}

export default {
  AttendanceStatus,
  AttendanceReviewStatus,
  PeerConfirmationDecision,
  haversineMeters,
  calculateAttendanceConfidence,
  awardQualifiedAttendance,
  recordQrAttendance,
  evaluateAttendanceAbuse,
  checkIn,
  confirmPeer,
  organizerVerify,
  qrVerify,
};
