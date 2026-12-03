import crypto from 'node:crypto';
import { getDb, isUniqueConstraintError } from '../config/db.js';
import { env } from '../config/env.js';
import { coverDeliveryUrl } from '../integrations/storage/index.js';
import {
  CommunityLifecycleStatus,
  MembershipRole,
  MembershipStatus,
  PlatformRole,
  requireCommunityRole,
} from '../middleware/role.middleware.js';
import { audit } from '../services/audit.service.js';
import * as governance from '../services/governance.service.js';
import { notify } from '../services/notification.service.js';
import { currentRank } from '../services/recognition.service.js';
import { addDays, parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { formatDecimal } from '../utils/decimal.js';
import { HttpError } from '../utils/http.js';
import { escapeLike } from '../utils/slug.js';

const MEMBER_SEARCH_LIMIT = 10;

export function serializeCommunity(row) {
  return {
    id: String(row.id),
    name: row.name,
    slug: row.slug,
    description: row.description ?? null,
    logo_url: row.logo_url ?? null,
    is_public: Boolean(row.is_public),
    is_active: Boolean(row.is_active),
    membership_access: row.membership_access,
    organization_id: String(row.organization_id),
    lifecycle_status: row.lifecycle_status,
    submitted_by_id: row.submitted_by_id ? String(row.submitted_by_id) : null,
    reviewed_at: toIsoUtc(row.reviewed_at),
  };
}

function serializeMemberPayload(membership, profile, viewerId, email = null) {
  const visible =
    profile !== null &&
    profile !== undefined &&
    (profile.visibility !== 'private' || membership.user_id === viewerId);
  const data = {
    id: String(membership.id),
    user_id: String(membership.user_id),
    role: membership.role,
    status: membership.status,
  };
  if (visible) {
    data.username = profile.username;
    data.display_name = profile.display_name;
    data.photo_url = profile.photo_url ?? null;
    data.joined_at = toIsoUtc(membership.joined_at);
    data.created_at = toIsoUtc(membership.created_at);
  }
  if (email !== null && email !== undefined) {
    data.email = email;
  }
  return data;
}

async function loadManagedMember(db, membership, viewerId) {
  const target = await db.queryOne(`SELECT email FROM users WHERE id = ?`, [membership.user_id]);
  const profile = await db.queryOne(
    `SELECT username, display_name, photo_url, visibility FROM profiles WHERE user_id = ?`,
    [membership.user_id]
  );
  return serializeMemberPayload(membership, profile, viewerId, target ? target.email : null);
}

export async function myCommunities(req, res) {
  const db = req.app?.locals?.db || getDb();
  const rows = await db.query(
    `SELECT m.id AS m_id, m.community_id, m.role, m.status, m.created_at AS m_created_at,
            c.id, c.name, c.slug, c.description, c.logo_url, c.is_public, c.is_active,
            c.membership_access, c.organization_id, c.lifecycle_status, c.submitted_by_id, c.reviewed_at
     FROM memberships m
     INNER JOIN communities c ON c.id = m.community_id
     WHERE m.user_id = ?
     ORDER BY m.created_at ASC`,
    [req.user.id]
  );

  return res.status(200).json(
    rows.map((row) => ({
      id: String(row.community_id),
      community: serializeCommunity(row),
      membership: {
        id: String(row.m_id),
        role: row.role,
        status: row.status,
        created_at: toIsoUtc(row.m_created_at),
      },
    }))
  );
}

export async function discoverCommunities(req, res) {
  const db = req.app?.locals?.db || getDb();
  const q = String(req.validatedQuery?.q || '').slice(0, 100).toLowerCase();
  const offset = Math.max(0, Number(req.validatedQuery?.offset || 0));
  const pattern = `%${escapeLike(q)}%`;

  const rows = await db.query(
    `SELECT *
     FROM communities
     WHERE is_public = 1
       AND is_active = 1
       AND deleted_at IS NULL
       AND LOWER(name) LIKE ? ESCAPE '!'
     ORDER BY name ASC, id ASC
     LIMIT 50 OFFSET ?`,
    [pattern, offset]
  );

  const membershipByCommunity = new Map();
  if (rows.length > 0) {
    const ids = rows.map((c) => c.id);
    const placeholders = ids.map(() => '?').join(', ');
    const memberships = await db.query(
      `SELECT community_id, role, status
       FROM memberships
       WHERE user_id = ? AND community_id IN (${placeholders})`,
      [req.user.id, ...ids]
    );
    for (const m of memberships) {
      membershipByCommunity.set(m.community_id, { role: m.role, status: m.status });
    }
  }

  return res.status(200).json(
    rows.map((item) => ({
      ...serializeCommunity(item),
      membership: membershipByCommunity.get(item.id) || null,
    }))
  );
}

export async function organizerDashboard(req, res) {
  const db = req.app?.locals?.db || getDb();
  const userId = req.user.id;
  const now = new Date();

  const eventRows = await db.query(
    `SELECT id, community_id, starts_at
     FROM events
     WHERE organizer_id = ? AND deleted_at IS NULL`,
    [userId]
  );
  const totalEvents = eventRows.length;
  const upcomingEvents = eventRows.filter((e) => {
    const startsAt = parseUtcDate(e.starts_at);
    return startsAt && startsAt >= now;
  }).length;

  const eventIds = eventRows.map((e) => e.id);
  const communityIds = Array.from(new Set(eventRows.map((e) => e.community_id)));

  let badgeDistribution = [];
  let milestoneDistribution = [];
  if (communityIds.length > 0) {
    const cPlaceholders = communityIds.map(() => '?').join(', ');
    badgeDistribution = await db.query(
      `SELECT b.name, COUNT(ba.id) AS awards
       FROM badges b
       INNER JOIN badge_awards ba ON ba.badge_id = b.id
       WHERE b.community_id IN (${cPlaceholders}) AND ba.revoked_at IS NULL
       GROUP BY b.id, b.name
       ORDER BY b.name ASC`,
      communityIds
    );
    milestoneDistribution = await db.query(
      `SELECT m.name, COUNT(ma.id) AS awards
       FROM milestones m
       INNER JOIN milestone_awards ma ON ma.milestone_id = m.id
       WHERE m.community_id IN (${cPlaceholders})
       GROUP BY m.id, m.name
       ORDER BY m.name ASC`,
      communityIds
    );
  }

  let ticketSales = 0;
  let revenue = '0.00';
  let registrations = 0;
  let attendance = 0;
  let verifiedAttendance = 0;
  let pendingTasks = 0;
  let contributions = 0;
  let engagement = 0;
  let topParticipants = [];

  if (eventIds.length > 0) {
    const ePlaceholders = eventIds.map(() => '?').join(', ');

    const ticketRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM tickets WHERE event_id IN (${ePlaceholders})`,
      eventIds
    );
    ticketSales = Number(ticketRow?.cnt || 0);

    const revRow = await db.queryOne(
      `SELECT COALESCE(SUM(p.amount), 0) AS total
       FROM payments p
       INNER JOIN orders o ON o.id = p.order_id
       WHERE o.event_id IN (${ePlaceholders}) AND p.status = 'successful'`,
      eventIds
    );
    revenue = formatDecimal(revRow?.total ?? 0, 2);

    const regRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM orders WHERE event_id IN (${ePlaceholders})`,
      eventIds
    );
    registrations = Number(regRow?.cnt || 0);

    const attRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM attendances WHERE event_id IN (${ePlaceholders})`,
      eventIds
    );
    attendance = Number(attRow?.cnt || 0);

    const verAttRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt
       FROM attendances
       WHERE event_id IN (${ePlaceholders})
         AND status NOT IN ('not_checked_in', 'checked_in', 'rejected')`,
      eventIds
    );
    verifiedAttendance = Number(verAttRow?.cnt || 0);

    const taskRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt
       FROM task_assignments ta
       INNER JOIN tasks t ON t.id = ta.task_id
       WHERE t.event_id IN (${ePlaceholders})
         AND ta.status IN ('assigned', 'submitted')`,
      eventIds
    );
    pendingTasks = Number(taskRow?.cnt || 0);

    const contribRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM contributions WHERE event_id IN (${ePlaceholders})`,
      eventIds
    );
    contributions = Number(contribRow?.cnt || 0);

    const engRow = await db.queryOne(
      `SELECT COALESCE(SUM(points), 0) AS total
       FROM impact_transactions
       WHERE event_id IN (${ePlaceholders}) AND status = 'posted'`,
      eventIds
    );
    engagement = Number(engRow?.total || 0);

    const topRows = await db.query(
      `SELECT user_id, SUM(points) AS score
       FROM impact_transactions
       WHERE event_id IN (${ePlaceholders}) AND status = 'posted'
       GROUP BY user_id
       ORDER BY SUM(points) DESC
       LIMIT 10`,
      eventIds
    );
    topParticipants = topRows.map((row) => ({
      user_id: String(row.user_id),
      score: Number(row.score || 0),
    }));
  }

  return res.status(200).json({
    upcoming_events: upcomingEvents,
    total_events: totalEvents,
    ticket_sales: ticketSales,
    revenue,
    registrations,
    attendance,
    verified_attendance: verifiedAttendance,
    pending_tasks: pendingTasks,
    contributions,
    engagement,
    top_participants: topParticipants,
    achievement_distribution: {
      badges: badgeDistribution.map((b) => ({ name: b.name, awards: Number(b.awards) })),
      milestones: milestoneDistribution.map((m) => ({ name: m.name, awards: Number(m.awards) })),
    },
  });
}

