import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { coverDeliveryUrl } from '../integrations/storage/index.js';
import { MembershipStatus, PlatformRole } from '../middleware/role.middleware.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { escapeLike } from '../utils/slug.js';
import { audit } from './audit.service.js';

const CONTENT_TABLES = {
  community: 'communities',
  event: 'events',
  opportunity: 'activity_opportunities',
  task: 'tasks',
};

export function assertPromotionAdmin(user) {
  if (!user || user.role !== PlatformRole.SUPER_ADMIN) {
    throw new HttpError(403, 'Super Admin authority required');
  }
}

function buildEligibleClause(kind, alias, now) {
  const p = alias ? `${alias}.` : '';
  const params = [];
  let sql = '1 = 1';
  if (kind !== 'task') {
    sql += ` AND ${p}deleted_at IS NULL`;
  }
  if (kind === 'community') {
    sql += ` AND ${p}is_public = 1 AND ${p}is_active = 1`;
    return { sql, params };
  }
  sql += ` AND ${p}is_suspended = 0 AND ${p}community_id IN (SELECT id FROM communities WHERE is_active = 1 AND is_public = 1 AND deleted_at IS NULL)`;
  if (kind === 'event') {
    sql += ` AND ${p}status = 'published' AND ${p}ends_at > ?`;
    params.push(now);
  } else if (kind === 'opportunity') {
    sql += ` AND ${p}status = 'published' AND ${p}ends_at > ? AND ${p}members_only = 0`;
    params.push(now);
  } else if (kind === 'task') {
    sql += ` AND ${p}is_active = 1 AND (${p}due_at IS NULL OR ${p}due_at > ?)`;
    params.push(now);
  }
  return { sql, params };
}

export async function serializeContent(kind, item, config = env) {
  let image = null;
  if (kind === 'event') {
    image = await coverDeliveryUrl(item.cover_image_url, item.community_id, item.id, config);
  } else if (kind === 'community') {
    image = item.logo_url ?? null;
  }
  return {
    content_id: String(item.id),
    content_type: kind,
    headline: kind === 'community' ? item.name : item.title,
    body: String(item.description || '').slice(0, 1000),
    imageUrl: image,
  };
}

export function serializePromotionRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    content_type: row.content_type,
    content_id: String(row.content_id),
    classification: row.classification,
    surface: row.surface,
    starts_at: toIsoUtc(row.starts_at),
    ends_at: toIsoUtc(row.ends_at),
    priority: Number(row.priority),
    is_active: Boolean(row.is_active),
    created_by_id: String(row.created_by_id),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
  };
}

export async function listCandidates(db, actor, { kind, q = '', offset = 0, config = env } = {}) {
  assertPromotionAdmin(actor);
  const table = CONTENT_TABLES[kind];
  if (!table) {
    throw new HttpError(422, 'Unsupported content type');
  }
  const now = new Date();
  const { sql: whereSql, params } = buildEligibleClause(kind, 'c', now);
  const nameCol = kind === 'community' ? 'c.name' : 'c.title';
  const term = `%${escapeLike(String(q || '').slice(0, 100).toLowerCase())}%`;
  const rows = await db.query(
    `SELECT c.* FROM ${table} c
     WHERE ${whereSql}
       AND LOWER(${nameCol}) LIKE ? ESCAPE '!'
     ORDER BY ${nameCol} ASC, c.id ASC
     LIMIT 50 OFFSET ?`,
    [...params, term, offset]
  );
  return Promise.all(rows.map((item) => serializeContent(kind, item, config)));
}

export async function listPromotions(db, actor, { offset = 0 } = {}) {
  assertPromotionAdmin(actor);
  const rows = await db.query(
    `SELECT * FROM promotions ORDER BY created_at DESC, id DESC LIMIT 50 OFFSET ?`,
    [offset]
  );
  return rows.map(serializePromotionRow);
}

