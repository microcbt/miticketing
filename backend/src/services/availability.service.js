import { HttpError } from '../utils/http.js';

export function visibleContentSql(alias = '') {
  const prefix = alias ? `${alias}.` : '';
  return `(${prefix}is_suspended = 0 AND ${prefix}community_id IN (SELECT id FROM communities WHERE is_active = 1 AND deleted_at IS NULL))`;
}

export async function requireAvailable(db, item) {
  if (!item || (item.deleted_at !== null && item.deleted_at !== undefined)) {
    throw new HttpError(404, 'Content not found');
  }
  const community = await db.queryOne(
    `SELECT id, is_active, deleted_at FROM communities WHERE id = ?`,
    [item.community_id]
  );
  if (
    item.is_suspended ||
    !community ||
    !community.is_active ||
    (community.deleted_at !== null && community.deleted_at !== undefined)
  ) {
    throw new HttpError(403, 'This content or community is suspended');
  }
  return item;
}
