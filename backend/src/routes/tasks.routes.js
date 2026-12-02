import express from 'express';
import { z } from 'zod';
import * as taskEvidenceController from '../controllers/taskEvidence.controller.js';
import * as tasksController from '../controllers/tasks.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { uploadSingleMemory } from '../middleware/upload.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { TASK_TYPE_CONFIG_KEYS, validateConfig } from '../services/taskAssessment.service.js';
import { locationEvidenceSchema } from '../services/taskLocation.service.js';
import { asyncHandler } from '../utils/http.js';

const router = express.Router();

const uuidSchema = z.string().uuid();
const boolQuery = (defaultVal = false) =>
  z.preprocess((val) => {
    if (val === undefined || val === null || val === '') return defaultVal;
    if (typeof val === 'boolean') return val;
    const s = String(val).toLowerCase();
    if (s === 'true' || s === '1') return true;
    if (s === 'false' || s === '0') return false;
    return val;
  }, z.boolean());

const taskTypeEnum = z.enum([
  'general',
  'video',
  'quiz',
  'social_follow',
  'survey',
  'referral',
  'physical',
]);
const priorityEnum = z.enum(['low', 'normal', 'high', 'urgent']);
const assignmentStatusEnum = z.enum([
  'assigned',
  'accepted',
  'in_progress',
  'submitted',
  'verified',
  'rejected',
  'overdue',
]);
const evidenceTypeEnum = z.enum(['text', 'url', 'attachment']);

const taskCreateBody = z
  .object({
    title: z.string().min(2).max(200),
    description: z.string().min(2).max(5000),
    event_id: uuidSchema.nullable().optional().default(null),
    due_at: z.string().datetime({ offset: true }).nullable().optional().default(null),
    priority: priorityEnum.default('normal'),
    impact_point_reward: z.number().int().min(0).max(10000).default(0),
    verification_required: z.boolean().default(true),
    attachments: z.array(z.string().url()).max(10).default([]),
    task_type: taskTypeEnum.default('general'),
    task_config: z.record(z.any()).default({}),
    required_evidence_types: z.array(evidenceTypeEnum).default(['text']),
  })
  .superRefine((val, ctx) => {
    const allowed = TASK_TYPE_CONFIG_KEYS[val.task_type] || new Set();
    const unknown = Object.keys(val.task_config || {}).filter((k) => !allowed.has(k));
    if (unknown.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['task_config'],
        message: `Unknown config keys for task type '${val.task_type}': ${unknown.join(', ')}`,
      });
      return;
    }
    try {
      val.task_config = validateConfig(val.task_type, val.task_config || {});
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['task_config'],
        message: err.message || 'Invalid task_config',
      });
    }
  });

const taskUpdateBody = z
  .object({
    title: z.string().min(2).max(200).nullable().optional(),
    description: z.string().min(2).max(5000).nullable().optional(),
    event_id: uuidSchema.nullable().optional(),
    due_at: z.string().datetime({ offset: true }).nullable().optional(),
    priority: priorityEnum.nullable().optional(),
    impact_point_reward: z.number().int().min(0).max(10000).nullable().optional(),
    verification_required: z.boolean().nullable().optional(),
    attachments: z.array(z.string().url()).max(10).nullable().optional(),
    task_type: taskTypeEnum.nullable().optional(),
    task_config: z.record(z.any()).nullable().optional(),
    required_evidence_types: z.array(evidenceTypeEnum).nullable().optional(),
    is_active: z.boolean().nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.task_config && val.task_type) {
      try {
        val.task_config = validateConfig(val.task_type, val.task_config);
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['task_config'],
          message: err.message || 'Invalid task_config',
        });
      }
    }
  });

const assignmentBody = z.object({
  assignee_id: uuidSchema,
});

const bulkResolveBody = z.object({
  emails: z.string().max(100000).nullable().optional().default(null),
  search: z.string().max(200).default(''),
  all_members: z.boolean().default(false),
});

const bulkAssignBody = z.object({
  selected_ids: z.array(uuidSchema).max(1000).default([]),
  all_members: z.boolean().default(false),
  selection_version: z.string().max(64).nullable().optional().default(null),
});

