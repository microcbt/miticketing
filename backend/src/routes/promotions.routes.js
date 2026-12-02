import express from 'express';
import { z } from 'zod';
import * as promotionsController from '../controllers/promotions.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { parseUtcDate } from '../utils/datetime.js';
import { asyncHandler } from '../utils/http.js';

const router = express.Router();

const uuidSchema = z.string().uuid();
const surfaceEnum = z.enum([
  'home',
  'discover',
  'event-detail',
  'opportunities',
  'communities',
  'tasks',
]);
const kindEnum = z.enum(['community', 'event', 'opportunity', 'task']);

const promotionBody = z
  .object({
    content_type: kindEnum,
    content_id: uuidSchema,
    classification: z.enum(['featured', 'sponsored']),
    surface: surfaceEnum,
    starts_at: z.string().datetime({ offset: true }),
    ends_at: z.string().datetime({ offset: true }),
    priority: z.number().int().min(-10000).max(10000).default(0),
    is_active: z.boolean().default(false),
    reason: z.string().min(3).max(1000),
  })
  .strict()
  .superRefine((val, ctx) => {
    const start = parseUtcDate(val.starts_at);
    const end = parseUtcDate(val.ends_at);
    if (!start || !end || end.getTime() <= start.getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide timezone-aware start/end with end after start',
      });
    }
    if (val.content_type === 'task' && !['home', 'tasks'].includes(val.surface)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Task placements are limited to authenticated Home and Tasks surfaces',
      });
    }
  });

const deactivateBody = z.object({
  reason: z.string().min(3).max(1000),
});

router.get(
  '/promotions/public',
  validate({ query: z.object({ surface: surfaceEnum }) }),
  asyncHandler(promotionsController.getPublic)
);

router.get(
  '/promotions/me',
  requireAuth,
  validate({ query: z.object({ surface: surfaceEnum }) }),
  asyncHandler(promotionsController.getPersonal)
);

// Static /admin/promotions/candidates BEFORE parameterized /admin/promotions/:promotionId
router.get(
  '/admin/promotions/candidates',
  requireAuth,
  validate({
    query: z.object({
      kind: kindEnum,
      q: z.string().default(''),
      offset: z.coerce.number().int().min(0).default(0),
    }),
  }),
  asyncHandler(promotionsController.candidates)
);

router.get(
  '/admin/promotions',
  requireAuth,
  validate({ query: z.object({ offset: z.coerce.number().int().min(0).default(0) }) }),
  asyncHandler(promotionsController.listing)
);

router.post(
  '/admin/promotions',
  requireAuth,
  validate({ body: promotionBody }),
  asyncHandler(promotionsController.create)
);

router.put(
  '/admin/promotions/:promotionId',
  requireAuth,
  validate({
    params: z.object({ promotionId: uuidSchema }),
    body: promotionBody,
  }),
  asyncHandler(promotionsController.update)
);

router.post(
  '/admin/promotions/:promotionId/deactivate',
  requireAuth,
  validate({
    params: z.object({ promotionId: uuidSchema }),
    body: deactivateBody,
  }),
  asyncHandler(promotionsController.deactivate)
);

export default router;
