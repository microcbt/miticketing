import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDb, getDb, parseJsonColumn } from '../src/config/db.js';
import { env as defaultEnv } from '../src/config/env.js';
import { getEmailSender, getPushSender } from '../src/integrations/notifications/index.js';
import { audit } from '../src/services/audit.service.js';
import { notify } from '../src/services/notification.service.js';
import { generateScheduledNotifications } from '../src/services/notificationScheduler.service.js';
import { processScheduledNotifications } from '../src/services/notificationWorker.service.js';

async function expirePendingOrdersFallback(db, now = new Date()) {
  const candidates = await db.query(
    `SELECT id FROM orders
     WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?`,
    [now]
  );
  if (candidates.length === 0) return 0;

  let expired = 0;
  await db.transaction(async (conn) => {
    for (const row of candidates) {
      await conn.execute(
        `UPDATE payments
         SET status = 'cancelled',
             failure_reason = 'Ticket reservation expired before payment confirmation',
             updated_at = ?
         WHERE order_id = ? AND status = 'pending'`,
        [now, row.id]
      );
      const order = await conn.queryOne(
        `SELECT * FROM orders WHERE id = ? AND status = 'pending' FOR UPDATE`,
        [row.id]
      );
      if (!order) continue;
      await conn.execute(`UPDATE orders SET status = 'expired', updated_at = ? WHERE id = ?`, [
        now,
        order.id,
      ]);
      await conn.execute(
        `UPDATE tickets
         SET status = 'expired', updated_at = ?
         WHERE order_id = ? AND status IN ('reserved', 'pending_payment')`,
        [now, order.id]
      );
      const event = await conn.queryOne(`SELECT community_id FROM events WHERE id = ?`, [
        order.event_id,
      ]);
      await audit(conn, {
        actorId: null,
        communityId: event?.community_id ?? null,
        action: 'order.expired',
        targetType: 'order',
        targetId: order.id,
        metadata: { reason: 'payment_reservation_timeout' },
      });
      expired += 1;
    }
  });
  return expired;
}

export class ConfiguredSender {
  constructor(db, config = defaultEnv) {
    this.db = db;
    this.config = config;
  }

  async send(userId, notificationType, title, message, payload = {}) {
    const communityId =
      payload && typeof payload === 'object' ? payload.community_id ?? null : null;
    const channel =
      payload && typeof payload === 'object' ? payload._external_channel ?? null : null;

    if (channel) {
      const user = await this.db.queryOne(`SELECT id, email, is_active FROM users WHERE id = ?`, [
        userId,
      ]);
      const preference = await this.db.queryOne(
        `SELECT * FROM notification_preferences WHERE user_id = ?`,
        [userId]
      );
      const rule = communityId
        ? await this.db.queryOne(
            `SELECT * FROM notification_rules
             WHERE community_id = ? AND notification_type = ? AND is_active = 1`,
            [communityId, notificationType]
          )
        : null;

      const mutedTypes = preference ? parseJsonColumn(preference.muted_types, []) : [];
      if (
        !user ||
        !user.is_active ||
        !preference ||
        (Array.isArray(mutedTypes) && mutedTypes.includes(notificationType))
      ) {
        return;
      }

      if (
        channel === 'email' &&
        preference.email_enabled &&
        (rule === null || Boolean(rule.email_enabled))
      ) {
        await getEmailSender(this.config).send(user.email, title, message);
      } else if (
        channel === 'push' &&
        preference.push_enabled &&
        (rule === null || Boolean(rule.push_enabled))
      ) {
        await getPushSender(this.config).send(
          userId,
          title,
          message,
          payload.content || {}
        );
      }
      return;
    }

    await notify(this.db, {
      userId,
      notificationType,
      title,
      message,
      payload,
      communityId,
      config: this.config,
    });
  }
}

export async function runOnce({ db = null, config = defaultEnv, now = new Date() } = {}) {
  const activeDb = db || getDb();
  try {
    const ticketService = await import('../src/services/ticket.service.js');
    if (typeof ticketService.expirePendingOrders === 'function') {
      await ticketService.expirePendingOrders(activeDb, { now });
    } else {
      await expirePendingOrdersFallback(activeDb, now);
    }
  } catch {
    await expirePendingOrdersFallback(activeDb, now);
  }

  await generateScheduledNotifications(activeDb, now);

  return processScheduledNotifications(activeDb, new ConfiguredSender(activeDb, config), {
    now,
    batchSize: Number(config.notificationWorkerBatchSize || 100),
  });
}

export async function main() {
  const db = getDb();
  let stopping = false;
  let wake = null;

  const handleSignal = () => {
    stopping = true;
    if (wake) wake();
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  try {
    while (!stopping) {
      await runOnce({ db, config: defaultEnv });
      if (stopping) break;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          wake = null;
          resolve();
        }, 60_000);
        wake = () => {
          clearTimeout(timer);
          wake = null;
          resolve();
        };
      });
    }
  } finally {
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
    await closeDb().catch(() => {});
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
