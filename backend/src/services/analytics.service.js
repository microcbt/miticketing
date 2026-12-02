import {
  EVENT_MANAGEMENT_STAFF_ROLES,
  MembershipRole,
  MembershipStatus,
  requireCommunityRole,
  requireEventStaffAuthority,
} from '../middleware/role.middleware.js';
import { addDays, parseUtcDate } from '../utils/datetime.js';
import { formatDecimal } from '../utils/decimal.js';
import { HttpError } from '../utils/http.js';
import { currentRank } from './recognition.service.js';

export async function eventSummary(db, eventId, user) {
  const event = await db.queryOne(`SELECT * FROM events WHERE id = ?`, [eventId]);
  if (!event) {
    throw new HttpError(404, 'Event not found');
  }
  await requireEventStaffAuthority(db, event, user, {
    staffRoles: EVENT_MANAGEMENT_STAFF_ROLES,
  });

  const ticketsRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM tickets WHERE event_id = ?`,
    [eventId]
  );
  const attendanceTotalRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM attendances WHERE event_id = ?`,
    [eventId]
  );
  const verifiedRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM attendances
     WHERE event_id = ? AND status IN ('gps_verified', 'qr_verified', 'peer_verified', 'organizer_verified')`,
    [eventId]
  );
  const tasksRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM tasks WHERE event_id = ?`,
    [eventId]
  );
  const contribRow = await db.queryOne(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM contributions WHERE event_id = ?`,
    [eventId]
  );
  const badgesRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM badge_awards WHERE event_id = ? AND revoked_at IS NULL`,
    [eventId]
  );
  const impactRow = await db.queryOne(
    `SELECT COALESCE(SUM(points), 0) AS total FROM impact_transactions WHERE event_id = ?`,
    [eventId]
  );

  return {
    event_id: String(event.id),
    tickets: Number(ticketsRow?.cnt || 0),
    checked_in: Number(attendanceTotalRow?.cnt || 0),
    verified: Number(verifiedRow?.cnt || 0),
    tasks: Number(tasksRow?.cnt || 0),
    contribution_amount: formatDecimal(contribRow?.total ?? 0, 2),
    badges_earned: Number(badgesRow?.cnt || 0),
    impact_points: Number(impactRow?.total || 0),
  };
}