export async function organizerEvents(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const rows = await db.query(
    `SELECT e.id, e.community_id, e.title, e.description, e.status, e.starts_at, e.ends_at,
            e.category, e.cover_image_url, e.online_url, e.venue_id,
            v.name AS venue_name, v.address AS venue_address, v.city AS venue_city,
            v.region AS venue_region, v.lga AS venue_lga, v.country_code AS venue_country_code,
            v.latitude AS venue_latitude, v.longitude AS venue_longitude
     FROM events e
     LEFT JOIN venues v ON v.id = e.venue_id
     WHERE e.organizer_id = ? AND e.deleted_at IS NULL
     ORDER BY e.starts_at ASC, e.created_at ASC`,
    [req.user.id]
  );

  const result = [];
  for (const row of rows) {
    result.push({
      id: String(row.id),
      community_id: String(row.community_id),
      title: row.title,
      description: row.description,
      status: row.status,
      starts_at: toIsoUtc(row.starts_at),
      ends_at: toIsoUtc(row.ends_at),
      category: row.category,
      cover_image_url: await coverDeliveryUrl(
        row.cover_image_url,
        row.community_id,
        row.id,
        config
      ),
      online_url: row.online_url ?? null,
      venue: row.venue_id
        ? {
            name: row.venue_name,
            address: row.venue_address,
            city: row.venue_city ?? null,
            region: row.venue_region ?? null,
            lga: row.venue_lga ?? null,
            country_code: row.venue_country_code,
            latitude: row.venue_latitude !== null && row.venue_latitude !== undefined ? String(row.venue_latitude) : null,
            longitude: row.venue_longitude !== null && row.venue_longitude !== undefined ? String(row.venue_longitude) : null,
          }
        : null,
    });
  }

  return res.status(200).json(result);
}

