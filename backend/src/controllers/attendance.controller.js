import { z } from 'zod';
import { parseJsonColumn } from '../config/db.js';
import {
  EVENT_ATTENDANCE_STAFF_ROLES,
  MembershipRole,
  requireCommunityRole,
  requireEventStaffAuthority,
} from '../middleware/role.middleware.js';
import {
  AttendanceReviewStatus,
  AttendanceStatus,
  checkIn,
  confirmPeer,
  organizerVerify,
  qrVerify,
} from '../services/attendance.service.js';
import { audit } from '../services/audit.service.js';
import { requireAvailable } from '../services/availability.service.js';
import { getEventWithVenue } from '../services/event.service.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { escapeLike } from '../utils/slug.js';

const uuidSchema = z.string().uuid();

const isoDatetimeSchema = z
  .string()
  .refine((val) => {
    const parsed = parseUtcDate(val);
    return parsed !== null && !Number.isNaN(parsed.getTime());
  }, 'Invalid datetime');

export const eventIdParamSchema = z.object({
  eventId: uuidSchema,
});

export const attendanceIdParamSchema = z.object({
  eventId: uuidSchema,
  attendanceId: uuidSchema,
});

export const communityEventParamSchema = z.object({
  communityId: uuidSchema,
  eventId: uuidSchema,
});

export const attendanceCheckInSchema = z.object({
  latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
  longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
  accuracy_meters: z.coerce.number().min(0).max(999999).nullable().optional(),
  ticket_id: uuidSchema.nullable().optional(),
});

export const peerConfirmationSchema = z.object({
  subject_id: uuidSchema,
  confirmed: z.boolean(),
});

export const qrAttendanceSchema = z.object({
  attendance_id: uuidSchema,
  ticket_id: uuidSchema,
});

export const organizerAttendanceSchema = z.object({
  approve: z.boolean(),
  reason: z.string().min(2).max(500),
});

export const attendanceReviewSchema = z.object({
  outcome: z.enum(['cleared', 'confirmed', 'rejected']),
  reason: z.string().min(2).max(500),
});

export const listReviewQuerySchema = z.object({
  participant_id: uuidSchema.optional(),
  reason: z.string().optional(),
  review_status: z.enum(['open', 'cleared', 'confirmed', 'rejected']).default('open'),
});

export const rosterQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

function nullableCoerceNumber(schema) {
  return z.preprocess(
    (val) => (val === undefined ? undefined : val === null || val === '' ? null : val),
    schema.nullable().optional()
  );
}

export const attendanceConfigSchema = z
  .object({
    latitude: nullableCoerceNumber(z.coerce.number().min(-90).max(90)),
    longitude: nullableCoerceNumber(z.coerce.number().min(-180).max(180)),
    qr_attendance_enabled: z.boolean().nullable().optional(),
    peer_confirmation_enabled: z.boolean().nullable().optional(),
    confirmations_required: nullableCoerceNumber(z.coerce.number().int().min(0).max(100)),
    organizer_verification_enabled: z.boolean().nullable().optional(),
    geofence_enabled: z.boolean().nullable().optional(),
    geofence_radius_meters: nullableCoerceNumber(z.coerce.number().int().min(10).max(100000)),
    geofence_max_accuracy_meters: nullableCoerceNumber(z.coerce.number().int().min(5).max(10000)),
    peer_confirmation_deadline: isoDatetimeSchema.nullable().optional(),
    peer_selection_limit: nullableCoerceNumber(z.coerce.number().int().min(1).max(100)),
    peer_eligibility_statuses: z.array(z.string()).max(20).nullable().optional(),
    required_verification_methods: z
      .array(z.string())
      .max(10)
      .nullable()
      .optional(),
    self_check_in_enabled: z.boolean().nullable().optional(),
    self_checkout_enabled: z.boolean().nullable().optional(),
    checkout_opens_at: isoDatetimeSchema.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const allowedMethods = new Set(['qr', 'gps', 'peer', 'organizer']);
    if (data.required_verification_methods != null) {
      for (const m of data.required_verification_methods) {
        if (!allowedMethods.has(m)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'unsupported verification method',
            path: ['required_verification_methods'],
          });
          break;
        }
      }
    }
    if (
      data.geofence_enabled &&
      (data.geofence_radius_meters === null || data.geofence_radius_meters === undefined)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'geofence radius is required when enabling geofence',
        path: ['geofence_radius_meters'],
      });
    }
    if (data.self_checkout_enabled && data.self_check_in_enabled === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'self checkout requires self check-in',
        path: ['self_checkout_enabled'],
      });
    }
  });