export async function communitySummary(db, communityId, user) {
  await requireCommunityRole(db, communityId, user, MembershipRole.ADMIN);
  const community = await db.queryOne(`SELECT * FROM communities WHERE id = ?`, [communityId]);

  const activeRows = await db.query(
    `SELECT user_id FROM memberships WHERE community_id = ? AND status = ?`,
    [communityId, MembershipStatus.ACTIVE]
  );
  const activeUserIds = activeRows.map((r) => r.user_id);

  const badgeRows = await db.query(
    `SELECT b.name, COUNT(ba.id) AS awards
     FROM badges b
     INNER JOIN badge_awards ba ON ba.badge_id = b.id
     WHERE b.community_id = ? AND ba.revoked_at IS NULL
     GROUP BY b.id, b.name
     ORDER BY b.name ASC`,
    [communityId]
  );

  const rankCounts = {};
  for (const memberId of activeUserIds) {
    const rank = await currentRank(db, memberId, communityId);
    if (rank) {
      rankCounts[rank.name] = (rankCounts[rank.name] || 0) + 1;
    }
  }

  const attendanceTimestamps = await db.query(
    `SELECT a.checked_in_at
     FROM attendances a
     INNER JOIN events e ON e.id = a.event_id
     WHERE e.community_id = ?
       AND a.checked_in_at IS NOT NULL
       AND a.status NOT IN ('not_checked_in', 'rejected')
     ORDER BY a.checked_in_at ASC`,
    [communityId]
  );

  const attendanceCounts = {};
  for (const row of attendanceTimestamps) {
    const dt = parseUtcDate(row.checked_in_at);
    if (dt) {
      const period = dt.toISOString().slice(0, 7);
      attendanceCounts[period] = (attendanceCounts[period] || 0) + 1;
    }
  }

  const cutoff = addDays(new Date(), -30);
  const eligibleRows = await db.query(
    `SELECT user_id FROM memberships
     WHERE community_id = ? AND status = ? AND joined_at <= ?`,
    [communityId, MembershipStatus.ACTIVE, cutoff]
  );
  const eligibleIds = eligibleRows.map((r) => r.user_id);

  let retained = 0;
  if (eligibleIds.length > 0) {
    const placeholders = eligibleIds.map(() => '?').join(', ');
    const retainedRow = await db.queryOne(
      `SELECT COUNT(DISTINCT a.user_id) AS cnt
       FROM attendances a
       INNER JOIN events e ON e.id = a.event_id
       WHERE a.user_id IN (${placeholders})
         AND e.community_id = ?
         AND a.checked_in_at >= ?
         AND a.status NOT IN ('not_checked_in', 'rejected')`,
      [...eligibleIds, communityId, cutoff]
    );
    retained = Number(retainedRow?.cnt || 0);
  }

  const membersRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM memberships WHERE community_id = ?`,
    [communityId]
  );
  const eventsRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM events WHERE community_id = ?`,
    [communityId]
  );
  const ticketsRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM tickets t
     INNER JOIN events e ON e.id = t.event_id
     WHERE e.community_id = ?`,
    [communityId]
  );
  const attendanceRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM attendances a
     INNER JOIN events e ON e.id = a.event_id
     WHERE e.community_id = ?`,
    [communityId]
  );
  const tasksRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM tasks WHERE community_id = ?`,
    [communityId]
  );
  const contribRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM contributions WHERE community_id = ?`,
    [communityId]
  );
  const impactRow = await db.queryOne(
    `SELECT COALESCE(SUM(points), 0) AS total FROM impact_transactions WHERE community_id = ?`,
    [communityId]
  );
  const revenueRow = await db.queryOne(
    `SELECT COALESCE(SUM(p.amount), 0) AS total
     FROM payments p
     INNER JOIN orders o ON o.id = p.order_id
     INNER JOIN events e ON e.id = o.event_id
     WHERE e.community_id = ? AND p.status = 'successful'`,
    [communityId]
  );

  return {
    community_id: String(community.id),
    members: Number(membersRow?.cnt || 0),
    active_members: activeUserIds.length,
    events: Number(eventsRow?.cnt || 0),
    tickets: Number(ticketsRow?.cnt || 0),
    attendance: Number(attendanceRow?.cnt || 0),
    tasks: Number(tasksRow?.cnt || 0),
    contributions: Number(contribRow?.cnt || 0),
    impact_points: Number(impactRow?.total || 0),
    revenue: formatDecimal(revenueRow?.total ?? 0, 2),
    badge_distribution: badgeRows.map((r) => ({ name: r.name, awards: Number(r.awards) })),
    rank_distribution: Object.entries(rankCounts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, members]) => ({ name, members })),
    participation_trends: Object.entries(attendanceCounts).map(([period, attendances]) => ({
      period,
      attendances,
    })),
    retention: {
      eligible_members: eligibleIds.length,
      retained_members: retained,
      rate:
        eligibleIds.length > 0
          ? Math.round((retained / eligibleIds.length) * 10000) / 10000
          : 0.0,
    },
  };
}