export async function communityDetail(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, MembershipRole.MEMBER);

  const community = await db.queryOne(
    `SELECT * FROM communities WHERE id = ? AND deleted_at IS NULL`,
    [communityId]
  );
  if (!community) {
    throw new HttpError(404, 'Community not found');
  }

  const count = async (sql, params) => {
    const row = await db.queryOne(sql, params);
    return Number(row?.cnt || 0);
  };

  return res.status(200).json({
    id: String(community.id),
    name: community.name,
    slug: community.slug,
    logo_url: community.logo_url ?? null,
    description: community.description ?? null,
    membership_access: community.membership_access,
    is_public: Boolean(community.is_public),
    counts: {
      members: await count(
        `SELECT COUNT(*) AS cnt FROM memberships WHERE community_id = ? AND status = 'active'`,
        [communityId]
      ),
      administrators: await count(
        `SELECT COUNT(*) AS cnt FROM memberships WHERE community_id = ? AND status = 'active' AND role IN ('organizer', 'admin')`,
        [communityId]
      ),
      events: await count(
        `SELECT COUNT(*) AS cnt FROM events WHERE community_id = ? AND deleted_at IS NULL`,
        [communityId]
      ),
      tasks: await count(`SELECT COUNT(*) AS cnt FROM tasks WHERE community_id = ?`, [communityId]),
      activities: await count(
        `SELECT COUNT(*) AS cnt FROM activities WHERE community_id = ?`,
        [communityId]
      ),
      contributions: await count(
        `SELECT COUNT(*) AS cnt FROM contributions WHERE community_id = ?`,
        [communityId]
      ),
      ranks: await count(`SELECT COUNT(*) AS cnt FROM ranks WHERE community_id = ?`, [communityId]),
      badges: await count(`SELECT COUNT(*) AS cnt FROM badges WHERE community_id = ?`, [
        communityId,
      ]),
      milestones: await count(`SELECT COUNT(*) AS cnt FROM milestones WHERE community_id = ?`, [
        communityId,
      ]),
    },
  });
}