export async function savePromotion(db, actor, payload, promotionId = null) {
  assertPromotionAdmin(actor);
  const table = CONTENT_TABLES[payload.content_type];
  if (!table) {
    throw new HttpError(422, 'Invalid content_type');
  }
  const startsAt = parseUtcDate(payload.starts_at);
  const endsAt = parseUtcDate(payload.ends_at);
  if (!startsAt || !endsAt || endsAt.getTime() <= startsAt.getTime()) {
    throw new HttpError(422, 'Provide timezone-aware start/end with end after start');
  }
  if (payload.content_type === 'task' && !['home', 'tasks'].includes(payload.surface)) {
    throw new HttpError(
      422,
      'Task placements are limited to authenticated Home and Tasks surfaces'
    );
  }

  const now = new Date();
  const { sql: eligibleSql, params: eligibleParams } = buildEligibleClause(
    payload.content_type,
    'c',
    now
  );
  const eligibleItem = await db.queryOne(
    `SELECT c.id FROM ${table} c WHERE ${eligibleSql} AND c.id = ?`,
    [...eligibleParams, payload.content_id]
  );
  if (!eligibleItem) {
    throw new HttpError(
      422,
      'Choose eligible, active public-community content. Tasks are delivered only to active members.'
    );
  }

  const id = promotionId || crypto.randomUUID();
  await db.transaction(async (conn) => {
    if (promotionId) {
      const existing = await conn.queryOne(`SELECT * FROM promotions WHERE id = ? FOR UPDATE`, [
        promotionId,
      ]);
      if (!existing) {
        throw new HttpError(404, 'Promotion not found');
      }
      await conn.execute(
        `UPDATE promotions
         SET content_type = ?, content_id = ?, classification = ?, surface = ?,
             starts_at = ?, ends_at = ?, priority = ?, is_active = ?, updated_at = ?
         WHERE id = ?`,
        [
          payload.content_type,
          payload.content_id,
          payload.classification,
          payload.surface,
          startsAt,
          endsAt,
          payload.priority ?? 0,
          Boolean(payload.is_active),
          now,
          promotionId,
        ]
      );
    } else {
      await conn.execute(
        `INSERT INTO promotions
           (id, content_type, content_id, classification, surface, starts_at, ends_at,
            priority, is_active, created_by_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          payload.content_type,
          payload.content_id,
          payload.classification,
          payload.surface,
          startsAt,
          endsAt,
          payload.priority ?? 0,
          Boolean(payload.is_active),
          actor.id,
          now,
          now,
        ]
      );
    }

    await audit(conn, {
      actorId: actor.id,
      action: promotionId ? 'promotion.updated' : 'promotion.created',
      targetType: 'promotion',
      targetId: id,
      metadata: {
        reason: payload.reason,
        content_type: payload.content_type,
        content_id: String(payload.content_id),
        classification: payload.classification,
        surface: payload.surface,
        is_active: Boolean(payload.is_active),
      },
    });
  });

  const saved = await db.queryOne(`SELECT * FROM promotions WHERE id = ?`, [id]);
  return serializePromotionRow(saved);
}

export async function deactivatePromotion(db, actor, promotionId, reason) {
  assertPromotionAdmin(actor);
  return db.transaction(async (conn) => {
    const existing = await conn.queryOne(`SELECT * FROM promotions WHERE id = ? FOR UPDATE`, [
      promotionId,
    ]);
    if (!existing) {
      throw new HttpError(404, 'Promotion not found');
    }
    await conn.execute(`UPDATE promotions SET is_active = 0, updated_at = ? WHERE id = ?`, [
      new Date(),
      promotionId,
    ]);
    await audit(conn, {
      actorId: actor.id,
      action: 'promotion.deactivated',
      targetType: 'promotion',
      targetId: promotionId,
      metadata: { reason },
    });
    return { is_active: false };
  });
}

export async function deliverPromotions(db, surface, user = null, config = env) {
  const now = new Date();
  const rows = await db.query(
    `SELECT * FROM promotions
     WHERE surface = ?
       AND is_active = 1
       AND starts_at <= ?
       AND ends_at > ?
     ORDER BY priority DESC, id ASC
     LIMIT 100`,
    [surface, now, now]
  );

  // One delivery per underlying item
  const placements = [];
  const seen = new Set();
  for (const row of rows) {
    const key = `${row.content_type}:${row.content_id}`;
    if (!seen.has(key)) {
      seen.add(key);
      placements.push(row);
    }
  }

  const contents = new Map();
  for (const [kind, table] of Object.entries(CONTENT_TABLES)) {
    const ids = placements.filter((p) => p.content_type === kind).map((p) => p.content_id);
    if (ids.length === 0) continue;
    if (kind === 'task' && !user) continue;

    const { sql: eligibleSql, params: eligibleParams } = buildEligibleClause(kind, 'c', now);
    const placeholders = ids.map(() => '?').join(', ');
    let sql = `SELECT c.* FROM ${table} c WHERE ${eligibleSql} AND c.id IN (${placeholders})`;
    const params = [...eligibleParams, ...ids];

    if (kind === 'task') {
      sql += ` AND c.community_id IN (SELECT community_id FROM memberships WHERE user_id = ? AND status = ?)`;
      params.push(user.id, MembershipStatus.ACTIVE);
    }

    const items = await db.query(sql, params);
    for (const item of items) {
      contents.set(`${kind}:${item.id}`, item);
    }
  }

  const delivered = [];
  for (const row of placements) {
    const item = contents.get(`${row.content_type}:${row.content_id}`);
    if (!item) continue;
    const serialized = await serializeContent(row.content_type, item, config);
    delivered.push({
      id: String(row.id),
      classification: row.classification,
      ...serialized,
    });
    if (delivered.length >= 12) break;
  }
  return delivered;
}