export async function organizerSummary(db, user) {
  const now = new Date();
  const upcomingRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM events
     WHERE organizer_id = ? AND starts_at >= ? AND deleted_at IS NULL`,
    [user.id, now]
  );
  const totalEventsRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM events WHERE organizer_id = ? AND deleted_at IS NULL`,
    [user.id]
  );
  const ticketSalesRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM tickets t
     INNER JOIN events e ON e.id = t.event_id
     WHERE e.organizer_id = ? AND e.deleted_at IS NULL`,
    [user.id]
  );
  const revenueRow = await db.queryOne(
    `SELECT COALESCE(SUM(p.amount), 0) AS total
     FROM payments p
     INNER JOIN orders o ON o.id = p.order_id
     INNER JOIN events e ON e.id = o.event_id
     WHERE e.organizer_id = ? AND e.deleted_at IS NULL AND p.status = 'successful'`,
    [user.id]
  );
  const registrationsRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM orders o
     INNER JOIN events e ON e.id = o.event_id
     WHERE e.organizer_id = ? AND e.deleted_at IS NULL`,
    [user.id]
  );
  const attendanceRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM attendances a
     INNER JOIN events e ON e.id = a.event_id
     WHERE e.organizer_id = ? AND e.deleted_at IS NULL`,
    [user.id]
  );
  const verifiedAttendanceRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM attendances a
     INNER JOIN events e ON e.id = a.event_id
     WHERE e.organizer_id = ? AND e.deleted_at IS NULL
       AND a.status NOT IN ('not_checked_in', 'checked_in', 'rejected')`,
    [user.id]
  );
  const pendingTasksRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM task_assignments ta
     INNER JOIN tasks t ON t.id = ta.task_id
     INNER JOIN events e ON e.id = t.event_id
     WHERE e.organizer_id = ? AND e.deleted_at IS NULL
       AND ta.status IN ('assigned', 'submitted')`,
    [user.id]
  );
  const contributionsRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM contributions c
     INNER JOIN events e ON e.id = c.event_id
     WHERE e.organizer_id = ? AND e.deleted_at IS NULL`,
    [user.id]
  );
  const engagementRow = await db.queryOne(
    `SELECT COALESCE(SUM(it.points), 0) AS total
     FROM impact_transactions it
     INNER JOIN events e ON e.id = it.event_id
     WHERE e.organizer_id = ? AND e.deleted_at IS NULL AND it.status = 'posted'`,
    [user.id]
  );
  const topRows = await db.query(
    `SELECT it.user_id, SUM(it.points) AS score
     FROM impact_transactions it
     INNER JOIN events e ON e.id = it.event_id
     WHERE e.organizer_id = ? AND e.deleted_at IS NULL AND it.status = 'posted'
     GROUP BY it.user_id
     ORDER BY score DESC
     LIMIT 10`,
    [user.id]
  );
  const badgeDist = await db.query(
    `SELECT b.name, COUNT(ba.id) AS awards
     FROM badges b
     INNER JOIN badge_awards ba ON ba.badge_id = b.id
     WHERE b.community_id IN (
       SELECT DISTINCT community_id FROM events WHERE organizer_id = ? AND deleted_at IS NULL
     ) AND ba.revoked_at IS NULL
     GROUP BY b.id, b.name
     ORDER BY b.name ASC`,
    [user.id]
  );
  const milestoneDist = await db.query(
    `SELECT m.name, COUNT(ma.id) AS awards
     FROM milestones m
     INNER JOIN milestone_awards ma ON ma.milestone_id = m.id
     WHERE m.community_id IN (
       SELECT DISTINCT community_id FROM events WHERE organizer_id = ? AND deleted_at IS NULL
     )
     GROUP BY m.id, m.name
     ORDER BY m.name ASC`,
    [user.id]
  );

  return {
    upcoming_events: Number(upcomingRow?.cnt || 0),
    total_events: Number(totalEventsRow?.cnt || 0),
    ticket_sales: Number(ticketSalesRow?.cnt || 0),
    revenue: formatDecimal(revenueRow?.total ?? 0, 2),
    registrations: Number(registrationsRow?.cnt || 0),
    attendance: Number(attendanceRow?.cnt || 0),
    verified_attendance: Number(verifiedAttendanceRow?.cnt || 0),
    pending_tasks: Number(pendingTasksRow?.cnt || 0),
    contributions: Number(contributionsRow?.cnt || 0),
    engagement: Number(engagementRow?.total || 0),
    top_participants: topRows.map((r) => ({
      user_id: String(r.user_id),
      score: Number(r.score),
    })),
    achievement_distribution: {
      badges: badgeDist.map((r) => ({ name: r.name, awards: Number(r.awards) })),
      milestones: milestoneDist.map((r) => ({ name: r.name, awards: Number(r.awards) })),
    },
  };
}

export default {
  eventSummary,
  communitySummary,
  organizerSummary,
};