export async function communityAnalytics(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, MembershipRole.ADMIN);

  const community = await db.queryOne(`SELECT id FROM communities WHERE id = ?`, [communityId]);
  if (!community) {
    throw new HttpError(404, 'Community not found');
  }

  const activeMembers = await db.query(
    `SELECT user_id, joined_at
     FROM memberships
     WHERE community_id = ? AND status = 'active'`,
    [communityId]
  );
  const activeUserIds = activeMembers.map((m) => m.user_id);

  const badgeRows = await db.query(
    `SELECT b.name, COUNT(ba.id) AS awards
     FROM badges b
     INNER JOIN badge_awards ba ON ba.badge_id = b.id
     WHERE b.community_id = ? AND ba.revoked_at IS NULL
     GROUP BY b.id, b.name
     ORDER BY b.name ASC`,
    [communityId]
  );

  const rankCounts = new Map();
  for (const memberId of activeUserIds) {
    const rank = await currentRank(db, memberId, communityId);
    if (rank) {
      rankCounts.set(rank.name, (rankCounts.get(rank.name) || 0) + 1);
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

  const attendanceCounts = new Map();
  for (const row of attendanceTimestamps) {
    const iso = toIsoUtc(row.checked_in_at);
    if (iso) {
      const period = iso.slice(0, 7);
      attendanceCounts.set(period, (attendanceCounts.get(period) || 0) + 1);
    }
  }

  const cutoff = addDays(new Date(), -30);
  const eligibleIds = activeMembers
    .filter((m) => {
      const joined = parseUtcDate(m.joined_at);
      return joined && joined <= cutoff;
    })
    .map((m) => m.user_id);

  let retained = 0;
  if (eligibleIds.length > 0) {
    const placeholders = eligibleIds.map(() => '?').join(', ');
    const retRow = await db.queryOne(
      `SELECT COUNT(DISTINCT a.user_id) AS cnt
       FROM attendances a
       INNER JOIN events e ON e.id = a.event_id
       WHERE e.community_id = ?
         AND a.user_id IN (${placeholders})
         AND a.checked_in_at >= ?
         AND a.status NOT IN ('not_checked_in', 'rejected')`,
      [communityId, ...eligibleIds, cutoff]
    );
    retained = Number(retRow?.cnt || 0);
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
    `SELECT COUNT(*) AS cnt FROM tickets t INNER JOIN events e ON e.id = t.event_id WHERE e.community_id = ?`,
    [communityId]
  );
  const attTotalRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM attendances a INNER JOIN events e ON e.id = a.event_id WHERE e.community_id = ?`,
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
  const revRow = await db.queryOne(
    `SELECT COALESCE(SUM(p.amount), 0) AS total
     FROM payments p
     INNER JOIN orders o ON o.id = p.order_id
     INNER JOIN events e ON e.id = o.event_id
     WHERE e.community_id = ? AND p.status = 'successful'`,
    [communityId]
  );

  return res.status(200).json({
    community_id: String(community.id),
    members: Number(membersRow?.cnt || 0),
    active_members: activeUserIds.length,
    events: Number(eventsRow?.cnt || 0),
    tickets: Number(ticketsRow?.cnt || 0),
    attendance: Number(attTotalRow?.cnt || 0),
    tasks: Number(tasksRow?.cnt || 0),
    contributions: Number(contribRow?.cnt || 0),
    impact_points: Number(impactRow?.total || 0),
    revenue: formatDecimal(revRow?.total ?? 0, 2),
    badge_distribution: badgeRows.map((r) => ({ name: r.name, awards: Number(r.awards) })),
    rank_distribution: Array.from(rankCounts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, members]) => ({ name, members })),
    participation_trends: Array.from(attendanceCounts.entries()).map(([period, count]) => ({
      period,
      attendances: count,
    })),
    retention: {
      eligible_members: eligibleIds.length,
      retained_members: retained,
      rate:
        eligibleIds.length > 0
          ? Math.round((retained / eligibleIds.length) * 10000) / 10000
          : 0.0,
    },
  });
}

export async function createCommunity(req, res) {
  const db = req.app?.locals?.db || getDb();
  const user = req.user;
  if (!user.email_verified_at) {
    throw new HttpError(403, 'Verify your email before creating or applying for a community');
  }

  const payload = req.body;
  const directCreation = payload.organization_id !== null && payload.organization_id !== undefined;
  const now = new Date();

  const created = await db.transaction(async (conn) => {
    let organization;
    let initialAdmin = user;

    if (directCreation) {
      organization = await conn.queryOne(
        `SELECT * FROM organizations WHERE id = ? AND is_active = 1`,
        [payload.organization_id]
      );
      if (!organization) {
        throw new HttpError(404, 'Organization not found');
      }

      if (user.role === PlatformRole.SUPER_ADMIN) {
        if (!payload.initial_admin_user_id) {
          throw new HttpError(422, 'Select an initial Community Admin');
        }
        const candidate = await conn.queryOne(`SELECT * FROM users WHERE id = ?`, [
          payload.initial_admin_user_id,
        ]);
        initialAdmin = governance.requireVerifiedAdminCandidate(candidate);
      } else {
        const authRow = await conn.queryOne(
          `SELECT c.id AS community_id
           FROM communities c
           INNER JOIN memberships m ON m.community_id = c.id
           WHERE m.user_id = ?
             AND m.role = 'admin'
             AND m.status = 'active'
             AND c.organization_id = ?
             AND c.is_active = 1
             AND c.deleted_at IS NULL`,
          [user.id, organization.id]
        );
        if (!authRow) {
          throw new HttpError(403, 'Organization administrator authority required');
        }
        await governance.communityForUpdate(conn, authRow.community_id);
        const recheck = await conn.queryOne(
          `SELECT id
           FROM memberships
           WHERE community_id = ? AND user_id = ? AND role = 'admin' AND status = 'active'`,
          [authRow.community_id, user.id]
        );
        if (!recheck) {
          throw new HttpError(403, 'Organization administrator authority required');
        }
        if (payload.initial_admin_user_id && payload.initial_admin_user_id !== user.id) {
          throw new HttpError(403, 'Only a Super Admin can select another initial administrator');
        }
      }
    } else {
      const orgId = crypto.randomUUID();
      try {
        await conn.execute(
          `INSERT INTO organizations
             (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
          [orgId, user.id, payload.name, `${payload.slug}-org`, now, now]
        );
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          throw new HttpError(409, 'Community or organization slug already exists');
        }
        throw err;
      }
      organization = { id: orgId };
    }

    const lifecycleStatus = directCreation
      ? CommunityLifecycleStatus.ACTIVE
      : payload.submit_for_review
      ? CommunityLifecycleStatus.PENDING_REVIEW
      : CommunityLifecycleStatus.DRAFT;

    const communityId = crypto.randomUUID();
    try {
      await conn.execute(
        `INSERT INTO communities
           (id, organization_id, name, slug, description, logo_url, is_public, is_active,
            lifecycle_status, submitted_by_id, membership_access, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          communityId,
          organization.id,
          payload.name,
          payload.slug,
          payload.description ?? null,
          payload.logo_url ?? null,
          payload.is_public,
          directCreation,
          lifecycleStatus,
          user.id,
          payload.membership_access,
          now,
          now,
        ]
      );
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new HttpError(409, 'Community slug already exists');
      }
      throw err;
    }

    const membershipId = crypto.randomUUID();
    const adminUserId = directCreation ? initialAdmin.id : user.id;
    const memberStatus = directCreation ? MembershipStatus.ACTIVE : MembershipStatus.PENDING;
    await conn.execute(
      `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        membershipId,
        communityId,
        adminUserId,
        MembershipRole.ADMIN,
        memberStatus,
        directCreation ? now : null,
        now,
        now,
      ]
    );

    const membership = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [
      membershipId,
    ]);
    if (directCreation) {
      await governance.recordMembership(
        conn,
        membership,
        user,
        'admin_assigned',
        null,
        'Initial administrator for organization-scoped community creation'
      );
    }

    const action = directCreation
      ? 'community.created'
      : payload.submit_for_review
      ? 'community.application_submitted'
      : 'community.draft_created';

    await audit(conn, {
      actorId: user.id,
      communityId,
      action,
      targetType: 'community',
      targetId: communityId,
      metadata: {
        organization_id: String(organization.id),
        lifecycle_status: lifecycleStatus,
      },
    });

    if (!directCreation && payload.submit_for_review) {
      const superAdmins = await conn.query(
        `SELECT id FROM users WHERE role = 'super_admin' AND is_active = 1`
      );
      for (const sa of superAdmins) {
        await notify(conn, {
          userId: sa.id,
          notificationType: 'community_application_submitted',
          title: 'Community application submitted',
          message: `${payload.name} is ready for review.`,
          payload: { community_id: String(communityId) },
          communityId,
        });
      }
    }

    return conn.queryOne(`SELECT * FROM communities WHERE id = ?`, [communityId]);
  });

  return res.status(201).json(serializeCommunity(created));
}

