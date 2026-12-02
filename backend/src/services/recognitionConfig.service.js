import crypto from 'node:crypto';
import { isUniqueConstraintError, parseJsonColumn } from '../config/db.js';
import { requireCommunityRole } from '../middleware/role.middleware.js';
import { HttpError } from '../utils/http.js';
import { SCALAR_METRICS, validateCondition, validateReward } from './achievement.service.js';
import { audit } from './audit.service.js';

const TABLES = {
  'achievement-rules': 'achievement_rules',
  badges: 'badges',
  milestones: 'milestones',
  ranks: 'ranks',
};

export async function getDefinition(db, communityId, actor, kind, itemId) {
  await requireCommunityRole(db, communityId, actor, 'admin');
  const table = TABLES[kind];
  if (!table) {
    throw new HttpError(404, 'Definition not found');
  }
  const item = await db.queryOne(`SELECT * FROM ${table} WHERE id = ?`, [itemId]);
  if (!item || item.community_id !== communityId) {
    throw new HttpError(404, 'Definition not found');
  }
  return item;
}

export async function definitionPayload(db, item, kind) {
  if (kind === 'achievement-rules') {
    return {
      name: item.name,
      slug: item.slug,
      description: item.description ?? null,
      condition_tree: parseJsonColumn(item.condition_tree, {}),
      reward_definition: parseJsonColumn(item.reward_definition, {}),
    };
  }
  if (kind === 'badges') {
    return {
      name: item.name,
      slug: item.slug,
      description: item.description ?? null,
      icon_url: item.icon_url ?? null,
      category: item.category,
      requirements: parseJsonColumn(item.requirements, {}),
      reward_points: Number(item.reward_points),
      is_visible: Boolean(item.is_visible),
    };
  }
  if (kind === 'milestones') {
    const reqs = await db.query(
      `SELECT metric, operator, threshold FROM milestone_requirements WHERE milestone_id = ?`,
      [item.id]
    );
    return {
      name: item.name,
      slug: item.slug,
      description: item.description ?? null,
      icon_url: item.icon_url ?? null,
      reward_points: Number(item.reward_points),
      requirements: reqs.map((r) => ({
        metric: r.metric,
        operator: r.operator,
        threshold: Number(r.threshold),
      })),
    };
  }
  if (kind === 'ranks') {
    const reqs = await db.query(
      `SELECT requirement_type, reference_id, threshold FROM rank_requirements WHERE rank_id = ?`,
      [item.id]
    );
    return {
      name: item.name,
      slug: item.slug,
      description: item.description ?? null,
      icon_url: item.icon_url ?? null,
      minimum_points: Number(item.minimum_points),
      sort_order: Number(item.sort_order),
      requirements: reqs.map((r) => ({
        requirement_type: r.requirement_type,
        reference_id: r.reference_id ? String(r.reference_id) : null,
        threshold: Number(r.threshold),
      })),
    };
  }
  throw new HttpError(404, 'Definition not found');
}

