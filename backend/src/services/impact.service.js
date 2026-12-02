import crypto from 'node:crypto';
import { isUniqueConstraintError } from '../config/db.js';
import { toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { applicableRule, ceiling } from './pointPolicy.service.js';

function formatTx(row) {
  if (!row) return null;
  return {
    ...row,
    points: Number(row.points),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
  };
}

export async function awardPoints(
  db,
  {
    userId,
    communityId,
    sourceType,
    sourceId = null,
    idempotencyKey,
    reason,
    eventId = null,
    taskId = null,
    pointsOverride = null,
  }
) {
  const existing = await db.queryOne(
    `SELECT * FROM impact_transactions WHERE idempotency_key = ?`,
    [idempotencyKey]
  );
  if (existing) {
    return formatTx(existing);
  }

  const rule = await applicableRule(db, communityId, sourceType);
  if (!rule && (pointsOverride === null || pointsOverride === undefined)) {
    throw new HttpError(409, 'No active point rule configured');
  }

  let amount =
    pointsOverride !== null && pointsOverride !== undefined
      ? Number(pointsOverride)
      : Number(rule.points);
  const maximum = await ceiling(db, sourceType);
  if (maximum !== null) {
    amount = Math.min(amount, maximum);
  }

  const id = crypto.randomUUID();
  const now = new Date();
  const insertFn = async () => {
    await db.execute(
      `INSERT INTO impact_transactions
         (id, idempotency_key, user_id, community_id, points, source_type, source_id,
          event_id, task_id, reason, status, reversed_transaction_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', NULL, ?, ?)`,
      [
        id,
        idempotencyKey,
        userId,
        communityId,
        amount,
        sourceType,
        sourceId,
        eventId,
        taskId,
        reason,
        now,
        now,
      ]
    );
  };

  try {
    const inTransaction = typeof db.savepoint === 'function' && db.transaction === undefined;
    if (inTransaction) {
      await db.savepoint('sp_award_points', insertFn);
    } else {
      await insertFn();
    }
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const raced = await db.queryOne(
        `SELECT * FROM impact_transactions WHERE idempotency_key = ?`,
        [idempotencyKey]
      );
      if (raced) {
        return formatTx(raced);
      }
    }
    throw err;
  }

  return {
    id,
    idempotency_key: idempotencyKey,
    user_id: userId,
    community_id: communityId,
    points: amount,
    source_type: sourceType,
    source_id: sourceId,
    event_id: eventId,
    task_id: taskId,
    reason,
    status: 'posted',
    reversed_transaction_id: null,
    created_at: toIsoUtc(now),
    updated_at: toIsoUtc(now),
  };
}
