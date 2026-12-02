import { parseJsonColumn } from '../config/db.js';
import { addMinutes } from '../utils/datetime.js';
import { emit } from '../utils/logger.js';

export async function processScheduledNotifications(
  db,
  sender,
  { now = new Date(), batchSize = 100 } = {}
) {
  const due = await db.query(
    `SELECT * FROM scheduled_notifications
     WHERE status IN ('pending', 'retryable')
       AND scheduled_at <= ?
       AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
     ORDER BY scheduled_at ASC, id ASC
     LIMIT ?`,
    [now, now, batchSize]
  );

  let delivered = 0;
  for (const item of due) {
    const claim = await db.execute(
      `UPDATE scheduled_notifications
       SET status = 'processing',
           claimed_at = ?,
           attempt_count = attempt_count + 1,
           updated_at = ?
       WHERE id = ?
         AND status IN ('pending', 'retryable')`,
      [now, now, item.id]
    );
    if (claim.rowCount !== 1) {
      continue;
    }

    const preference = await db.queryOne(
      `SELECT * FROM notification_preferences WHERE user_id = ?`,
      [item.user_id]
    );
    const rule = item.community_id
      ? await db.queryOne(
          `SELECT * FROM notification_rules
           WHERE community_id = ? AND notification_type = ? AND is_active = 1`,
          [item.community_id, item.notification_type]
        )
      : null;

    const mutedTypes = preference ? parseJsonColumn(preference.muted_types, []) : [];
    const muted = Array.isArray(mutedTypes) && mutedTypes.includes(item.notification_type);
    const channelsEnabled =
      ((rule === null || Boolean(rule.in_app_enabled)) &&
        (preference === null || Boolean(preference.in_app_enabled))) ||
      ((rule === null || Boolean(rule.email_enabled)) &&
        preference !== null &&
        Boolean(preference.email_enabled)) ||
      ((rule === null || Boolean(rule.push_enabled)) &&
        preference !== null &&
        Boolean(preference.push_enabled));

    if (muted || !channelsEnabled) {
      await db.execute(
        `UPDATE scheduled_notifications
         SET status = 'delivered', delivered_at = ?, updated_at = ?
         WHERE id = ?`,
        [now, now, item.id]
      );
      delivered += 1;
      continue;
    }

    const payload = parseJsonColumn(item.payload, {});
    try {
      await sender.send(item.user_id, item.notification_type, item.title, item.message, payload);
    } catch (err) {
      const errorType = err?.name || 'Error';
      emit('notification_worker_failure', {
        notification_id: String(item.id),
        error_type: errorType,
      });
      const current = await db.queryOne(
        `SELECT attempt_count, max_attempts FROM scheduled_notifications WHERE id = ?`,
        [item.id]
      );
      const attempts = Number(current?.attempt_count || item.attempt_count + 1);
      const maxAttempts = Number(current?.max_attempts || item.max_attempts || 3);
      const terminal = attempts >= maxAttempts;
      await db.execute(
        `UPDATE scheduled_notifications
         SET status = ?,
             next_attempt_at = ?,
             last_error = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          terminal ? 'failed' : 'retryable',
          terminal ? null : addMinutes(now, 5 * attempts),
          String(errorType).slice(0, 100),
          now,
          item.id,
        ]
      );
      continue;
    }

    await db.execute(
      `UPDATE scheduled_notifications
       SET status = 'delivered', delivered_at = ?, last_error = NULL, updated_at = ?
       WHERE id = ?`,
      [now, now, item.id]
    );
    delivered += 1;
  }

  return delivered;
}
