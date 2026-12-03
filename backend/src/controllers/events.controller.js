import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { env as defaultEnv } from '../config/env.js';
import {
  coverDeliveryUrl,
  eventCoverKey,
  getObjectStorage,
  localSignature,
  managedCoverKey,
} from '../integrations/storage/index.js';
import {
  safeUploadName,
  validateImageUpload,
} from '../middleware/upload.middleware.js';
import { audit } from '../services/audit.service.js';
import { eventSummary } from '../services/analytics.service.js';
import { saveEvent } from '../services/bookmark.service.js';
import {
  createEvent,
  discoverEvents,
  eventDiscoveryFilters,
  getEventForManagement,
  getVisibleEvent,
  nearbyEvents,
  publishEvent,
  softDeleteEvent,
  updateEvent,
} from '../services/event.service.js';
import {
  assignStaff,
  listStaff,
  revokeStaff,
} from '../services/eventStaff.service.js';
import { nigeriaLocations, validateNigeriaLocation } from '../services/geography.service.js';
import { timingSafeEqualStr } from '../utils/crypto.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';

const uuidSchema = z.string().uuid();

const optionalBoolQuery = z.preprocess((val) => {
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val === 'boolean') return val;
  const norm = String(val).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(norm)) return true;
  if (['false', '0', 'no', 'off'].includes(norm)) return false;
  return val;
}, z.boolean());

const isoDatetimeSchema = z
  .string()
  .refine((val) => {
    const parsed = parseUtcDate(val);
    return parsed !== null && !Number.isNaN(parsed.getTime());
  }, 'Invalid datetime');

const httpUrlSchema = z
  .string()
  .max(2048)
  .refine((val) => {
    try {
      const u = new URL(val);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Invalid HTTP URL');

export const venueInputSchema = z
  .object({
    name: z.string().min(1).max(160),
    address: z.string().min(1).max(1000),
    city: z.string().max(120).nullable().optional(),
    region: z.string().max(120).nullable().optional(),
    lga: z.string().max(120).nullable().optional(),
    country_code: z.string().min(2).max(2).default('NG'),
    latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
    longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    try {
      validateNigeriaLocation(data.region, data.lga, data.country_code || 'NG');
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err.detail || 'Invalid Nigerian state or LGA',
        path: ['lga'],
      });
    }
  });

export const eventCreateSchema = z
  .object({
    community_id: uuidSchema,
    title: z.string().min(3).max(200),
    description: z.string().min(10).max(10000),
    cover_image_url: httpUrlSchema.nullable().optional(),
    category: z.string().min(2).max(80),
    tags: z.array(z.string()).max(20).default([]),
    contact_email: z.string().email().nullable().optional(),
    starts_at: isoDatetimeSchema,
    ends_at: isoDatetimeSchema,
    timezone: z.string().max(64).default('Africa/Lagos'),
    location_type: z.enum(['physical', 'online', 'hybrid']),
    online_url: httpUrlSchema.nullable().optional(),
    venue: venueInputSchema.nullable().optional(),
    geofence_enabled: z.boolean().default(false),
    geofence_radius_meters: z.coerce.number().int().min(10).max(10000).nullable().optional(),
    geofence_max_accuracy_meters: z.coerce.number().int().min(5).max(10000).default(50),
    check_in_opens_at: isoDatetimeSchema.nullable().optional(),
    check_in_closes_at: isoDatetimeSchema.nullable().optional(),
    peer_confirmation_enabled: z.boolean().default(false),
    confirmations_required: z.coerce.number().int().min(0).max(20).default(0),
    organizer_verification_enabled: z.boolean().default(true),
    qr_attendance_enabled: z.boolean().default(true),
    peer_confirmation_deadline: isoDatetimeSchema.nullable().optional(),
    required_verification_methods: z.array(z.string()).max(4).default([]),
    peer_selection_limit: z.coerce.number().int().min(1).max(20).default(5),
    peer_eligibility_statuses: z.array(z.string()).max(7).default([]),
  })
  .superRefine((data, ctx) => {
    const startsAt = parseUtcDate(data.starts_at);
    const endsAt = parseUtcDate(data.ends_at);
    if (startsAt && endsAt && endsAt <= startsAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'ends_at must be after starts_at',
        path: ['ends_at'],
      });
    }
    if (
      (data.location_type === 'physical' || data.location_type === 'hybrid') &&
      !data.venue
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'venue is required for physical or hybrid events',
        path: ['venue'],
      });
    }
    if (
      (data.location_type === 'online' || data.location_type === 'hybrid') &&
      !data.online_url
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'online_url is required for online or hybrid events',
        path: ['online_url'],
      });
    }
    if (
      data.geofence_enabled &&
      (!data.venue ||
        data.venue.latitude === null ||
        data.venue.latitude === undefined ||
        data.venue.longitude === null ||
        data.venue.longitude === undefined)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'geofencing requires venue coordinates',
        path: ['venue'],
      });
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
    if (data.check_in_opens_at && data.check_in_closes_at) {
      const opens = parseUtcDate(data.check_in_opens_at);
      const closes = parseUtcDate(data.check_in_closes_at);
      if (opens && closes && closes <= opens) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'check_in_closes_at must be after check_in_opens_at',
          path: ['check_in_closes_at'],
        });
      }
    }
  });

