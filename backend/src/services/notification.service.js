import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { parseJsonColumn } from '../config/db.js';
import { getEmailSender, getPushSender } from '../integrations/notifications/index.js';
import { toIsoUtc } from '../utils/datetime.js';

export async function notify(
  db,
  {
    userId,
    notificationType,
    title,
    message,
    payload = {},
    communityId = null,
    emailSender = null,
    pushSender = null,
    deduplicationKey = null,
    deferExternal = false,
    config = env,
  }
) {
  if (deduplicationKey) {
    const existing = await db.queryOne(
      `SELECT id, user_id, notification_type, title, message, payload, deduplication_key, read_at, created_at, updated_at
       FROM notifications
       WHERE deduplication_key = ?`,
      [deduplicationKey]
    );
    if (existing) {
      return {
        ...existing,
        payload: parseJsonColumn(existing.payload, {}),
        read_at: toIsoUtc(existing.read_at),
        created_at: toIsoUtc(existing.created_at),
        updated_at: toIsoUtc(existing.updated_at),
      };
    }
  }

  const preference = await db.queryOne(
    `SELECT id, user_id, in_app_enabled, email_enabled, push_enabled, muted_types
     FROM notification_preferences
     WHERE user_id = ?`,
    [userId]
  );
  const mutedTypes = preference ? parseJsonColumn(preference.muted_types, []) : [];
  if (Array.isArray(mutedTypes) && mutedTypes.includes(notificationType)) {
    return null;
  }

  let rule = null;
  if (communityId !== null && communityId !== undefined) {
    rule = await db.queryOne(
      `SELECT id, in_app_enabled, email_enabled, push_enabled
       FROM notification_rules
       WHERE community_id = ? AND notification_type = ? AND is_active = 1`,
      [communityId, notificationType]
    );
  }

  const inAppEnabled =
    (rule === null || Boolean(rule.in_app_enabled)) &&
    (preference === null || Boolean(preference.in_app_enabled));
  const emailEnabled =
    (rule === null || Boolean(rule.email_enabled)) &&
    preference !== null &&
    Boolean(preference.email_enabled);
  const pushEnabled =
    (rule === null || Boolean(rule.push_enabled)) &&
    preference !== null &&
    Boolean(preference.push_enabled);

  const now = new Date();
  const safePayload = payload ?? {};
  let createdItem = null;

  if (inAppEnabled) {
    const id = crypto.randomUUID();
    await db.execute(
      `INSERT INTO notifications
         (id, user_id, notification_type, title, message, payload, deduplication_key, read_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [
        id,
        userId,
        notificationType,
        title,
        message,
        JSON.stringify(safePayload),
        deduplicationKey,
        now,
        now,
      ]
    );
    createdItem = {
      id,
      user_id: userId,
      notification_type: notificationType,
      title,
      message,
      payload: safePayload,
      deduplication_key: deduplicationKey,
      read_at: null,
      created_at: toIsoUtc(now),
      updated_at: toIsoUtc(now),
    };
  }

  if (deferExternal && (emailEnabled || pushEnabled)) {
    const channels = [
      ['email', emailEnabled],
      ['push', pushEnabled],
    ];
    for (const [channel, enabled] of channels) {
      if (!enabled) continue;
      const hashSource = String(deduplicationKey || crypto.randomUUID());
      const idempotencyKey = `channel:${channel}:${crypto
        .createHash('sha256')
        .update(hashSource, 'utf8')
        .digest('hex')}`;
      const existingSched = await db.queryOne(
        `SELECT id FROM scheduled_notifications WHERE idempotency_key = ?`,
        [idempotencyKey]
      );
      if (!existingSched) {
        await db.execute(
          `INSERT INTO scheduled_notifications
             (id, user_id, community_id, notification_type, title, message, payload, idempotency_key,
              scheduled_at, status, attempt_count, max_attempts, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 3, ?, ?)`,
          [
            crypto.randomUUID(),
            userId,
            communityId,
            notificationType,
            title,
            message,
            JSON.stringify({
              _external_channel: channel,
              content: safePayload,
              community_id: communityId ? String(communityId) : null,
            }),
            idempotencyKey,
            now,
            now,
            now,
          ]
        );
      }
    }
    return createdItem;
  }

  if (emailEnabled) {
    const user = await db.queryOne(`SELECT id, email FROM users WHERE id = ?`, [userId]);
    if (user) {
      await (emailSender || getEmailSender(config)).send(user.email, title, message);
    }
  }
  if (pushEnabled) {
    await (pushSender || getPushSender(config)).send(userId, title, message, safePayload);
  }

  return createdItem;
}
