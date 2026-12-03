import { addHours, parseUtcDate } from '../utils/datetime.js';
import { notify } from './notification.service.js';

export async function generateScheduledNotifications(db, now = new Date()) {
  let created = 0;
  const tomorrowEnd = addHours(now, 24);

  const events = await db.query(
    `SELECT * FROM events
     WHERE status = 'published'
       AND deleted_at IS NULL
       AND starts_at > ?
       AND starts_at <= ?`,
    [now, tomorrowEnd]
  );

  for (const event of events) {
    const ticketRows = await db.query(
      `SELECT DISTINCT attendee_id
       FROM tickets
       WHERE event_id = ?
         AND status IN ('active', 'paid')`,
      [event.id]
    );
    const startsAt = parseUtcDate(event.starts_at) || new Date(event.starts_at);
    const datePart = startsAt.toISOString().slice(0, 10);
    for (const row of ticketRows) {
      const userId = row.attendee_id;
      const key = `event-reminder:${event.id}:${userId}:${datePart}`;
      const existing = await db.queryOne(
        `SELECT id FROM notifications WHERE deduplication_key = ?`,
        [key]
      );
      if (!existing) {
        await notify(db, {
          userId,
          notificationType: 'event_reminder',
          title: 'Event starts tomorrow',
          message: 'Your event starts tomorrow.',
          payload: { event_id: String(event.id) },
          communityId: event.community_id,
          deduplicationKey: key,
        });
        created += 1;
      }

      const checkInOpensAt = event.check_in_opens_at ? parseUtcDate(event.check_in_opens_at) : null;
      if (checkInOpensAt && checkInOpensAt.getTime() <= now.getTime()) {
        const attendance = await db.queryOne(
          `SELECT id FROM attendances WHERE event_id = ? AND user_id = ?`,
          [event.id, userId]
        );
        const checkinKey = `attendance-open:${event.id}:${userId}`;
        const existingCheckin = await db.queryOne(
          `SELECT id FROM notifications WHERE deduplication_key = ?`,
          [checkinKey]
        );
        if (!attendance && !existingCheckin) {
          await notify(db, {
            userId,
            notificationType: 'attendance_open',
            title: 'Attendance is open',
            message: 'Attendance is now open.',
            payload: { event_id: String(event.id) },
            communityId: event.community_id,
            deduplicationKey: checkinKey,
          });
          created += 1;
        }
      }
    }
  }

  const proximityReqs = await db.query(
    `SELECT m.id AS milestone_id, m.community_id, m.name AS milestone_name, mr.threshold
     FROM milestones m
     INNER JOIN milestone_requirements mr ON mr.milestone_id = m.id
     WHERE m.is_active = 1
       AND mr.metric = 'impact_points'
       AND mr.operator = '>='`
  );

  for (const reqRow of proximityReqs) {
    const pointRows = await db.query(
      `SELECT user_id, SUM(points) AS total_points
       FROM impact_transactions
       WHERE community_id = ? AND status = 'posted'
       GROUP BY user_id`,
      [reqRow.community_id]
    );
    for (const pr of pointRows) {
      const remaining = Number(reqRow.threshold) - Number(pr.total_points || 0);
      if (remaining > 0 && remaining <= 20) {
        const awarded = await db.queryOne(
          `SELECT id FROM milestone_awards WHERE milestone_id = ? AND user_id = ?`,
          [reqRow.milestone_id, pr.user_id]
        );
        const key = `milestone-proximity:${reqRow.milestone_id}:${pr.user_id}:${reqRow.threshold}`;
        const existing = await db.queryOne(
          `SELECT id FROM notifications WHERE deduplication_key = ?`,
          [key]
        );
        if (!awarded && !existing) {
          await notify(db, {
            userId: pr.user_id,
            notificationType: 'milestone_proximity',
            title: 'Milestone within reach',
            message: `You're ${remaining} Impact Points away from ${reqRow.milestone_name}.`,
            payload: {
              milestone_id: String(reqRow.milestone_id),
              points_remaining: remaining,
            },
            communityId: reqRow.community_id,
            deduplicationKey: key,
          });
          created += 1;
        }
      }
    }
  }

  const peerEvents = await db.query(
    `SELECT id, community_id
     FROM events
     WHERE peer_confirmation_enabled = 1
       AND ends_at <= ?
       AND deleted_at IS NULL`,
    [now]
  );

  for (const event of peerEvents) {
    const attendeeRows = await db.query(
      `SELECT user_id
       FROM attendances
       WHERE event_id = ?
         AND status IN ('gps_verified', 'qr_verified', 'peer_verified', 'organizer_verified')`,
      [event.id]
    );
    if (attendeeRows.length < 2) continue;

    for (const row of attendeeRows) {
      const submitted = await db.queryOne(
        `SELECT id FROM peer_confirmations WHERE event_id = ? AND confirmer_id = ?`,
        [event.id, row.user_id]
      );
      const key = `peer-confirmation-pending:${event.id}:${row.user_id}`;
      const existing = await db.queryOne(
        `SELECT id FROM notifications WHERE deduplication_key = ?`,
        [key]
      );
      if (!submitted && !existing) {
        await notify(db, {
          userId: row.user_id,
          notificationType: 'peer_confirmation_pending',
          title: 'Attendance confirmations waiting',
          message: 'You have attendance confirmations waiting.',
          payload: { event_id: String(event.id) },
          communityId: event.community_id,
          deduplicationKey: key,
        });
        created += 1;
      }
    }
  }

  return created;
}