export const eventUpdateSchema = z.object({
  venue: venueInputSchema.nullable().optional(),
  title: z.string().min(3).max(200).optional(),
  description: z.string().min(10).max(10000).optional(),
  cover_image_url: httpUrlSchema.nullable().optional(),
  category: z.string().min(2).max(80).optional(),
  tags: z.array(z.string()).max(20).optional(),
  contact_email: z.string().email().nullable().optional(),
  starts_at: isoDatetimeSchema.optional(),
  ends_at: isoDatetimeSchema.optional(),
});

export const eventIdParamSchema = z.object({
  eventId: uuidSchema,
});

export const staffParamsSchema = z.object({
  eventId: uuidSchema,
  staffId: uuidSchema,
});

export const staffAssignSchema = z
  .object({
    user_id: uuidSchema,
    role: z
      .enum(['manager', 'check_in', 'ticket_validator', 'attendance_verifier'])
      .default('attendance_verifier'),
  })
  .strict();

export const localMediaQuerySchema = z.object({
  key: z.string().min(1),
  expires: z.coerce.number().int(),
  signature: z.string().min(1),
});

export const categoriesQuerySchema = z.object({
  active_only: optionalBoolQuery.default(true),
});

export const nearbyQuerySchema = z.object({
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  radius_km: z.coerce.number().gt(0).max(500).default(25),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const bookmarksMineQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
});

