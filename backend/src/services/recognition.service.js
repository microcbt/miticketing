import crypto from 'node:crypto';
import { isUniqueConstraintError, parseJsonColumn } from '../config/db.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { emit } from '../utils/logger.js';
import {
  evaluateCondition,
  validateCondition,
  validateReward,
} from './achievement.service.js';
import { audit } from './audit.service.js';
import { awardPoints } from './impact.service.js';
import { notify } from './notification.service.js';

export const EVENT_CATEGORIES = [
  'technology',
  'education',
  'business',
  'community',
  'agriculture',
  'entertainment',
  'sports',
  'training',
  'conference',
  'workshop',
  'networking',
  'volunteer',
  'fundraising',
];

export const POINT_RULES = {
  attendance: 10,
  task_completion: 20,
  volunteer_activity: 15,
  peer_verification: 2,
  leadership_activity: 30,
};

export const CONTRIBUTION_BANDS = [
  [1.0, 999.99, 2],
  [1000.0, 4999.99, 5],
  [5000.0, 9999.99, 10],
  [10000.0, null, 15],
];

export const COMMUNITY_BUILDER_REQUIREMENTS = {
  impact_points: 300,
  attendance_count: 10,
  task_count: 5,
  contribution_count: 1,
};

export const DEFAULT_RANKS = [
  ['Starter', 'starter', 0],
  ['Active Member', 'active-member', 50],
  ['Contributor', 'contributor', 150],
  ['Community Builder', 'community-builder', 300],
  ['Community Leader', 'community-leader', 500],
  ['Impact Champion', 'impact-champion', 800],
];

export const DEFAULT_BADGES = [
  ['First Step', 'first-step', 'attendance_count', 1],
  ['Regular', 'regular', 'attendance_count', 5],
  ['Consistent', 'consistent', 'attendance_count', 10],
  ['Task Starter', 'task-starter', 'task_count', 1],
  ['Doer', 'doer', 'task_count', 10],
  ['Community Helper', 'community-helper', 'service_activities', 5],
  ['Facilitator', 'facilitator', 'organized_event_count', 1],
  ['Community Builder', 'community-builder', 'community_builder_milestones', 1],
];

export const COMMUNITY_CHAMPION_CONDITIONS = {
  operator: 'AND',
  conditions: [
    { operator: '>=', metric: 'attendance_count', value: 20 },
    { operator: '>=', metric: 'task_count', value: 10 },
    { operator: '>=', metric: 'peer_confirmations', value: 10 },
    { operator: '>=', metric: 'leadership_activities', value: 3 },
    { operator: '>=', metric: 'impact_points', value: 500 },
  ],
};

export const OPTIONAL_STREAK_RULES = [
  ['Three Event Attendance Streak', 'three-event-attendance-streak', 'attendance_count', 3],
  ['Five Task Completion Streak', 'five-task-completion-streak', 'task_count', 5],
  ['Four Week Activity Streak', 'four-week-activity-streak', 'consecutive_activities', 4],
];

export function verificationQualifies(required, validSet, { organizerRejected = false } = {}) {
  if (organizerRejected) return false;
  if (validSet.has('organizer')) return true;
  for (const method of required || []) {
    if (!validSet.has(method)) return false;
  }
  return true;
}

export function longestConsecutiveDays(values) {
  const days = Array.from(
    new Set(
      (values || [])
        .map((val) => parseUtcDate(val))
        .filter((d) => d && !Number.isNaN(d.getTime()))
        .map((d) => d.toISOString().slice(0, 10))
    )
  ).sort();

  let longest = 0;
  let current = 0;
  let prevMs = null;
  for (const dayStr of days) {
    const ms = Date.parse(`${dayStr}T00:00:00.000Z`);
    current = prevMs !== null && ms - prevMs === 86400000 ? current + 1 : 1;
    if (current > longest) longest = current;
    prevMs = ms;
  }
  return longest;
}

function startOfIsoWeekUtc(date) {
  const utcDate = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
  const day = utcDate.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = (day + 6) % 7;
  utcDate.setUTCDate(utcDate.getUTCDate() - diffToMonday);
  return utcDate.getTime();
}

