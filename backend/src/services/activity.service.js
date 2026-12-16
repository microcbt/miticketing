import crypto from 'node:crypto';
import { requireCommunityRole } from '../middleware/role.middleware.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.service.js';
import { awardPoints } from './impact.service.js';
import { applicableRule } from './pointPolicy.service.js';
import { evaluateRecognition } from './recognition.service.js';

export function serializeActivity(row) {
  if (!row) return null;
  return {
    ...row,
    occurred_at: toIsoUtc(row.occurred_at),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
  };
}

export async function recordActivity(db, user, values) {
  await requireCommunityRole(db, values.community_id, user, 'member');

  return db.transaction(async (conn) => {
    if (values.submission_key) {
      await conn.queryOne(`SELECT id FROM users WHERE id = ? FOR UPDATE`, [user.id]);
      const existing = await conn.queryOne(
        `SELECT * FROM activities WHERE user_id = ? AND submission_key = ?`,
        [user.id, values.submission_key]
      );
      if (existing) {
        if (existing.community_id !== values.community_id) {
          throw new HttpError(409, 'Submission key is already used');
        }
        return serializeActivity(existing);
      }
    }

    if (values.event_id) {
      const event = await conn.queryOne(
        `SELECT id, community_id, deleted_at FROM events WHERE id = ?`,
        [values.event_id]
      );
      if (!event || event.community_id !== values.community_id || event.deleted_at !== null) {
        throw new HttpError(404, 'Event not found in this community');
      }
    }

    const id = crypto.randomUUID();
    const now = new Date();
    const occurredAt = parseUtcDate(values.occurred_at) || now;

    await conn.execute(
      `INSERT INTO activities
         (id, submission_key, community_id, user_id, event_id, opportunity_id,
          activity_type, dimension, description, status, occurred_at, verified_by_id,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, ?, ?)`,
      [
        id,
        values.submission_key || null,
        values.community_id,
        user.id,
        values.event_id || null,
        values.opportunity_id || null,
        values.activity_type,
        values.dimension,
        values.description ?? null,
        occurredAt,
        now,
        now,
      ]
    );

    const created = await conn.queryOne(`SELECT * FROM activities WHERE id = ?`, [id]);
    return serializeActivity(created);
  });
}

export async function verifyActivityInTx(conn, activityId, verifier, approve) {
  const activity = await conn.queryOne(
    `SELECT * FROM activities WHERE id = ? FOR UPDATE`,
    [activityId]
  );
  if (!activity) {
    throw new HttpError(404, 'Record not found');
  }
  await requireCommunityRole(conn, activity.community_id, verifier, 'organizer');
  if (activity.user_id === verifier.id) {
    throw new HttpError(403, 'A different organizer must verify your activity');
  }
  if (activity.status !== 'pending') {
    throw new HttpError(409, 'Activity already reviewed');
  }

  const nextStatus = approve ? 'verified' : 'rejected';
  const now = new Date();
  await conn.execute(
    `UPDATE activities SET status = ?, verified_by_id = ?, updated_at = ? WHERE id = ?`,
    [nextStatus, verifier.id, now, activity.id]
  );

  if (approve) {
    let sourceType = `${activity.dimension}_activity`;
    let rule = await applicableRule(conn, activity.community_id, sourceType);
    if (!rule && activity.dimension === 'service') {
      const volunteerRule = await applicableRule(conn, activity.community_id, 'volunteer_activity');
      if (volunteerRule) {
        sourceType = 'volunteer_activity';
        rule = volunteerRule;
      }
    }
    if (rule) {
      await awardPoints(conn, {
        userId: activity.user_id,
        communityId: activity.community_id,
        sourceType,
        sourceId: activity.id,
        idempotencyKey: `activity:${activity.id}:verified`,
        reason: `Verified activity: ${activity.activity_type}`,
        eventId: activity.event_id,
      });
    }
    await evaluateRecognition(conn, activity.user_id, activity.community_id);
  }

  await audit(conn, {
    actorId: verifier.id,
    communityId: activity.community_id,
    action: 'activity.reviewed',
    targetType: 'activity',
    targetId: activity.id,
    metadata: { approved: Boolean(approve) },
  });

  const updated = await conn.queryOne(`SELECT * FROM activities WHERE id = ?`, [activity.id]);
  return serializeActivity(updated);
}

export async function verifyActivity(db, activityId, verifier, approve) {
  return db.transaction((conn) => verifyActivityInTx(conn, activityId, verifier, approve));
}