export const listEventsQuerySchema = z.object({
  search: z.string().max(200).optional(),
  category: z.string().max(80).optional(),
  upcoming: optionalBoolQuery.default(true),
  city: z.string().max(120).optional(),
  price: z.enum(['free', 'paid']).optional(),
  sort: z.enum(['soonest', 'latest']).default('soonest'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

function getConfig(req) {
  return req.app?.locals?.env || defaultEnv;
}

function getDb(req) {
  return req.app.locals.db;
}

export async function localCover(req, res) {
  const config = getConfig(req);
  const { key, expires, signature } = req.validatedQuery || req.query;

  if (
    config.storageProvider !== 'local' ||
    expires < Math.floor(Date.now() / 1000) ||
    !timingSafeEqualStr(localSignature(key, expires, config), signature)
  ) {
    throw new HttpError(403, 'Media link expired or invalid');
  }

  const root = path.resolve(config.storageLocalRoot);
  const target = path.resolve(root, key);
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new HttpError(404, 'Media not found');
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw new HttpError(404, 'Media not found');
  }

  res.setHeader('Cache-Control', 'private, no-store');
  if (target.toLowerCase().endsWith('.pdf')) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Content-Disposition', 'attachment');
  }
  return res.sendFile(target);
}

export async function getNigeriaLocations(_req, res) {
  return res.json(nigeriaLocations());
}

export async function listEventCategories(req, res) {
  const db = getDb(req);
  const { active_only: activeOnly } = req.validatedQuery || req.query;

  const rows = activeOnly
    ? await db.query(
        `SELECT id, slug, name, is_active FROM event_categories WHERE is_active = 1 ORDER BY name ASC`
      )
    : await db.query(
        `SELECT id, slug, name, is_active FROM event_categories ORDER BY name ASC`
      );

  return res.json(
    rows.map((c) => ({
      id: String(c.id),
      slug: c.slug,
      name: c.name,
      is_active: Boolean(c.is_active),
    }))
  );
}

export async function getEventAnalytics(req, res) {
  const db = getDb(req);
  const result = await eventSummary(db, req.params.eventId, req.user);
  return res.json(result);
}

export async function uploadCoverImage(req, res) {
  const db = getDb(req);
  const config = getConfig(req);
  const event = await getEventForManagement(db, req.params.eventId, req.user);

  const file =
    req.file ||
    req.files?.upload?.[0] ||
    req.files?.file?.[0] ||
    null;

  const data = await validateImageUpload(file);
  const randomPrefix = crypto.randomUUID().replace(/-/g, '');
  const filename = safeUploadName(randomPrefix, file.originalname, file.mimetype);
  const key = eventCoverKey(event.community_id, event.id, filename);
  const storage = req.app?.locals?.objectStorage || getObjectStorage(config);
  const previousKey = managedCoverKey(
    event.cover_image_url,
    event.community_id,
    event.id,
    config
  );

  const stored = await storage.put(key, data, file.mimetype || 'application/octet-stream');

  try {
    await db.transaction(async (conn) => {
      await conn.execute(
        `UPDATE events SET cover_image_url = ?, updated_at = ? WHERE id = ?`,
        [stored.url, new Date(), event.id]
      );
      await audit(conn, {
        actorId: req.user.id,
        communityId: event.community_id,
        action: 'event.cover_image_updated',
        targetType: 'event',
        targetId: event.id,
        metadata: { cover_image_url: stored.url },
      });
    });
  } catch (err) {
    await storage.delete(key).catch(() => {});
    throw err;
  }

  if (previousKey) {
    await storage.delete(previousKey).catch(() => {});
  }

  const deliveryUrl = req.app?.locals?.objectStorage
    ? await storage.getUrl(key)
    : await coverDeliveryUrl(stored.url, event.community_id, event.id, config);
  return res.json({ cover_image_url: deliveryUrl });
}

export async function deleteCoverImage(req, res) {
  const db = getDb(req);
  const config = getConfig(req);
  const event = await getEventForManagement(db, req.params.eventId, req.user);
  const key = managedCoverKey(
    event.cover_image_url,
    event.community_id,
    event.id,
    config
  );

  await db.transaction(async (conn) => {
    await conn.execute(
      `UPDATE events SET cover_image_url = NULL, updated_at = ? WHERE id = ?`,
      [new Date(), event.id]
    );
    await audit(conn, {
      actorId: req.user.id,
      communityId: event.community_id,
      action: 'event.cover_image_removed',
      targetType: 'event',
      targetId: event.id,
    });
  });

  if (key) {
    const storage = req.app?.locals?.objectStorage || getObjectStorage(config);
    await storage.delete(key);
  }

  return res.status(204).send();
}

export async function listNearbyEvents(req, res) {
  const db = getDb(req);
  const { latitude, longitude, radius_km: radiusKm, limit } =
    req.validatedQuery || req.query;
  const rows = await nearbyEvents(db, {
    latitude,
    longitude,
    radiusKm,
    limit,
    user: req.user || null,
  });
  return res.json(rows);
}

export async function savedEvents(req, res) {
  const db = getDb(req);
  const { offset } = req.validatedQuery || req.query;
  const filters = eventDiscoveryFilters(req.user, 'e');

  const rows = await db.query(
    `SELECT e.id, e.title, e.starts_at
     FROM events e
     INNER JOIN event_bookmarks eb ON eb.event_id = e.id
     WHERE eb.user_id = ? AND ${filters.sql}
     ORDER BY eb.created_at DESC, e.id ASC
     LIMIT 100 OFFSET ?`,
    [req.user.id, ...filters.params, Number(offset)]
  );

  return res.json(
    rows.map((item) => ({
      id: String(item.id),
      title: item.title,
      starts_at: toIsoUtc(item.starts_at),
    }))
  );
}

export async function bookmarkEvent(req, res) {
  const db = getDb(req);
  await saveEvent(db, req.user, req.params.eventId, true);
  return res.status(204).send();
}

export async function bookmarkStatus(req, res) {
  const db = getDb(req);
  const row = await db.queryOne(
    `SELECT id FROM event_bookmarks WHERE user_id = ? AND event_id = ?`,
    [req.user.id, req.params.eventId]
  );
  return res.json({ saved: Boolean(row) });
}

export async function removeBookmark(req, res) {
  const db = getDb(req);
  await saveEvent(db, req.user, req.params.eventId, false);
  return res.status(204).send();
}

export async function myStaffEvents(req, res) {
  const db = getDb(req);
  const rows = await db.query(
    `SELECT e.id, e.title, e.community_id, es.role
     FROM events e
     INNER JOIN event_staff es ON es.event_id = e.id
     INNER JOIN communities c ON c.id = e.community_id
     INNER JOIN memberships m ON m.community_id = e.community_id AND m.user_id = ?
     WHERE es.user_id = ?
       AND es.is_active = 1
       AND m.status = 'active'
       AND e.deleted_at IS NULL
       AND e.is_suspended = 0
       AND c.is_active = 1
       AND c.deleted_at IS NULL
       AND c.lifecycle_status = 'active'
     ORDER BY e.starts_at DESC
     LIMIT 100`,
    [req.user.id, req.user.id]
  );

  return res.json(
    rows.map((row) => ({
      id: String(row.id),
      title: row.title,
      community_id: String(row.community_id),
      role: row.role,
    }))
  );
}

export async function listEvents(req, res) {
  const db = getDb(req);
  const config = getConfig(req);
  const q = req.validatedQuery || req.query;
  const rows = await discoverEvents(
    db,
    {
      search: q.search,
      category: q.category,
      upcoming: q.upcoming,
      limit: q.limit,
      offset: q.offset,
      city: q.city,
      price: q.price,
      sort: q.sort,
      user: req.user || null,
    },
    config
  );
  return res.json(rows);
}

export async function getEvent(req, res) {
  const db = getDb(req);
  const config = getConfig(req);
  const event = await getVisibleEvent(db, req.params.eventId, req.user || null, config);
  return res.json(event);
}

export async function createEventHandler(req, res) {
  const db = getDb(req);
  const config = getConfig(req);
  const created = await createEvent(db, req.body, req.user, config);
  return res.status(201).json(created);
}

export async function updateEventHandler(req, res) {
  const db = getDb(req);
  const config = getConfig(req);
  const updated = await updateEvent(db, req.params.eventId, req.body, req.user, config);
  return res.json(updated);
}

export async function publishEventHandler(req, res) {
  const db = getDb(req);
  const config = getConfig(req);
  const published = await publishEvent(db, req.params.eventId, req.user, true, config);
  return res.json(published);
}

export async function unpublishEventHandler(req, res) {
  const db = getDb(req);
  const config = getConfig(req);
  await publishEvent(db, req.params.eventId, req.user, false, config);
  return res.status(204).send();
}

export async function deleteEventHandler(req, res) {
  const db = getDb(req);
  await softDeleteEvent(db, req.params.eventId, req.user);
  return res.status(204).send();
}

export async function listEventStaff(req, res) {
  const db = getDb(req);
  const staff = await listStaff(db, req.params.eventId, req.user);
  return res.json(staff);
}

export async function assignEventStaff(req, res) {
  const db = getDb(req);
  const assigned = await assignStaff(
    db,
    req.params.eventId,
    req.user,
    req.body.user_id,
    req.body.role
  );
  return res.status(201).json(assigned);
}

export async function revokeEventStaff(req, res) {
  const db = getDb(req);
  const revoked = await revokeStaff(
    db,
    req.params.eventId,
    req.user,
    req.params.staffId
  );
  return res.json(revoked);
}

export default {
  localCover,
  getNigeriaLocations,
  listEventCategories,
  getEventAnalytics,
  uploadCoverImage,
  deleteCoverImage,
  listNearbyEvents,
  savedEvents,
  bookmarkEvent,
  bookmarkStatus,
  removeBookmark,
  myStaffEvents,
  listEvents,
  getEvent,
  createEventHandler,
  updateEventHandler,
  publishEventHandler,
  unpublishEventHandler,
  deleteEventHandler,
  listEventStaff,
  assignEventStaff,
  revokeEventStaff,
};