const CONFIGURATION_FIELDS = [
  'qr_attendance_enabled',
  'peer_confirmation_enabled',
  'confirmations_required',
  'organizer_verification_enabled',
  'geofence_enabled',
  'geofence_radius_meters',
  'geofence_max_accuracy_meters',
  'peer_confirmation_deadline',
  'peer_selection_limit',
  'peer_eligibility_statuses',
  'required_verification_methods',
  'self_check_in_enabled',
  'self_checkout_enabled',
  'checkout_opens_at',
];

const BOOL_CONFIG_FIELDS = new Set([
  'qr_attendance_enabled',
  'peer_confirmation_enabled',
  'organizer_verification_enabled',
  'geofence_enabled',
  'self_check_in_enabled',
  'self_checkout_enabled',
]);

const JSON_CONFIG_FIELDS = new Set([
  'peer_eligibility_statuses',
  'required_verification_methods',
]);

const DATE_CONFIG_FIELDS = new Set([
  'peer_confirmation_deadline',
  'checkout_opens_at',
]);

const NULLABLE_CONFIG_FIELDS = new Set([
  'latitude',
  'longitude',
  'geofence_radius_meters',
  'peer_confirmation_deadline',
  'checkout_opens_at',
]);

function formatConfigFieldValue(field, rawValue) {
  if (BOOL_CONFIG_FIELDS.has(field)) {
    return Boolean(rawValue);
  }
  if (JSON_CONFIG_FIELDS.has(field)) {
    return parseJsonColumn(rawValue, []);
  }
  if (DATE_CONFIG_FIELDS.has(field)) {
    return toIsoUtc(rawValue);
  }
  if (rawValue === null || rawValue === undefined) {
    return null;
  }
  return Number(rawValue);
}

function getDb(req) {
  return req.app.locals.db;
}

async function eventOr404(db, eventId, { action = true } = {}) {
  const event = await getEventWithVenue(db, eventId);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  if (action) {
    await requireAvailable(db, event);
  }
  return event;
}

function reviewPayload(attendance) {
  const reasonParts = (attendance.review_reason || '').split(';').filter(Boolean);
  return {
    attendance_id: String(attendance.id),
    event_id: String(attendance.event_id),
    participant_id: String(attendance.user_id),
    status: attendance.status,
    review_status: attendance.review_status,
    review_reason: attendance.review_reason ?? null,
    review_resolution: attendance.review_resolution ?? null,
    suspicious_signal_count: reasonParts.length,
  };
}

export async function attendanceCheckIn(req, res) {
  const db = getDb(req);
  const event = await eventOr404(db, req.params.eventId);
  const attendance = await checkIn(db, event, req.user, req.body);
  return res.json({
    attendance_id: String(attendance.id),
    status: attendance.status,
    confidence_score: String(attendance.confidence_score),
  });
}

export async function peerConfirmation(req, res) {
  const db = getDb(req);
  const event = await eventOr404(db, req.params.eventId);
  const confirmation = await confirmPeer(
    db,
    event,
    req.user,
    req.body.subject_id,
    req.body.confirmed
  );
  return res.status(201).json({
    confirmation_id: String(confirmation.id),
    decision: confirmation.decision,
  });
}