const submissionBody = z.object({
  attachment_ids: z.array(uuidSchema).max(10).default([]),
  location: locationEvidenceSchema.nullable().optional().default(null),
  answers: z
    .record(z.any())
    .default({})
    .refine((obj) => Object.keys(obj).length <= 30, { message: 'Too many answers' }),
  idempotency_key: z.string().min(16).max(160).nullable().optional().default(null),
  evidence_text: z.string().max(10000).nullable().optional().default(null),
  evidence_url: z.string().url().nullable().optional().default(null),
  evidence_attachments: z.array(z.string().url()).max(10).default([]),
});

const verifyBody = z.object({
  approve: z.boolean(),
  reason: z.string().max(1000).nullable().optional().default(null),
});

// Static / community-scoped routes first
router.get(
  '/communities/:communityId/task-verification-queue',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(tasksController.verificationQueue)
);

router.get(
  '/communities/:communityId/tasks',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    query: z.object({
      status_filter: assignmentStatusEnum.optional(),
      management: boolQuery(false),
    }),
  }),
  asyncHandler(tasksController.listTasks)
);

router.post(
  '/communities/:communityId/tasks',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: taskCreateBody,
  }),
  asyncHandler(tasksController.createTask)
);

router.get(
  '/communities/:communityId/task-point-policy',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(tasksController.getPointPolicy)
);

// Static assignment routes BEFORE :assignmentId
router.get('/task-assignments/me', requireAuth, asyncHandler(tasksController.myAssignments));

router.get(
  '/task-assignments/me/details',
  requireAuth,
  validate({ query: z.object({ summary_only: boolQuery(false) }) }),
  asyncHandler(tasksController.myAssignmentDetails)
);

router.post(
  '/task-assignments/:assignmentId/accept',
  requireAuth,
  validate({ params: z.object({ assignmentId: uuidSchema }) }),
  asyncHandler(tasksController.acceptAssignment)
);

router.post(
  '/task-assignments/:assignmentId/start',
  requireAuth,
  validate({ params: z.object({ assignmentId: uuidSchema }) }),
  asyncHandler(tasksController.startAssignment)
);

router.post(
  '/task-assignments/:assignmentId/submissions',
  requireAuth,
  validate({
    params: z.object({ assignmentId: uuidSchema }),
    body: submissionBody,
  }),
  asyncHandler(tasksController.submitTask)
);

router.post(
  '/task-assignments/:assignmentId/attachments',
  requireAuth,
  validate({ params: z.object({ assignmentId: uuidSchema }) }),
  uploadSingleMemory.single('upload'),
  asyncHandler(taskEvidenceController.uploadAttachment)
);

router.post(
  '/task-assignments/:assignmentId/verify',
  requireAuth,
  validate({
    params: z.object({ assignmentId: uuidSchema }),
    body: verifyBody,
  }),
  asyncHandler(tasksController.verifyTask)
);

router.get(
  '/task-assignments/:assignmentId/attempts',
  requireAuth,
  validate({ params: z.object({ assignmentId: uuidSchema }) }),
  asyncHandler(tasksController.getAttempts)
);

router.get(
  '/task-attachments/:attachmentId',
  requireAuth,
  validate({ params: z.object({ attachmentId: uuidSchema }) }),
  asyncHandler(taskEvidenceController.getAttachment)
);

// Specific task sub-routes BEFORE parameterized :taskId
router.post(
  '/tasks/:taskId/assignment-candidates',
  requireAuth,
  validate({
    params: z.object({ taskId: uuidSchema }),
    body: bulkResolveBody,
  }),
  asyncHandler(tasksController.assignmentCandidates)
);

router.post(
  '/tasks/:taskId/assignments/bulk',
  requireAuth,
  validate({
    params: z.object({ taskId: uuidSchema }),
    body: bulkAssignBody,
  }),
  asyncHandler(tasksController.bulkAssign)
);

router.post(
  '/tasks/:taskId/assignments',
  requireAuth,
  validate({
    params: z.object({ taskId: uuidSchema }),
    body: assignmentBody,
  }),
  asyncHandler(tasksController.assignTask)
);

router.patch(
  '/tasks/:taskId',
  requireAuth,
  validate({
    params: z.object({ taskId: uuidSchema }),
    body: taskUpdateBody,
  }),
  asyncHandler(tasksController.updateTask)
);

router.get(
  '/tasks/:taskId',
  requireAuth,
  validate({
    params: z.object({ taskId: uuidSchema }),
    query: z.object({ management: boolQuery(false) }),
  }),
  asyncHandler(tasksController.taskDetail)
);

export default router;