export async function qualifiedAttendanceEventIds(db, userId, communityId = null) {
  let sql = `
    SELECT a.id AS attendance_id, e.id AS event_id, e.required_verification_methods
    FROM attendances a
    INNER JOIN events e ON e.id = a.event_id
    WHERE a.user_id = ?
      AND a.status NOT IN ('not_checked_in', 'rejected')
  `;
  const params = [userId];
  if (communityId !== null && communityId !== undefined) {
    sql += ' AND e.community_id = ?';
    params.push(communityId);
  }
  const rows = await db.query(sql, params);
  if (rows.length === 0) return [];

  const attendanceIds = rows.map((r) => r.attendance_id);
  const placeholders = attendanceIds.map(() => '?').join(', ');
  const signals = await db.query(
    `SELECT attendance_id, method, is_valid
     FROM attendance_verifications
     WHERE attendance_id IN (${placeholders})`,
    attendanceIds
  );

  const validByAttendance = new Map();
  const rejected = new Set();
  for (const signal of signals) {
    if (signal.is_valid) {
      let set = validByAttendance.get(signal.attendance_id);
      if (!set) {
        set = new Set();
        validByAttendance.set(signal.attendance_id, set);
      }
      set.add(signal.method);
    } else if (signal.method === 'organizer') {
      rejected.add(signal.attendance_id);
    }
  }

  const qualified = [];
  for (const row of rows) {
    const required = parseJsonColumn(row.required_verification_methods, []);
    const validSet = validByAttendance.get(row.attendance_id) || new Set();
    if (
      verificationQualifies(required, validSet, {
        organizerRejected: rejected.has(row.attendance_id),
      })
    ) {
      qualified.push(String(row.event_id));
    }
  }
  return qualified;
}

export async function qualifiedAttendanceCount(db, userId, communityId = null) {
  const ids = await qualifiedAttendanceEventIds(db, userId, communityId);
  return ids.length;
}

export function configuredConditionMatches(condition, metrics, { definitionId }) {
  try {
    validateCondition(condition);
    return evaluateCondition(condition, metrics);
  } catch {
    emit('recognition_rule_invalid', { definition_id: String(definitionId) });
    return false;
  }
}

