import { getDb, parseJsonColumn } from '../config/db.js';
import { MembershipRole, MembershipStatus } from '../middleware/role.middleware.js';
import * as governance from '../services/governance.service.js';
import { toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { escapeLike } from '../utils/slug.js';

async function loadIdentity(db, userId) {
  const user = await db.queryOne(
    `SELECT u.id, u.email, u.role, p.username, p.display_name
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.id = ?`,
    [userId]
  );
  return {
    id: String(userId),
    name: user?.display_name || user?.email || 'Former user',
    username: user?.username ?? null,
    email: user?.email ?? null,
    role: user?.role ?? null,
  };
}

async function loadTargetName(db, kind, targetId) {
  if (kind === 'membership') {
    const m = await db.queryOne(`SELECT user_id FROM memberships WHERE id = ?`, [targetId]);
    if (!m) return 'Former membership';
    return (await loadIdentity(db, m.user_id)).name;
  }
  if (kind === 'user') {
    return (await loadIdentity(db, targetId)).name;
  }
  const spec = governance.MODERATION_MODELS[kind];
  if (!spec) return 'Former record';
  const item = await db.queryOne(`SELECT * FROM ${spec.table} WHERE id = ?`, [targetId]);
  if (!item) return 'Former record';
  return item.title || item.name || 'Former record';
}

async function serializeSummary(db, kind, item) {
  const result = {
    id: String(item.id),
    name: item.title || item.name || null,
    suspended:
      kind === 'user' || kind === 'community'
        ? !Boolean(item.is_active)
        : Boolean(item.is_suspended),
    created_at: toIsoUtc(item.created_at),
  };

  if (kind === 'user') {
    const idInfo = await loadIdentity(db, item.id);
    Object.assign(result, idInfo, {
      role: item.role,
      is_active: Boolean(item.is_active),
      is_email_verified: Boolean(item.email_verified_at),
    });
  } else if (kind === 'community') {
    const memberRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM memberships WHERE community_id = ? AND status = ?`,
      [item.id, MembershipStatus.ACTIVE]
    );
    Object.assign(result, {
      is_public: Boolean(item.is_public),
      is_active: Boolean(item.is_active),
      membership_access: item.membership_access,
      lifecycle_status: item.lifecycle_status,
      organization_id: String(item.organization_id),
      submitted_by: item.submitted_by_id
        ? await loadIdentity(db, item.submitted_by_id)
        : null,
      reviewed_at: toIsoUtc(item.reviewed_at),
      review_reason: item.review_reason ?? null,
      member_count: Number(memberRow?.cnt || 0),
    });
  } else {
    const community = await db.queryOne(`SELECT name FROM communities WHERE id = ?`, [
      item.community_id,
    ]);
    const ownerId = kind === 'event' ? item.organizer_id : item.created_by_id;
    Object.assign(result, {
      community_id: String(item.community_id),
      community_name: community ? community.name : 'Former community',
      owner: await loadIdentity(db, ownerId),
      status:
        item.status !== undefined && item.status !== null
          ? item.status
          : item.is_active
          ? 'active'
          : 'inactive',
      description: item.description,
      starts_at: item.starts_at ? toIsoUtc(item.starts_at) : null,
    });
  }

  return result;
}

export async function history(req, res) {
  const db = req.app?.locals?.db || getDb();
  const targetId = req.validatedQuery?.target_id || null;
  const offset = Math.max(0, Number(req.validatedQuery?.offset || 0));

  const params = [];
  let whereSql = `(
    action LIKE 'moderation.%' ESCAPE '!'
    OR action LIKE 'membership.%' ESCAPE '!'
    OR action IN (
      'community.draft_created',
      'community.application_submitted',
      'community.approved',
      'community.rejected',
      'platform.role_granted',
      'platform.role_revoked'
    )
  )`;

  if (targetId) {
    whereSql += ` AND (
      target_id = ?
      OR community_id = ?
      OR target_id IN (SELECT id FROM memberships WHERE user_id = ?)
    )`;
    params.push(targetId, targetId, targetId);
  }
  params.push(offset);

  const rows = await db.query(
    `SELECT *
     FROM audit_logs
     WHERE ${whereSql}
     ORDER BY occurred_at DESC, id ASC
     LIMIT 50 OFFSET ?`,
    params
  );

  const items = [];
  for (const row of rows) {
    const meta = parseJsonColumn(row.metadata_json, {});
    let communityName = null;
    if (row.community_id) {
      const c = await db.queryOne(`SELECT name FROM communities WHERE id = ?`, [row.community_id]);
      communityName = c ? c.name : null;
    }
    items.push({
      id: String(row.id),
      actor: row.actor_id ? (await loadIdentity(db, row.actor_id)).name : 'System',
      action: String(row.action).replace(/\./g, ' ').replace(/_/g, ' '),
      target_type: row.target_type,
      target_name: await loadTargetName(db, row.target_type, row.target_id),
      target_id: row.target_id ? String(row.target_id) : null,
      community: communityName,
      reason: meta.reason || '',
      previous: meta.previous ?? null,
      result: meta.result ?? null,
      occurred_at: toIsoUtc(row.occurred_at),
    });
  }

  return res.status(200).json(items);
}

const VALID_EVENT_STATUSES = new Set(['draft', 'published', 'cancelled', 'completed']);
const VALID_OPP_STATUSES = new Set(['draft', 'published', 'closed', 'cancelled']);
const VALID_LIFECYCLE_STATUSES = new Set([
  'draft',
  'pending_review',
  'active',
  'rejected',
  'suspended',
]);

export async function directory(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { kind } = req.params;
  const spec = governance.MODERATION_MODELS[kind];
  if (!spec) {
    throw new HttpError(422, 'Invalid governance target kind');
  }

  const query = req.validatedQuery || {};
  const q = String(query.q || '').toLowerCase();
  const pattern = `%${escapeLike(q)}%`;
  const offset = Math.max(0, Number(query.offset || 0));

  const conditions = [];
  const params = [];
  let joinSql = '';
  const alias = 'm';

  if (kind === 'user') {
    joinSql = `LEFT JOIN profiles p ON p.user_id = m.id`;
    conditions.push(
      `(LOWER(m.email) LIKE ? ESCAPE '!' OR LOWER(COALESCE(p.username, '')) LIKE ? ESCAPE '!' OR LOWER(COALESCE(p.display_name, '')) LIKE ? ESCAPE '!')`
    );
    params.push(pattern, pattern, pattern);
  } else {
    const col = kind === 'community' ? 'name' : 'title';
    conditions.push(`LOWER(m.${col}) LIKE ? ESCAPE '!'`);
    params.push(pattern);
  }

  if (query.suspended !== undefined && query.suspended !== null) {
    if (kind === 'user' || kind === 'community') {
      conditions.push(`m.is_active = ?`);
      params.push(!query.suspended);
    } else {
      conditions.push(`m.is_suspended = ?`);
      params.push(Boolean(query.suspended));
    }
  }

  if (kind === 'event' || kind === 'opportunity' || kind === 'task') {
    if (query.community_id) {
      conditions.push(`m.community_id = ?`);
      params.push(query.community_id);
    }
    if (query.creator_id) {
      conditions.push(`m.${spec.ownerCol} = ?`);
      params.push(query.creator_id);
    }
    if (query.status) {
      if (kind === 'task') {
        conditions.push(`m.is_active = ?`);
        params.push(query.status === 'active');
      } else {
        const validSet = kind === 'event' ? VALID_EVENT_STATUSES : VALID_OPP_STATUSES;
        if (!validSet.has(query.status)) {
          throw new HttpError(422, 'Invalid content status');
        }
        conditions.push(`m.status = ?`);
        params.push(query.status);
      }
    }
  } else if (kind === 'community' && query.status) {
    if (!VALID_LIFECYCLE_STATUSES.has(query.status)) {
      throw new HttpError(422, 'Invalid community lifecycle status');
    }
    conditions.push(`m.lifecycle_status = ?`);
    params.push(query.status);
  }

  if (query.after) {
    conditions.push(`m.created_at >= ?`);
    params.push(query.after);
  }
  if (query.before) {
    conditions.push(`m.created_at <= ?`);
    params.push(query.before);
  }

  params.push(offset);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await db.query(
    `SELECT ${alias}.*
     FROM ${spec.table} ${alias}
     ${joinSql}
     ${whereClause}
     ORDER BY ${alias}.created_at DESC, ${alias}.id ASC
     LIMIT 50 OFFSET ?`,
    params
  );

  const items = [];
  for (const row of rows) {
    items.push(await serializeSummary(db, kind, row));
  }
  return res.status(200).json(items);
}

export async function inspectTarget(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { kind, targetId } = req.params;
  const spec = governance.MODERATION_MODELS[kind];
  if (!spec) {
    throw new HttpError(422, 'Invalid governance target kind');
  }

  const item = await db.queryOne(`SELECT * FROM ${spec.table} WHERE id = ?`, [targetId]);
  if (!item) {
    throw new HttpError(404, 'Target not found');
  }

  const result = await serializeSummary(db, kind, item);
  if (kind === 'user' || kind === 'community') {
    const membershipOffset = Math.max(0, Number(req.validatedQuery?.membership_offset || 0));
    const whereCol = kind === 'user' ? 'user_id' : 'community_id';
    const rows = await db.query(
      `SELECT m.*, c.name AS community_name
       FROM memberships m
       INNER JOIN communities c ON c.id = m.community_id
       WHERE m.${whereCol} = ?
       ORDER BY CASE WHEN m.role = ? THEN 0 ELSE 1 END, m.created_at ASC, m.id ASC
       LIMIT 51 OFFSET ?`,
      [targetId, MembershipRole.ADMIN, membershipOffset]
    );

    result.membership_offset = membershipOffset;
    result.memberships_has_more = rows.length > 50;
    result.active_admin_count =
      kind === 'community' ? await governance.activeAdminCount(db, targetId) : null;

    const memberships = [];
    for (const m of rows.slice(0, 50)) {
      const idInfo = await loadIdentity(db, m.user_id);
      memberships.push({
        id: String(m.id),
        ...idInfo,
        membership_id: String(m.id),
        community_id: String(m.community_id),
        community_name: m.community_name,
        role: m.role,
        status: m.status,
      });
    }
    result.memberships = memberships;
  }

  return res.status(200).json(result);
}

export async function moderateTarget(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { kind, targetId } = req.params;
  const { suspended, reason } = req.body;
  const updated = await governance.moderate(db, req.user, kind, targetId, suspended, reason);
  return res.status(200).json(await serializeSummary(db, kind, updated));
}

export async function assignAdministrator(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId } = req.params;
  const { user_id: userId, reason } = req.body;
  const item = await governance.assignAdmin(db, communityId, userId, req.user, reason);
  return res.status(200).json({
    id: String(item.id),
    role: item.role,
    status: item.status,
  });
}

export async function reviewCommunity(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId } = req.params;
  const { approve, reason, initial_admin_user_id: initialAdminUserId = null } = req.body;
  const item = await governance.reviewCommunityApplication(db, communityId, req.user, {
    approve,
    reason,
    initialAdminUserId,
  });
  return res.status(200).json(await serializeSummary(db, 'community', item));
}

export async function updateMembership(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId, membershipId } = req.params;
  const { action, role = null, reason } = req.body;
  if (action === 'role_changed' && !role) {
    throw new HttpError(422, 'Role is required');
  }
  const item = await governance.manageMembership(
    db,
    communityId,
    membershipId,
    req.user,
    action,
    reason,
    role
  );
  return res.status(200).json({
    id: String(item.id),
    role: item.role,
    status: item.status,
  });
}

export async function changePlatformRole(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { userId } = req.params;
  const { role, reason } = req.body;
  const item = await governance.changePlatformRole(db, userId, req.user, role, reason);
  return res.status(200).json({
    id: String(item.id),
    email: item.email,
    role: item.role,
    is_active: Boolean(item.is_active),
    is_email_verified: Boolean(item.email_verified_at),
  });
}
