import crypto from 'node:crypto';
import { isUniqueConstraintError } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { eventDiscoveryFilters } from './event.service.js';

export async function saveEvent(db, user, eventId, saved) {
  if (!saved) {
    await db.execute(
      `DELETE FROM event_bookmarks WHERE user_id = ? AND event_id = ?`,
      [user.id, eventId]
    );
    return;
  }

  const filters = eventDiscoveryFilters(user, 'events');
  const visible = await db.queryOne(
    `SELECT events.id
     FROM events
     WHERE events.id = ? AND ${filters.sql}`,
    [eventId, ...filters.params]
  );
  if (!visible) {
    throw new HttpError(404, 'Event not found');
  }

  const existing = await db.queryOne(
    `SELECT id FROM event_bookmarks WHERE user_id = ? AND event_id = ?`,
    [user.id, eventId]
  );
  if (existing) {
    return;
  }

  const now = new Date();
  try {
    await db.execute(
      `INSERT INTO event_bookmarks (id, user_id, event_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), user.id, eventId, now, now]
    );
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const raced = await db.queryOne(
        `SELECT id FROM event_bookmarks WHERE user_id = ? AND event_id = ?`,
        [user.id, eventId]
      );
      if (raced) return;
    }
    throw err;
  }
}

export default {
  saveEvent,
};