export async function submitCommunityApplication(req, res) {
  const db = req.app?.locals?.db || getDb();
  const user = req.user;
  const { communityId } = req.params;

  if (!user.email_verified_at) {
    throw new HttpError(403, 'Verify your email before submitting a community application');
  }

  const updated = await db.transaction(async (conn) => {
    const community = await governance.communityForUpdate(conn, communityId, { active: false });
    if (community.submitted_by_id !== user.id) {
      throw new HttpError(404, 'Community application not found');
    }
    if (community.lifecycle_status === CommunityLifecycleStatus.PENDING_REVIEW) {
      return community;
    }
    if (community.lifecycle_status !== CommunityLifecycleStatus.DRAFT) {
      throw new HttpError(409, 'Only draft community applications can be submitted');
    }

    const now = new Date();
    await conn.execute(
      `UPDATE communities SET lifecycle_status = ?, updated_at = ? WHERE id = ?`,
      [CommunityLifecycleStatus.PENDING_REVIEW, now, communityId]
    );

    await audit(conn, {
      actorId: user.id,
      communityId,
      action: 'community.application_submitted',
      targetType: 'community',
      targetId: communityId,
      metadata: {
        previous: { lifecycle_status: 'draft' },
        result: { lifecycle_status: 'pending_review' },
      },
    });

    const superAdmins = await conn.query(
      `SELECT id FROM users WHERE role = 'super_admin' AND is_active = 1`
    );
    for (const sa of superAdmins) {
      await notify(conn, {
        userId: sa.id,
        notificationType: 'community_application_submitted',
        title: 'Community application submitted',
        message: `${community.name} is ready for review.`,
        payload: { community_id: String(communityId) },
        communityId,
      });
    }

    return conn.queryOne(`SELECT * FROM communities WHERE id = ?`, [communityId]);
  });

  return res.status(200).json(serializeCommunity(updated));
}