export async function peerCandidates(req, res) {
  const db = getDb(req);
  const event = await eventOr404(db, req.params.eventId);
  if (!Boolean(event.peer_confirmation_enabled)) {
    throw new HttpError(409, 'Peer confirmation is disabled');
  }

  const configured = parseJsonColumn(event.peer_eligibility_statuses, []);
  const eligibility =
    configured && configured.length > 0
      ? configured
      : [
          AttendanceStatus.CHECKED_IN,
          AttendanceStatus.GPS_VERIFIED,
          AttendanceStatus.QR_VERIFIED,
          AttendanceStatus.PEER_VERIFIED,
          AttendanceStatus.ORGANIZER_VERIFIED,
        ];

  const confirmer = await db.queryOne(
    `SELECT * FROM attendances WHERE event_id = ? AND user_id = ?`,
    [event.id, req.user.id]
  );
  if (!confirmer || !eligibility.includes(confirmer.status)) {
    throw new HttpError(403, 'Peer confirmation is not permitted');
  }

  const placeholders = eligibility.map(() => '?').join(', ');
  const candidates = await db.query(
    `SELECT a.user_id, p.display_name
     FROM attendances a
     INNER JOIN profiles p ON p.user_id = a.user_id
     WHERE a.event_id = ?
       AND a.user_id <> ?
       AND a.status IN (${placeholders})
       AND a.user_id NOT IN (
         SELECT subject_id FROM peer_confirmations
         WHERE event_id = ? AND confirmer_id = ?
       )
     ORDER BY p.display_name ASC, a.user_id ASC
     LIMIT ?`,
    [
      event.id,
      req.user.id,
      ...eligibility,
      event.id,
      req.user.id,
      Number(event.peer_selection_limit ?? 5),
    ]
  );

  return res.json(
    candidates.map((row) => ({
      participant_id: String(row.user_id),
      display_name: row.display_name,
    }))
  );
}

export async function qrAttendance(req, res) {
  const db = getDb(req);
  const eventId = req.params.eventId;
  await eventOr404(db, eventId);

  const attendance = await db.queryOne(`SELECT * FROM attendances WHERE id = ?`, [
    req.body.attendance_id,
  ]);
  const ticket = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [
    req.body.ticket_id,
  ]);
  if (!attendance || attendance.event_id !== eventId || !ticket) {
    throw new HttpError(404, 'Attendance or ticket not found');
  }

  const updated = await qrVerify(db, attendance, ticket, req.user);
  return res.json({
    status: updated.status,
    confidence_score: String(updated.confidence_score),
  });
}

export async function organizerAttendanceReview(req, res) {
  const db = getDb(req);
  const eventId = req.params.eventId;
  await eventOr404(db, eventId);

  const attendance = await db.queryOne(`SELECT * FROM attendances WHERE id = ?`, [
    req.params.attendanceId,
  ]);
  if (!attendance || attendance.event_id !== eventId) {
    throw new HttpError(404, 'Attendance not found');
  }

  const updated = await organizerVerify(
    db,
    attendance,
    req.user,
    req.body.approve,
    req.body.reason
  );
  return res.json({
    status: updated.status,
    confidence_score: String(updated.confidence_score),
  });
}

export async function listReview(req, res) {
  const db = getDb(req);
  const eventId = req.params.eventId;
  const event = await eventOr404(db, eventId, { action: false });
  await requireEventStaffAuthority(db, event, req.user, {
    staffRoles: EVENT_ATTENDANCE_STAFF_ROLES,
  });

  const q = req.validatedQuery || req.query;
  const where = [
    `event_id = ?`,
    `flagged_for_review = 1`,
    `review_status = ?`,
  ];
  const params = [eventId, q.review_status];

  if (q.participant_id) {
    where.push(`user_id = ?`);
    params.push(q.participant_id);
  }
  if (q.reason) {
    where.push(`review_reason LIKE ? ESCAPE '!'`);
    params.push(`%${escapeLike(q.reason)}%`);
  }

  const rows = await db.query(
    `SELECT * FROM attendances WHERE ${where.join(' AND ')} ORDER BY created_at DESC`,
    params
  );

  return res.json(rows.map(reviewPayload));
}

