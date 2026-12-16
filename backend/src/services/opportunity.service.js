import crypto from 'node:crypto';
import { MembershipStatus, requireCommunityRole } from '../middleware/role.middleware.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { verifyActivityInTx } from './activity.service.js';
import { audit } from './audit.service.js';
import { requireAvailable, visibleContentSql } from './availability.service.js';
import { notify } from './notification.service.js';

export function serializeOpportunity(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    community_id: String(row.community_id),
    created_by_id: String(row.created_by_id),
    title: row.title,
    description: row.description,
    activity_type: row.activity_type,
    dimension: row.dimension,
    starts_at: toIsoUtc(row.starts_at),
    ends_at: toIsoUtc(row.ends_at),
    location: row.location ?? null,
    capacity: row.capacity !== null && row.capacity !== undefined ? Number(row.capacity) : null,
    members_only: Boolean(row.members_only),
    status: row.status,
  };
}

export function serializeRegistration(row) {
  if (!row) return null;
  const serialized = {
    id: String(row.id),
    opportunity_id: String(row.opportunity_id),
    participant_id: String(row.participant_id),
    status: row.status,
  };
  if (row.display_name !== undefined) {
    serialized.display_name = row.display_name || null;
  }
  if (row.username !== undefined) {
    serialized.username = row.username || null;
  }
  return serialized;
}

export async function getAvailableOpportunity(db, opportunityId) {
  const item = await db.queryOne(`SELECT * FROM activity_opportunities WHERE id = ?`, [
    opportunityId,
  ]);
  await requireAvailable(db, item);
  if (!item || item.deleted_at !== null) {
    throw new HttpError(404, 'Opportunity not found');
  }
  return item;
}

export async function createOpportunity(db, communityId, user, values) {
  await requireCommunityRole(db, communityId, user, 'admin');
  const startsAt = parseUtcDate(values.starts_at);
  const endsAt = parseUtcDate(values.ends_at);
  if (!startsAt || !endsAt || endsAt.getTime() <= startsAt.getTime()) {
    throw new HttpError(422, 'ends_at must be after starts_at');
  }

  const id = crypto.randomUUID();
  const now = new Date();
  await db.execute(
    `INSERT INTO activity_opportunities
       (id, community_id, created_by_id, title, description, activity_type, dimension,
        starts_at, ends_at, location, capacity, members_only, status, is_suspended,
        deleted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 0, NULL, ?, ?)`,
    [
      id,
      communityId,
      user.id,
      values.title,
      values.description,
      values.activity_type,
      values.dimension,
      startsAt,
      endsAt,
      values.location ?? null,
      values.capacity ?? null,
      values.members_only !== undefined ? Boolean(values.members_only) : true,
      now,
      now,
    ]
  );

  await audit(db, {
    actorId: user.id,
    communityId,
    action: 'activity_opportunity.created',
    targetType: 'activity_opportunity',
    targetId: id,
    metadata: { title: values.title },
  });

  const created = await db.queryOne(`SELECT * FROM activity_opportunities WHERE id = ?`, [id]);
  return serializeOpportunity(created);
}

export async function publishOpportunity(db, opportunityId, user) {
  const item = await getAvailableOpportunity(db, opportunityId);
  await requireCommunityRole(db, item.community_id, user, 'admin');
  if (item.status !== 'draft') {
    throw new HttpError(409, 'Only draft opportunities can be published');
  }
  const endsAt = parseUtcDate(item.ends_at);
  if (!endsAt || endsAt.getTime() <= Date.now()) {
    throw new HttpError(409, 'Past opportunities cannot be published');
  }

  await db.execute(
    `UPDATE activity_opportunities SET status = 'published', updated_at = ? WHERE id = ?`,
    [new Date(), item.id]
  );

  await audit(db, {
    actorId: user.id,
    communityId: item.community_id,
    action: 'activity_opportunity.published',
    targetType: 'activity_opportunity',
    targetId: item.id,
  });

  const updated = await db.queryOne(`SELECT * FROM activity_opportunities WHERE id = ?`, [
    item.id,
  ]);
  return serializeOpportunity(updated);
}

export async function updateOpportunity(db, opportunityId, user, values) {
  const item = await getAvailableOpportunity(db, opportunityId);
  await requireCommunityRole(db, item.community_id, user, 'admin');
  if (item.status !== 'draft') {
    throw new HttpError(409, 'Only draft opportunities can be edited');
  }

  const allowed = ['title', 'description', 'location', 'capacity'];
  const updates = {};
  for (const key of allowed) {
    if (values[key] !== undefined && values[key] !== null) {
      updates[key] = values[key];
    }
  }
  const keys = Object.keys(updates);
  if (keys.length > 0) {
    const setSql = keys.map((k) => `${k} = ?`).join(', ');
    await db.execute(
      `UPDATE activity_opportunities SET ${setSql}, updated_at = ? WHERE id = ?`,
      [...keys.map((k) => updates[k]), new Date(), item.id]
    );
  }

  await audit(db, {
    actorId: user.id,
    communityId: item.community_id,
    action: 'activity_opportunity.updated',
    targetType: 'activity_opportunity',
    targetId: item.id,
    metadata: { fields: keys.sort() },
  });

  const updated = await db.queryOne(`SELECT * FROM activity_opportunities WHERE id = ?`, [
    item.id,
  ]);
  return serializeOpportunity(updated);
}