export async function userMetrics(db, userId, communityId) {
  const attendanceEvents = await qualifiedAttendanceEventIds(db, userId, communityId);
  const attendanceCount = attendanceEvents.length;

  const activityRows = await db.query(
    `SELECT occurred_at
     FROM activities
     WHERE user_id = ? AND community_id = ? AND status = 'verified'`,
    [userId, communityId]
  );
  const activityDates = activityRows
    .map((r) => parseUtcDate(r.occurred_at))
    .filter((d) => d && !Number.isNaN(d.getTime()));

  const weekSet = new Set(activityDates.map(startOfIsoWeekUtc));
  const currentWeekMs = startOfIsoWeekUtc(new Date());
  const weeklyActivity = [];
  if (weekSet.size > 0) {
    let week = Math.min(...weekSet);
    const weekStep = 7 * 86400000;
    while (week <= currentWeekMs) {
      weeklyActivity.push(weekSet.has(week));
      week += weekStep;
    }
  }

  const contribAmountRows = await db.query(
    `SELECT amount
     FROM contributions
     WHERE contributor_id = ? AND community_id = ? AND status = 'verified'
       AND currency = 'NGN' AND amount IS NOT NULL`,
    [userId, communityId]
  );

  const impactRow = await db.queryOne(
    `SELECT COALESCE(SUM(points), 0) AS total
     FROM impact_transactions
     WHERE user_id = ? AND community_id = ? AND status = 'posted'`,
    [userId, communityId]
  );

  const taskCountRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt
     FROM task_assignments ta
     INNER JOIN tasks t ON t.id = ta.task_id
     WHERE ta.assignee_id = ? AND t.community_id = ? AND ta.status = 'verified'`,
    [userId, communityId]
  );

  const contribCountRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt
     FROM contributions
     WHERE contributor_id = ? AND community_id = ? AND status = 'verified'`,
    [userId, communityId]
  );

  const serviceRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt
     FROM activities
     WHERE user_id = ? AND community_id = ? AND dimension = 'service' AND status = 'verified'`,
    [userId, communityId]
  );

  const leadershipRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt
     FROM activities
     WHERE user_id = ? AND community_id = ? AND dimension = 'leadership' AND status = 'verified'`,
    [userId, communityId]
  );

  const peerRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt
     FROM peer_confirmations pc
     INNER JOIN events e ON e.id = pc.event_id
     WHERE pc.subject_id = ? AND e.community_id = ? AND pc.decision = 'confirmed'`,
    [userId, communityId]
  );

  return {
    attendance_events: attendanceEvents,
    weekly_activity: weeklyActivity,
    contribution_amounts_ngn: contribAmountRows.map((r) => Number(r.amount)),
    impact_points: Number(impactRow?.total || 0),
    attendance_count: attendanceCount,
    event_participation: attendanceCount,
    consecutive_activities: longestConsecutiveDays(activityDates),
    task_count: Number(taskCountRow?.cnt || 0),
    contribution_count: Number(contribCountRow?.cnt || 0),
    service_activities: Number(serviceRow?.cnt || 0),
    leadership_activities: Number(leadershipRow?.cnt || 0),
    peer_confirmations: Number(peerRow?.cnt || 0),
  };
}

export function qualifies(requirements, metrics) {
  const operators = {
    '>=': (actual, threshold) => actual >= threshold,
    '<=': (actual, threshold) => actual <= threshold,
    '=': (actual, threshold) => actual === threshold,
  };
  return requirements.every((req) => {
    const fn = operators[req.operator];
    return Boolean(fn && fn(Number(metrics[req.metric] ?? 0), Number(req.threshold)));
  });
}

export async function qualifiedMilestones(db, userId, communityId) {
  const metrics = await userMetrics(db, userId, communityId);
  const milestones = await db.query(
    `SELECT * FROM milestones WHERE community_id = ? AND is_active = 1`,
    [communityId]
  );
  const result = [];
  for (const milestone of milestones) {
    const requirements = await db.query(
      `SELECT * FROM milestone_requirements WHERE milestone_id = ?`,
      [milestone.id]
    );
    if (requirements.length > 0 && qualifies(requirements, metrics)) {
      result.push(milestone);
    }
  }
  return result;
}

async function rankQualifies(db, rank, userId, metrics) {
  if (Number(rank.minimum_points) > Number(metrics.impact_points || 0)) {
    return false;
  }
  const requirements = await db.query(
    `SELECT * FROM rank_requirements WHERE rank_id = ?`,
    [rank.id]
  );
  for (const req of requirements) {
    let actual = 0;
    if (req.requirement_type === 'milestone') {
      const row = await db.queryOne(
        `SELECT COUNT(*) AS cnt FROM milestone_awards WHERE user_id = ? AND milestone_id = ?`,
        [userId, req.reference_id]
      );
      actual = Number(row?.cnt || 0);
    } else if (req.requirement_type === 'badge') {
      const row = await db.queryOne(
        `SELECT COUNT(*) AS cnt FROM badge_awards
         WHERE user_id = ? AND badge_id = ? AND revoked_at IS NULL`,
        [userId, req.reference_id]
      );
      actual = Number(row?.cnt || 0);
    } else {
      actual = Number(metrics[req.requirement_type] ?? 0);
    }
    if (actual < Number(req.threshold)) {
      return false;
    }
  }
  return true;
}

export async function currentRank(db, userId, communityId) {
  const metrics = await userMetrics(db, userId, communityId);
  const ranks = await db.query(
    `SELECT * FROM ranks
     WHERE community_id = ? AND is_active = 1
     ORDER BY sort_order DESC, minimum_points DESC`,
    [communityId]
  );
  for (const rank of ranks) {
    if (await rankQualifies(db, rank, userId, metrics)) {
      return rank;
    }
  }
  return null;
}

export async function nextRank(db, userId, communityId) {
  const metrics = await userMetrics(db, userId, communityId);
  const current = await currentRank(db, userId, communityId);
  const ranks = await db.query(
    `SELECT * FROM ranks
     WHERE community_id = ? AND is_active = 1
     ORDER BY sort_order ASC, minimum_points ASC`,
    [communityId]
  );
  for (const rank of ranks) {
    if (
      (current === null || Number(rank.sort_order) > Number(current.sort_order)) &&
      !(await rankQualifies(db, rank, userId, metrics))
    ) {
      return rank;
    }
  }
  return null;
}

export async function evaluateRankProgression(db, userId, communityId) {
  const rank = await currentRank(db, userId, communityId);
  if (!rank) return null;

  const existing = await db.queryOne(
    `SELECT id FROM rank_progressions WHERE rank_id = ? AND user_id = ?`,
    [rank.id, userId]
  );
  if (existing) return rank;

  const highestRow = await db.queryOne(
    `SELECT MAX(r.sort_order) AS highest
     FROM rank_progressions rp
     INNER JOIN ranks r ON r.id = rp.rank_id
     WHERE rp.user_id = ? AND rp.community_id = ?`,
    [userId, communityId]
  );
  if (
    highestRow &&
    highestRow.highest !== null &&
    highestRow.highest !== undefined &&
    Number(highestRow.highest) >= Number(rank.sort_order)
  ) {
    return rank;
  }

  const id = crypto.randomUUID();
  const now = new Date();
  await db.execute(
    `INSERT INTO rank_progressions (id, rank_id, user_id, community_id, achieved_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, rank.id, userId, communityId, now, now, now]
  );

  await audit(db, {
    actorId: null,
    communityId,
    action: 'rank.achieved',
    targetType: 'rank_progression',
    targetId: id,
    metadata: { rank_id: String(rank.id), user_id: String(userId) },
  });
  await notify(db, {
    userId,
    notificationType: 'rank_achieved',
    title: 'New rank achieved',
    message: `You reached ${rank.name}.`,
    payload: { rank_id: String(rank.id) },
    communityId,
    deduplicationKey: `rank:${rank.id}:user:${userId}`,
    deferExternal: true,
  });

  return rank;
}