export async function updateCommunity(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, MembershipRole.ADMIN);

  const community = await db.queryOne(`SELECT * FROM communities WHERE id = ?`, [communityId]);
  if (!community) {
    throw new HttpError(404, 'Community not found');
  }

  const ALLOWED_UPDATE_FIELDS = new Set([
    'name',
    'description',
    'logo_url',
    'is_public',
    'membership_access',
  ]);
  const values = req.body;
  const sets = [];
  const params = [];
  const changedFields = [];

  for (const [field, value] of Object.entries(values)) {
    if (!ALLOWED_UPDATE_FIELDS.has(field)) {
      throw new HttpError(422, 'Unsupported community setting');
    }
    if (value === null && field !== 'description' && field !== 'logo_url') {
      throw new HttpError(422, 'Community settings cannot be null');
    }
    sets.push(`${field} = ?`);
    params.push(value);
    changedFields.push(field);
  }

  const updated = await db.transaction(async (conn) => {
    if (sets.length > 0) {
      sets.push('updated_at = ?');
      params.push(new Date());
      params.push(communityId);
      await conn.execute(`UPDATE communities SET ${sets.join(', ')} WHERE id = ?`, params);
    }
    await audit(conn, {
      actorId: req.user.id,
      communityId,
      action: 'community.updated',
      targetType: 'community',
      targetId: communityId,
      metadata: { fields: changedFields.sort() },
    });
    return conn.queryOne(`SELECT * FROM communities WHERE id = ?`, [communityId]);
  });

  return res.status(200).json(serializeCommunity(updated));
}

