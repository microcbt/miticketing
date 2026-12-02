import express from 'express';
import { z } from 'zod';
import * as opportunitiesController from '../controllers/opportunities.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { parseUtcDate } from '../utils/datetime.js';
import { asyncHandler } from '../utils/http.js';

const router = express.Router();

const uuidSchema = z.string().uuid();
const boolQuery = z.preprocess((val) => {
  if (typeof val === 'boolean') return val;
  const s = String(val || '').toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return val;
}, z.boolean());

const createBody = z
  .object({
    title: z.string().min(3).max(200),
    description: z.string().min(10).max(10000),
    activity_type: z.string().min(2).max(80),
    dimension: z.enum(['service', 'leadership', 'participation', 'contribution', 'execution']),
    starts_at: z.string().datetime({ offset: true }),
    ends_at: z.string().datetime({ offset: true }),
    location: z.string().max(500).nullable().optional().default(null),
    capacity: z.number().int().min(1).max(100000).nullable().optional().default(null),
    members_only: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    const start = parseUtcDate(val.starts_at);
    const end = parseUtcDate(val.ends_at);
    if (!start || !end || end.getTime() <= start.getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'ends_at must be after starts_at',
      });
    }
  });

const updateBody = z.object({
  title: z.string().min(3).max(200).nullable().optional(),
  description: z.string().min(10).max(10000).nullable().optional(),
  location: z.string().max(500).nullable().optional(),
  capacity: z.number().int().min(1).max(100000).nullable().optional(),
});

router.get(
  '/activity-opportunities',
  requireAuth,
  validate({
    query: z.object({
      community_id: uuidSchema.optional(),
      offset: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(100).default(100),
    }),
  }),
  asyncHandler(opportunitiesController.discover)
);

router.get(
  '/communities/:communityId/activity-opportunities',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(opportunitiesController.manageList)
);

router.post(
  '/communities/:communityId/activity-opportunities',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: createBody,
  }),
  asyncHandler(opportunitiesController.create)
);

router.get(
  '/activity-opportunities/:opportunityId',
  requireAuth,
  validate({ params: z.object({ opportunityId: uuidSchema }) }),
  asyncHandler(opportunitiesController.detail)
);

router.post(
  '/activity-opportunities/:opportunityId/publish',
  requireAuth,
  validate({ params: z.object({ opportunityId: uuidSchema }) }),
  asyncHandler(opportunitiesController.publish)
);

router.patch(
  '/activity-opportunities/:opportunityId',
  requireAuth,
  validate({
    params: z.object({ opportunityId: uuidSchema }),
    body: updateBody,
  }),
  asyncHandler(opportunitiesController.update)
);

router.post(
  '/activity-opportunities/:opportunityId/join',
  requireAuth,
  validate({ params: z.object({ opportunityId: uuidSchema }) }),
  asyncHandler(opportunitiesController.join)
);

router.get(
  '/activity-opportunities/:opportunityId/registration/me',
  requireAuth,
  validate({ params: z.object({ opportunityId: uuidSchema }) }),
  asyncHandler(opportunitiesController.myRegistration)
);

router.post(
  '/activity-opportunities/:opportunityId/complete',
  requireAuth,
  validate({ params: z.object({ opportunityId: uuidSchema }) }),
  asyncHandler(opportunitiesController.complete)
);

router.post(
  '/activity-opportunities/:opportunityId/registrations/:registrationId/verify',
  requireAuth,
  validate({
    params: z.object({ opportunityId: uuidSchema, registrationId: uuidSchema }),
    query: z.object({ approve: boolQuery }),
  }),
  asyncHandler(opportunitiesController.verify)
);

router.get(
  '/activity-opportunities/:opportunityId/registrations',
  requireAuth,
  validate({ params: z.object({ opportunityId: uuidSchema }) }),
  asyncHandler(opportunitiesController.registrations)
);

export default router;
