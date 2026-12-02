import crypto from 'node:crypto';
import { z } from 'zod';
import { MembershipStatus, requireTaskManagementAuthority } from '../middleware/role.middleware.js';
import { HttpError } from '../utils/http.js';
import { escapeLike } from '../utils/slug.js';
import { audit } from './audit.service.js';
import { requireAvailable } from './availability.service.js';

const emailSchema = z.string().email();

export async function resolveCandidates(
  db,
  task,
  actor,
  { emails = null, search = '', all_members = false } = {}
) {
  await requireTaskManagementAuthority(db, task, actor, { action: 'assign' });
  await requireAvailable(db, task);
  if (!task.is_active) {
    throw new HttpError(409, 'Task is inactive');
  }

  let sql = `
    SELECT u.id AS user_id, u.email AS email, p.display_name AS display_name
    FROM users u
    INNER JOIN memberships m ON m.user_id = u.id
    LEFT JOIN profiles p ON p.user_id = u.id
    WHERE m.community_id = ?
      AND m.status = ?
      AND u.is_active = 1
  `;
  const params = [task.community_id, MembershipStatus.ACTIVE];
  const normalized = new Set();
  const invalid = new Set();

  if (emails !== null && emails !== undefined) {
    const entries = String(emails)
      .split(/[,;\s]+/)
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
    if (entries.length > 1000) {
      throw new HttpError(422, 'Paste at most 1000 email addresses per batch');
    }
    for (const entry of entries) {
      const parsed = emailSchema.safeParse(entry);
      if (parsed.success) {
        normalized.add(parsed.data.toLowerCase());
      } else {
        invalid.add(entry);
      }
    }
    if (normalized.size === 0) {
      const fingerprint = crypto
        .createHash('sha256')
        .update(`${task.id}:`)
        .digest('hex');
      return {
        members: [],
        unresolved: [],
        invalid: Array.from(invalid).sort(),
        count: 0,
        selection_version: fingerprint,
      };
    }
    const emailList = Array.from(normalized);
    const placeholders = emailList.map(() => '?').join(', ');
    sql += ` AND LOWER(u.email) IN (${placeholders})`;
    params.push(...emailList);
  } else if (search) {
    const escaped = `%${escapeLike(search.toLowerCase())}%`;
    sql += ` AND (LOWER(u.email) LIKE ? ESCAPE '!' OR LOWER(COALESCE(p.display_name, '')) LIKE ? ESCAPE '!' OR LOWER(COALESCE(p.username, '')) LIKE ? ESCAPE '!')`;
    params.push(escaped, escaped, escaped);
  }

  const cap = all_members ? 5000 : 1000;
  sql += ` ORDER BY u.id ASC LIMIT ?`;
  params.push(cap + 1);

  const rows = await db.query(sql, params);
  if (rows.length > cap) {
    throw new HttpError(
      422,
      'Selection exceeds batch limit; narrow the search or use pasted email batches'
    );
  }

  const resolved = rows.map((row) => ({
    user_id: String(row.user_id),
    email: row.email,
    name: row.display_name || 'Community member',
  }));
  const foundEmails = new Set(rows.map((r) => String(r.email).toLowerCase()));
  const unresolved = Array.from(normalized)
    .filter((e) => !foundEmails.has(e))
    .sort();
  const fingerprint = crypto
    .createHash('sha256')
    .update(`${task.id}:${resolved.map((r) => r.user_id).join(',')}`)
    .digest('hex');

  return {
    members: resolved,
    unresolved,
    invalid: Array.from(invalid).sort(),
    count: rows.length,
    selection_version: fingerprint,
  };
}

export async function assignBulk(
  db,
  task,
  actor,
  { selected_ids = [], all_members = false, selection_version = null } = {}
) {
  return db.transaction(async (conn) => {
    const lockedTask = await conn.queryOne(`SELECT * FROM tasks WHERE id = ? FOR UPDATE`, [task.id]);
    await requireTaskManagementAuthority(conn, lockedTask || task, actor, { action: 'assign' });
    await requireAvailable(conn, lockedTask);
    if (!lockedTask.is_active) {
      throw new HttpError(409, 'Task is inactive');
    }

    let wanted = new Set();
    if (all_members) {
      const result = await resolveCandidates(conn, lockedTask, actor, { all_members: true });
      if (!selection_version || selection_version !== result.selection_version) {
        throw new HttpError(
          409,
          'Eligible membership changed. Preview and confirm the current selection again.'
        );
      }
      wanted = new Set(result.members.map((m) => String(m.user_id)));
    } else {
      wanted = new Set((selected_ids || []).map(String));
      if (wanted.size === 0) {
        throw new HttpError(422, 'Select at least one eligible member');
      }
      const idList = Array.from(wanted);
      const placeholders = idList.map(() => '?').join(', ');
      const eligibleRows = await conn.query(
        `SELECT u.id AS user_id
         FROM users u
         INNER JOIN memberships m ON m.user_id = u.id
         WHERE m.community_id = ?
           AND m.status = ?
           AND u.is_active = 1
           AND u.id IN (${placeholders})`,
        [lockedTask.community_id, MembershipStatus.ACTIVE, ...idList]
      );
      const eligible = new Set(eligibleRows.map((r) => String(r.user_id)));
      for (const id of wanted) {
        if (!eligible.has(id)) {
          throw new HttpError(422, 'One or more selected members are no longer eligible in this community');
        }
      }
    }

    if (wanted.size === 0) {
      return { assigned: 0, already_assigned: 0 };
    }

    const wantedArr = Array.from(wanted).sort();
    const placeholders = wantedArr.map(() => '?').join(', ');
    const existingRows = await conn.query(
      `SELECT assignee_id FROM task_assignments WHERE task_id = ? AND assignee_id IN (${placeholders})`,
      [lockedTask.id, ...wantedArr]
    );
    const existing = new Set(existingRows.map((r) => String(r.assignee_id)));

    const toCreate = wantedArr.filter((id) => !existing.has(id));
    const now = new Date();
    for (const userId of toCreate) {
      const assignmentId = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO task_assignments
           (id, task_id, assignee_id, assigned_by_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'assigned', ?, ?)`,
        [assignmentId, lockedTask.id, userId, actor.id, now, now]
      );
      await conn.execute(
        `INSERT INTO scheduled_notifications
           (id, user_id, community_id, notification_type, title, message, payload, idempotency_key,
            scheduled_at, status, attempt_count, max_attempts, created_at, updated_at)
         VALUES (?, ?, ?, 'task_assigned', 'Task assigned', ?, ?, ?, ?, 'pending', 0, 3, ?, ?)`,
        [
          crypto.randomUUID(),
          userId,
          lockedTask.community_id,
          `You have been assigned: ${lockedTask.title}`,
          JSON.stringify({ task_id: String(lockedTask.id), assignment_id: String(assignmentId) }),
          `task:${assignmentId}:assigned`,
          now,
          now,
          now,
        ]
      );
    }

    if (toCreate.length > 0) {
      await audit(conn, {
        actorId: actor.id,
        communityId: lockedTask.community_id,
        action: 'task.bulk_assigned',
        targetType: 'task',
        targetId: lockedTask.id,
        metadata: {
          assigned: toCreate.length,
          already_assigned: existing.size,
          all_eligible: all_members,
        },
      });
    }

    return { assigned: toCreate.length, already_assigned: existing.size };
  });
}
