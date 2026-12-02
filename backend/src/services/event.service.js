import crypto from 'node:crypto';
import { parseJsonColumn } from '../config/db.js';
import { env } from '../config/env.js';
import { getObjectStorage, managedCoverKey, coverDeliveryUrl } from '../integrations/storage/index.js';
import {
  MembershipRole,
  MembershipStatus,
  PlatformRole,
  requireCommunityRole,
  requireResourceOwnerOrSuperAdmin,
} from '../middleware/role.middleware.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { escapeLike } from '../utils/slug.js';
import { audit } from './audit.service.js';
import { requireAvailable, visibleContentSql } from './availability.service.js';
import { validateNigeriaLocation } from './geography.service.js';

export const EventStatus = Object.freeze({
  DRAFT: 'draft',
  PUBLISHED: 'published',
  CANCELLED: 'cancelled',
  COMPLETED: 'completed',
});

export const LocationType = Object.freeze({
  PHYSICAL: 'physical',
  ONLINE: 'online',
  HYBRID: 'hybrid',
});

export function makeSlug(value) {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'event';
}

export function asUtc(value) {
  return parseUtcDate(value);
}

export function eventDistanceKm(latitude, longitude, venue) {
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const phi1 = toRad(latitude);
  const phi2 = toRad(venue.latitude);
  const dphi = toRad(Number(venue.latitude) - Number(latitude));
  const dlambda = toRad(Number(venue.longitude) - Number(longitude));
  const value =
    Math.sin(dphi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlambda / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(value));
}

export async function uniqueSlug(db, title) {
  const base = makeSlug(title);
  let candidate = base;
  let counter = 2;
  while (await db.queryOne(`SELECT id FROM events WHERE slug = ?`, [candidate])) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  return candidate;
}

export async function validateCategory(db, category) {
  const normalized = makeSlug(category);
  const configured = await db.queryOne(
    `SELECT id FROM event_categories WHERE slug = ? AND is_active = 1`,
    [normalized]
  );
  if (!configured) {
    throw new HttpError(422, 'Unknown or inactive event category');
  }
  return normalized;
}

export function eventAudienceFilter(user, eventAlias = 'events') {
  const prefix = eventAlias ? `${eventAlias}.` : '';
  const publicCommunity = `${prefix}community_id IN (SELECT id FROM communities WHERE is_public = 1)`;
  if (!user) {
    return {
      sql: publicCommunity,
      params: [],
    };
  }
  return {
    sql: `(${publicCommunity} OR ${prefix}community_id IN (SELECT community_id FROM memberships WHERE user_id = ? AND status = ?))`,
    params: [user.id, MembershipStatus.ACTIVE],
  };
}

export function eventDiscoveryFilters(user, eventAlias = 'events') {
  const prefix = eventAlias ? `${eventAlias}.` : '';
  const audience = eventAudienceFilter(user, eventAlias);
  return {
    sql: `(${visibleContentSql(eventAlias)} AND ${prefix}status = ? AND ${prefix}deleted_at IS NULL AND ${audience.sql})`,
    params: [EventStatus.PUBLISHED, ...audience.params],
  };
}

export function formatVenue(row) {
  if (!row || !row.id) return null;
  return {
    id: String(row.id),
    name: row.name,
    address: row.address,
    city: row.city ?? null,
    region: row.region ?? null,
    lga: row.lga ?? null,
    country_code: row.country_code,
    latitude:
      row.latitude !== null && row.latitude !== undefined ? String(row.latitude) : null,
    longitude:
      row.longitude !== null && row.longitude !== undefined ? String(row.longitude) : null,
  };
}

function extractJoinedVenue(row) {
  if (!row || !row.venue_id || !row.v_id) return null;
  return formatVenue({
    id: row.v_id,
    name: row.v_name,
    address: row.v_address,
    city: row.v_city,
    region: row.v_region,
    lga: row.v_lga,
    country_code: row.v_country_code,
    latitude: row.v_latitude,
    longitude: row.v_longitude,
  });
}

