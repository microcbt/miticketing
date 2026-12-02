import crypto from 'node:crypto';
import { PlatformRole, requireCommunityRole } from '../middleware/role.middleware.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { formatDecimal } from '../utils/decimal.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.service.js';
import { awardPoints } from './impact.service.js';
import { applicableRule } from './pointPolicy.service.js';
import { evaluateRecognition } from './recognition.service.js';

export function serializeCycle(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    name: row.name,
    points_cap: Number(row.points_cap),
    is_active: Boolean(row.is_active),
  };
}

export function serializeContribution(row) {
  if (!row) return null;
  return {
    ...row,
    amount: row.amount !== null && row.amount !== undefined ? formatDecimal(row.amount, 2) : null,
    occurred_at: toIsoUtc(row.occurred_at),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
  };
}

export async function recordContribution(db, contributor, values) {
  await requireCommunityRole(db, values.community_id, contributor, 'member');

  return db.transaction(async (conn) => {
    if (values.submission_key) {
      await conn.queryOne(`SELECT id FROM users WHERE id = ? FOR UPDATE`, [contributor.id]);
      const existing = await conn.queryOne(
        `SELECT * FROM contributions WHERE contributor_id = ? AND submission_key = ?`,
        [contributor.id, values.submission_key]
      );
      if (existing) {
        if (existing.community_id !== values.community_id) {
          throw new HttpError(409, 'Submission key is already used');
        }
        return serializeContribution(existing);
      }
    }

    if (values.cycle_id) {
      const cycle = await conn.queryOne(
        `SELECT id, community_id, is_active FROM contribution_cycles WHERE id = ?`,
        [values.cycle_id]
      );
      if (!cycle || cycle.community_id !== values.community_id || !cycle.is_active) {
        throw new HttpError(404, 'Active contribution cycle not found');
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
    const amountVal =
      values.amount !== null && values.amount !== undefined
        ? Number(formatDecimal(values.amount, 2))
        : null;

    await conn.execute(
      `INSERT INTO contributions
         (id, submission_key, cycle_id, community_id, event_id, contributor_id,
          contribution_type, amount, currency, purpose, reference, occurred_at,
          status, verified_by_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`,
      [
        id,
        values.submission_key || null,
        values.cycle_id || null,
        values.community_id,
        values.event_id || null,
        contributor.id,
        values.contribution_type,
        amountVal,
        values.currency || null,
        values.purpose,
        values.reference || null,
        occurredAt,
        now,
        now,
      ]
    );

    const created = await conn.queryOne(`SELECT * FROM contributions WHERE id = ?`, [id]);
    return serializeContribution(created);
  });
}

export async function configureCycle(db, actor, communityId, values, cycleId = null) {
  if (actor.role !== PlatformRole.SUPER_ADMIN) {
    throw new HttpError(403, 'Only Super Admin can configure contribution cycles and caps');
  }
  await requireCommunityRole(db, communityId, actor, 'admin');

  return db.transaction(async (conn) => {
    let previous = null;
    let targetId = cycleId;
    const now = new Date();

    if (cycleId) {
      const existing = await conn.queryOne(
        `SELECT * FROM contribution_cycles WHERE id = ? FOR UPDATE`,
        [cycleId]
      );
      if (!existing || existing.community_id !== communityId) {
        throw new HttpError(404, 'Contribution cycle not found');
      }
      previous = Number(existing.points_cap);
      await conn.execute(
        `UPDATE contribution_cycles
         SET name = ?, points_cap = ?, is_active = ?, updated_at = ?
         WHERE id = ?`,
        [values.name, values.points_cap, Boolean(values.is_active ?? true), now, cycleId]
      );
    } else {
      targetId = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO contribution_cycles
           (id, community_id, name, points_cap, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          targetId,
          communityId,
          values.name,
          values.points_cap,
          Boolean(values.is_active ?? true),
          now,
          now,
        ]
      );
    }

    await audit(conn, {
      actorId: actor.id,
      communityId,
      action: 'contribution_cycle.configured',
      targetType: 'contribution_cycle',
      targetId,
      metadata: { previous_cap: previous, points_cap: values.points_cap },
    });

    const row = await conn.queryOne(`SELECT * FROM contribution_cycles WHERE id = ?`, [targetId]);
    return serializeCycle(row);
  });
}

export async function verifyContribution(db, contributionId, verifier, approve) {
  return db.transaction(async (conn) => {
    const preRead = await conn.queryOne(`SELECT id, community_id, cycle_id FROM contributions WHERE id = ?`, [
      contributionId,
    ]);
    if (!preRead) {
      throw new HttpError(404, 'Record not found');
    }
    await requireCommunityRole(conn, preRead.community_id, verifier, 'organizer');

    // Lock cycle before contribution to serialize cap updates and awards within the cycle.
    const cycle = preRead.cycle_id
      ? await conn.queryOne(`SELECT * FROM contribution_cycles WHERE id = ? FOR UPDATE`, [
          preRead.cycle_id,
        ])
      : null;

    const contribution = await conn.queryOne(
      `SELECT * FROM contributions WHERE id = ? FOR UPDATE`,
      [contributionId]
    );
    if (!contribution) {
      throw new HttpError(404, 'Record not found');
    }
    if (contribution.contributor_id === verifier.id) {
      throw new HttpError(403, 'A different organizer must verify your contribution');
    }
    if (contribution.status !== 'pending') {
      throw new HttpError(409, 'Contribution already reviewed');
    }

    const nextStatus = approve ? 'verified' : 'rejected';
    const now = new Date();
    await conn.execute(
      `UPDATE contributions SET status = ?, verified_by_id = ?, updated_at = ? WHERE id = ?`,
      [nextStatus, verifier.id, now, contribution.id]
    );

    await audit(conn, {
      actorId: verifier.id,
      communityId: contribution.community_id,
      action: approve ? 'contribution.verified' : 'contribution.rejected',
      targetType: 'contribution',
      targetId: contribution.id,
      metadata: { contributor_id: String(contribution.contributor_id) },
    });

    let points = 0;
    if (approve && contribution.amount !== null && contribution.amount !== undefined) {
      const amountNum = Number(contribution.amount);
      const band = await conn.queryOne(
        `SELECT * FROM contribution_bands
         WHERE currency = ?
           AND is_active = 1
           AND minimum_amount <= ?
           AND (maximum_amount IS NULL OR maximum_amount >= ?)
           AND (community_id = ? OR community_id IS NULL)
         ORDER BY CASE WHEN community_id = ? THEN 0 ELSE 1 END ASC,
                  minimum_amount DESC
         LIMIT 1`,
        [
          contribution.currency,
          amountNum,
          amountNum,
          contribution.community_id,
          contribution.community_id,
        ]
      );
      if (band) {
        points = Number(band.points);
        if (!cycle && band.per_user_period_cap !== null && band.per_user_period_cap !== undefined) {
          const sumRow = await conn.queryOne(
            `SELECT COALESCE(SUM(points), 0) AS total
             FROM impact_transactions
             WHERE user_id = ?
               AND community_id = ?
               AND source_type = 'contribution'
               AND status = 'posted'`,
            [contribution.contributor_id, contribution.community_id]
          );
          const awarded = Number(sumRow?.total || 0);
          points = Math.max(0, Math.min(points, Number(band.per_user_period_cap) - awarded));
        }
      }
    } else if (approve) {
      const rule = await applicableRule(conn, contribution.community_id, 'contribution');
      points = rule ? Number(rule.points) : 0;
    }

    if (approve && cycle) {
      const sumRow = await conn.queryOne(
        `SELECT COALESCE(SUM(points), 0) AS total
         FROM impact_transactions
         WHERE user_id = ?
           AND community_id = ?
           AND source_type = 'contribution'
           AND status = 'posted'
           AND source_id IN (SELECT id FROM contributions WHERE cycle_id = ?)`,
        [contribution.contributor_id, contribution.community_id, cycle.id]
      );
      const awarded = Number(sumRow?.total || 0);
      points = Math.max(0, Math.min(points, Number(cycle.points_cap) - awarded));
    }

    if (approve && points > 0) {
      await awardPoints(conn, {
        userId: contribution.contributor_id,
        communityId: contribution.community_id,
        sourceType: 'contribution',
        sourceId: contribution.id,
        idempotencyKey: `contribution:${contribution.id}:verified`,
        reason: `Verified contribution on ${now.toISOString().slice(0, 10)}`,
        pointsOverride: points,
      });
    }

    if (approve) {
      await evaluateRecognition(conn, contribution.contributor_id, contribution.community_id);
    }

    const updated = await conn.queryOne(`SELECT * FROM contributions WHERE id = ?`, [
      contribution.id,
    ]);
    return serializeContribution(updated);
  });
}