export async function listMembers(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId } = req.params;
  const viewer = await requireCommunityRole(db, communityId, req.user, MembershipRole.ADMIN);

  const rows = await db.query(
    `SELECT m.id, m.user_id, m.role, m.status, m.joined_at, m.created_at,
            u.email,
            p.username, p.display_name, p.photo_url, p.visibility
     FROM memberships m
     INNER JOIN users u ON u.id = m.user_id
     LEFT JOIN profiles p ON p.user_id = m.user_id
     WHERE m.community_id = ? AND m.status != 'left'
     ORDER BY m.created_at ASC`,
    [communityId]
  );

  return res.status(200).json({
    members: rows.map((row) =>
      serializeMemberPayload(
        row,
        row.username ? row : null,
        viewer.user_id,
        row.email
      )
    ),
  });
}

export async function searchMembers(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId } = req.params;
  const viewer = await requireCommunityRole(db, communityId, req.user, MembershipRole.ORGANIZER);

  const term = String(req.validatedQuery.q || '').trim();
  if (term.length < 2) {
    throw new HttpError(422, 'Enter at least two characters to search');
  }

  const lowered = term.toLowerCase();
  const exactEmail = lowered.includes('@') ? lowered : null;
  const username = lowered.replace(/^@+/, '');
  const usernameLike = `%${escapeLike(username)}%`;
  const termLike = `%${escapeLike(lowered)}%`;

  const rows = await db.query(
    `SELECT m.id AS membership_id, m.user_id, m.role, m.status,
            u.email,
            p.username, p.display_name, p.visibility
     FROM memberships m
     INNER JOIN users u ON u.id = m.user_id
     LEFT JOIN profiles p ON p.user_id = m.user_id
     WHERE m.community_id = ?
       AND m.status = 'active'
       AND u.is_active = 1
       AND (
         (? IS NOT NULL AND LOWER(u.email) = ?)
         OR LOWER(p.username) = ?
         OR LOWER(p.username) LIKE ? ESCAPE '!'
         OR LOWER(p.display_name) LIKE ? ESCAPE '!'
       )
     ORDER BY p.display_name ASC, u.id ASC
     LIMIT ${MEMBER_SEARCH_LIMIT}`,
    [communityId, exactEmail, exactEmail, username, usernameLike, termLike]
  );

  const members = rows.map((row) => {
    const visible =
      Boolean(row.username) &&
      (row.visibility !== 'private' || row.user_id === viewer.user_id);
    const item = {
      user_id: String(row.user_id),
      membership_id: String(row.membership_id),
      display_name: visible ? row.display_name : 'Private member',
      username: visible ? row.username : null,
      role: row.role,
      status: row.status,
    };
    if (exactEmail !== null && String(row.email).toLowerCase() === exactEmail) {
      item.email = row.email;
    }
    return item;
  });

  const digest = crypto.createHash('sha256').update(lowered, 'utf8').digest('hex').slice(0, 16);
  await audit(db, {
    actorId: viewer.user_id,
    communityId,
    action: 'community.member_searched',
    targetType: 'community',
    targetId: communityId,
    metadata: {
      query_kind: term.includes('@') ? 'email' : 'name',
      query_digest: digest,
      result_count: members.length,
    },
  });

  return res.status(200).json({ members });
}

