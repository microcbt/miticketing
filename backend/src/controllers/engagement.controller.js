import crypto from 'node:crypto';
import { requireCommunityRole } from '../middleware/role.middleware.js';
import * as activityService from '../services/activity.service.js';
import { audit } from '../services/audit.service.js';
import * as contributionService from '../services/contribution.service.js';
import { toIsoUtc } from '../utils/datetime.js';
import { formatDecimal } from '../utils/decimal.js';
import { HttpError } from '../utils/http.js';

export async function listCycles(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'member');
  const rows = await db.query(
    `SELECT * FROM contribution_cycles
     WHERE community_id = ?
     ORDER BY created_at DESC
     LIMIT 100`,
    [communityId]
  );
  res.json(rows.map(contributionService.serializeCycle));
}

export async function createCycle(req, res) {
  const cycle = await contributionService.configureCycle(
    req.app.locals.db,
    req.user,
    req.params.communityId,
    req.body
  );
  res.status(201).json(cycle);
}

export async function updateCycle(req, res) {
  const cycle = await contributionService.configureCycle(
    req.app.locals.db,
    req.user,
    req.params.communityId,
    req.body,
    req.params.cycleId
  );
  res.json(cycle);
}

export async function submitContribution(req, res) {
  const item = await contributionService.recordContribution(req.app.locals.db, req.user, {
    community_id: req.params.communityId,
    ...req.body,
  });
  res.status(201).json({ id: String(item.id), status: item.status });
}

export async function submitActivity(req, res) {
  const item = await activityService.recordActivity(req.app.locals.db, req.user, {
    community_id: req.params.communityId,
    ...req.body,
  });
  res.status(201).json({ id: String(item.id), status: item.status });
}

export async function listRecords(req, res) {
  const db = req.app.locals.db;
  const { communityId, kind } = req.params;
  const { review = false, offset = 0 } = req.validatedQuery || req.query;

  await requireCommunityRole(db, communityId, req.user, review ? 'organizer' : 'member');

  if (kind === 'contributions') {
    let sql = `
      SELECT c.*, p.display_name
      FROM contributions c
      LEFT JOIN profiles p ON p.user_id = c.contributor_id
      WHERE c.community_id = ?
    `;
    const params = [communityId];
    if (!review) {
      sql += ` AND c.contributor_id = ?`;
      params.push(req.user.id);
    }
    sql += ` ORDER BY c.created_at DESC, c.id ASC LIMIT 50 OFFSET ?`;
    params.push(offset);

    const rows = await db.query(sql, params);
    return res.json(
      rows.map((item) => ({
        id: String(item.id),
        participant: item.display_name || 'Member',
        status: item.status,
        description: item.purpose,
        occurred_at: toIsoUtc(item.occurred_at),
        cycle_id: item.cycle_id ? String(item.cycle_id) : null,
        amount:
          item.amount !== null && item.amount !== undefined
            ? formatDecimal(item.amount, 2)
            : null,
        currency: item.currency ?? null,
        type: item.contribution_type,
      }))
    );
  }

  let sql = `
    SELECT a.*, p.display_name, e.title AS event_title
    FROM activities a
    LEFT JOIN profiles p ON p.user_id = a.user_id
    LEFT JOIN events e ON e.id = a.event_id
    WHERE a.community_id = ?
  `;
  const params = [communityId];
  if (!review) {
    sql += ` AND a.user_id = ?`;
    params.push(req.user.id);
  }
  sql += ` ORDER BY a.created_at DESC, a.id ASC LIMIT 50 OFFSET ?`;
  params.push(offset);

  const rows = await db.query(sql, params);
  return res.json(
    rows.map((item) => ({
      id: String(item.id),
      participant: item.display_name || 'Member',
      status: item.status,
      description: item.description,
      occurred_at: toIsoUtc(item.occurred_at),
      type: item.activity_type,
      dimension: item.dimension,
      event_id: item.event_id ? String(item.event_id) : null,
      event_title: item.event_title ?? null,
    }))
  );
}

export async function reviewRecord(req, res) {
  const db = req.app.locals.db;
  const { communityId, kind, itemId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'organizer');

  const table = kind === 'contributions' ? 'contributions' : 'activities';
  const item = await db.queryOne(`SELECT id, community_id FROM ${table} WHERE id = ?`, [itemId]);
  if (!item || item.community_id !== communityId) {
    throw new HttpError(404, 'Record not found');
  }

  const updated =
    kind === 'contributions'
      ? await contributionService.verifyContribution(db, itemId, req.user, req.body.approve)
      : await activityService.verifyActivity(db, itemId, req.user, req.body.approve);

  res.json({ id: String(updated.id), status: updated.status });
}

