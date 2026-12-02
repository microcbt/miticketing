import crypto from 'node:crypto';
import { getDb, parseJsonColumn } from '../config/db.js';
import { audit } from '../services/audit.service.js';
import { visibleContentSql } from '../services/availability.service.js';
import {
  activeViewerCommunityIds,
  canViewProfile,
} from '../services/profileVisibility.service.js';
import {
  currentRank,
  nextRank,
  qualifiedAttendanceCount,
  userMetrics,
} from '../services/recognition.service.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';

function serializeOrganiserProfile(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    organisation_name: row.organisation_name,
    tagline: row.tagline ?? null,
    bio: row.bio ?? null,
    website_url: row.website_url ?? null,
    contact_email: row.contact_email ?? null,
    contact_phone: row.contact_phone ?? null,
    logo_url: row.logo_url ?? null,
    banner_url: row.banner_url ?? null,
    social_links: parseJsonColumn(row.social_links, {}),
    is_verified: Boolean(row.is_verified),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
  };
}

export async function organizerProfile(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { userId } = req.params;
  const viewer = req.user || null;

  const target = await db.queryOne(
    `SELECT u.id, u.email_verified_at, p.username, p.display_name, p.photo_url, p.bio
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.id = ?`,
    [userId]
  );
  if (!target || !(await canViewProfile(db, userId, viewer))) {
    throw new HttpError(404, 'Organizer not found');
  }

  const orgProfileRow = await db.queryOne(
    `SELECT * FROM organiser_profiles WHERE user_id = ?`,
    [userId]
  );

  const viewerCommIds = await activeViewerCommunityIds(db, viewer);
  let audienceSql = `c.is_public = 1`;
  const params = [userId];
  if (viewerCommIds.length > 0) {
    const placeholders = viewerCommIds.map(() => '?').join(', ');
    audienceSql = `(c.is_public = 1 OR e.community_id IN (${placeholders}))`;
    params.push(...viewerCommIds);
  }

  const events = await db.query(
    `SELECT e.id, e.title, e.starts_at, e.ends_at
     FROM events e
     INNER JOIN communities c ON c.id = e.community_id
     WHERE e.organizer_id = ?
       AND ${visibleContentSql('e')}
       AND e.status = 'published'
       AND e.deleted_at IS NULL
       AND ${audienceSql}
     ORDER BY e.starts_at ASC`,
    params
  );

  if (events.length === 0 && !orgProfileRow) {
    throw new HttpError(404, 'Organizer not found');
  }

  const now = new Date();
  const serializeEvent = (event) => ({
    id: String(event.id),
    title: event.title,
    starts_at: toIsoUtc(event.starts_at),
    ends_at: toIsoUtc(event.ends_at),
  });

  const past = [];
  const upcoming = [];
  for (const event of events) {
    const endsAt = parseUtcDate(event.ends_at);
    if (endsAt && endsAt < now) {
      past.push(serializeEvent(event));
    } else {
      upcoming.push(serializeEvent(event));
    }
  }

  return res.status(200).json({
    name: target.display_name,
    username: target.username,
    photo_url: target.photo_url ?? null,
    description: target.bio ?? null,
    verification_status: target.email_verified_at ? 'verified' : 'unverified',
    organiser_profile: serializeOrganiserProfile(orgProfileRow),
    events: [...past, ...upcoming],
    past_events: past,
    upcoming_events: upcoming,
  });
}

export async function getMyOrganiserProfile(req, res) {
  const db = req.app?.locals?.db || getDb();
  const row = await db.queryOne(
    `SELECT * FROM organiser_profiles WHERE user_id = ?`,
    [req.user.id]
  );
  if (!row) {
    throw new HttpError(404, 'Organiser profile not found');
  }
  return res.status(200).json(serializeOrganiserProfile(row));
}