export async function formatEventResponse(row, config = env, explicitVenue = undefined) {
  if (!row) return null;
  const venue =
    explicitVenue !== undefined
      ? explicitVenue
      : row.venue !== undefined
        ? formatVenue(row.venue)
        : extractJoinedVenue(row);

  const deliveredCover = await coverDeliveryUrl(
    row.cover_image_url,
    row.community_id,
    row.id,
    config
  );

  return {
    id: String(row.id),
    community_id: String(row.community_id),
    organizer_id: String(row.organizer_id),
    title: row.title,
    slug: row.slug,
    description: row.description,
    cover_image_url: deliveredCover,
    category: row.category,
    tags: parseJsonColumn(row.tags, []),
    contact_email: row.contact_email ?? null,
    starts_at: toIsoUtc(row.starts_at),
    ends_at: toIsoUtc(row.ends_at),
    timezone: row.timezone || 'Africa/Lagos',
    location_type: row.location_type,
    online_url: row.online_url ?? null,
    status: row.status,
    published_at: toIsoUtc(row.published_at),
    venue,
    geofence_enabled: Boolean(row.geofence_enabled),
    geofence_radius_meters:
      row.geofence_radius_meters !== null && row.geofence_radius_meters !== undefined
        ? Number(row.geofence_radius_meters)
        : null,
    geofence_max_accuracy_meters:
      row.geofence_max_accuracy_meters !== null &&
      row.geofence_max_accuracy_meters !== undefined
        ? Number(row.geofence_max_accuracy_meters)
        : 50,
    peer_confirmation_enabled: Boolean(row.peer_confirmation_enabled),
    organizer_verification_enabled: Boolean(row.organizer_verification_enabled),
    required_verification_methods: parseJsonColumn(row.required_verification_methods, []),
  };
}

const EVENT_WITH_VENUE_SELECT = `
  SELECT e.*,
         v.id AS v_id, v.name AS v_name, v.address AS v_address, v.city AS v_city,
         v.region AS v_region, v.lga AS v_lga, v.country_code AS v_country_code,
         v.latitude AS v_latitude, v.longitude AS v_longitude
  FROM events e
  LEFT JOIN venues v ON v.id = e.venue_id
`;

export async function getEventWithVenue(db, eventId) {
  const row = await db.queryOne(`${EVENT_WITH_VENUE_SELECT} WHERE e.id = ?`, [eventId]);
  if (!row) return null;
  row.venue = extractJoinedVenue(row);
  return row;
}

async function authorizeEventManagement(db, event, user) {
  if (user.role !== PlatformRole.SUPER_ADMIN) {
    const membership = await requireCommunityRole(
      db,
      event.community_id,
      user,
      MembershipRole.ORGANIZER
    );
    if (membership.role !== MembershipRole.ADMIN) {
      requireResourceOwnerOrSuperAdmin(event.organizer_id, user);
    }
  }
}

export async function getEventForManagement(db, eventId, user, { includeDeleted = false } = {}) {
  const event = await getEventWithVenue(db, eventId);
  if (includeDeleted && event && event.deleted_at !== null && event.deleted_at !== undefined) {
    await authorizeEventManagement(db, event, user);
    return event;
  }
  await requireAvailable(db, event);
  await authorizeEventManagement(db, event, user);
  return event;
}

export async function getVisibleEvent(db, eventId, viewer = null, config = env) {
  const filters = eventDiscoveryFilters(viewer, 'e');
  const row = await db.queryOne(
    `${EVENT_WITH_VENUE_SELECT} WHERE e.id = ? AND ${filters.sql}`,
    [eventId, ...filters.params]
  );
  if (!row) {
    throw new HttpError(404, 'Event not found');
  }
  return formatEventResponse(row, config);
}