export async function addMember(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId } = req.params;
  const { user_id: userId, role } = req.body;
  const membership = await governance.inviteMember(db, communityId, req.user, userId, role);
  return res.status(201).json(await loadManagedMember(db, membership, req.user.id));
}

export async function inviteMemberByIdentifier(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, MembershipRole.ADMIN);

  const identifier = String(req.body.identifier || '').trim();
  const role = req.body.role;

  let targetUser = null;
  if (identifier.includes('@')) {
    targetUser = await db.queryOne(`SELECT id FROM users WHERE LOWER(email) = ?`, [
      identifier.toLowerCase(),
    ]);
  }
  if (!targetUser) {
    const username = identifier.toLowerCase().replace(/^@+/, '');
    const profile = await db.queryOne(`SELECT user_id FROM profiles WHERE LOWER(username) = ?`, [
      username,
    ]);
    if (profile) {
      targetUser = await db.queryOne(`SELECT id FROM users WHERE id = ?`, [profile.user_id]);
    }
  }
  if (!targetUser) {
    throw new HttpError(404, 'User not found');
  }

  const membership = await governance.inviteMember(db, communityId, req.user, targetUser.id, role);
  return res.status(201).json(await loadManagedMember(db, membership, req.user.id));
}

export async function changeMemberRole(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId, membershipId } = req.params;
  const { role, reason } = req.body;
  const membership = await governance.manageMembership(
    db,
    communityId,
    membershipId,
    req.user,
    'role_changed',
    reason,
    role
  );
  return res.status(200).json(await loadManagedMember(db, membership, req.user.id));
}

export async function changeMemberStatus(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId, membershipId } = req.params;
  const { status, reason } = req.body;
  const actionMap = {
    [MembershipStatus.ACTIVE]: 'activated',
    [MembershipStatus.SUSPENDED]: 'deactivated',
  };
  const action = actionMap[status];
  if (!action) {
    throw new HttpError(422, 'Use the explicit invitation/join/leave lifecycle');
  }
  const membership = await governance.manageMembership(
    db,
    communityId,
    membershipId,
    req.user,
    action,
    reason
  );
  return res.status(200).json(await loadManagedMember(db, membership, req.user.id));
}

export async function participantMembership(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId, action } = req.params;
  const item = await governance.participantTransition(db, communityId, req.user, action);
  return res.status(200).json({
    id: String(item.id),
    ...governance.membershipState(item),
  });
}

export async function reviewMembership(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { communityId, membershipId, action } = req.params;
  if (action !== 'approved' && action !== 'rejected') {
    throw new HttpError(422, 'Choose approved or rejected');
  }
  const membership = await governance.manageMembership(
    db,
    communityId,
    membershipId,
    req.user,
    action,
    req.body.reason
  );
  return res.status(200).json(await loadManagedMember(db, membership, req.user.id));
}
