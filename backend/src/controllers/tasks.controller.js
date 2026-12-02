import { parseJsonColumn } from '../config/db.js';
import {
  requireCommunityRole,
  requireTaskManagementAuthority,
} from '../middleware/role.middleware.js';
import { requireAvailable, visibleContentSql } from '../services/availability.service.js';
import { effectiveTaskPoints, taskPolicy } from '../services/pointPolicy.service.js';
import * as taskService from '../services/task.service.js';
import { participantConfig } from '../services/taskAssessment.service.js';
import { assignBulk, resolveCandidates } from '../services/taskBulk.service.js';
import { toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';

export async function verificationQueue(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  const user = req.user;
  const membership = await requireCommunityRole(db, communityId, user, 'organizer');

  let sql = `
    SELECT
      ta.id AS assignment_id,
      ta.assignee_id,
      t.id AS task_id,
      t.title AS task_title,
      t.task_config,
      ts.submitted_at,
      ts.evidence_text,
      ts.evidence_url,
      ts.attachment_ids,
      ts.location_evidence,
      ts.evidence_attachments,
      ts.answers,
      ts.assessment_result,
      p.visibility AS profile_visibility,
      p.display_name AS profile_display_name,
      p.username AS profile_username
    FROM task_assignments ta
    INNER JOIN tasks t ON t.id = ta.task_id
    INNER JOIN task_submissions ts ON ts.assignment_id = ta.id
    LEFT JOIN profiles p ON p.user_id = ta.assignee_id
    WHERE t.community_id = ?
      AND ta.status = 'submitted'
      AND ts.id = (
        SELECT ts2.id FROM task_submissions ts2
        WHERE ts2.assignment_id = ta.id
        ORDER BY ts2.submitted_at DESC, ts2.id ASC
        LIMIT 1
      )
  `;
  const params = [communityId];
  if (membership.role !== 'admin') {
    sql += ` AND t.created_by_id = ?`;
    params.push(user.id);
  }
  sql += ` ORDER BY ts.submitted_at ASC, ta.id ASC`;

  const rows = await db.query(sql, params);
  const result = rows.map((row) => {
    const taskConfig = parseJsonColumn(row.task_config, {});
    const geofence = taskConfig?.geofence || {};
    const locEv = parseJsonColumn(row.location_evidence, {});
    const assigneeName = row.profile_username
      ? row.profile_visibility === 'private'
        ? `Private member (${row.assignee_id})`
        : `${row.profile_display_name} (@${row.profile_username})`
      : 'Community member';

    return {
      assignment_id: String(row.assignment_id),
      task_id: String(row.task_id),
      task_title: row.task_title,
      assignee_id: String(row.assignee_id),
      submitted_at: toIsoUtc(row.submitted_at),
      evidence_text: row.evidence_text ?? null,
      evidence_url: row.evidence_url ?? null,
      attachment_ids: parseJsonColumn(row.attachment_ids, []),
      location_evidence: locEv,
      evidence_attachments: parseJsonColumn(row.evidence_attachments, []),
      answers: parseJsonColumn(row.answers, {}),
      assessment_result: parseJsonColumn(row.assessment_result, {}),
      location_verification: {
        required: Boolean(geofence.required),
        verified: Boolean(locEv?.verified),
        distance_meters: locEv?.distance_meters ?? null,
        accuracy_meters: locEv?.accuracy_meters ?? null,
        verified_at: locEv?.verified_at ?? null,
        geofence_radius_meters: geofence.radius_meters ?? null,
        venue_latitude: geofence.latitude ?? null,
        venue_longitude: geofence.longitude ?? null,
      },
      assignee_name: assigneeName,
    };
  });

  res.json(result);
}

export async function listTasks(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  const user = req.user;
  const { status_filter, management } = req.validatedQuery || req.query;

  let membership = await requireCommunityRole(db, communityId, user);
  let sql = `
    SELECT t.*
    FROM tasks t
    WHERE t.community_id = ?
      AND t.is_active = 1
      AND ${visibleContentSql('t')}
  `;
  const params = [communityId];

  if (management) {
    membership = await requireCommunityRole(db, communityId, user, 'organizer');
    if (membership.role !== 'admin') {
      sql += ` AND t.created_by_id = ?`;
      params.push(user.id);
    }
  }

  if (status_filter) {
    if (management) {
      sql += ` AND t.id IN (SELECT task_id FROM task_assignments WHERE status = ?)`;
      params.push(status_filter);
    } else {
      sql += ` AND t.id IN (SELECT task_id FROM task_assignments WHERE status = ? AND assignee_id = ?)`;
      params.push(status_filter, user.id);
    }
  }

  sql += ` ORDER BY t.due_at ASC`;
  const rows = await db.query(sql, params);
  const policy = await taskPolicy(db, communityId);

  const items = [];
  for (const row of rows) {
    const task = taskService.serializeTaskRow(row);
    const points = await effectiveTaskPoints(db, task, policy);
    items.push({
      id: String(task.id),
      community_id: String(task.community_id),
      created_by_id: String(task.created_by_id),
      title: task.title,
      description: task.description,
      event_id: task.event_id ? String(task.event_id) : null,
      due_at: task.due_at,
      priority: task.priority,
      impact_point_reward: points,
      verification_required: task.verification_required,
      attachments: task.attachments,
      task_type: task.task_type,
      task_config: management ? task.task_config : participantConfig(task.task_config),
      required_evidence_types: task.required_evidence_types,
      status: 'active',
    });
  }

  res.json(items);
}

export async function createTask(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  const task = await taskService.createTask(db, communityId, req.user, req.body);
  res.status(201).json({ id: String(task.id), status: 'active' });
}

export async function updateTask(req, res) {
  const db = req.app.locals.db;
  const { taskId } = req.params;
  const updated = await taskService.updateTask(db, taskId, req.body, req.user);
  res.json({
    id: String(updated.id),
    is_active: updated.is_active,
    status: 'updated',
  });
}

export async function myAssignments(req, res) {
  const db = req.app.locals.db;
  const user = req.user;
  const rows = await db.query(
    `SELECT
       ta.id,
       ta.task_id,
       ta.assignee_id,
       ta.status,
       t.due_at,
       ts.assessment_result
     FROM task_assignments ta
     INNER JOIN tasks t ON t.id = ta.task_id
     LEFT JOIN task_submissions ts ON ts.id = (
       SELECT ts2.id FROM task_submissions ts2
       WHERE ts2.assignment_id = ta.id
       ORDER BY ts2.submitted_at DESC, ts2.id ASC
       LIMIT 1
     )
     WHERE ta.assignee_id = ?
     ORDER BY ta.created_at ASC`,
    [user.id]
  );

  res.json(
    rows.map((r) => ({
      id: String(r.id),
      task_id: String(r.task_id),
      assignee_id: String(r.assignee_id),
      status: r.status,
      due_at: toIsoUtc(r.due_at),
      assessment_result: r.assessment_result ? parseJsonColumn(r.assessment_result, {}) : {},
    }))
  );
}

export async function myAssignmentDetails(req, res) {
  const db = req.app.locals.db;
  const user = req.user;
  const { summary_only } = req.validatedQuery || req.query;

  const rows = await db.query(
    `SELECT
       ta.id AS assignment_id,
       ta.status AS assignment_status,
       t.*
     FROM task_assignments ta
     INNER JOIN tasks t ON t.id = ta.task_id
     WHERE ta.assignee_id = ?
     ORDER BY ta.created_at ASC`,
    [user.id]
  );

  if (summary_only) {
    return res.json(
      rows.map((r) => ({
        id: String(r.assignment_id),
        task_id: String(r.id),
        title: r.title,
        due_at: toIsoUtc(r.due_at),
        status: r.assignment_status,
      }))
    );
  }

  const policies = new Map();
  const result = [];
  for (const r of rows) {
    if (!policies.has(r.community_id)) {
      policies.set(r.community_id, await taskPolicy(db, r.community_id));
    }
    const task = taskService.serializeTaskRow(r);
    const reward = await effectiveTaskPoints(db, task, policies.get(r.community_id));
    result.push({
      id: String(r.assignment_id),
      task_id: String(task.id),
      title: task.title,
      description: task.description,
      due_at: task.due_at,
      status: r.assignment_status,
      verification_required: task.verification_required,
      impact_point_reward: reward,
      attachments: task.attachments,
      task_type: task.task_type,
      task_config: participantConfig(task.task_config),
      required_evidence_types: task.required_evidence_types,
    });
  }

  return res.json(result);
}

export async function acceptAssignment(req, res) {
  const updated = await taskService.transitionAssignment(
    req.app.locals.db,
    req.params.assignmentId,
    req.user,
    'accepted'
  );
  res.json({ status: updated.status });
}

export async function startAssignment(req, res) {
  const updated = await taskService.transitionAssignment(
    req.app.locals.db,
    req.params.assignmentId,
    req.user,
    'in_progress'
  );
  res.json({ status: updated.status });
}

export async function assignTask(req, res) {
  const assignment = await taskService.assignTask(
    req.app.locals.db,
    req.params.taskId,
    req.body.assignee_id,
    req.user
  );
  res.status(201).json({ id: String(assignment.id), status: assignment.status });
}

export async function submitTask(req, res) {
  const result = await taskService.submitTask(
    req.app.locals.db,
    req.params.assignmentId,
    req.user,
    req.body
  );
  res.status(201).json({
    id: String(result.submission.id),
    assessment_result: result.submission.assessment_result,
    status: result.status,
  });
}

export async function verifyTask(req, res) {
  const updated = await taskService.verifyTask(
    req.app.locals.db,
    req.params.assignmentId,
    req.user,
    req.body.approve,
    req.body.reason ?? null
  );
  res.json({ status: updated.status });
}

export async function getPointPolicy(req, res) {
  const db = req.app.locals.db;
  const { communityId } = req.params;
  await requireCommunityRole(db, communityId, req.user);
  const policy = await taskPolicy(db, communityId);
  res.json(policy);
}

export async function getAttempts(req, res) {
  const db = req.app.locals.db;
  const { assignmentId } = req.params;
  const assignment = await db.queryOne(`SELECT * FROM task_assignments WHERE id = ?`, [
    assignmentId,
  ]);
  if (!assignment || assignment.assignee_id !== req.user.id) {
    throw new HttpError(404, 'Assignment not found');
  }
  const rows = await db.query(
    `SELECT id, assessment_result, submitted_at
     FROM task_submissions
     WHERE assignment_id = ?
     ORDER BY submitted_at ASC`,
    [assignmentId]
  );
  res.json(
    rows.map((r) => ({
      id: String(r.id),
      result: parseJsonColumn(r.assessment_result, {}),
      submitted_at: toIsoUtc(r.submitted_at),
    }))
  );
}

export async function assignmentCandidates(req, res) {
  const db = req.app.locals.db;
  const task = await db.queryOne(`SELECT * FROM tasks WHERE id = ?`, [req.params.taskId]);
  if (!task) {
    throw new HttpError(404, 'Task not found');
  }
  const result = await resolveCandidates(db, task, req.user, req.body);
  res.json(result);
}

export async function bulkAssign(req, res) {
  const db = req.app.locals.db;
  const task = await db.queryOne(`SELECT * FROM tasks WHERE id = ?`, [req.params.taskId]);
  if (!task) {
    throw new HttpError(404, 'Task not found');
  }
  const result = await assignBulk(db, task, req.user, req.body);
  res.json(result);
}

export async function taskDetail(req, res) {
  const db = req.app.locals.db;
  const { taskId } = req.params;
  const { management } = req.validatedQuery || req.query;
  const rawTask = await db.queryOne(`SELECT * FROM tasks WHERE id = ?`, [taskId]);
  await requireAvailable(db, rawTask);
  const task = taskService.serializeTaskRow(rawTask);

  await requireCommunityRole(db, task.community_id, req.user);
  if (management) {
    await requireTaskManagementAuthority(db, task, req.user, { action: 'inspect' });
  }

  const assignment = await db.queryOne(
    `SELECT * FROM task_assignments WHERE task_id = ? AND assignee_id = ?`,
    [task.id, req.user.id]
  );
  const submissions = assignment
    ? await db.query(
        `SELECT * FROM task_submissions
         WHERE assignment_id = ?
         ORDER BY submitted_at DESC
         LIMIT 20`,
        [assignment.id]
      )
    : [];

  const reward = await effectiveTaskPoints(db, task);
  res.json({
    id: String(task.id),
    community_id: String(task.community_id),
    title: task.title,
    description: task.description,
    task_type: task.task_type,
    task_config: management ? task.task_config : participantConfig(task.task_config),
    due_at: task.due_at,
    priority: task.priority,
    verification_required: task.verification_required,
    required_evidence_types: task.required_evidence_types,
    impact_point_reward: reward,
    attachments: task.attachments,
    is_active: task.is_active,
    assignment: assignment
      ? {
          id: String(assignment.id),
          status: assignment.status,
          rejection_reason: assignment.rejection_reason ?? null,
        }
      : null,
    history: submissions.map((row) => ({
      id: String(row.id),
      submitted_at: toIsoUtc(row.submitted_at),
      result: parseJsonColumn(row.assessment_result, {}),
      evidence_text: row.evidence_text ?? null,
      evidence_url: row.evidence_url ?? null,
      evidence_attachments: parseJsonColumn(row.evidence_attachments, []),
      attachment_ids: parseJsonColumn(row.attachment_ids, []),
      location_evidence: parseJsonColumn(row.location_evidence, {}),
    })),
  });
}
