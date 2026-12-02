import express from 'express';
import { z } from 'zod';
import * as auditController from '../controllers/audit.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = express.Router();

const uuidSchema = z.string().uuid();

router.get(
  '/admin/communities/:communityId/audit-logs',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    query: z.object({
      actor_id: uuidSchema.optional(),
      action: z.string().min(2).max(100).optional(),
      target_type: z.string().min(2).max(80).optional(),
      target_id: uuidSchema.optional(),
      occurred_from: z.string().datetime({ offset: true }).optional(),
      occurred_to: z.string().datetime({ offset: true }).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }),
  }),
  asyncHandler(auditController.listAuditLogs)
);

export default router;