export async function attendanceRoster(req, res) {
  const db = getDb(req);
  const eventId = req.params.eventId;
  const event = await eventOr404(db, eventId, { action: false });
  await requireEventStaffAuthority(db, event, req.user, {
    staffRoles: EVENT_ATTENDANCE_STAFF_ROLES,
  });

  const { limit, offset } = req.validatedQuery || req.query;
  const admissionStatuses = ['paid', 'active', 'used'];

  const participants = await db.query(
    `SELECT u.id AS user_id, u.email, p.display_name
     FROM users u
     INNER JOIN profiles p ON p.user_id = u.id
     WHERE u.id IN (
       SELECT attendee_id FROM tickets
       WHERE event_id = ? AND status IN ('paid', 'active', 'used')
       UNION
       SELECT user_id FROM attendances
       WHERE event_id = ?
     )
     ORDER BY p.display_name ASC, u.id ASC
     LIMIT ? OFFSET ?`,
    [eventId, eventId, Number(limit), Number(offset)]
  );

  if (participants.length === 0) {
    return res.json([]);
  }

  const userIds = participants.map((p) => p.user_id);
  const userPlaceholders = userIds.map(() => '?').join(', ');
  const statusPlaceholders = admissionStatuses.map(() => '?').join(', ');

  const tickets = await db.query(
    `SELECT attendee_id, status
     FROM tickets
     WHERE event_id = ?
       AND attendee_id IN (${userPlaceholders})
       AND status IN (${statusPlaceholders})`,
    [eventId, ...userIds, ...admissionStatuses]
  );

  const ticketStatuses = new Map();
  for (const t of tickets) {
    let arr = ticketStatuses.get(t.attendee_id);
    if (!arr) {
      arr = [];
      ticketStatuses.set(t.attendee_id, arr);
    }
    arr.push(t.status);
  }

  const attendances = await db.query(
    `SELECT * FROM attendances
     WHERE event_id = ? AND user_id IN (${userPlaceholders})`,
    [eventId, ...userIds]
  );
  const attendanceByUser = new Map(attendances.map((a) => [a.user_id, a]));

  const verificationMethods = new Map();
  const locations = new Map();
  const attendanceIds = attendances.map((a) => a.id);

  if (attendanceIds.length > 0) {
    const attPlaceholders = attendanceIds.map(() => '?').join(', ');
    const signals = await db.query(
      `SELECT * FROM attendance_verifications WHERE attendance_id IN (${attPlaceholders})`,
      attendanceIds
    );
    for (const signal of signals) {
      if (Boolean(signal.is_valid)) {
        let methods = verificationMethods.get(signal.attendance_id);
        if (!methods) {
          methods = [];
          verificationMethods.set(signal.attendance_id, methods);
        }
        methods.push(signal.method);
      }
      if (
        signal.latitude !== null &&
        signal.latitude !== undefined &&
        signal.longitude !== null &&
        signal.longitude !== undefined
      ) {
        let distance = null;
        if (signal.reason && signal.reason.startsWith('distance_meters=')) {
          const parsed = Number.parseFloat(signal.reason.split('=', 2)[1]);
          if (Number.isFinite(parsed)) {
            distance = parsed;
          }
        }
        let locArr = locations.get(signal.attendance_id);
        if (!locArr) {
          locArr = [];
          locations.set(signal.attendance_id, locArr);
        }
        locArr.push({
          latitude: Number(signal.latitude),
          longitude: Number(signal.longitude),
          accuracy_meters:
            signal.accuracy_meters !== null && signal.accuracy_meters !== undefined
              ? Number(signal.accuracy_meters)
              : null,
          distance_meters: distance,
          operation: signal.method,
          radius_meters:
            event.geofence_radius_meters !== null && event.geofence_radius_meters !== undefined
              ? Number(event.geofence_radius_meters)
              : null,
          max_accuracy_meters:
            event.geofence_max_accuracy_meters !== null &&
            event.geofence_max_accuracy_meters !== undefined
              ? Number(event.geofence_max_accuracy_meters)
              : 50,
          outcome: Boolean(signal.is_valid) ? 'verified' : 'unverified',
          recorded_at: toIsoUtc(signal.verified_at),
        });
      }
    }
  }

  // Bound returned attempts to the latest per participant on this authorized event/page
  const attemptRows = await db.query(
    `SELECT al.actor_id, al.metadata_json, al.occurred_at
     FROM (
       SELECT id, actor_id, metadata_json, occurred_at,
              ROW_NUMBER() OVER (
                PARTITION BY actor_id
                ORDER BY occurred_at DESC, id DESC
              ) AS rnk
       FROM audit_logs
       WHERE target_type = 'event'
         AND target_id = ?
         AND action = 'attendance.location_submitted'
         AND actor_id IN (${userPlaceholders})
     ) al
     WHERE al.rnk = 1`,
    [eventId, ...userIds]
  );

  const attempts = new Map();
  for (const entry of attemptRows) {
    const meta = parseJsonColumn(entry.metadata_json, {});
    attempts.set(entry.actor_id, {
      ...meta,
      recorded_at: toIsoUtc(entry.occurred_at),
    });
  }

  return res.json(
    participants.map((p) => {
      const att = attendanceByUser.get(p.user_id) || null;
      return {
        participant_id: String(p.user_id),
        display_name: p.display_name,
        email: p.email,
        ticket_statuses: (ticketStatuses.get(p.user_id) || []).slice().sort(),
        attendance_id: att ? String(att.id) : null,
        attendance_status: att ? att.status : AttendanceStatus.NOT_CHECKED_IN,
        checked_in_at: att && att.checked_in_at ? toIsoUtc(att.checked_in_at) : null,
        verification_methods: att
          ? (verificationMethods.get(att.id) || []).slice().sort()
          : [],
        flagged_for_review: att ? Boolean(att.flagged_for_review) : false,
        location_evidence: att ? locations.get(att.id) || [] : [],
        latest_location_attempt: attempts.get(p.user_id) || null,
      };
    })
  );
}