export async function upsertMyOrganiserProfile(req, res) {
  const db = req.app?.locals?.db || getDb();
  const userId = req.user.id;
  const payload = req.body;
  const now = new Date();

  const saved = await db.transaction(async (conn) => {
    const existing = await conn.queryOne(
      `SELECT * FROM organiser_profiles WHERE user_id = ? FOR UPDATE`,
      [userId]
    );

    const organisationName = payload.organisation_name;
    const tagline = payload.tagline !== undefined ? payload.tagline : existing?.tagline ?? null;
    const bio = payload.bio !== undefined ? payload.bio : existing?.bio ?? null;
    const websiteUrl =
      payload.website_url !== undefined ? payload.website_url : existing?.website_url ?? null;
    const contactEmail =
      payload.contact_email !== undefined
        ? payload.contact_email
        : existing?.contact_email ?? null;
    const contactPhone =
      payload.contact_phone !== undefined
        ? payload.contact_phone
        : existing?.contact_phone ?? null;
    const logoUrl = payload.logo_url !== undefined ? payload.logo_url : existing?.logo_url ?? null;
    const bannerUrl =
      payload.banner_url !== undefined ? payload.banner_url : existing?.banner_url ?? null;
    const socialLinks =
      payload.social_links !== undefined
        ? payload.social_links
        : existing
        ? parseJsonColumn(existing.social_links, {})
        : {};

    let profileId;
    if (existing) {
      profileId = existing.id;
      await conn.execute(
        `UPDATE organiser_profiles
         SET organisation_name = ?,
             tagline = ?,
             bio = ?,
             website_url = ?,
             contact_email = ?,
             contact_phone = ?,
             logo_url = ?,
             banner_url = ?,
             social_links = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          organisationName,
          tagline,
          bio,
          websiteUrl,
          contactEmail,
          contactPhone,
          logoUrl,
          bannerUrl,
          JSON.stringify(socialLinks ?? {}),
          now,
          profileId,
        ]
      );
    } else {
      profileId = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO organiser_profiles
           (id, user_id, organisation_name, tagline, bio, website_url, contact_email, contact_phone,
            logo_url, banner_url, social_links, is_verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          profileId,
          userId,
          organisationName,
          tagline,
          bio,
          websiteUrl,
          contactEmail,
          contactPhone,
          logoUrl,
          bannerUrl,
          JSON.stringify(socialLinks ?? {}),
          now,
          now,
        ]
      );
    }

    await audit(conn, {
      actorId: userId,
      action: 'organiser_profile.updated',
      targetType: 'organiser_profile',
      targetId: profileId,
      metadata: { organisation_name: organisationName },
    });

    return conn.queryOne(`SELECT * FROM organiser_profiles WHERE id = ?`, [profileId]);
  });

  return res.status(200).json(serializeOrganiserProfile(saved));
}

export async function myProfile(req, res) {
  const db = req.app?.locals?.db || getDb();
  const user = req.user;
  const communityId = req.validatedQuery?.community_id || null;

  const profile = await db.queryOne(
    `SELECT * FROM profiles WHERE user_id = ?`,
    [user.id]
  );

  if (!communityId) {
    const impactRow = await db.queryOne(
      `SELECT COALESCE(SUM(points), 0) AS total
       FROM impact_transactions
       WHERE user_id = ? AND status = 'posted'`,
      [user.id]
    );
    const allBadges = await db.query(
      `SELECT ba.id AS award_id, b.name, b.icon_url
       FROM badge_awards ba
       INNER JOIN badges b ON b.id = ba.badge_id
       WHERE ba.user_id = ? AND ba.revoked_at IS NULL`,
      [user.id]
    );
    const allMilestones = await db.query(
      `SELECT ma.id AS award_id, m.name
       FROM milestone_awards ma
       INNER JOIN milestones m ON m.id = ma.milestone_id
       WHERE ma.user_id = ?`,
      [user.id]
    );
    const eventsAttended = await qualifiedAttendanceCount(db, user.id);
    const taskRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt
       FROM task_assignments
       WHERE assignee_id = ? AND status = 'verified'`,
      [user.id]
    );

    return res.status(200).json({
      id: String(user.id),
      username: profile.username,
      display_name: profile.display_name,
      visibility: profile.visibility,
      bio: profile.bio ?? null,
      location: profile.location ?? null,
      photo_url: profile.photo_url ?? null,
      interests: parseJsonColumn(profile.interests, []),
      skills: parseJsonColumn(profile.skills, []),
      impact_points: Number(impactRow?.total || 0),
      rank: null,
      next_rank: null,
      badges: allBadges.map((row) => ({
        id: String(row.award_id),
        name: row.name,
        icon_url: row.icon_url ?? null,
      })),
      milestones: allMilestones.map((row) => ({
        id: String(row.award_id),
        name: row.name,
      })),
      events_attended: eventsAttended,
      tasks_completed: Number(taskRow?.cnt || 0),
    });
  }

  const membership = await db.queryOne(
    `SELECT * FROM memberships WHERE community_id = ? AND user_id = ? AND status = 'active'`,
    [communityId, user.id]
  );
  if (!membership) {
    throw new HttpError(403, 'Active community membership required');
  }

  const metrics = await userMetrics(db, user.id, communityId);
  const rank = await currentRank(db, user.id, communityId);
  const upcomingRank = await nextRank(db, user.id, communityId);

  const badges = await db.query(
    `SELECT ba.awarded_at, b.name, b.icon_url
     FROM badge_awards ba
     INNER JOIN badges b ON b.id = ba.badge_id
     WHERE ba.user_id = ? AND b.community_id = ? AND ba.revoked_at IS NULL`,
    [user.id, communityId]
  );
  const milestones = await db.query(
    `SELECT ma.awarded_at, m.name, m.icon_url
     FROM milestone_awards ma
     INNER JOIN milestones m ON m.id = ma.milestone_id
     WHERE ma.user_id = ? AND m.community_id = ?`,
    [user.id, communityId]
  );
  const rankHistory = await db.query(
    `SELECT rp.achieved_at, r.name
     FROM rank_progressions rp
     INNER JOIN ranks r ON r.id = rp.rank_id
     WHERE rp.user_id = ? AND rp.community_id = ?
     ORDER BY rp.achieved_at ASC`,
    [user.id, communityId]
  );

  const timeline = [
    {
      type: 'joined_community',
      occurred_at: toIsoUtc(membership.joined_at || membership.created_at),
    },
    ...badges.map((b) => ({
      type: 'badge_awarded',
      name: b.name,
      occurred_at: toIsoUtc(b.awarded_at),
    })),
    ...milestones.map((m) => ({
      type: 'milestone_awarded',
      name: m.name,
      occurred_at: toIsoUtc(m.awarded_at),
    })),
  ].sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)));

  return res.status(200).json({
    id: String(user.id),
    username: profile.username,
    display_name: profile.display_name,
    photo_url: profile.photo_url ?? null,
    visibility: profile.visibility,
    impact_points: metrics.impact_points,
    rank: rank ? { id: String(rank.id), name: rank.name } : null,
    rank_history: rankHistory.map((item) => ({
      name: item.name,
      achieved_at: toIsoUtc(item.achieved_at),
    })),
    next_rank: upcomingRank
      ? {
          id: String(upcomingRank.id),
          name: upcomingRank.name,
          minimum_points: Number(upcomingRank.minimum_points),
          points_remaining: Math.max(
            0,
            Number(upcomingRank.minimum_points) - metrics.impact_points
          ),
        }
      : null,
    badges: badges.map((b) => ({ name: b.name, icon_url: b.icon_url ?? null })),
    milestones: milestones.map((m) => ({ name: m.name, icon_url: m.icon_url ?? null })),
    events_attended: metrics.attendance_count,
    tasks_completed: metrics.task_count,
    contributions: metrics.contribution_count,
    service_activities: metrics.service_activities,
    leadership_activities: metrics.leadership_activities,
    engagement_dimensions: {
      participation: metrics.attendance_count,
      execution: metrics.task_count,
      contribution: metrics.contribution_count,
      service: metrics.service_activities,
      leadership: metrics.leadership_activities,
    },
    achievement_timeline: timeline,
  });
}

