import { parseJsonColumn } from '../config/db.js';
import { requireCommunityRole } from '../middleware/role.middleware.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';

const BLOCKED_KEYS = new Set([
  'password',
  'password_hash',
  'token',
  'access_token',
  'refresh_token',
  'secret',
  'api_key',
  'webhook_secret',
  'credentials',
]);

export function redactAuditMetadata(value) {
  if (Array.isArray(value)) {
    return value.map((item) => redactAuditMetadata(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = BLOCKED_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : redactAuditMetadata(v);
    }
    return out;
  }
  return value;
}

export async function listAuditLogs(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const {
    actor_id,
    action,
    target_type,
    target_id,
    occurred_from,
    occurred_to,
    limit = 50,
    offset = 0,
  } = req.validatedQuery || req.query;

  let sql = `SELECT * FROM audit_logs WHERE community_id = ?`;
  const params = [communityId];

  if (actor_id) {
    sql += ` AND actor_id = ?`;
    params.push(actor_id);
  }
  if (action) {
    sql += ` AND action = ?`;
    params.push(action);
  }
  if (target_type) {
    sql += ` AND target_type = ?`;
    params.push(target_type);
  }
  if (target_id) {
    sql += ` AND target_id = ?`;
    params.push(target_id);
  }
  if (occurred_from) {
    sql += ` AND occurred_at >= ?`;
    params.push(parseUtcDate(occurred_from));
  }
  if (occurred_to) {
    sql += ` AND occurred_at <= ?`;
    params.push(parseUtcDate(occurred_to));
  }

  sql += ` ORDER BY occurred_at DESC, id DESC LIMIT ? OFFSET ?`;
  params.push(limit, offset);

  const rows = await db.query(sql, params);
  res.json(
    rows.map((row) => ({
      id: String(row.id),
      actor_id: row.actor_id ? String(row.actor_id) : null,
      action: row.action,
      target_type: row.target_type,
      target_id: row.target_id ? String(row.target_id) : null,
      occurred_at: toIsoUtc(row.occurred_at),
      metadata: redactAuditMetadata(parseJsonColumn(row.metadata_json, {})),
    }))
  );
}