export async function listContributionBands(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const rows = await db.query(
    `SELECT * FROM contribution_bands
     WHERE community_id = ?
     ORDER BY minimum_amount ASC, id ASC`,
    [communityId]
  );

  res.json(
    rows.map((band) => ({
      id: String(band.id),
      currency: band.currency,
      minimum_amount: formatDecimal(band.minimum_amount, 2),
      maximum_amount:
        band.maximum_amount !== null && band.maximum_amount !== undefined
          ? formatDecimal(band.maximum_amount, 2)
          : null,
      points: Number(band.points),
      per_user_period_cap:
        band.per_user_period_cap !== null && band.per_user_period_cap !== undefined
          ? Number(band.per_user_period_cap)
          : null,
      is_active: Boolean(band.is_active),
    }))
  );
}

export async function createContributionBand(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const {
    currency = 'NGN',
    minimum_amount,
    maximum_amount = null,
    points,
    per_user_period_cap = null,
    is_active = true,
  } = req.body;

  const upperBound = maximum_amount !== null ? maximum_amount : minimum_amount;
  const overlap = await db.queryOne(
    `SELECT id FROM contribution_bands
     WHERE community_id = ?
       AND currency = ?
       AND is_active = 1
       AND minimum_amount <= ?
       AND (maximum_amount IS NULL OR maximum_amount >= ?)`,
    [communityId, currency, upperBound, minimum_amount]
  );
  if (is_active && overlap) {
    throw new HttpError(409, 'Contribution band overlaps an active band');
  }

  const id = crypto.randomUUID();
  const now = new Date();
  await db.transaction(async (conn) => {
    await conn.execute(
      `INSERT INTO contribution_bands
         (id, community_id, currency, minimum_amount, maximum_amount, points,
          per_user_period_cap, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        communityId,
        currency,
        minimum_amount,
        maximum_amount,
        points,
        per_user_period_cap,
        Boolean(is_active),
        now,
        now,
      ]
    );
    await audit(conn, {
      actorId: req.user.id,
      communityId,
      action: 'contribution_band.created',
      targetType: 'contribution_band',
      targetId: id,
      metadata: { currency },
    });
  });

  res.status(201).json({
    id: String(id),
    currency,
    minimum_amount: formatDecimal(minimum_amount, 2),
    points: Number(points),
    is_active: Boolean(is_active),
  });
}

export async function updateContributionBand(req, res) {
  const db = req.app.locals.db;
  const { communityId, bandId } = req.params;
  await requireCommunityRole(db, communityId, req.user, 'admin');

  const band = await db.queryOne(
    `SELECT * FROM contribution_bands WHERE id = ? AND community_id = ?`,
    [bandId, communityId]
  );
  if (!band) {
    throw new HttpError(404, 'Contribution band not found');
  }

  const {
    currency = 'NGN',
    minimum_amount,
    maximum_amount = null,
    points,
    per_user_period_cap = null,
    is_active = true,
  } = req.body;

  const upperBound = maximum_amount !== null ? maximum_amount : minimum_amount;
  const overlap = await db.queryOne(
    `SELECT id FROM contribution_bands
     WHERE id != ?
       AND community_id = ?
       AND currency = ?
       AND is_active = 1
       AND minimum_amount <= ?
       AND (maximum_amount IS NULL OR maximum_amount >= ?)`,
    [bandId, communityId, currency, upperBound, minimum_amount]
  );
  if (is_active && overlap) {
    throw new HttpError(409, 'Contribution band overlaps an active band');
  }

  await db.transaction(async (conn) => {
    await conn.execute(
      `UPDATE contribution_bands
       SET currency = ?, minimum_amount = ?, maximum_amount = ?, points = ?,
           per_user_period_cap = ?, is_active = ?, updated_at = ?
       WHERE id = ?`,
      [
        currency,
        minimum_amount,
        maximum_amount,
        points,
        per_user_period_cap,
        Boolean(is_active),
        new Date(),
        bandId,
      ]
    );
    await audit(conn, {
      actorId: req.user.id,
      communityId,
      action: 'contribution_band.updated',
      targetType: 'contribution_band',
      targetId: bandId,
      metadata: {
        fields: [
          'currency',
          'is_active',
          'maximum_amount',
          'minimum_amount',
          'per_user_period_cap',
          'points',
        ],
      },
    });
  });

  res.json({
    id: String(bandId),
    points: Number(points),
    is_active: Boolean(is_active),
  });
}