export async function resolveReview(req, res) {
  const db = getDb(req);
  const eventId = req.params.eventId;
  const event = await eventOr404(db, eventId);
  await requireEventStaffAuthority(db, event, req.user, {
    staffRoles: EVENT_ATTENDANCE_STAFF_ROLES,
  });

  let attendance = await db.queryOne(`SELECT * FROM attendances WHERE id = ?`, [
    req.params.attendanceId,
  ]);
  if (!attendance || attendance.event_id !== eventId) {
    throw new HttpError(404, 'Attendance not found');
  }

  const target = req.body.outcome;
  if (
    target === AttendanceReviewStatus.CONFIRMED ||
    target === AttendanceReviewStatus.REJECTED
  ) {
    attendance = await organizerVerify(
      db,
      attendance,
      req.user,
      target === AttendanceReviewStatus.CONFIRMED,
      req.body.reason
    );
  }

  if (
    attendance.review_status !== target ||
    attendance.review_resolution !== req.body.reason
  ) {
    const now = new Date();
    await db.transaction(async (conn) => {
      await conn.execute(
        `UPDATE attendances
         SET review_status = ?, reviewed_by_id = ?, reviewed_at = ?, review_resolution = ?, updated_at = ?
         WHERE id = ?`,
        [target, req.user.id, now, req.body.reason, now, attendance.id]
      );
      await audit(conn, {
        actorId: req.user.id,
        communityId: event.community_id,
        action: 'attendance.review.resolved',
        targetType: 'attendance',
        targetId: attendance.id,
        metadata: { outcome: target, reason: req.body.reason },
      });
    });
    attendance = await db.queryOne(`SELECT * FROM attendances WHERE id = ?`, [attendance.id]);
  }

  return res.json(reviewPayload(attendance));
}