export async function listOpportunities(
  db,
  user,
  { communityId = null, management = false, offset = 0, limit = 100 } = {}
) {
  if (management) {
    if (!communityId) {
      throw new HttpError(422, 'community_id is required');
    }
    await requireCommunityRole(db, communityId, user, 'admin');
    const rows = await db.query(
      `SELECT * FROM activity_opportunities
       WHERE community_id = ? AND deleted_at IS NULL
       ORDER BY starts_at ASC, id ASC
       LIMIT ? OFFSET ?`,
      [communityId, limit, offset]
    );
    return rows.map(serializeOpportunity);
  }

  const now = new Date();
  let sql = `
    SELECT ao.*
    FROM activity_opportunities ao
    LEFT JOIN memberships m
      ON m.community_id = ao.community_id
     AND m.user_id = ?
     AND m.status = ?
    WHERE ao.status = 'published'
      AND ${visibleContentSql('ao')}
      AND ao.deleted_at IS NULL
      AND ao.ends_at >= ?
      AND (ao.members_only = 0 OR m.id IS NOT NULL)
  `;
  const params = [user.id, MembershipStatus.ACTIVE, now];
  if (communityId) {
    sql += ` AND ao.community_id = ?`;
    params.push(communityId);
  }
  sql += ` ORDER BY ao.starts_at ASC, ao.id ASC LIMIT ? OFFSET ?`;
  params.push(limit, offset);

  const rows = await db.query(sql, params);
  return rows.map(serializeOpportunity);
}

export async function getOpportunity(db, opportunityId, user) {
  const now = new Date();
  const row = await db.queryOne(
    `SELECT ao.*
     FROM activity_opportunities ao
     LEFT JOIN memberships m
       ON m.community_id = ao.community_id
      AND m.user_id = ?
      AND m.status = ?
     WHERE ao.id = ?
       AND ao.status = 'published'
       AND ${visibleContentSql('ao')}
       AND ao.deleted_at IS NULL
       AND ao.ends_at >= ?
       AND (ao.members_only = 0 OR m.id IS NOT NULL)`,
    [user.id, MembershipStatus.ACTIVE, opportunityId, now]
  );
  if (!row) {
    throw new HttpError(404, 'Opportunity not found');
  }
  return serializeOpportunity(row);
}

export async function joinOpportunity(db, opportunityId, user) {
  const item = await getAvailableOpportunity(db, opportunityId);
  const endsAt = parseUtcDate(item.ends_at);
  if (item.status !== 'published' || !endsAt || endsAt.getTime() < Date.now()) {
    throw new HttpError(409, 'Opportunity is not open for registration');
  }
  if (item.members_only) {
    await requireCommunityRole(db, item.community_id, user);
  }

  const regId = crypto.randomUUID();
  const now = new Date();
  await db.transaction(async (conn) => {
    const existing = await conn.queryOne(
      `SELECT id FROM opportunity_registrations WHERE opportunity_id = ? AND participant_id = ?`,
      [item.id, user.id]
    );
    if (existing) {
      throw new HttpError(409, 'Already registered for this opportunity');
    }

    if (item.capacity !== null && item.capacity !== undefined) {
      const cntRow = await conn.queryOne(
        `SELECT COUNT(*) AS cnt
         FROM opportunity_registrations
         WHERE opportunity_id = ? AND status = 'registered'`,
        [item.id]
      );
      if (Number(cntRow?.cnt || 0) >= Number(item.capacity)) {
        throw new HttpError(409, 'Opportunity is at capacity');
      }
    }

    await conn.execute(
      `INSERT INTO opportunity_registrations
         (id, opportunity_id, participant_id, status, completed_at, verified_at, verified_by_id,
          created_at, updated_at)
       VALUES (?, ?, ?, 'registered', NULL, NULL, NULL, ?, ?)`,
      [regId, item.id, user.id, now, now]
    );

    await audit(conn, {
      actorId: user.id,
      communityId: item.community_id,
      action: 'activity_opportunity.joined',
      targetType: 'opportunity_registration',
      targetId: regId,
      metadata: { opportunity_id: String(item.id) },
    });

    await notify(conn, {
      userId: user.id,
      notificationType: 'opportunity_registered',
      title: 'Opportunity registration confirmed',
      message: `You registered for ${item.title}.`,
      payload: { opportunity_id: String(item.id) },
      communityId: item.community_id,
      deduplicationKey: `opportunity:${item.id}:participant:${user.id}:registered`,
    });
  });

  const reg = await db.queryOne(`SELECT * FROM opportunity_registrations WHERE id = ?`, [regId]);
  return serializeRegistration(reg);
}