export async function updateMyProfile(req, res) {
  const db = req.app?.locals?.db || getDb();
  const user = req.user;
  const payload = req.body;

  const nonNullable = ['display_name', 'visibility', 'interests', 'skills'];
  for (const field of nonNullable) {
    if (Object.prototype.hasOwnProperty.call(payload, field) && payload[field] === null) {
      throw new HttpError(422, `${field} cannot be null`);
    }
  }

  const allowedFields = [
    'display_name',
    'bio',
    'location',
    'photo_url',
    'visibility',
    'interests',
    'skills',
  ];
  const sets = [];
  const params = [];
  for (const field of allowedFields) {
    if (Object.prototype.hasOwnProperty.call(payload, field)) {
      sets.push(`${field} = ?`);
      if (field === 'interests' || field === 'skills') {
        params.push(JSON.stringify(payload[field]));
      } else {
        params.push(payload[field]);
      }
    }
  }

  if (sets.length > 0) {
    sets.push('updated_at = ?');
    params.push(new Date());
    params.push(user.id);
    await db.execute(`UPDATE profiles SET ${sets.join(', ')} WHERE user_id = ?`, params);
  }

  const updated = await db.queryOne(`SELECT * FROM profiles WHERE user_id = ?`, [user.id]);
  return res.status(200).json({
    id: String(user.id),
    username: updated.username,
    display_name: updated.display_name,
    visibility: updated.visibility,
    bio: updated.bio ?? null,
    location: updated.location ?? null,
    photo_url: updated.photo_url ?? null,
    interests: parseJsonColumn(updated.interests, []),
    skills: parseJsonColumn(updated.skills, []),
  });
}

export async function publicProfile(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { userId } = req.params;
  const viewer = req.user || null;

  const target = await db.queryOne(
    `SELECT u.id, p.username, p.display_name, p.bio, p.photo_url
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.id = ?`,
    [userId]
  );

  if (!target || !(await canViewProfile(db, userId, viewer))) {
    throw new HttpError(404, 'Profile not found');
  }

  return res.status(200).json({
    username: target.username,
    display_name: target.display_name,
    bio: target.bio ?? null,
    photo_url: target.photo_url ?? null,
  });
}
