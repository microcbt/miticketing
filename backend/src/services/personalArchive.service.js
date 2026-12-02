import crypto from 'node:crypto';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';

export const ITEM_MODELS = Object.freeze({
  notification: { table: 'notifications', ownerCol: 'user_id' },
  ticket: { table: 'tickets', ownerCol: 'attendee_id' },
  task: { table: 'task_assignments', ownerCol: 'assignee_id' },
  opportunity: { table: 'opportunity_registrations', ownerCol: 'participant_id' },
});

export async function isEligibleForArchive(conn, kind, item) {
  if (kind === 'notification') {
    return true;
  }
  const now = new Date();
  if (kind === 'ticket') {
    if (['used', 'cancelled', 'refunded', 'expired'].includes(item.status)) {
      return true;
    }
    const event = await conn.queryOne(`SELECT ends_at FROM events WHERE id = ?`, [item.event_id]);
    const endsAt = event ? parseUtcDate(event.ends_at) : null;
    return Boolean(endsAt && endsAt < now);
  }
  if (kind === 'task') {
    return item.status === 'completed' || item.status === 'verified';
  }
  if (['completed', 'verified', 'rejected'].includes(item.status)) {
    return true;
  }
  const opp = await conn.queryOne(
    `SELECT status, ends_at FROM activity_opportunities WHERE id = ?`,
    [item.opportunity_id]
  );
  if (!opp) return false;
  if (opp.status === 'closed' || opp.status === 'cancelled') return true;
  const endsAt = parseUtcDate(opp.ends_at);
  return Boolean(endsAt && endsAt < now);
}

export async function isIssuedTicket(conn, item) {
  if (item.status === 'reserved' || item.status === 'pending_payment') {
    return false;
  }
  if (!item.order_id) {
    return true;
  }
  const order = await conn.queryOne(`SELECT status FROM orders WHERE id = ?`, [item.order_id]);
  return Boolean(order && (order.status === 'confirmed' || order.status === 'refunded'));
}

export async function setArchive(db, user, kind, itemId, archived) {
  const spec = ITEM_MODELS[kind];
  if (!spec) {
    throw new HttpError(422, 'Unsupported personal item kind');
  }

  return db.transaction(async (conn) => {
    await conn.queryOne(`SELECT id FROM users WHERE id = ? FOR UPDATE`, [user.id]);
    const item = await conn.queryOne(`SELECT * FROM ${spec.table} WHERE id = ?`, [itemId]);
    if (
      !item ||
      item[spec.ownerCol] !== user.id ||
      (kind === 'ticket' && !(await isIssuedTicket(conn, item)))
    ) {
      throw new HttpError(404, 'Personal item not found');
    }

    const preference = await conn.queryOne(
      `SELECT id FROM personal_archives WHERE user_id = ? AND item_type = ? AND item_id = ?`,
      [user.id, kind, itemId]
    );

    if (archived) {
      if (!(await isEligibleForArchive(conn, kind, item))) {
        throw new HttpError(409, 'Only historical or completed records may be archived');
      }
      if (!preference) {
        await conn.execute(
          `INSERT INTO personal_archives (id, user_id, item_type, item_id, archived_at)
           VALUES (?, ?, ?, ?, ?)`,
          [crypto.randomUUID(), user.id, kind, itemId, new Date()]
        );
      }
    } else if (preference) {
      await conn.execute(`DELETE FROM personal_archives WHERE id = ?`, [preference.id]);
    }
  });
}

export async function listArchives(db, user) {
  const rows = await db.query(
    `SELECT item_type, item_id FROM personal_archives WHERE user_id = ?`,
    [user.id]
  );
  return rows.map((row) => ({
    item_type: row.item_type,
    item_id: String(row.item_id),
  }));
}

export async function personalItems(db, user, kind, offset = 0) {
  const spec = ITEM_MODELS[kind];
  if (!spec) {
    throw new HttpError(422, 'Unsupported personal item kind');
  }

  const safeOffset = Math.max(0, Number(offset) || 0);
  let items;
  if (kind === 'ticket') {
    items = await db.query(
      `SELECT t.*
       FROM tickets t
       LEFT JOIN orders o ON o.id = t.order_id
       WHERE t.attendee_id = ?
         AND t.status NOT IN ('reserved', 'pending_payment')
         AND (t.order_id IS NULL OR o.status IN ('confirmed', 'refunded'))
       ORDER BY t.created_at DESC, t.id ASC
       LIMIT 50 OFFSET ?`,
      [user.id, safeOffset]
    );
  } else {
    items = await db.query(
      `SELECT *
       FROM ${spec.table}
       WHERE ${spec.ownerCol} = ?
       ORDER BY created_at DESC, id ASC
       LIMIT 50 OFFSET ?`,
      [user.id, safeOffset]
    );
  }

  const archiveRows = await db.query(
    `SELECT item_id FROM personal_archives WHERE user_id = ? AND item_type = ?`,
    [user.id, kind]
  );
  const archivedIds = new Set(archiveRows.map((r) => String(r.item_id)));

  const result = [];
  for (const item of items) {
    let title = item.title;
    if (kind === 'ticket') {
      const event = await db.queryOne(`SELECT title FROM events WHERE id = ?`, [item.event_id]);
      title = event?.title || '';
    } else if (kind === 'task') {
      const task = await db.queryOne(`SELECT title FROM tasks WHERE id = ?`, [item.task_id]);
      title = task?.title || '';
    } else if (kind === 'opportunity') {
      const opp = await db.queryOne(
        `SELECT title FROM activity_opportunities WHERE id = ?`,
        [item.opportunity_id]
      );
      title = opp?.title || '';
    }
    const status =
      kind === 'notification' ? (item.read_at ? 'read' : 'unread') : item.status;

    result.push({
      id: String(item.id),
      title,
      status,
      archived: archivedIds.has(String(item.id)),
      eligible: await isEligibleForArchive(db, kind, item),
      created_at: toIsoUtc(item.created_at),
    });
  }
  return result;
}