export async function createEvent(db, payload, user, config = env) {
  await requireCommunityRole(db, payload.community_id, user, MembershipRole.ORGANIZER);
  const category = await validateCategory(db, payload.category);
  const slug = await uniqueSlug(db, payload.title);

  if (payload.venue) {
    validateNigeriaLocation(
      payload.venue.region,
      payload.venue.lga,
      payload.venue.country_code || 'NG'
    );
  }

  const eventId = crypto.randomUUID();
  const venueId = payload.venue ? crypto.randomUUID() : null;
  const now = new Date();

  await db.transaction(async (conn) => {
    if (payload.venue) {
      await conn.execute(
        `INSERT INTO venues
           (id, name, address, city, region, lga, country_code, latitude, longitude, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          venueId,
          payload.venue.name,
          payload.venue.address,
          payload.venue.city ?? null,
          payload.venue.region ?? null,
          payload.venue.lga ?? null,
          (payload.venue.country_code || 'NG').toUpperCase(),
          payload.venue.latitude ?? null,
          payload.venue.longitude ?? null,
          now,
          now,
        ]
      );
    }

    await conn.execute(
      `INSERT INTO events
         (id, community_id, organizer_id, venue_id, title, slug, description, cover_image_url,
          category, tags, contact_email, starts_at, ends_at, timezone, location_type, online_url,
          status, published_at, geofence_enabled, geofence_radius_meters, geofence_max_accuracy_meters,
          check_in_opens_at, check_in_closes_at, self_check_in_enabled, self_checkout_enabled,
          checkout_opens_at, peer_confirmation_enabled, confirmations_required,
          organizer_verification_enabled, qr_attendance_enabled, peer_confirmation_deadline,
          required_verification_methods, peer_selection_limit, peer_eligibility_statuses,
          is_suspended, deleted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', NULL, ?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      [
        eventId,
        payload.community_id,
        user.id,
        venueId,
        payload.title,
        slug,
        payload.description,
        payload.cover_image_url ? String(payload.cover_image_url) : null,
        category,
        JSON.stringify(payload.tags || []),
        payload.contact_email ? String(payload.contact_email) : null,
        parseUtcDate(payload.starts_at),
        parseUtcDate(payload.ends_at),
        payload.timezone || 'Africa/Lagos',
        payload.location_type,
        payload.online_url ? String(payload.online_url) : null,
        Boolean(payload.geofence_enabled),
        payload.geofence_radius_meters ?? null,
        payload.geofence_max_accuracy_meters ?? 50,
        payload.check_in_opens_at ? parseUtcDate(payload.check_in_opens_at) : null,
        payload.check_in_closes_at ? parseUtcDate(payload.check_in_closes_at) : null,
        Boolean(payload.peer_confirmation_enabled),
        payload.confirmations_required ?? 0,
        payload.organizer_verification_enabled !== undefined
          ? Boolean(payload.organizer_verification_enabled)
          : true,
        payload.qr_attendance_enabled !== undefined
          ? Boolean(payload.qr_attendance_enabled)
          : true,
        payload.peer_confirmation_deadline
          ? parseUtcDate(payload.peer_confirmation_deadline)
          : null,
        JSON.stringify(payload.required_verification_methods || []),
        payload.peer_selection_limit ?? 5,
        JSON.stringify(payload.peer_eligibility_statuses || []),
        now,
        now,
      ]
    );

    await audit(conn, {
      actorId: user.id,
      communityId: payload.community_id,
      action: 'event.created',
      targetType: 'event',
      targetId: eventId,
      metadata: { title: payload.title },
    });
  });

  const created = await getEventWithVenue(db, eventId);
  return formatEventResponse(created, config);
}

export async function softDeleteEvent(db, eventId, user) {
  const event = await getEventForManagement(db, eventId, user, { includeDeleted: true });
  if (event.deleted_at !== null && event.deleted_at !== undefined) {
    throw new HttpError(409, 'Event is already deleted');
  }
  const now = new Date();
  await db.transaction(async (conn) => {
    await conn.execute(
      `UPDATE events SET deleted_at = ?, status = ?, updated_at = ? WHERE id = ?`,
      [now, EventStatus.CANCELLED, now, event.id]
    );
    await audit(conn, {
      actorId: user.id,
      communityId: event.community_id,
      action: 'event.deleted',
      targetType: 'event',
      targetId: event.id,
    });
  });
}

export async function updateEvent(db, eventId, payload, user, config = env) {
  const event = await getEventForManagement(db, eventId, user);
  if (event.status !== EventStatus.DRAFT && event.status !== EventStatus.PUBLISHED) {
    throw new HttpError(409, 'Event can no longer be edited');
  }

  const oldCoverKey = managedCoverKey(
    event.cover_image_url,
    event.community_id,
    event.id,
    config
  );

  const updates = [];
  const updateParams = [];
  const changedFields = [];

  if (payload.title !== undefined) {
    updates.push('title = ?');
    updateParams.push(payload.title);
    changedFields.push('title');
  }
  if (payload.description !== undefined) {
    updates.push('description = ?');
    updateParams.push(payload.description);
    changedFields.push('description');
  }
  if (payload.cover_image_url !== undefined) {
    updates.push('cover_image_url = ?');
    updateParams.push(payload.cover_image_url ? String(payload.cover_image_url) : null);
    changedFields.push('cover_image_url');
  }
  if (payload.category !== undefined) {
    const validatedCategory = await validateCategory(db, payload.category);
    updates.push('category = ?');
    updateParams.push(validatedCategory);
    changedFields.push('category');
  }
  if (payload.tags !== undefined) {
    updates.push('tags = ?');
    updateParams.push(JSON.stringify(payload.tags));
    changedFields.push('tags');
  }
  if (payload.contact_email !== undefined) {
    updates.push('contact_email = ?');
    updateParams.push(payload.contact_email ? String(payload.contact_email) : null);
    changedFields.push('contact_email');
  }

  const nextStartsAt =
    payload.starts_at !== undefined ? parseUtcDate(payload.starts_at) : parseUtcDate(event.starts_at);
  const nextEndsAt =
    payload.ends_at !== undefined ? parseUtcDate(payload.ends_at) : parseUtcDate(event.ends_at);
  if (nextEndsAt <= nextStartsAt) {
    throw new HttpError(422, 'ends_at must be after starts_at');
  }
  if (payload.starts_at !== undefined) {
    updates.push('starts_at = ?');
    updateParams.push(nextStartsAt);
    changedFields.push('starts_at');
  }
  if (payload.ends_at !== undefined) {
    updates.push('ends_at = ?');
    updateParams.push(nextEndsAt);
    changedFields.push('ends_at');
  }

  if (payload.venue !== undefined && payload.venue !== null) {
    if (!event.venue_id) {
      throw new HttpError(422, 'Only an existing physical venue can be edited here');
    }
    if (
      Boolean(event.geofence_enabled) &&
      (payload.venue.latitude === null ||
        payload.venue.latitude === undefined ||
        payload.venue.longitude === null ||
        payload.venue.longitude === undefined)
    ) {
      throw new HttpError(422, 'Enabled geofencing requires venue coordinates');
    }
    validateNigeriaLocation(
      payload.venue.region,
      payload.venue.lga,
      payload.venue.country_code || 'NG'
    );
    changedFields.push('venue');
  }

  const now = new Date();
  await db.transaction(async (conn) => {
    if (payload.venue !== undefined && payload.venue !== null) {
      await conn.execute(
        `UPDATE venues
         SET name = ?, address = ?, city = ?, region = ?, lga = ?, country_code = ?,
             latitude = ?, longitude = ?, updated_at = ?
         WHERE id = ?`,
        [
          payload.venue.name,
          payload.venue.address,
          payload.venue.city ?? null,
          payload.venue.region ?? null,
          payload.venue.lga ?? null,
          (payload.venue.country_code || 'NG').toUpperCase(),
          payload.venue.latitude ?? null,
          payload.venue.longitude ?? null,
          now,
          event.venue_id,
        ]
      );
    }

    if (updates.length > 0) {
      updates.push('updated_at = ?');
      updateParams.push(now, event.id);
      await conn.execute(
        `UPDATE events SET ${updates.join(', ')} WHERE id = ?`,
        updateParams
      );
    }

    await audit(conn, {
      actorId: user.id,
      communityId: event.community_id,
      action: 'event.updated',
      targetType: 'event',
      targetId: event.id,
      metadata: { fields: changedFields.sort() },
    });
  });

  const updated = await getEventWithVenue(db, event.id);
  if (
    payload.cover_image_url !== undefined &&
    oldCoverKey &&
    managedCoverKey(updated.cover_image_url, updated.community_id, updated.id, config) !==
      oldCoverKey
  ) {
    await getObjectStorage(config).delete(oldCoverKey);
  }

  return formatEventResponse(updated, config);
}

export async function publishEvent(db, eventId, user, publish, config = env) {
  const event = await getEventForManagement(db, eventId, user);
  const now = new Date();

  if (publish) {
    if (asUtc(event.ends_at) <= now) {
      throw new HttpError(409, 'Past events cannot be published');
    }
    if (
      (event.location_type === LocationType.PHYSICAL ||
        event.location_type === LocationType.HYBRID) &&
      !event.venue_id
    ) {
      throw new HttpError(409, 'Venue is required before publishing');
    }
    await db.transaction(async (conn) => {
      await conn.execute(
        `UPDATE events SET status = ?, published_at = ?, updated_at = ? WHERE id = ?`,
        [EventStatus.PUBLISHED, now, now, event.id]
      );
      await audit(conn, {
        actorId: user.id,
        communityId: event.community_id,
        action: 'event.published',
        targetType: 'event',
        targetId: event.id,
      });
    });
  } else {
    if (event.status !== EventStatus.PUBLISHED) {
      throw new HttpError(409, 'Only published events can be unpublished');
    }
    await db.transaction(async (conn) => {
      await conn.execute(
        `UPDATE events SET status = ?, published_at = NULL, updated_at = ? WHERE id = ?`,
        [EventStatus.DRAFT, now, event.id]
      );
      await audit(conn, {
        actorId: user.id,
        communityId: event.community_id,
        action: 'event.unpublished',
        targetType: 'event',
        targetId: event.id,
      });
    });
  }

  const refreshed = await getEventWithVenue(db, event.id);
  return formatEventResponse(refreshed, config);
}

export async function discoverEvents(
  db,
  {
    search = null,
    category = null,
    upcoming = true,
    limit = 20,
    offset = 0,
    city = null,
    price = null,
    sort = 'soonest',
    user = null,
  } = {},
  config = env
) {
  const filters = eventDiscoveryFilters(user, 'e');
  const whereClauses = [filters.sql];
  const params = [...filters.params];

  if (search) {
    const pattern = `%${escapeLike(search.trim().toLowerCase())}%`;
    whereClauses.push(
      `(LOWER(e.title) LIKE ? ESCAPE '!' OR LOWER(e.description) LIKE ? ESCAPE '!')`
    );
    params.push(pattern, pattern);
  }
  if (category) {
    whereClauses.push(`e.category = ?`);
    params.push(makeSlug(category));
  }
  if (upcoming) {
    whereClauses.push(`e.ends_at >= ?`);
    params.push(new Date());
  }
  if (city) {
    whereClauses.push(`LOWER(v.city) = LOWER(?)`);
    params.push(city);
  }
  if (price === 'free') {
    whereClauses.push(
      `NOT EXISTS (SELECT 1 FROM ticket_types tt WHERE tt.event_id = e.id AND tt.price > 0)`
    );
  } else if (price === 'paid') {
    whereClauses.push(
      `EXISTS (SELECT 1 FROM ticket_types tt WHERE tt.event_id = e.id AND tt.price > 0)`
    );
  }

  const orderSql = sort === 'latest' ? `e.starts_at DESC` : `e.starts_at ASC`;
  const joinType = city ? 'INNER JOIN' : 'LEFT JOIN';

  const rows = await db.query(
    `SELECT e.*,
            v.id AS v_id, v.name AS v_name, v.address AS v_address, v.city AS v_city,
            v.region AS v_region, v.lga AS v_lga, v.country_code AS v_country_code,
            v.latitude AS v_latitude, v.longitude AS v_longitude
     FROM events e
     ${joinType} venues v ON v.id = e.venue_id
     WHERE ${whereClauses.join(' AND ')}
     ORDER BY ${orderSql}
     LIMIT ? OFFSET ?`,
    [...params, Number(limit), Number(offset)]
  );

  return Promise.all(rows.map((row) => formatEventResponse(row, config)));
}

export async function nearbyEvents(
  db,
  { latitude, longitude, radiusKm = 25, limit = 20, user = null } = {}
) {
  const filters = eventDiscoveryFilters(user, 'e');
  const rows = await db.query(
    `SELECT e.*,
            v.id AS v_id, v.name AS v_name, v.address AS v_address, v.city AS v_city,
            v.region AS v_region, v.lga AS v_lga, v.country_code AS v_country_code,
            v.latitude AS v_latitude, v.longitude AS v_longitude
     FROM events e
     INNER JOIN venues v ON v.id = e.venue_id
     WHERE ${filters.sql}
       AND v.latitude IS NOT NULL
       AND v.longitude IS NOT NULL
       AND e.ends_at >= ?
     LIMIT 500`,
    [...filters.params, new Date()]
  );

  const results = [];
  for (const row of rows) {
    const distance = eventDistanceKm(latitude, longitude, {
      latitude: row.v_latitude,
      longitude: row.v_longitude,
    });
    if (distance <= Number(radiusKm)) {
      results.push({
        event: row,
        venue: { name: row.v_name, city: row.v_city ?? null },
        distance_km: Math.round(distance * 1000) / 1000,
      });
    }
  }

  results.sort((a, b) => a.distance_km - b.distance_km);
  return results.slice(0, Number(limit)).map((item) => ({
    id: String(item.event.id),
    title: item.event.title,
    starts_at: toIsoUtc(item.event.starts_at),
    venue: item.venue,
    distance_km: item.distance_km,
  }));
}

export default {
  EventStatus,
  LocationType,
  makeSlug,
  asUtc,
  eventDistanceKm,
  uniqueSlug,
  validateCategory,
  eventAudienceFilter,
  eventDiscoveryFilters,
  formatVenue,
  formatEventResponse,
  getEventWithVenue,
  getEventForManagement,
  getVisibleEvent,
  createEvent,
  softDeleteEvent,
  updateEvent,
  publishEvent,
  discoverEvents,
  nearbyEvents,
};