export async function getParticipantRegistration(db, opportunityId, user) {
  await getAvailableOpportunity(db, opportunityId);
  const reg = await db.queryOne(
    `SELECT * FROM opportunity_registrations WHERE opportunity_id = ? AND participant_id = ?`,
    [opportunityId, user.id]
  );
  return reg ? serializeRegistration(reg) : null;
}

export async function completeOpportunity(db, opportunityId, user) {
  const item = await getAvailableOpportunity(db, opportunityId);
  let regId;

  await db.transaction(async (conn) => {
    const reg = await conn.queryOne(
      `SELECT * FROM opportunity_registrations
       WHERE opportunity_id = ? AND participant_id = ? FOR UPDATE`,
      [item.id, user.id]
    );
    if (!reg) {
      throw new HttpError(404, 'Registration not found');
    }
    if (reg.status !== 'registered') {
      throw new HttpError(409, 'Registration cannot be completed in its current state');
    }
    regId = reg.id;
    const now = new Date();
    await conn.execute(
      `UPDATE opportunity_registrations
       SET status = 'completed', completed_at = ?, updated_at = ?
       WHERE id = ?`,
      [now, now, reg.id]
    );

    await conn.execute(
      `INSERT INTO activities
         (id, submission_key, community_id, user_id, event_id, opportunity_id,
          activity_type, dimension, description, status, occurred_at, verified_by_id,
          created_at, updated_at)
       VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?, 'pending', ?, NULL, ?, ?)`,
      [
        crypto.randomUUID(),
        item.community_id,
        user.id,
        item.id,
        item.activity_type,
        item.dimension,
        item.description,
        now,
        now,
        now,
      ]
    );

    await audit(conn, {
      actorId: user.id,
      communityId: item.community_id,
      action: 'activity_opportunity.completed',
      targetType: 'opportunity_registration',
      targetId: reg.id,
      metadata: { opportunity_id: String(item.id) },
    });

    await notify(conn, {
      userId: user.id,
      notificationType: 'opportunity_completed',
      title: 'Opportunity marked complete',
      message: `Your participation in ${item.title} is awaiting verification.`,
      payload: { opportunity_id: String(item.id) },
      communityId: item.community_id,
      deduplicationKey: `opportunity:${item.id}:participant:${user.id}:completed`,
    });
  });

  const reg = await db.queryOne(`SELECT * FROM opportunity_registrations WHERE id = ?`, [regId]);
  return serializeRegistration(reg);
}

export async function verifyOpportunity(db, opportunityId, registrationId, user, approve) {
  const item = await getAvailableOpportunity(db, opportunityId);
  await requireCommunityRole(db, item.community_id, user, 'admin');

  await db.transaction(async (conn) => {
    const reg = await conn.queryOne(
      `SELECT * FROM opportunity_registrations
       WHERE id = ? AND opportunity_id = ? FOR UPDATE`,
      [registrationId, item.id]
    );
    if (!reg) {
      throw new HttpError(404, 'Registration not found');
    }
    if (reg.status !== 'completed') {
      throw new HttpError(409, 'Only completed registrations can be verified');
    }

    const now = new Date();
    await conn.execute(
      `UPDATE opportunity_registrations
       SET status = ?, verified_by_id = ?, verified_at = ?, updated_at = ?
       WHERE id = ?`,
      [approve ? 'verified' : 'rejected', user.id, now, now, reg.id]
    );

    const activity = await conn.queryOne(
      `SELECT id FROM activities
       WHERE opportunity_id = ? AND user_id = ? AND status = 'pending'
       ORDER BY created_at DESC
       LIMIT 1`,
      [item.id, reg.participant_id]
    );
    if (activity) {
      await verifyActivityInTx(conn, activity.id, user, approve);
    }

    await audit(conn, {
      actorId: user.id,
      communityId: item.community_id,
      action: approve ? 'activity_opportunity.verified' : 'activity_opportunity.rejected',
      targetType: 'activity_opportunity',
      targetId: item.id,
      metadata: { registration_id: String(reg.id) },
    });
  });

  const reg = await db.queryOne(`SELECT * FROM opportunity_registrations WHERE id = ?`, [
    registrationId,
  ]);
  return serializeRegistration(reg);
}

export async function listRegistrations(db, opportunityId, user) {
  const item = await getAvailableOpportunity(db, opportunityId);
  await requireCommunityRole(db, item.community_id, user, 'admin');
  const rows = await db.query(
    `SELECT r.*, p.display_name, p.username
     FROM opportunity_registrations r
     LEFT JOIN profiles p ON p.user_id = r.participant_id
     WHERE r.opportunity_id = ?
     ORDER BY r.created_at ASC`,
    [item.id]
  );
  return rows.map(serializeRegistration);
}