async function runWithSavepointIfInTx(db, spName, fn) {
  const inTx = typeof db.savepoint === 'function' && db.transaction === undefined;
  if (inTx) {
    return db.savepoint(spName, fn);
  }
  return fn();
}

export async function awardBadge(db, badge, userId, idempotencyKey) {
  const existing = await db.queryOne(
    `SELECT * FROM badge_awards WHERE idempotency_key = ?`,
    [idempotencyKey]
  );
  if (existing) {
    return { ...existing, awarded_at: toIsoUtc(existing.awarded_at) };
  }
  const existingBadge = await db.queryOne(
    `SELECT * FROM badge_awards
     WHERE badge_id = ? AND user_id = ? AND revoked_at IS NULL`,
    [badge.id, userId]
  );
  if (existingBadge) {
    return { ...existingBadge, awarded_at: toIsoUtc(existingBadge.awarded_at) };
  }

  const id = crypto.randomUUID();
  const now = new Date();
  try {
    await runWithSavepointIfInTx(db, 'sp_badge_award', async () => {
      await db.execute(
        `INSERT INTO badge_awards
           (id, badge_id, user_id, event_id, idempotency_key, awarded_at,
            awarded_by_id, revoked_at, revoke_reason, created_at, updated_at)
         VALUES (?, ?, ?, NULL, ?, ?, NULL, NULL, NULL, ?, ?)`,
        [id, badge.id, userId, idempotencyKey, now, now, now]
      );
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const raced = await db.queryOne(
        `SELECT * FROM badge_awards WHERE badge_id = ? AND user_id = ?`,
        [badge.id, userId]
      );
      if (raced) {
        return { ...raced, awarded_at: toIsoUtc(raced.awarded_at) };
      }
    }
    throw err;
  }

  await audit(db, {
    actorId: null,
    communityId: badge.community_id,
    action: 'badge.awarded',
    targetType: 'badge_award',
    targetId: id,
    metadata: { badge_id: String(badge.id), user_id: String(userId) },
  });

  return {
    id,
    badge_id: badge.id,
    user_id: userId,
    event_id: null,
    idempotency_key: idempotencyKey,
    awarded_at: toIsoUtc(now),
    awarded_by_id: null,
    revoked_at: null,
    revoke_reason: null,
    created_at: toIsoUtc(now),
    updated_at: toIsoUtc(now),
  };
}

export async function awardMilestone(db, milestone, userId) {
  const idempotencyKey = `milestone:${milestone.id}:user:${userId}`;
  const existing = await db.queryOne(
    `SELECT * FROM milestone_awards WHERE idempotency_key = ?`,
    [idempotencyKey]
  );
  if (existing) {
    return { ...existing, awarded_at: toIsoUtc(existing.awarded_at) };
  }

  const id = crypto.randomUUID();
  const now = new Date();
  try {
    await runWithSavepointIfInTx(db, 'sp_milestone_award', async () => {
      await db.execute(
        `INSERT INTO milestone_awards
           (id, milestone_id, user_id, idempotency_key, awarded_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, milestone.id, userId, idempotencyKey, now, now, now]
      );
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const raced = await db.queryOne(
        `SELECT * FROM milestone_awards WHERE idempotency_key = ?`,
        [idempotencyKey]
      );
      if (raced) {
        return { ...raced, awarded_at: toIsoUtc(raced.awarded_at) };
      }
    }
    throw err;
  }

  return {
    id,
    milestone_id: milestone.id,
    user_id: userId,
    idempotency_key: idempotencyKey,
    awarded_at: toIsoUtc(now),
    created_at: toIsoUtc(now),
    updated_at: toIsoUtc(now),
  };
}

export async function evaluateAchievementRules(db, userId, communityId, metrics) {
  let awarded = 0;
  const rules = await db.query(
    `SELECT * FROM achievement_rules WHERE community_id = ? AND is_active = 1`,
    [communityId]
  );

  for (const rule of rules) {
    const conditionTree = parseJsonColumn(rule.condition_tree, {});
    if (!configuredConditionMatches(conditionTree, metrics, { definitionId: rule.id })) {
      continue;
    }
    const existing = await db.queryOne(
      `SELECT id FROM achievement_awards WHERE rule_id = ? AND user_id = ?`,
      [rule.id, userId]
    );
    if (existing) continue;

    const definition = parseJsonColumn(rule.reward_definition, {});
    try {
      validateReward(definition);
    } catch {
      emit('invalid_recognition_reward', { definition_id: String(rule.id) });
      continue;
    }

    let badge = null;
    if (definition.badge) {
      badge = await db.queryOne(
        `SELECT * FROM badges WHERE community_id = ? AND slug = ? AND is_active = 1`,
        [communityId, definition.badge]
      );
      if (!badge) {
        emit('invalid_recognition_reward', { definition_id: String(rule.id) });
        continue;
      }
    }

    const awardId = crypto.randomUUID();
    const now = new Date();
    await db.execute(
      `INSERT INTO achievement_awards (id, rule_id, user_id, community_id, awarded_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [awardId, rule.id, userId, communityId, now, now, now]
    );

    if (definition.impact_points) {
      await awardPoints(db, {
        userId,
        communityId,
        sourceType: 'achievement_reward',
        sourceId: rule.id,
        idempotencyKey: `achievement:${rule.id}:user:${userId}:points`,
        reason: `Achievement reward: ${rule.name}`,
        pointsOverride: Number(definition.impact_points),
      });
    }
    if (badge) {
      await awardBadge(db, badge, userId, `achievement:${rule.id}:user:${userId}:badge`);
    }
    await audit(db, {
      actorId: null,
      communityId,
      action: 'achievement.rewarded',
      targetType: 'achievement_award',
      targetId: awardId,
      metadata: { rule_id: String(rule.id), user_id: String(userId) },
    });
    await notify(db, {
      userId,
      notificationType: 'achievement_awarded',
      title: 'Achievement earned',
      message: `You earned ${rule.name}.`,
      payload: { rule_id: String(rule.id) },
      communityId,
      deduplicationKey: `achievement:${rule.id}:user:${userId}`,
      deferExternal: true,
    });
    awarded += 1;
  }
  return awarded;
}

export async function evaluateRecognition(db, userId, communityId) {
  let milestonesAwarded = 0;
  let badgesAwarded = 0;

  const milestones = await qualifiedMilestones(db, userId, communityId);
  for (const milestone of milestones) {
    const alreadyAwarded = await db.queryOne(
      `SELECT id FROM milestone_awards WHERE milestone_id = ? AND user_id = ?`,
      [milestone.id, userId]
    );
    if (alreadyAwarded) continue;

    await awardMilestone(db, milestone, userId);
    milestonesAwarded += 1;

    if (milestone.reward_points) {
      await awardPoints(db, {
        userId,
        communityId,
        sourceType: 'milestone_reward',
        sourceId: milestone.id,
        idempotencyKey: `milestone-reward:${milestone.id}:user:${userId}`,
        reason: `Milestone achieved: ${milestone.name}`,
        pointsOverride: Number(milestone.reward_points),
      });
    }
    await notify(db, {
      userId,
      notificationType: 'milestone_awarded',
      title: 'Milestone reached',
      message: `Congratulations! You reached ${milestone.name}.`,
      payload: { milestone_id: String(milestone.id) },
      communityId,
      deferExternal: true,
    });
  }

  const metrics = await userMetrics(db, userId, communityId);
  const badges = await db.query(
    `SELECT * FROM badges WHERE community_id = ? AND is_active = 1`,
    [communityId]
  );
  for (const badge of badges) {
    const alreadyAwarded = await db.queryOne(
      `SELECT id FROM badge_awards WHERE badge_id = ? AND user_id = ?`,
      [badge.id, userId]
    );
    const requirements = parseJsonColumn(badge.requirements, null);
    if (alreadyAwarded || !requirements || Object.keys(requirements).length === 0) {
      continue;
    }
    if (!configuredConditionMatches(requirements, metrics, { definitionId: badge.id })) {
      continue;
    }
    await awardBadge(db, badge, userId, `badge:${badge.id}:user:${userId}`);
    badgesAwarded += 1;

    if (badge.reward_points) {
      await awardPoints(db, {
        userId,
        communityId,
        sourceType: 'badge_reward',
        sourceId: badge.id,
        idempotencyKey: `badge-reward:${badge.id}:user:${userId}`,
        reason: `Badge earned: ${badge.name}`,
        pointsOverride: Number(badge.reward_points),
      });
    }
    await notify(db, {
      userId,
      notificationType: 'badge_awarded',
      title: 'New badge earned',
      message: `You earned the ${badge.name} badge.`,
      payload: { badge_id: String(badge.id) },
      communityId,
      deferExternal: true,
    });
  }

  const latestMetrics = await userMetrics(db, userId, communityId);
  const achievementRulesAwarded = await evaluateAchievementRules(
    db,
    userId,
    communityId,
    latestMetrics
  );
  await evaluateRankProgression(db, userId, communityId);

  return {
    milestones_awarded: milestonesAwarded,
    badges_awarded: badgesAwarded,
    achievement_rules_awarded: achievementRulesAwarded,
  };
}

export async function seedCommunityRecognition(db, communityId) {
  const now = new Date();

  let milestone = await db.queryOne(
    `SELECT id FROM milestones WHERE community_id = ? AND slug = 'community-builder'`,
    [communityId]
  );
  if (!milestone) {
    const milestoneId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO milestones
         (id, community_id, name, slug, description, icon_url, reward_points, is_active, created_at, updated_at)
       VALUES (?, ?, 'Community Builder', 'community-builder',
               'Sustained attendance, execution, and contribution.', NULL, 0, 1, ?, ?)`,
      [milestoneId, communityId, now, now]
    );
    milestone = { id: milestoneId };
  }

  const existingReqs = new Set(
    (
      await db.query(`SELECT metric FROM milestone_requirements WHERE milestone_id = ?`, [
        milestone.id,
      ])
    ).map((r) => r.metric)
  );
  for (const [metric, threshold] of Object.entries(COMMUNITY_BUILDER_REQUIREMENTS)) {
    if (!existingReqs.has(metric)) {
      await db.execute(
        `INSERT INTO milestone_requirements
           (id, milestone_id, metric, operator, threshold, created_at, updated_at)
         VALUES (?, ?, ?, '>=', ?, ?, ?)`,
        [crypto.randomUUID(), milestone.id, metric, threshold, now, now]
      );
    }
  }

  const existingRanks = new Set(
    (await db.query(`SELECT slug FROM ranks WHERE community_id = ?`, [communityId])).map(
      (r) => r.slug
    )
  );
  for (let i = 0; i < DEFAULT_RANKS.length; i += 1) {
    const [name, slug, minimumPoints] = DEFAULT_RANKS[i];
    if (!existingRanks.has(slug)) {
      await db.execute(
        `INSERT INTO ranks
           (id, community_id, name, slug, description, icon_url, minimum_points, sort_order, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, 1, ?, ?)`,
        [crypto.randomUUID(), communityId, name, slug, minimumPoints, i + 1, now, now]
      );
    }
  }

  const existingBadges = new Set(
    (await db.query(`SELECT slug FROM badges WHERE community_id = ?`, [communityId])).map(
      (r) => r.slug
    )
  );
  for (const [name, slug, metric, threshold] of DEFAULT_BADGES) {
    if (!existingBadges.has(slug)) {
      await db.execute(
        `INSERT INTO badges
           (id, community_id, name, slug, description, icon_url, category, requirements, reward_points, is_visible, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, 'community', ?, 0, 1, 1, ?, ?)`,
        [
          crypto.randomUUID(),
          communityId,
          name,
          slug,
          `Earned when ${metric.replaceAll('_', ' ')} reaches ${threshold}.`,
          JSON.stringify({ operator: '>=', metric, value: threshold }),
          now,
          now,
        ]
      );
    }
  }

  const existingRules = new Set(
    (
      await db.query(`SELECT slug FROM achievement_rules WHERE community_id = ?`, [communityId])
    ).map((r) => r.slug)
  );
  if (!existingRules.has('community-champion')) {
    await db.execute(
      `INSERT INTO achievement_rules
         (id, community_id, name, slug, description, condition_tree, reward_definition, version, is_active, created_at, updated_at)
       VALUES (?, ?, 'Community Champion', 'community-champion', NULL, ?, ?, '1', 1, ?, ?)`,
      [
        crypto.randomUUID(),
        communityId,
        JSON.stringify(COMMUNITY_CHAMPION_CONDITIONS),
        JSON.stringify({ badge: 'community-champion', impact_points: 50 }),
        now,
        now,
      ]
    );
  }
  for (const [name, slug, metric, threshold] of OPTIONAL_STREAK_RULES) {
    if (!existingRules.has(slug)) {
      await db.execute(
        `INSERT INTO achievement_rules
           (id, community_id, name, slug, description, condition_tree, reward_definition, version, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'Optional recognition for sustained engagement.', ?, ?, '1', 0, ?, ?)`,
        [
          crypto.randomUUID(),
          communityId,
          name,
          slug,
          JSON.stringify({ operator: '>=', metric, value: threshold }),
          JSON.stringify({}),
          now,
          now,
        ]
      );
    }
  }
}

export async function seedBusinessConfiguration(db) {
  const now = new Date();
  const existingCats = new Set(
    (await db.query(`SELECT slug FROM event_categories`)).map((r) => r.slug)
  );
  for (const slug of EVENT_CATEGORIES) {
    if (!existingCats.has(slug)) {
      const name = slug
        .split('_')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
      await db.execute(
        `INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
         VALUES (?, ?, ?, NULL, 1, ?, ?)`,
        [crypto.randomUUID(), slug, name, now, now]
      );
    }
  }

  const existingRules = new Set(
    (
      await db.query(`SELECT source_type FROM point_rules WHERE community_id IS NULL`)
    ).map((r) => r.source_type)
  );
  for (const [sourceType, points] of Object.entries(POINT_RULES)) {
    if (!existingRules.has(sourceType)) {
      await db.execute(
        `INSERT INTO point_rules (id, community_id, source_type, points, max_awards_per_user, is_active, created_at, updated_at)
         VALUES (?, NULL, ?, ?, NULL, 1, ?, ?)`,
        [crypto.randomUUID(), sourceType, points, now, now]
      );
    }
  }

  const existingBands = new Set(
    (
      await db.query(
        `SELECT minimum_amount FROM contribution_bands WHERE community_id IS NULL AND currency = 'NGN'`
      )
    ).map((r) => Number(r.minimum_amount))
  );
  for (const [minimumAmount, maximumAmount, points] of CONTRIBUTION_BANDS) {
    if (!existingBands.has(minimumAmount)) {
      await db.execute(
        `INSERT INTO contribution_bands
           (id, community_id, currency, minimum_amount, maximum_amount, points, per_user_period_cap, is_active, created_at, updated_at)
         VALUES (?, NULL, 'NGN', ?, ?, ?, NULL, 1, ?, ?)`,
        [crypto.randomUUID(), minimumAmount, maximumAmount, points, now, now]
      );
    }
  }
}
