import crypto from 'node:crypto';
import {
  EventStaffRole,
  MembershipStatus,
  requireEventOwnershipAuthority,
} from '../middleware/role.middleware.js';
import { toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.service.js';

const VALID_STAFF_ROLES = new Set(Object.values(EventStaffRole));

async function loadEvent(db, eventId) {
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [eventId]);
  if (!event || (event.deleted_at !== null && event.deleted_at !== undefined)) {
    throw new HttpError(404, 'Event not found');
  }
  const community = await db.queryOne(
    `SELECT id, is_active, deleted_at FROM communities WHERE id = ?`,
    [event.community_id]
  );
  if (
    Boolean(event.is_suspended) ||
    !community ||
    !community.is_active ||
    (community.deleted_at !== null && community.deleted_at !== undefined)
  ) {
    throw new HttpError(403, 'This content or community is suspended');
  }
  return event;
}

function staffPayload(item, profile) {
  return {
    id: String(item.id),
    event_id: String(item.event_id),
    user_id: String(item.user_id),
    role: item.role,
    is_active: Boolean(item.is_active),
    display_name: profile ? profile.display_name : 'Community member',
    username: profile ? profile.username : null,
    created_at: toIsoUtc(item.created_at),
  };
}

async function eligibleMember(db, event, userId) {
  const target = await db.queryOne(`SELECT id, is_active FROM users WHERE id = ?`, [userId]);
  if (!target || !target.is_active) {
    throw new HttpError(404, 'Community member not found');
  }
  const membership = await db.queryOne(
    `SELECT * FROM memberships
     WHERE community_id = ? AND user_id = ? AND status = ?`,
    [event.community_id, userId, MembershipStatus.ACTIVE]
  );
  if (!membership) {
    throw new HttpError(404, 'Community member not found');
  }
  return membership;
}

export async function listStaff(db, eventId, actor) {
  const event = await loadEvent(db, eventId);
  await requireEventOwnershipAuthority(db, event, actor);

  const rows = await db.query(
    `SELECT es.id, es.event_id, es.user_id, es.role, es.is_active, es.created_at,
            p.display_name, p.username
     FROM event_staff es
     LEFT JOIN profiles p ON p.user_id = es.user_id
     WHERE es.event_id = ?
     ORDER BY es.created_at ASC, es.id ASC`,
    [event.id]
  );

  return rows.map((row) =>
    staffPayload(row, row.display_name ? { display_name: row.display_name, username: row.username } : null)
  );
}

export async function assignStaff(db, eventId, actor, userId, role) {
  const event = await loadEvent(db, eventId);
  await requireEventOwnershipAuthority(db, event, actor);

  if (!VALID_STAFF_ROLES.has(role)) {
    throw new HttpError(422, 'Unknown event staff role');
  }

  const membership = await eligibleMember(db, event, userId);

  const existing = await db.queryOne(
    `SELECT * FROM event_staff WHERE event_id = ? AND user_id = ?`,
    [event.id, membership.user_id]
  );

  const profile = await db.queryOne(
    `SELECT display_name, username FROM profiles WHERE user_id = ?`,
    [membership.user_id]
  );

  if (existing && existing.role === role && Boolean(existing.is_active)) {
    return staffPayload(existing, profile);
  }

  const now = new Date();
  let item;
  let action;

  if (!existing) {
    const id = crypto.randomUUID();
    await db.execute(
      `INSERT INTO event_staff (id, event_id, user_id, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [id, event.id, membership.user_id, role, now, now]
    );
    item = {
      id,
      event_id: event.id,
      user_id: membership.user_id,
      role,
      is_active: 1,
      created_at: now,
    };
    action = 'event.staff.assigned';
  } else {
    await db.execute(
      `UPDATE event_staff SET role = ?, is_active = 1, updated_at = ? WHERE id = ?`,
      [role, now, existing.id]
    );
    item = {
      ...existing,
      role,
      is_active: 1,
    };
    action = 'event.staff.updated';
  }

  await audit(db, {
    actorId: actor.id,
    communityId: event.community_id,
    action,
    targetType: 'event_staff',
    targetId: item.id,
    metadata: {
      event_id: String(event.id),
      user_id: String(item.user_id),
      role,
    },
  });

  return staffPayload(item, profile);
}

export async function revokeStaff(db, eventId, actor, staffId) {
  const event = await loadEvent(db, eventId);
  await requireEventOwnershipAuthority(db, event, actor);

  const item = await db.queryOne(`SELECT * FROM event_staff WHERE id = ?`, [staffId]);
  if (!item || item.event_id !== event.id) {
    throw new HttpError(404, 'Event staff assignment not found');
  }

  const profile = await db.queryOne(
    `SELECT display_name, username FROM profiles WHERE user_id = ?`,
    [item.user_id]
  );

  if (!Boolean(item.is_active)) {
    return staffPayload(item, profile);
  }

  const now = new Date();
  await db.execute(
    `UPDATE event_staff SET is_active = 0, updated_at = ? WHERE id = ?`,
    [now, item.id]
  );

  await audit(db, {
    actorId: actor.id,
    communityId: event.community_id,
    action: 'event.staff.revoked',
    targetType: 'event_staff',
    targetId: item.id,
    metadata: {
      event_id: String(event.id),
      user_id: String(item.user_id),
      role: item.role,
    },
  });

  return staffPayload({ ...item, is_active: 0 }, profile);
}

export default {
  listStaff,
  assignStaff,
  revokeStaff,
};
