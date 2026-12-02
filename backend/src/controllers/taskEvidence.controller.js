import crypto from 'node:crypto';
import path from 'node:path';
import { env as defaultEnv } from '../config/env.js';
import { getObjectStorage } from '../integrations/storage/index.js';
import {
  requireCommunityRole,
  requireTaskManagementAuthority,
} from '../middleware/role.middleware.js';
import { validateTaskAttachmentUpload } from '../middleware/upload.middleware.js';
import { audit } from '../services/audit.service.js';
import { requireAvailable } from '../services/availability.service.js';
import { HttpError } from '../utils/http.js';

function sanitizeAttachmentFilename(originalName, extension) {
  const baseName = path.basename(String(originalName || 'evidence').replace(/\\/g, '/'));
  const cleaned = baseName.replace(/[^a-zA-Z0-9 ._-]/g, '').slice(0, 150);
  return cleaned || `evidence${extension}`;
}

export async function uploadAttachment(req, res) {
  const db = req.app.locals.db;
  const config = req.app.locals.env || defaultEnv;
  const { assignmentId } = req.params;
  const user = req.user;

  const assignment = await db.queryOne(`SELECT * FROM task_assignments WHERE id = ?`, [
    assignmentId,
  ]);
  if (!assignment || assignment.assignee_id !== user.id) {
    throw new HttpError(404, 'Assignment not found');
  }

  const task = await db.queryOne(`SELECT * FROM tasks WHERE id = ?`, [assignment.task_id]);
  await requireAvailable(db, task);
  await requireCommunityRole(db, task.community_id, user);

  if (['submitted', 'verified', 'overdue'].includes(assignment.status)) {
    throw new HttpError(409, 'Assignment is not accepting evidence');
  }

  const countRow = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM task_attachments WHERE assignment_id = ?`,
    [assignmentId]
  );
  if (Number(countRow?.cnt || 0) >= 40) {
    throw new HttpError(422, 'Evidence upload limit reached; contact the organizer');
  }

  const { data, extension, contentType } = await validateTaskAttachmentUpload(req.file);
  const digest = crypto.createHash('sha256').update(data).digest('hex');

  const existing = await db.queryOne(
    `SELECT * FROM task_attachments WHERE assignment_id = ? AND owner_id = ? AND sha256 = ?`,
    [assignmentId, user.id, digest]
  );
  if (existing) {
    return res.status(201).json({
      id: String(existing.id),
      filename: existing.filename,
      content_type: existing.content_type,
      size_bytes: Number(existing.size_bytes),
    });
  }

  const fileId = crypto.randomUUID();
  const key = `communities/${task.community_id}/tasks/${task.id}/evidence/${assignment.id}/${fileId}${extension}`;
  const filename = sanitizeAttachmentFilename(req.file?.originalname, extension);
  const storage = getObjectStorage(config);

  await storage.put(key, data, contentType);
  try {
    await db.transaction(async (conn) => {
      const locked = await conn.queryOne(
        `SELECT * FROM task_assignments WHERE id = ? FOR UPDATE`,
        [assignmentId]
      );
      if (!locked || ['submitted', 'verified', 'overdue'].includes(locked.status)) {
        throw new HttpError(409, 'Assignment is not accepting evidence');
      }
      const now = new Date();
      await conn.execute(
        `INSERT INTO task_attachments
           (id, assignment_id, owner_id, object_key, filename, content_type, size_bytes, sha256,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [fileId, assignment.id, user.id, key, filename, contentType, data.length, digest, now, now]
      );
      await audit(conn, {
        actorId: user.id,
        communityId: task.community_id,
        action: 'task.evidence_uploaded',
        targetType: 'task_attachment',
        targetId: fileId,
        metadata: {
          assignment_id: String(assignment.id),
          bytes: data.length,
          content_type: contentType,
        },
      });
    });
  } catch (err) {
    await storage.delete(key).catch(() => {});
    throw err;
  }

  return res.status(201).json({
    id: String(fileId),
    filename,
    content_type: contentType,
    size_bytes: data.length,
  });
}

export async function getAttachment(req, res) {
  res.set('Cache-Control', 'private, no-store');
  const db = req.app.locals.db;
  const config = req.app.locals.env || defaultEnv;
  const { attachmentId } = req.params;
  const user = req.user;

  const item = await db.queryOne(`SELECT * FROM task_attachments WHERE id = ?`, [attachmentId]);
  if (!item) {
    throw new HttpError(404, 'Attachment not found');
  }

  const assignment = await db.queryOne(`SELECT * FROM task_assignments WHERE id = ?`, [
    item.assignment_id,
  ]);
  const task = await db.queryOne(`SELECT * FROM tasks WHERE id = ?`, [assignment.task_id]);

  if (item.owner_id !== user.id) {
    await requireTaskManagementAuthority(db, task, user, { action: 'read evidence for' });
  }

  const url = await getObjectStorage(config).getUrl(item.object_key);
  res.json({
    id: String(item.id),
    filename: item.filename,
    content_type: item.content_type,
    size_bytes: Number(item.size_bytes),
    url,
  });
}
