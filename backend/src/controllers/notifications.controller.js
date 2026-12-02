import crypto from 'node:crypto';
import { parseJsonColumn } from '../config/db.js';
import { requireCommunityRole } from '../middleware/role.middleware.js';
import { audit } from '../services/audit.service.js';
import { toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';

export async function getPreferences(req, res) {
  const db = req.app.locals.db;
  let pref = await db.queryOne(`SELECT * FROM notification_preferences WHERE user_id = ?`, [
    req.user.id,
  ]);
  if (!pref) {
    const id = crypto.randomUUID();
    const now = new Date();
    await db.execute(
      `INSERT INTO notification_preferences
         (id, user_id, in_app_enabled, email_enabled, push_enabled, muted_types, created_at, updated_at)
       VALUES (?, ?, 1, 1, 0, '[]', ?, ?)`,
      [id, req.user.id, now, now]
    );
    pref = await db.queryOne(`SELECT * FROM notification_preferences WHERE id = ?`, [id]);
  }
  res.json({
    in_app_enabled: Boolean(pref.in_app_enabled),
    email_enabled: Boolean(pref.email_enabled),
    push_enabled: Boolean(pref.push_enabled),
    muted_types: parseJsonColumn(pref.muted_types, []),
  });
}

export async function updatePreferences(req, res) {
  const db = req.app.locals.db;
  const { in_app_enabled, email_enabled, push_enabled, muted_types } = req.body;
  const now = new Date();

  let pref = await db.queryOne(`SELECT * FROM notification_preferences WHERE user_id = ?`, [
    req.user.id,
  ]);
  if (!pref) {
    await db.execute(
      `INSERT INTO notification_preferences
         (id, user_id, in_app_enabled, email_enabled, push_enabled, muted_types, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        req.user.id,
        in_app_enabled !== undefined ? Boolean(in_app_enabled) : true,
        email_enabled !== undefined ? Boolean(email_enabled) : true,
        push_enabled !== undefined ? Boolean(push_enabled) : false,
        JSON.stringify(muted_types ?? []),
        now,
        now,
      ]
    );
  } else {
    await db.execute(
      `UPDATE notification_preferences
       SET in_app_enabled = ?,
           email_enabled = ?,
           push_enabled = ?,
           muted_types = ?,
           updated_at = ?
       WHERE user_id = ?`,
      [
        in_app_enabled !== undefined ? Boolean(in_app_enabled) : Boolean(pref.in_app_enabled),
        email_enabled !== undefined ? Boolean(email_enabled) : Boolean(pref.email_enabled),
        push_enabled !== undefined ? Boolean(push_enabled) : Boolean(pref.push_enabled),
        JSON.stringify(
          muted_types !== undefined ? muted_types : parseJsonColumn(pref.muted_types, [])
        ),
        now,
        req.user.id,
      ]
    );
  }
  res.json({ status: 'updated' });
}

export async function listNotifications(req, res) {
  const db = req.app.locals.db;
  const { unread_only = false } = req.validatedQuery || req.query;
  let sql = `SELECT * FROM notifications WHERE user_id = ?`;
  const params = [req.user.id];
  if (unread_only) {
    sql += ` AND read_at IS NULL`;
  }
  sql += ` ORDER BY created_at DESC LIMIT 100`;

  const rows = await db.query(sql, params);
  res.json(
    rows.map((item) => ({
      id: String(item.id),
      type: item.notification_type,
      title: item.title,
      message: item.message,
      payload: parseJsonColumn(item.payload, {}),
      read_at: toIsoUtc(item.read_at),
    }))
  );
}

export async function markRead(req, res) {
  const db = req.app.locals.db;
  const { notificationId } = req.params;
  const item = await db.queryOne(`SELECT * FROM notifications WHERE id = ?`, [notificationId]);
  if (!item || item.user_id !== req.user.id) {
    throw new HttpError(404, 'Notification not found');
  }
  const now = new Date();
  await db.execute(`UPDATE notifications SET read_at = ?, updated_at = ? WHERE id = ?`, [
    now,
    now,
    notificationId,
  ]);
  res.status(204).send();
}

function serializeRule(rule) {
  return {
    id: String(rule.id),
    notification_type: rule.notification_type,
    in_app_enabled: Boolean(rule.in_app_enabled),
    email_enabled: Boolean(rule.email_enabled),
    push_enabled: Boolean(rule.push_enabled),
    is_active: Boolean(rule.is_active),
  };
}

export async function listNotificationRules(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');
  const rows = await db.query(
    `SELECT * FROM notification_rules WHERE community_id = ? ORDER BY notification_type ASC`,
    [communityId]
  );
  res.json(rows.map(serializeRule));
}

export async function upsertNotificationRule(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');
  const {
    notification_type,
    in_app_enabled = true,
    email_enabled = false,
    push_enabled = false,
    is_active = true,
  } = req.body;

  let ruleId;
  await db.transaction(async (conn) => {
    const existing = await conn.queryOne(
      `SELECT * FROM notification_rules
       WHERE community_id = ? AND notification_type = ? FOR UPDATE`,
      [communityId, notification_type]
    );
    const now = new Date();
    if (!existing) {
      ruleId = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO notification_rules
           (id, community_id, notification_type, in_app_enabled, email_enabled, push_enabled,
            is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          ruleId,
          communityId,
          notification_type,
          Boolean(in_app_enabled),
          Boolean(email_enabled),
          Boolean(push_enabled),
          Boolean(is_active),
          now,
          now,
        ]
      );
    } else {
      ruleId = existing.id;
      await conn.execute(
        `UPDATE notification_rules
         SET in_app_enabled = ?, email_enabled = ?, push_enabled = ?, is_active = ?, updated_at = ?
         WHERE id = ?`,
        [
          Boolean(in_app_enabled),
          Boolean(email_enabled),
          Boolean(push_enabled),
          Boolean(is_active),
          now,
          ruleId,
        ]
      );
    }

    await audit(conn, {
      actorId: req.user.id,
      communityId,
      action: 'notification_rule.updated',
      targetType: 'notification_rule',
      targetId: ruleId,
      metadata: { notification_type },
    });
  });

  const saved = await db.queryOne(`SELECT * FROM notification_rules WHERE id = ?`, [ruleId]);
  res.json(serializeRule(saved));
}