export async function getAttendanceConfig(req, res) {
  const db = getDb(req);
  const { communityId, eventId } = req.params;
  await requireCommunityRole(db, communityId, req.user, MembershipRole.ORGANIZER);

  const event = await db.queryOne(
    `SELECT e.*, v.latitude AS v_latitude, v.longitude AS v_longitude
     FROM events e
     LEFT JOIN venues v ON v.id = e.venue_id
     WHERE e.id = ? AND e.community_id = ?`,
    [eventId, communityId]
  );
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }

  const result = {
    event_id: String(event.id),
    latitude:
      event.v_latitude !== null && event.v_latitude !== undefined
        ? String(event.v_latitude)
        : null,
    longitude:
      event.v_longitude !== null && event.v_longitude !== undefined
        ? String(event.v_longitude)
        : null,
  };
  for (const field of CONFIGURATION_FIELDS) {
    result[field] = formatConfigFieldValue(field, event[field]);
  }
  return res.json(result);
}

export async function updateAttendanceConfig(req, res) {
  const db = getDb(req);
  const { communityId, eventId } = req.params;
  await requireCommunityRole(db, communityId, req.user, MembershipRole.ADMIN);

  const event = await db.queryOne(
    `SELECT e.*, v.id AS v_id, v.latitude AS v_latitude, v.longitude AS v_longitude
     FROM events e
     LEFT JOIN venues v ON v.id = e.venue_id
     WHERE e.id = ? AND e.community_id = ?`,
    [eventId, communityId]
  );
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }

  const values = { ...req.body };
  for (const [key, val] of Object.entries(values)) {
    if (val === null && !NULLABLE_CONFIG_FIELDS.has(key)) {
      throw new HttpError(422, 'Attendance policy fields cannot be null');
    }
  }

  const coordinates = {};
  if ('latitude' in values) {
    coordinates.latitude = values.latitude;
    delete values.latitude;
  }
  if ('longitude' in values) {
    coordinates.longitude = values.longitude;
    delete values.longitude;
  }

  if (
    !event.v_id &&
    !Object.values(coordinates).some((v) => v !== null && v !== undefined)
  ) {
    for (const k of Object.keys(coordinates)) {
      delete coordinates[k];
    }
  }

  let nextVenueLat =
    event.v_latitude !== null && event.v_latitude !== undefined
      ? event.v_latitude
      : null;
  let nextVenueLon =
    event.v_longitude !== null && event.v_longitude !== undefined
      ? event.v_longitude
      : null;

  if (Object.keys(coordinates).length > 0) {
    if (!event.v_id) {
      throw new HttpError(422, 'GPS requires a physical venue');
    }
    if ('latitude' in coordinates) nextVenueLat = coordinates.latitude;
    if ('longitude' in coordinates) nextVenueLon = coordinates.longitude;
  }

  const geofenceEnabled =
    values.geofence_enabled !== undefined
      ? Boolean(values.geofence_enabled)
      : Boolean(event.geofence_enabled);
  if (
    geofenceEnabled &&
    (!event.v_id || nextVenueLat === null || nextVenueLon === null)
  ) {
    throw new HttpError(422, 'GPS requires venue latitude and longitude');
  }

  const peerEnabled =
    values.peer_confirmation_enabled !== undefined
      ? Boolean(values.peer_confirmation_enabled)
      : Boolean(event.peer_confirmation_enabled);
  const requiredMethods =
    values.required_verification_methods !== undefined
      ? values.required_verification_methods
      : parseJsonColumn(event.required_verification_methods, []);
  const confirmationsRequired =
    values.confirmations_required !== undefined
      ? Number(values.confirmations_required)
      : Number(event.confirmations_required);

  const enabledMethods = {
    qr:
      values.qr_attendance_enabled !== undefined
        ? Boolean(values.qr_attendance_enabled)
        : Boolean(event.qr_attendance_enabled),
    gps: geofenceEnabled,
    peer: peerEnabled,
    organizer:
      values.organizer_verification_enabled !== undefined
        ? Boolean(values.organizer_verification_enabled)
        : Boolean(event.organizer_verification_enabled),
  };

  const missingMethod = requiredMethods.find((m) => !enabledMethods[m]);
  if (missingMethod) {
    throw new HttpError(422, `Required verification method is disabled: ${missingMethod}`);
  }
  if (requiredMethods.includes('peer') && !peerEnabled) {
    throw new HttpError(422, 'Peer verification requires peer confirmation');
  }
  if (peerEnabled && requiredMethods.includes('peer') && confirmationsRequired < 1) {
    throw new HttpError(422, 'At least one peer confirmation is required');
  }
  if (values.peer_confirmation_enabled && values.peer_selection_limit === 0) {
    throw new HttpError(422, 'Peer selection limit must be positive');
  }

  const selfCheckInEnabled =
    values.self_check_in_enabled !== undefined
      ? Boolean(values.self_check_in_enabled)
      : Boolean(event.self_check_in_enabled);
  const selfCheckoutEnabled =
    values.self_checkout_enabled !== undefined
      ? Boolean(values.self_checkout_enabled)
      : Boolean(event.self_checkout_enabled);
  if (selfCheckoutEnabled && !selfCheckInEnabled) {
    throw new HttpError(422, 'Self checkout requires self check-in');
  }

  const now = new Date();
  await db.transaction(async (conn) => {
    if (Object.keys(coordinates).length > 0 && event.v_id) {
      const venueSets = [];
      const venueParams = [];
      if ('latitude' in coordinates) {
        venueSets.push('latitude = ?');
        venueParams.push(coordinates.latitude);
      }
      if ('longitude' in coordinates) {
        venueSets.push('longitude = ?');
        venueParams.push(coordinates.longitude);
      }
      venueSets.push('updated_at = ?');
      venueParams.push(now, event.v_id);
      await conn.execute(
        `UPDATE venues SET ${venueSets.join(', ')} WHERE id = ?`,
        venueParams
      );
    }

    const eventSets = [];
    const eventParams = [];
    for (const [field, val] of Object.entries(values)) {
      if (!CONFIGURATION_FIELDS.includes(field)) continue;
      eventSets.push(`${field} = ?`);
      if (JSON_CONFIG_FIELDS.has(field)) {
        eventParams.push(JSON.stringify(val));
      } else if (DATE_CONFIG_FIELDS.has(field)) {
        eventParams.push(val ? parseUtcDate(val) : null);
      } else {
        eventParams.push(val);
      }
    }

    if (eventSets.length > 0) {
      eventSets.push('updated_at = ?');
      eventParams.push(now, event.id);
      await conn.execute(
        `UPDATE events SET ${eventSets.join(', ')} WHERE id = ?`,
        eventParams
      );
    }

    await audit(conn, {
      actorId: req.user.id,
      communityId,
      action: 'attendance_configuration.updated',
      targetType: 'event',
      targetId: event.id,
      metadata: {
        fields: [...Object.keys(values), ...Object.keys(coordinates)].sort(),
      },
    });
  });

  const refreshed = await db.queryOne(
    `SELECT e.*, v.latitude AS v_latitude, v.longitude AS v_longitude
     FROM events e
     LEFT JOIN venues v ON v.id = e.venue_id
     WHERE e.id = ?`,
    [event.id]
  );

  const response = {
    event_id: String(refreshed.id),
    latitude:
      refreshed.v_latitude !== null && refreshed.v_latitude !== undefined
        ? String(refreshed.v_latitude)
        : null,
    longitude:
      refreshed.v_longitude !== null && refreshed.v_longitude !== undefined
        ? String(refreshed.v_longitude)
        : null,
  };
  for (const field of Object.keys(values)) {
    if (CONFIGURATION_FIELDS.includes(field)) {
      response[field] = formatConfigFieldValue(field, refreshed[field]);
    }
  }
  return res.json(response);
}

export default {
  attendanceCheckIn,
  peerConfirmation,
  peerCandidates,
  qrAttendance,
  organizerAttendanceReview,
  listReview,
  attendanceRoster,
  resolveReview,
  getAttendanceConfig,
  updateAttendanceConfig,
};
