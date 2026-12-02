import crypto from 'node:crypto';
import { isUniqueConstraintError, parseJsonColumn } from '../config/db.js';
import { PlatformRole, requireCommunityRole } from '../middleware/role.middleware.js';
import { SCALAR_METRICS, validateCondition, validateReward } from '../services/achievement.service.js';
import * as adminService from '../services/admin.service.js';
import { audit } from '../services/audit.service.js';
import { ceiling } from '../services/pointPolicy.service.js';
import * as recognitionConfigService from '../services/recognitionConfig.service.js';
import { toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';

export async function getDefinition(req, res) {
  const db = req.app.locals.db;
  const { communityId, kind, itemId } = req.params;
  const item = await recognitionConfigService.getDefinition(db, communityId, req.user, kind, itemId);
  const payload = await recognitionConfigService.definitionPayload(db, item, kind);
  res.json(payload);
}

export async function replaceDefinition(req, res) {
  const db = req.app.locals.db;
  const { communityId, kind, itemId } = req.params;
  const result = await recognitionConfigService.replaceDefinition(
    db,
    communityId,
    req.user,
    kind,
    itemId,
    req.body
  );
  res.json(result);
}

export async function listBadgeAwards(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const rows = await db.query(
    `SELECT ba.id, ba.revoked_at, ba.revoke_reason, b.name AS badge_name, p.display_name
     FROM badge_awards ba
     INNER JOIN badges b ON b.id = ba.badge_id
     LEFT JOIN profiles p ON p.user_id = ba.user_id
     WHERE b.community_id = ?
     ORDER BY ba.awarded_at DESC
     LIMIT 100`,
    [communityId]
  );

  res.json(
    rows.map((r) => ({
      id: String(r.id),
      badge: r.badge_name,
      participant: r.display_name || 'Member',
      revoked_at: toIsoUtc(r.revoked_at),
      reason: r.revoke_reason ?? null,
    }))
  );
}

export async function revokeBadgeAward(req, res) {
  const db = req.app.locals.db;
  const { communityId, awardId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  await db.transaction(async (conn) => {
    const award = await conn.queryOne(`SELECT * FROM badge_awards WHERE id = ? FOR UPDATE`, [
      awardId,
    ]);
    const badge = award
      ? await conn.queryOne(`SELECT * FROM badges WHERE id = ?`, [award.badge_id])
      : null;
    if (!award || !badge || badge.community_id !== communityId) {
      throw new HttpError(404, 'Badge award not found');
    }
    if (award.revoked_at !== null) {
      throw new HttpError(409, 'Badge award already revoked');
    }

    const now = new Date();
    await conn.execute(
      `UPDATE badge_awards SET revoked_at = ?, revoke_reason = ?, updated_at = ? WHERE id = ?`,
      [now, req.body.reason, now, awardId]
    );
    await audit(conn, {
      actorId: req.user.id,
      communityId,
      action: 'badge.revoked',
      targetType: 'badge_award',
      targetId: awardId,
      metadata: { reason: req.body.reason, user_id: String(award.user_id) },
    });
  });

  res.status(204).send();
}

export async function listCategories(req, res) {
  const db = req.app.locals.db;
  const { active_only = true } = req.validatedQuery || req.query;
  let sql = `SELECT id, slug, name, is_active FROM event_categories`;
  if (active_only) {
    sql += ` WHERE is_active = 1`;
  }
  sql += ` ORDER BY name ASC`;
  const rows = await db.query(sql);
  res.json(
    rows.map((c) => ({
      id: String(c.id),
      slug: c.slug,
      name: c.name,
      is_active: Boolean(c.is_active),
    }))
  );
}

export async function createCategory(req, res) {
  const db = req.app.locals.db;
  const { slug, name, description = null, is_active = true } = req.body;
  const id = crypto.randomUUID();
  const now = new Date();
  await adminService.insertWithSlugConflict(async () => {
    await db.execute(
      `INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, slug, name, description, Boolean(is_active), now, now]
    );
  });
  res.status(201).json({ id: String(id), slug });
}

export async function updateCategory(req, res) {
  const db = req.app.locals.db;
  const { categoryId } = req.params;
  const cat = await db.queryOne(`SELECT * FROM event_categories WHERE id = ?`, [categoryId]);
  if (!cat) {
    throw new HttpError(404, 'Event category not found');
  }
  const updates = {};
  for (const key of ['name', 'description', 'is_active']) {
    if (req.body[key] !== undefined) {
      updates[key] = req.body[key];
    }
  }
  const keys = Object.keys(updates);
  if (keys.length > 0) {
    const setSql = keys.map((k) => `${k} = ?`).join(', ');
    await db.execute(
      `UPDATE event_categories SET ${setSql}, updated_at = ? WHERE id = ?`,
      [...keys.map((k) => updates[k]), new Date(), categoryId]
    );
  }
  res.json({ id: String(categoryId), slug: cat.slug });
}

export async function createMilestone(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const { name, slug, description = null, icon_url = null, reward_points = 0, requirements } =
    req.body;
  for (const reqItem of requirements) {
    if (!SCALAR_METRICS.has(reqItem.metric)) {
      throw new HttpError(422, 'Unsupported milestone metric');
    }
  }

  const id = crypto.randomUUID();
  const now = new Date();
  await adminService.insertWithSlugConflict(async () => {
    await db.transaction(async (conn) => {
      await conn.execute(
        `INSERT INTO milestones
           (id, community_id, name, slug, description, icon_url, reward_points, is_active,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [id, communityId, name, slug, description, icon_url, reward_points, now, now]
      );
      for (const reqItem of requirements) {
        await conn.execute(
          `INSERT INTO milestone_requirements
             (id, milestone_id, metric, operator, threshold, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [crypto.randomUUID(), id, reqItem.metric, reqItem.operator, reqItem.threshold, now, now]
        );
      }
      await audit(conn, {
        actorId: req.user.id,
        communityId,
        action: 'milestone.created',
        targetType: 'milestone',
        targetId: id,
        metadata: { slug },
      });
    });
  });

  res.status(201).json({ id: String(id), slug });
}

export async function listMilestones(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');
  const rows = await db.query(
    `SELECT id, name, slug, is_active FROM milestones WHERE community_id = ? ORDER BY name ASC`,
    [communityId]
  );
  res.json(
    rows.map((item) => ({
      id: String(item.id),
      name: item.name,
      slug: item.slug,
      is_active: Boolean(item.is_active),
    }))
  );
}

export async function createRank(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const {
    name,
    slug,
    description = null,
    icon_url = null,
    minimum_points,
    sort_order,
    requirements = [],
  } = req.body;

  for (const reqItem of requirements) {
    if (reqItem.requirement_type === 'badge' || reqItem.requirement_type === 'milestone') {
      const table = reqItem.requirement_type === 'badge' ? 'badges' : 'milestones';
      const ref = reqItem.reference_id
        ? await db.queryOne(`SELECT id, community_id FROM ${table} WHERE id = ?`, [
            reqItem.reference_id,
          ])
        : null;
      if (!ref || ref.community_id !== communityId) {
        throw new HttpError(422, 'Rank requirement reference must belong to the community');
      }
    }
  }

  const id = crypto.randomUUID();
  const now = new Date();
  await adminService.insertWithSlugConflict(async () => {
    await db.transaction(async (conn) => {
      await conn.execute(
        `INSERT INTO ranks
           (id, community_id, name, slug, description, icon_url, minimum_points, sort_order,
            is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [id, communityId, name, slug, description, icon_url, minimum_points, sort_order, now, now]
      );
      for (const reqItem of requirements) {
        await conn.execute(
          `INSERT INTO rank_requirements
             (id, rank_id, requirement_type, reference_id, threshold, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            crypto.randomUUID(),
            id,
            reqItem.requirement_type,
            reqItem.reference_id ?? null,
            reqItem.threshold ?? 1,
            now,
            now,
          ]
        );
      }
      await audit(conn, {
        actorId: req.user.id,
        communityId,
        action: 'rank.created',
        targetType: 'rank',
        targetId: id,
        metadata: { slug },
      });
    });
  });

  res.status(201).json({ id: String(id), slug });
}

export async function updateRank(req, res) {
  const db = req.app.locals.db;
  const { communityId, rankId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const rank = await db.queryOne(`SELECT * FROM ranks WHERE id = ? AND community_id = ?`, [
    rankId,
    communityId,
  ]);
  if (!rank) {
    throw new HttpError(404, 'Rank not found');
  }

  const updates = {};
  for (const key of ['name', 'description', 'minimum_points', 'sort_order', 'is_active']) {
    if (req.body[key] !== undefined) {
      updates[key] = req.body[key];
    }
  }
  const keys = Object.keys(updates);
  await db.transaction(async (conn) => {
    if (keys.length > 0) {
      const setSql = keys.map((k) => `${k} = ?`).join(', ');
      await conn.execute(
        `UPDATE ranks SET ${setSql}, updated_at = ? WHERE id = ?`,
        [...keys.map((k) => updates[k]), new Date(), rankId]
      );
    }
    await audit(conn, {
      actorId: req.user.id,
      communityId,
      action: 'rank.changed',
      targetType: 'rank',
      targetId: rankId,
      metadata: { fields: keys.sort() },
    });
  });

  res.json({ id: String(rankId), slug: rank.slug });
}

export async function listRanks(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');
  const rows = await db.query(
    `SELECT id, name, slug, minimum_points, is_active
     FROM ranks
     WHERE community_id = ?
     ORDER BY sort_order ASC, name ASC`,
    [communityId]
  );
  res.json(
    rows.map((item) => ({
      id: String(item.id),
      name: item.name,
      slug: item.slug,
      minimum_points: Number(item.minimum_points),
      is_active: Boolean(item.is_active),
    }))
  );
}

export async function createBadge(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const {
    name,
    slug,
    description = null,
    icon_url = null,
    category,
    requirements = {},
    reward_points = 0,
    is_visible = true,
  } = req.body;

  if (requirements && Object.keys(requirements).length > 0) {
    try {
      validateCondition(requirements);
    } catch (err) {
      throw new HttpError(422, err.message || 'Invalid badge condition');
    }
  }

  const id = crypto.randomUUID();
  const now = new Date();
  await adminService.insertWithSlugConflict(async () => {
    await db.transaction(async (conn) => {
      await conn.execute(
        `INSERT INTO badges
           (id, community_id, name, slug, description, icon_url, category, requirements,
            reward_points, is_visible, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          id,
          communityId,
          name,
          slug,
          description,
          icon_url,
          category,
          JSON.stringify(requirements),
          reward_points,
          Boolean(is_visible),
          now,
          now,
        ]
      );
      await audit(conn, {
        actorId: req.user.id,
        communityId,
        action: 'badge.created',
        targetType: 'badge',
        targetId: id,
        metadata: { slug },
      });
    });
  });

  res.status(201).json({ id: String(id), slug });
}

export async function listBadges(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');
  const rows = await db.query(
    `SELECT id, name, slug, is_active FROM badges WHERE community_id = ? ORDER BY name ASC`,
    [communityId]
  );
  res.json(
    rows.map((item) => ({
      id: String(item.id),
      name: item.name,
      slug: item.slug,
      is_active: Boolean(item.is_active),
    }))
  );
}

export async function updateMembershipRole(req, res) {
  const db = req.app.locals.db;
  const { communityId, membershipId } = req.params;
  const membership = await adminService.manageMembershipRole(
    db,
    communityId,
    membershipId,
    req.user,
    req.body.role,
    req.body.reason
  );
  res.json({ id: String(membership.id), role: membership.role });
}

export async function createAchievementRule(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const { name, slug, description = null, condition_tree, reward_definition } = req.body;
  try {
    validateCondition(condition_tree);
    validateReward(reward_definition);
  } catch (err) {
    throw new HttpError(422, err.message || 'Invalid achievement rule');
  }

  if (reward_definition?.badge) {
    const badge = await db.queryOne(
      `SELECT id FROM badges WHERE community_id = ? AND slug = ? AND is_active = 1`,
      [communityId, reward_definition.badge]
    );
    if (!badge) {
      throw new HttpError(422, 'Reward badge must be active and belong to this community');
    }
  }

  const id = crypto.randomUUID();
  const now = new Date();
  await adminService.insertWithSlugConflict(async () => {
    await db.transaction(async (conn) => {
      await conn.execute(
        `INSERT INTO achievement_rules
           (id, community_id, name, slug, description, condition_tree, reward_definition,
            version, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '1', 1, ?, ?)`,
        [
          id,
          communityId,
          name,
          slug,
          description,
          JSON.stringify(condition_tree),
          JSON.stringify(reward_definition),
          now,
          now,
        ]
      );
      await audit(conn, {
        actorId: req.user.id,
        communityId,
        action: 'achievement_rule.created',
        targetType: 'achievement_rule',
        targetId: id,
        metadata: { slug },
      });
    });
  });

  res.status(201).json({ id: String(id), slug });
}

export async function listAchievementRules(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');
  const rows = await db.query(
    `SELECT id, name, slug, is_active FROM achievement_rules WHERE community_id = ? ORDER BY name ASC`,
    [communityId]
  );
  res.json(
    rows.map((item) => ({
      id: String(item.id),
      name: item.name,
      slug: item.slug,
      is_active: Boolean(item.is_active),
    }))
  );
}

export async function updateAchievementRule(req, res) {
  const db = req.app.locals.db;
  const { communityId, ruleId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const rule = await db.queryOne(
    `SELECT * FROM achievement_rules WHERE id = ? AND community_id = ?`,
    [ruleId, communityId]
  );
  if (!rule) {
    throw new HttpError(404, 'Achievement rule not found');
  }

  await db.transaction(async (conn) => {
    await conn.execute(
      `UPDATE achievement_rules SET is_active = ?, updated_at = ? WHERE id = ?`,
      [Boolean(req.body.is_active), new Date(), ruleId]
    );
    await audit(conn, {
      actorId: req.user.id,
      communityId,
      action: 'achievement_rule.updated',
      targetType: 'achievement_rule',
      targetId: ruleId,
      metadata: { is_active: Boolean(req.body.is_active) },
    });
  });

  res.json({
    id: String(ruleId),
    slug: rule.slug,
    is_active: Boolean(req.body.is_active),
  });
}

export async function listPointRules(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');
  const rows = await db.query(
    `SELECT * FROM point_rules
     WHERE community_id = ? OR community_id IS NULL
     ORDER BY source_type ASC`,
    [communityId]
  );
  res.json(
    rows.map((rule) => ({
      id: String(rule.id),
      source_type: rule.source_type,
      points: Number(rule.points),
      max_awards_per_user:
        rule.max_awards_per_user !== null && rule.max_awards_per_user !== undefined
          ? Number(rule.max_awards_per_user)
          : null,
      is_active: Boolean(rule.is_active),
      community_id: rule.community_id ? String(rule.community_id) : null,
    }))
  );
}

export async function upsertPointRule(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const { source_type, points, max_awards_per_user = null, is_active = true } = req.body;
  const maximum = await ceiling(db, source_type);
  if (points < 0 || (maximum !== null && points > maximum)) {
    throw new HttpError(422, 'Community award must be nonnegative and within the platform maximum');
  }
  if (maximum === null && points > 0) {
    throw new HttpError(
      422,
      'Platform maximum is not configured for this source; ask a Super Admin first'
    );
  }

  let ruleId;
  try {
    await db.transaction(async (conn) => {
      const existing = await conn.queryOne(
        `SELECT * FROM point_rules WHERE community_id = ? AND source_type = ? FOR UPDATE`,
        [communityId, source_type]
      );
      const previous = existing
        ? { points: Number(existing.points), is_active: Boolean(existing.is_active) }
        : null;
      const now = new Date();
      if (!existing) {
        ruleId = crypto.randomUUID();
        await conn.execute(
          `INSERT INTO point_rules
             (id, community_id, source_type, points, max_awards_per_user, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            ruleId,
            communityId,
            source_type,
            points,
            max_awards_per_user,
            Boolean(is_active),
            now,
            now,
          ]
        );
      } else {
        ruleId = existing.id;
        await conn.execute(
          `UPDATE point_rules
           SET points = ?, max_awards_per_user = ?, is_active = ?, updated_at = ?
           WHERE id = ?`,
          [points, max_awards_per_user, Boolean(is_active), now, ruleId]
        );
      }

      await audit(conn, {
        actorId: req.user.id,
        communityId,
        action: 'point_rule.updated',
        targetType: 'point_rule',
        targetId: ruleId,
        metadata: {
          source_type,
          previous,
          result: { source_type, points, max_awards_per_user, is_active: Boolean(is_active) },
        },
      });
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'Point rule conflict; reload and retry');
    }
    throw err;
  }

  res.json({
    id: String(ruleId),
    source_type,
    points: Number(points),
    is_active: Boolean(is_active),
  });
}

export async function manualAdjustment(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  const { target_user_id, amount, reason } = req.body;

  const targetUser = await db.queryOne(`SELECT id FROM users WHERE id = ?`, [target_user_id]);
  if (!targetUser) {
    throw new HttpError(404, 'User not found');
  }
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const tx = await adminService.adjustPoints(
    db,
    communityId,
    target_user_id,
    amount,
    reason,
    req.user
  );
  res.json({
    id: String(tx.id),
    points: Number(tx.points),
    status: tx.status,
  });
}

export async function listPlatformUsers(req, res) {
  const db = req.app.locals.db;
  const { limit = 50, offset = 0 } = req.validatedQuery || req.query;
  const rows = await db.query(
    `SELECT u.id, u.email, u.role, u.is_active, u.email_verified_at,
            p.username, p.display_name
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     ORDER BY u.created_at DESC
     LIMIT ? OFFSET ?`,
    [limit, offset]
  );
  res.json(
    rows.map((u) => ({
      id: String(u.id),
      email: u.email,
      role: u.role,
      username: u.username ?? null,
      display_name: u.display_name ?? null,
      is_active: Boolean(u.is_active),
      is_email_verified: u.email_verified_at !== null && u.email_verified_at !== undefined,
    }))
  );
}

export async function listPlatformCommunities(req, res) {
  const db = req.app.locals.db;
  const { limit = 50, offset = 0 } = req.validatedQuery || req.query;
  const rows = await db.query(
    `SELECT id, name, slug, is_active, is_public, lifecycle_status
     FROM communities
     ORDER BY created_at DESC
     LIMIT ? OFFSET ?`,
    [limit, offset]
  );
  res.json(
    rows.map((c) => ({
      id: String(c.id),
      name: c.name,
      slug: c.slug,
      is_active: Boolean(c.is_active),
      is_public: Boolean(c.is_public),
      lifecycle_status: c.lifecycle_status,
    }))
  );
}

export async function listCeilings(req, res) {
  const db = req.app.locals.db;
  const rows = await db.query(
    `SELECT source_type, maximum_points FROM point_ceilings ORDER BY source_type ASC`
  );
  res.json(
    rows.map((item) => ({
      source_type: item.source_type,
      maximum_points: Number(item.maximum_points),
    }))
  );
}

export async function saveCeiling(req, res) {
  const db = req.app.locals.db;
  if (req.user.role !== PlatformRole.SUPER_ADMIN) {
    throw new HttpError(403, 'Super Admin required');
  }
  const { source_type, maximum_points, reason } = req.body;

  try {
    await db.transaction(async (conn) => {
      const item = await conn.queryOne(
        `SELECT * FROM point_ceilings WHERE source_type = ? FOR UPDATE`,
        [source_type]
      );
      const previous = item ? Number(item.maximum_points) : null;
      const now = new Date();
      let itemId;
      if (!item) {
        itemId = crypto.randomUUID();
        await conn.execute(
          `INSERT INTO point_ceilings (id, source_type, maximum_points, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          [itemId, source_type, maximum_points, now, now]
        );
      } else {
        itemId = item.id;
        await conn.execute(
          `UPDATE point_ceilings SET maximum_points = ?, updated_at = ? WHERE id = ?`,
          [maximum_points, now, itemId]
        );
      }
      await audit(conn, {
        actorId: req.user.id,
        action: 'point_ceiling.updated',
        targetType: 'point_ceiling',
        targetId: itemId,
        metadata: {
          reason,
          previous,
          maximum_points,
          source_type,
        },
      });
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'Point ceiling changed concurrently; reload and retry');
    }
    throw err;
  }

  res.json({ source_type, maximum_points: Number(maximum_points) });
}
