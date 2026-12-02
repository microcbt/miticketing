import crypto from 'node:crypto';
import { isUniqueConstraintError } from '../config/db.js';
import { requireCommunityRole } from '../middleware/role.middleware.js';
import { audit } from '../services/audit.service.js';
import { leaderboardEntries } from '../services/leaderboard.service.js';
import { HttpError } from '../utils/http.js';

export async function communityLeaderboard(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  const { leaderboard_id = null, event_id = null, limit = 100 } =
    req.validatedQuery || req.query;

  await requireCommunityRole(db, communityId, req.user, 'member');

  let sql = `SELECT * FROM leaderboards WHERE community_id = ?`;
  const params = [communityId];
  if (leaderboard_id) {
    sql += ` AND id = ?`;
    params.push(leaderboard_id);
  }
  if (event_id) {
    sql += ` AND event_id = ?`;
    params.push(event_id);
  }
  sql += ` ORDER BY created_at ASC LIMIT 1`;

  const leaderboard = await db.queryOne(sql, params);
  if (!leaderboard) {
    throw new HttpError(404, 'Leaderboard not found');
  }

  const entries = await leaderboardEntries(db, leaderboard, req.user, limit);
  res.json({
    id: String(leaderboard.id),
    name: leaderboard.name,
    metric: leaderboard.metric,
    period: leaderboard.period,
    event_id: leaderboard.event_id ? String(leaderboard.event_id) : null,
    entries,
  });
}

export async function listLeaderboards(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const rows = await db.query(
    `SELECT * FROM leaderboards WHERE community_id = ? ORDER BY created_at ASC, id ASC`,
    [communityId]
  );

  res.json(
    rows.map((board) => ({
      id: String(board.id),
      name: board.name,
      slug: board.slug,
      metric: board.metric,
      period: board.period,
      max_entries: Number(board.max_entries),
      is_enabled: Boolean(board.is_enabled),
      event_id: board.event_id ? String(board.event_id) : null,
    }))
  );
}

export async function createLeaderboard(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const {
    name,
    slug,
    metric,
    period,
    max_entries = 100,
    is_enabled = false,
    event_id = null,
  } = req.body;

  if (event_id) {
    const event = await db.queryOne(
      `SELECT id FROM events WHERE id = ? AND community_id = ?`,
      [event_id, communityId]
    );
    if (!event) {
      throw new HttpError(422, 'Event does not belong to community');
    }
  }

  const id = crypto.randomUUID();
  const now = new Date();
  try {
    await db.transaction(async (conn) => {
      await conn.execute(
        `INSERT INTO leaderboards
           (id, community_id, event_id, name, slug, metric, period, max_entries, is_enabled,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          communityId,
          event_id,
          name,
          slug,
          metric,
          period,
          max_entries,
          Boolean(is_enabled),
          now,
          now,
        ]
      );
      await audit(conn, {
        actorId: req.user.id,
        communityId,
        action: 'leaderboard.created',
        targetType: 'leaderboard',
        targetId: id,
        metadata: { metric, period },
      });
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'Leaderboard slug already exists');
    }
    throw err;
  }

  res.status(201).json({
    id: String(id),
    slug,
    is_enabled: Boolean(is_enabled),
  });
}

export async function updateLeaderboard(req, res) {
  const db = req.app.locals.db;
  const { communityId, leaderboardId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const {
    name,
    slug,
    metric,
    period,
    max_entries = 100,
    is_enabled = false,
    event_id = null,
  } = req.body;

  if (event_id) {
    const event = await db.queryOne(
      `SELECT id FROM events WHERE id = ? AND community_id = ?`,
      [event_id, communityId]
    );
    if (!event) {
      throw new HttpError(422, 'Event does not belong to community');
    }
  }

  const board = await db.queryOne(
    `SELECT * FROM leaderboards WHERE id = ? AND community_id = ?`,
    [leaderboardId, communityId]
  );
  if (!board) {
    throw new HttpError(404, 'Leaderboard not found');
  }

  try {
    await db.transaction(async (conn) => {
      await conn.execute(
        `UPDATE leaderboards
         SET name = ?, slug = ?, metric = ?, period = ?, max_entries = ?, is_enabled = ?,
             event_id = ?, updated_at = ?
         WHERE id = ?`,
        [
          name,
          slug,
          metric,
          period,
          max_entries,
          Boolean(is_enabled),
          event_id,
          new Date(),
          leaderboardId,
        ]
      );
      await audit(conn, {
        actorId: req.user.id,
        communityId,
        action: 'leaderboard.updated',
        targetType: 'leaderboard',
        targetId: leaderboardId,
        metadata: {
          fields: ['event_id', 'is_enabled', 'max_entries', 'metric', 'name', 'period', 'slug'],
        },
      });
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'Leaderboard slug already exists');
    }
    throw err;
  }

  res.json({
    id: String(leaderboardId),
    slug,
    is_enabled: Boolean(is_enabled),
  });
}