export async function replaceDefinition(db, communityId, actor, kind, itemId, values) {
  const item = await getDefinition(db, communityId, actor, kind, itemId);

  if (kind === 'badges' && values.slug !== item.slug) {
    const rules = await db.query(
      `SELECT reward_definition FROM achievement_rules WHERE community_id = ?`,
      [communityId]
    );
    const referenced = rules.some((r) => {
      const def = parseJsonColumn(r.reward_definition, {});
      return def?.badge === item.slug;
    });
    if (referenced) {
      throw new HttpError(
        409,
        'Update achievement reward references before renaming this badge slug'
      );
    }
  }

  try {
    if (kind === 'achievement-rules') {
      validateCondition(values.condition_tree);
      validateReward(values.reward_definition);
      const slug = values.reward_definition?.badge;
      if (slug) {
        const badge = await db.queryOne(
          `SELECT id FROM badges WHERE community_id = ? AND slug = ? AND is_active = 1`,
          [communityId, slug]
        );
        if (!badge) {
          throw new Error('Reward badge must be active in this community');
        }
      }
    } else if (kind === 'badges') {
      if (values.requirements && Object.keys(values.requirements).length > 0) {
        validateCondition(values.requirements);
      }
    } else if (kind === 'milestones') {
      for (const req of values.requirements || []) {
        if (!SCALAR_METRICS.has(req.metric)) {
          throw new Error('Unsupported milestone metric');
        }
      }
    } else if (kind === 'ranks') {
      for (const req of values.requirements || []) {
        if (req.requirement_type === 'badge' || req.requirement_type === 'milestone') {
          const table = req.requirement_type === 'badge' ? 'badges' : 'milestones';
          const ref = req.reference_id
            ? await db.queryOne(`SELECT id, community_id FROM ${table} WHERE id = ?`, [
                req.reference_id,
              ])
            : null;
          if (!ref || ref.community_id !== communityId) {
            throw new Error('Rank reference must belong to this community');
          }
        }
      }
    }
  } catch (err) {
    throw new HttpError(422, err.message || 'Invalid recognition definition');
  }

  try {
    await db.transaction(async (conn) => {
      const now = new Date();
      let updatedFields = [];

      if (kind === 'achievement-rules') {
        updatedFields = ['condition_tree', 'description', 'name', 'reward_definition', 'slug'];
        await conn.execute(
          `UPDATE achievement_rules
           SET name = ?, slug = ?, description = ?, condition_tree = ?, reward_definition = ?, updated_at = ?
           WHERE id = ?`,
          [
            values.name,
            values.slug,
            values.description ?? null,
            JSON.stringify(values.condition_tree),
            JSON.stringify(values.reward_definition),
            now,
            item.id,
          ]
        );
      } else if (kind === 'badges') {
        updatedFields = [
          'category',
          'description',
          'icon_url',
          'is_visible',
          'name',
          'requirements',
          'reward_points',
          'slug',
        ];
        await conn.execute(
          `UPDATE badges
           SET name = ?, slug = ?, description = ?, icon_url = ?, category = ?,
               requirements = ?, reward_points = ?, is_visible = ?, updated_at = ?
           WHERE id = ?`,
          [
            values.name,
            values.slug,
            values.description ?? null,
            values.icon_url ?? null,
            values.category,
            JSON.stringify(values.requirements || {}),
            values.reward_points ?? 0,
            values.is_visible !== undefined ? Boolean(values.is_visible) : true,
            now,
            item.id,
          ]
        );
      } else if (kind === 'milestones') {
        updatedFields = ['description', 'icon_url', 'name', 'reward_points', 'slug'];
        await conn.execute(`DELETE FROM milestone_requirements WHERE milestone_id = ?`, [item.id]);
        for (const req of values.requirements || []) {
          await conn.execute(
            `INSERT INTO milestone_requirements
               (id, milestone_id, metric, operator, threshold, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), item.id, req.metric, req.operator, req.threshold, now, now]
          );
        }
        await conn.execute(
          `UPDATE milestones
           SET name = ?, slug = ?, description = ?, icon_url = ?, reward_points = ?, updated_at = ?
           WHERE id = ?`,
          [
            values.name,
            values.slug,
            values.description ?? null,
            values.icon_url ?? null,
            values.reward_points ?? 0,
            now,
            item.id,
          ]
        );
      } else if (kind === 'ranks') {
        updatedFields = ['description', 'icon_url', 'minimum_points', 'name', 'slug', 'sort_order'];
        await conn.execute(`DELETE FROM rank_requirements WHERE rank_id = ?`, [item.id]);
        for (const req of values.requirements || []) {
          await conn.execute(
            `INSERT INTO rank_requirements
               (id, rank_id, requirement_type, reference_id, threshold, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              crypto.randomUUID(),
              item.id,
              req.requirement_type,
              req.reference_id ?? null,
              req.threshold ?? 1,
              now,
              now,
            ]
          );
        }
        await conn.execute(
          `UPDATE ranks
           SET name = ?, slug = ?, description = ?, icon_url = ?, minimum_points = ?, sort_order = ?, updated_at = ?
           WHERE id = ?`,
          [
            values.name,
            values.slug,
            values.description ?? null,
            values.icon_url ?? null,
            values.minimum_points,
            values.sort_order,
            now,
            item.id,
          ]
        );
      }

      await audit(conn, {
        actorId: actor.id,
        communityId,
        action: 'recognition.definition_updated',
        targetType: kind,
        targetId: item.id,
        metadata: { fields: updatedFields.sort() },
      });
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'Definition slug or order conflicts with an existing definition');
    }
    throw err;
  }

  const fresh = await getDefinition(db, communityId, actor, kind, itemId);
  return definitionPayload(db, fresh, kind);
}
