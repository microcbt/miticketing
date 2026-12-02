import { requireCommunityRole } from '../middleware/role.middleware.js';
import { addDays } from '../utils/datetime.js';

export async function leaderboardEntries(
  db,
  leaderboard,
  viewer,
  limit = 100,
  { now = new Date() } = {}
) {
  await requireCommunityRole(db, leaderboard.community_id, viewer, 'member');
  if (!leaderboard.is_enabled) {
    return [];
  }

  const metric = leaderboard.metric;
  const start =
    leaderboard.period === 'weekly'
      ? addDays(now, -7)
      : leaderboard.period === 'monthly'
        ? addDays(now, -30)
        : null;
  const eventFilter = leaderboard.event_id || null;
  const effectiveLimit = Math.min(Number(limit || 100), Number(leaderboard.max_entries || 100));

  let innerSql = '';
  const params = [];

  if (metric === 'overall') {
    innerSql = `
      SELECT user_id, SUM(points) AS score
      FROM impact_transactions
      WHERE community_id = ?
        AND status = 'posted'
    `;
    params.push(leaderboard.community_id);
    if (eventFilter) {
      innerSql += ` AND event_id = ?`;
      params.push(eventFilter);
    }
    if (start) {
      innerSql += ` AND created_at >= ? AND created_at <= ?`;
      params.push(start, now);
    }
    innerSql += ` GROUP BY user_id`;
  } else if (metric === 'attendance' || metric === 'event') {
    innerSql = `
      SELECT a.user_id AS user_id, COUNT(*) AS score
      FROM attendances a
      INNER JOIN events e ON e.id = a.event_id
      WHERE e.community_id = ?
        AND a.status NOT IN ('not_checked_in', 'rejected')
    `;
    params.push(leaderboard.community_id);
    if (eventFilter) {
      innerSql += ` AND a.event_id = ?`;
      params.push(eventFilter);
    }
    if (start) {
      innerSql += ` AND a.created_at >= ? AND a.created_at <= ?`;
      params.push(start, now);
    }
    innerSql += ` GROUP BY a.user_id`;
  } else if (metric === 'tasks') {
    innerSql = `
      SELECT ta.assignee_id AS user_id, COUNT(*) AS score
      FROM task_assignments ta
      INNER JOIN tasks t ON t.id = ta.task_id
      WHERE t.community_id = ?
        AND ta.status = 'verified'
    `;
    params.push(leaderboard.community_id);
    if (eventFilter) {
      innerSql += ` AND t.event_id = ?`;
      params.push(eventFilter);
    }
    if (start) {
      innerSql += ` AND ta.created_at >= ? AND ta.created_at <= ?`;
      params.push(start, now);
    }
    innerSql += ` GROUP BY ta.assignee_id`;
  } else if (metric === 'service' || metric === 'leadership') {
    innerSql = `
      SELECT user_id, COUNT(*) AS score
      FROM activities
      WHERE community_id = ?
        AND dimension = ?
        AND status = 'verified'
    `;
    params.push(leaderboard.community_id, metric);
    if (eventFilter) {
      innerSql += ` AND event_id = ?`;
      params.push(eventFilter);
    }
    if (start) {
      innerSql += ` AND occurred_at >= ? AND occurred_at <= ?`;
      params.push(start, now);
    }
    innerSql += ` GROUP BY user_id`;
  } else {
    return [];
  }

  const rows = await db.query(
    `SELECT s.user_id, p.username, s.score
     FROM (${innerSql}) s
     INNER JOIN profiles p ON p.user_id = s.user_id
     WHERE p.visibility != 'private'
     ORDER BY s.score DESC, s.user_id ASC
     LIMIT ?`,
    [...params, effectiveLimit]
  );

  return rows.map((row) => ({
    user_id: String(row.user_id),
    username: row.username,
    score: Number(row.score),
  }));
}
