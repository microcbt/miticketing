import { HttpError } from '../utils/http.js';

export async function applicableRule(db, communityId, sourceType) {
  return db.queryOne(
    `SELECT id, community_id, source_type, points, max_awards_per_user, is_active, created_at, updated_at
     FROM point_rules
     WHERE source_type = ?
       AND is_active = 1
       AND (community_id = ? OR community_id IS NULL)
     ORDER BY CASE WHEN community_id = ? THEN 0 ELSE 1 END ASC,
              updated_at DESC,
              id ASC
     LIMIT 1`,
    [sourceType, communityId, communityId]
  );
}

export async function ceiling(db, sourceType) {
  const row = await db.queryOne(
    `SELECT maximum_points
     FROM point_ceilings
     WHERE source_type = ?
     LOCK IN SHARE MODE`,
    [sourceType]
  );
  return row ? Number(row.maximum_points) : null;
}

export async function taskPolicy(db, communityId) {
  const rule = await applicableRule(db, communityId, 'task_completion');
  const maximum = await ceiling(db, 'task_completion');
  let amount = rule ? Math.max(0, Number(rule.points)) : 0;
  if (maximum !== null) {
    amount = Math.min(amount, maximum);
  }
  return {
    community_points: amount,
    platform_maximum: maximum,
    configured: rule !== null,
    warning: rule
      ? null
      : 'No active Task Completion rule. Only zero-point tasks can be created.',
  };
}

export async function effectiveTaskPoints(db, task, policy = null) {
  const resolvedPolicy = policy ?? (await taskPolicy(db, task.community_id));
  if (!task.impact_point_reward) {
    return 0;
  }
  if (task.reward_mode === 'legacy_rule') {
    return resolvedPolicy.community_points;
  }
  return Math.min(Number(task.impact_point_reward), resolvedPolicy.community_points);
}

export async function validateTaskReward(db, communityId, points) {
  const policy = await taskPolicy(db, communityId);
  if (points > 0 && policy.platform_maximum === null) {
    throw new HttpError(
      422,
      'Platform Task Completion maximum is not configured; ask a Super Admin first or use zero points'
    );
  }
  if (points > policy.community_points) {
    throw new HttpError(
      422,
      'Task reward exceeds the effective community Task Completion award; configure the rule first or use zero points'
    );
  }
}

export async function taskAwardPoints(db, task) {
  const policy = await taskPolicy(db, task.community_id);
  if (!policy.configured) {
    throw new HttpError(409, 'No active point rule configured');
  }
  return effectiveTaskPoints(db, task, policy);
}
