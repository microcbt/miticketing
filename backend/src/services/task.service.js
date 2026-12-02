import crypto from 'node:crypto';
import { parseJsonColumn } from '../config/db.js';
import {
  MembershipStatus,
  requireCommunityRole,
  requireTaskManagementAuthority,
} from '../middleware/role.middleware.js';
import { parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.service.js';
import { requireAvailable } from './availability.service.js';
import { awardPoints } from './impact.service.js';
import { notify } from './notification.service.js';
import { taskAwardPoints, validateTaskReward } from './pointPolicy.service.js';
import { evaluateRecognition } from './recognition.service.js';
import { grade, validateConfig } from './taskAssessment.service.js';
import { verifyLocation } from './taskLocation.service.js';

export const EDITABLE_TASK_FIELDS = new Set([
  'title',
  'description',
  'event_id',
  'due_at',
  'priority',
  'impact_point_reward',
  'verification_required',
  'attachments',
  'task_config',
  'required_evidence_types',
  'is_active',
]);

export function serializeTaskRow(row) {
  if (!row) return null;
  return {
    ...row,
    due_at: toIsoUtc(row.due_at),
    verification_required: Boolean(row.verification_required),
    is_active: Boolean(row.is_active),
    is_suspended: Boolean(row.is_suspended),
    attachments: parseJsonColumn(row.attachments, []),
    task_config: parseJsonColumn(row.task_config, {}),
    required_evidence_types: parseJsonColumn(row.required_evidence_types, ['text']),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
  };
}

export async function createTask(db, communityId, creator, values) {
  await requireCommunityRole(db, communityId, creator, 'organizer');
  await validateTaskReward(db, communityId, values.impact_point_reward ?? 0);

  let validatedConfig;
  try {
    validatedConfig = validateConfig(values.task_type || 'general', values.task_config || {});
  } catch (err) {
    throw new HttpError(422, err.message || 'Invalid task configuration');
  }

  if (values.event_id) {
    const event = await db.queryOne(`SELECT id, community_id FROM events WHERE id = ?`, [
      values.event_id,
    ]);
    if (!event || event.community_id !== communityId) {
      throw new HttpError(404, 'Event not found');
    }
  }

  const id = crypto.randomUUID();
  const now = new Date();
  const dueAt = values.due_at ? parseUtcDate(values.due_at) : null;
  const attachments = (values.attachments || []).map(String);
  const reqEvidence = values.required_evidence_types ?? ['text'];

  await db.transaction(async (conn) => {
    await conn.execute(
      `INSERT INTO tasks
         (id, community_id, event_id, created_by_id, title, description, due_at, priority,
          impact_point_reward, reward_mode, verification_required, is_active, is_suspended,
          attachments, task_type, task_config, required_evidence_types, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'explicit', ?, 1, 0, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        communityId,
        values.event_id || null,
        creator.id,
        values.title,
        values.description,
        dueAt,
        values.priority || 'normal',
        values.impact_point_reward ?? 0,
        values.verification_required !== undefined ? Boolean(values.verification_required) : true,
        JSON.stringify(attachments),
        values.task_type || 'general',
        JSON.stringify(validatedConfig),
        JSON.stringify(reqEvidence),
        now,
        now,
      ]
    );
    await audit(conn, {
      actorId: creator.id,
      communityId,
      action: 'task.created',
      targetType: 'task',
      targetId: id,
    });
  });

  const created = await db.queryOne(`SELECT * FROM tasks WHERE id = ?`, [id]);
  return serializeTaskRow(created);
}

export async function updateTask(db, taskId, values, editor) {
  return db.transaction(async (conn) => {
    const task = await conn.queryOne(`SELECT * FROM tasks WHERE id = ? FOR UPDATE`, [taskId]);
    if (!task) {
      throw new HttpError(404, 'Task not found');
    }
    await requireAvailable(conn, task);
    await requireTaskManagementAuthority(conn, task, editor, { action: 'edit' });

    const changes = {};
    for (const [key, value] of Object.entries(values || {})) {
      if (EDITABLE_TASK_FIELDS.has(key)) {
        changes[key] = value;
      }
    }

    if ('impact_point_reward' in changes) {
      await validateTaskReward(conn, task.community_id, changes.impact_point_reward);
    }

    if ('task_type' in values && values.task_type !== task.task_type) {
      const subCountRow = await conn.queryOne(
        `SELECT COUNT(ts.id) AS cnt
         FROM task_submissions ts
         INNER JOIN task_assignments ta ON ta.id = ts.assignment_id
         WHERE ta.task_id = ?`,
        [task.id]
      );
      if (Number(subCountRow?.cnt || 0) > 0) {
        throw new HttpError(
          409,
          'A task with submissions cannot change its type; create a new task instead'
        );
      }
      changes.task_type = values.task_type;
    }

    if ('task_config' in changes) {
      try {
        changes.task_config = validateConfig(
          changes.task_type || task.task_type,
          changes.task_config
        );
      } catch (err) {
        throw new HttpError(422, err.message || 'Invalid task configuration');
      }
    }

    if ('attachments' in changes) {
      changes.attachments = (changes.attachments || []).map(String);
    }

    if ('event_id' in changes && changes.event_id !== null) {
      const event = await conn.queryOne(`SELECT id, community_id FROM events WHERE id = ?`, [
        changes.event_id,
      ]);
      if (!event || event.community_id !== task.community_id) {
        throw new HttpError(404, 'Event not found');
      }
    }

    const changeKeys = Object.keys(changes);
    if (changeKeys.length > 0) {
      const setClauses = [];
      const params = [];
      for (const key of changeKeys) {
        let val = changes[key];
        if (key === 'due_at') {
          val = val ? parseUtcDate(val) : null;
        } else if (
          key === 'attachments' ||
          key === 'task_config' ||
          key === 'required_evidence_types'
        ) {
          val = JSON.stringify(val);
        }
        setClauses.push(`${key} = ?`);
        params.push(val);
      }
      setClauses.push('updated_at = ?');
      params.push(new Date(), task.id);
      await conn.execute(`UPDATE tasks SET ${setClauses.join(', ')} WHERE id = ?`, params);
    }

    await audit(conn, {
      actorId: editor.id,
      communityId: task.community_id,
      action: 'task.updated',
      targetType: 'task',
      targetId: task.id,
      metadata: { fields: changeKeys.sort() },
    });

    const updated = await conn.queryOne(`SELECT * FROM tasks WHERE id = ?`, [task.id]);
    return serializeTaskRow(updated);
  });
}

export async function assignTask(db, taskId, assigneeId, assigner) {
  return db.transaction(async (conn) => {
    const task = await conn.queryOne(`SELECT * FROM tasks WHERE id = ? FOR UPDATE`, [taskId]);
    if (!task) {
      throw new HttpError(404, 'Task not found');
    }
    await requireAvailable(conn, task);
    await requireTaskManagementAuthority(conn, task, assigner, { action: 'assign' });
    if (!task.is_active) {
      throw new HttpError(409, 'Task is inactive');
    }

    const member = await conn.queryOne(
      `SELECT m.id
       FROM memberships m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.community_id = ? AND m.user_id = ? AND m.status = ? AND u.is_active = 1`,
      [task.community_id, assigneeId, MembershipStatus.ACTIVE]
    );
    if (!member) {
      throw new HttpError(404, 'Task assignee not found in community');
    }

    const existing = await conn.queryOne(
      `SELECT * FROM task_assignments WHERE task_id = ? AND assignee_id = ?`,
      [task.id, assigneeId]
    );
    if (existing) {
      return existing;
    }

    const id = crypto.randomUUID();
    const now = new Date();
    await conn.execute(
      `INSERT INTO task_assignments
         (id, task_id, assignee_id, assigned_by_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'assigned', ?, ?)`,
      [id, task.id, assigneeId, assigner.id, now, now]
    );
    await audit(conn, {
      actorId: assigner.id,
      communityId: task.community_id,
      action: 'task.assigned',
      targetType: 'task_assignment',
      targetId: id,
    });
    return conn.queryOne(`SELECT * FROM task_assignments WHERE id = ?`, [id]);
  });
}

export async function transitionAssignment(db, assignmentId, user, targetStatus) {
  const assignment = await db.queryOne(`SELECT * FROM task_assignments WHERE id = ?`, [assignmentId]);
  if (!assignment) {
    throw new HttpError(404, 'Assignment not found');
  }
  const task = await db.queryOne(`SELECT * FROM tasks WHERE id = ?`, [assignment.task_id]);
  await requireAvailable(db, task);

  if (assignment.assignee_id !== user.id) {
    throw new HttpError(403, 'Task is not assigned to this user');
  }
  await requireCommunityRole(db, task.community_id, user);

  const allowed = {
    assigned: 'accepted',
    accepted: 'in_progress',
  };
  if (allowed[assignment.status] !== targetStatus) {
    throw new HttpError(409, 'Invalid task assignment transition');
  }

  const now = new Date();
  const acceptedAt = targetStatus === 'accepted' ? now : parseUtcDate(assignment.accepted_at);
  await db.execute(
    `UPDATE task_assignments SET status = ?, accepted_at = ?, updated_at = ? WHERE id = ?`,
    [targetStatus, acceptedAt, now, assignment.id]
  );
  return db.queryOne(`SELECT * FROM task_assignments WHERE id = ?`, [assignment.id]);
}

function validateEvidence(task, evidenceText, evidenceUrl, combinedAttachments) {
  const rawReq = parseJsonColumn(task.required_evidence_types, null);
  const required = new Set(Array.isArray(rawReq) ? rawReq : ['text']);
  if (required.has('text') && (!evidenceText || !String(evidenceText).trim())) {
    throw new HttpError(422, 'This task requires a text description of your evidence.');
  }
  if (required.has('url') && !evidenceUrl) {
    throw new HttpError(422, 'This task requires a URL as evidence.');
  }
  if (required.has('attachment') && (!combinedAttachments || combinedAttachments.length === 0)) {
    throw new HttpError(422, 'This task requires at least one attachment as evidence.');
  }
}

function sameJsonValue(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

async function notifyResult(conn, task, assignment, approve, reason) {
  const tx = await conn.queryOne(
    `SELECT points FROM impact_transactions WHERE idempotency_key = ?`,
    [`task:${assignment.id}:verified`]
  );
  const points = tx ? Number(tx.points) : 0;
  await notify(conn, {
    userId: assignment.assignee_id,
    notificationType: approve ? 'task_verified' : 'task_rejected',
    title: approve ? 'Task verified' : 'Task needs attention',
    message: approve
      ? `${task.title} was verified. You earned ${points} Impact Points.`
      : `${task.title} needs attention: ${reason || 'Please review your evidence with the organizer.'}`,
    payload: {
      task_id: String(task.id),
      assignment_id: String(assignment.id),
      points_awarded: points,
    },
    communityId: task.community_id,
    deduplicationKey: approve ? `task:${assignment.id}:verified` : null,
  });
}

export async function submitTask(
  db,
  assignmentId,
  user,
  {
    evidence_text = null,
    evidence_url = null,
    evidence_attachments = [],
    answers = {},
    idempotency_key = null,
    attachment_ids = [],
    location = null,
  } = {}
) {
  let overdueError = false;
  let shouldEvaluateRecognition = false;
  let resultPayload = null;

  await db.transaction(async (conn) => {
    const assignment = await conn.queryOne(
      `SELECT * FROM task_assignments WHERE id = ? FOR UPDATE`,
      [assignmentId]
    );
    if (!assignment) {
      throw new HttpError(404, 'Assignment not found');
    }
    const task = await conn.queryOne(`SELECT * FROM tasks WHERE id = ?`, [assignment.task_id]);
    await requireAvailable(conn, task);

    if (assignment.assignee_id !== user.id) {
      throw new HttpError(403, 'Task is not assigned to this user');
    }
    await requireCommunityRole(conn, task.community_id, user);

    const fileIds = Array.from(new Set((attachment_ids || []).map(String)));
    const evidenceUrlStr = evidence_url ? String(evidence_url) : null;
    const attachmentUrls = (evidence_attachments || []).map(String);

    if (idempotency_key) {
      const existing = await conn.queryOne(
        `SELECT * FROM task_submissions WHERE idempotency_key = ?`,
        [idempotency_key]
      );
      if (existing) {
        const existingAnswers = parseJsonColumn(existing.answers, {});
        const existingEvAtt = parseJsonColumn(existing.evidence_attachments, []);
        const existingAttIds = parseJsonColumn(existing.attachment_ids, []);
        if (
          existing.assignment_id !== assignment.id ||
          !sameJsonValue(existingAnswers, answers || {}) ||
          (existing.evidence_text ?? null) !== (evidence_text ?? null) ||
          (existing.evidence_url ?? null) !== evidenceUrlStr ||
          !sameJsonValue(existingEvAtt, attachmentUrls) ||
          !sameJsonValue(existingAttIds, fileIds)
        ) {
          throw new HttpError(409, 'Submission request key conflict');
        }
        if (assignment.status === 'verified') {
          await evaluateRecognition(conn, assignment.assignee_id, task.community_id);
        }
        resultPayload = {
          submission: {
            ...existing,
            assessment_result: parseJsonColumn(existing.assessment_result, {}),
          },
          status: assignment.status,
        };
        return;
      }
    }

    if (!['assigned', 'accepted', 'in_progress', 'rejected'].includes(assignment.status)) {
      throw new HttpError(409, 'Task cannot be submitted in its current state');
    }

    if (fileIds.length > 0) {
      const placeholders = fileIds.map(() => '?').join(', ');
      const ownedFiles = await conn.query(
        `SELECT id FROM task_attachments
         WHERE id IN (${placeholders}) AND assignment_id = ? AND owner_id = ?`,
        [...fileIds, assignment.id, user.id]
      );
      if (ownedFiles.length !== fileIds.length) {
        throw new HttpError(422, 'An attachment is not owned by this assignment');
      }
    }

    const locationResult = verifyLocation(task, location);
    validateEvidence(task, evidence_text, evidenceUrlStr, [...attachmentUrls, ...fileIds]);

    const now = new Date();
    const dueAt = parseUtcDate(task.due_at);
    if (dueAt && now.getTime() > dueAt.getTime()) {
      await conn.execute(
        `UPDATE task_assignments SET status = 'overdue', updated_at = ? WHERE id = ?`,
        [now, assignment.id]
      );
      overdueError = true;
      return;
    }

    const cntRow = await conn.queryOne(
      `SELECT COUNT(*) AS cnt FROM task_submissions WHERE assignment_id = ?`,
      [assignment.id]
    );
    const attempt = Number(cntRow?.cnt || 0) + 1;
    const assessmentResult = grade(task, answers || {}, attempt);

    const nextStatus =
      assessmentResult.passed === false
        ? 'rejected'
        : task.verification_required
          ? 'submitted'
          : 'verified';

    const submissionId = crypto.randomUUID();
    await conn.execute(
      `INSERT INTO task_submissions
         (id, assignment_id, evidence_text, evidence_url, submitted_at, evidence_attachments,
          attachment_ids, location_evidence, answers, assessment_result, idempotency_key,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        submissionId,
        assignment.id,
        evidence_text ?? null,
        evidenceUrlStr,
        now,
        JSON.stringify(attachmentUrls),
        JSON.stringify(fileIds),
        JSON.stringify(locationResult),
        JSON.stringify(answers || {}),
        JSON.stringify(assessmentResult),
        idempotency_key ?? null,
        now,
        now,
      ]
    );

    await conn.execute(
      `UPDATE task_assignments SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?`,
      [nextStatus, now, now, assignment.id]
    );
    const updatedAssignment = { ...assignment, status: nextStatus };

    if (nextStatus === 'verified' && Number(task.impact_point_reward || 0) > 0) {
      const pts = await taskAwardPoints(conn, task);
      await awardPoints(conn, {
        userId: assignment.assignee_id,
        communityId: task.community_id,
        sourceType: 'task_completion',
        sourceId: assignment.id,
        idempotencyKey: `task:${assignment.id}:verified`,
        reason: `Completed task: ${task.title}`,
        taskId: task.id,
        eventId: task.event_id,
        pointsOverride: pts,
      });
    }

    await audit(conn, {
      actorId: user.id,
      communityId: task.community_id,
      action: 'task.submitted',
      targetType: 'task_submission',
      targetId: submissionId,
      metadata: {
        assignment_id: String(assignment.id),
        assessment_result: assessmentResult,
      },
    });

    if (nextStatus === 'verified') {
      await notifyResult(conn, task, updatedAssignment, true, null);
      shouldEvaluateRecognition = true;
    }

    if (shouldEvaluateRecognition) {
      await evaluateRecognition(conn, assignment.assignee_id, task.community_id);
    }

    resultPayload = {
      submission: {
        id: submissionId,
        assignment_id: assignment.id,
        assessment_result: assessmentResult,
      },
      status: nextStatus,
    };
  });

  if (overdueError) {
    throw new HttpError(409, 'Task is overdue');
  }

  return resultPayload;
}

export async function verifyTask(db, assignmentId, verifier, approve, reason = null) {
  return db.transaction(async (conn) => {
    const assignment = await conn.queryOne(
      `SELECT * FROM task_assignments WHERE id = ? FOR UPDATE`,
      [assignmentId]
    );
    if (!assignment) {
      throw new HttpError(404, 'Assignment not found');
    }
    const task = await conn.queryOne(`SELECT * FROM tasks WHERE id = ?`, [assignment.task_id]);
    await requireAvailable(conn, task);
    await requireTaskManagementAuthority(conn, task, verifier, { action: 'verify' });

    if (assignment.status === 'verified' && approve) {
      await evaluateRecognition(conn, assignment.assignee_id, task.community_id);
      return assignment;
    }
    if (assignment.status === 'rejected' && !approve) {
      return assignment;
    }
    if (assignment.status !== 'submitted') {
      throw new HttpError(409, 'Only submitted tasks can be verified');
    }

    const now = new Date();
    const nextStatus = approve ? 'verified' : 'rejected';
    const rejectionReason = approve ? null : reason;
    await conn.execute(
      `UPDATE task_assignments
       SET verified_by_id = ?, verified_at = ?, status = ?, rejection_reason = ?, updated_at = ?
       WHERE id = ?`,
      [verifier.id, now, nextStatus, rejectionReason, now, assignment.id]
    );
    const updatedAssignment = {
      ...assignment,
      verified_by_id: verifier.id,
      verified_at: now,
      status: nextStatus,
      rejection_reason: rejectionReason,
    };

    if (approve && Number(task.impact_point_reward || 0) > 0) {
      const pts = await taskAwardPoints(conn, task);
      await awardPoints(conn, {
        userId: assignment.assignee_id,
        communityId: task.community_id,
        sourceType: 'task_completion',
        sourceId: assignment.id,
        idempotencyKey: `task:${assignment.id}:verified`,
        reason: `Verified task: ${task.title}`,
        taskId: task.id,
        eventId: task.event_id,
        pointsOverride: pts,
      });
    }

    await audit(conn, {
      actorId: verifier.id,
      communityId: task.community_id,
      action: approve ? 'task.verified' : 'task.rejected',
      targetType: 'task_assignment',
      targetId: assignment.id,
      metadata: {
        task_id: String(task.id),
        assignee_id: String(assignment.assignee_id),
        participant_reason: approve ? null : reason,
      },
    });

    await notifyResult(conn, task, updatedAssignment, approve, reason);
    if (approve) {
      await evaluateRecognition(conn, assignment.assignee_id, task.community_id);
    }

    return updatedAssignment;
  });
}
