import express from 'express';
import { z } from 'zod';
import * as engagementController from '../controllers/engagement.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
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

const cycleBody = z.object({
  name: z.string().min(2).max(160),
  points_cap: z.number().int().min(0).max(1000000),
  is_active: z.boolean().default(true),
});

const contributionBody = z
  .object({
    submission_key: uuidSchema,
    cycle_id: uuidSchema,
    contribution_type: z.enum(['monetary', 'in_kind', 'resource', 'sponsorship']),
    amount: z.coerce.number().gt(0).nullable().optional().default(null),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable()
      .optional()
      .default(null),
    purpose: z.string().min(3).max(5000),
    reference: z.string().max(128).nullable().optional().default(null),
    occurred_at: z.string().datetime({ offset: true }),
    event_id: uuidSchema.nullable().optional().default(null),
  })
  .superRefine((val, ctx) => {
    if (val.contribution_type === 'monetary') {
      if (val.amount === null || val.currency === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Monetary contributions require amount and currency',
        });
      }
    } else if (val.amount !== null || val.currency !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Non-monetary contributions must not claim a monetary amount',
      });
    }
  });

const activityBody = z.object({
  submission_key: uuidSchema,
  activity_type: z.string().min(2).max(80),
  dimension: z.enum(['participation', 'contribution', 'execution', 'service', 'leadership']),
  description: z.string().min(3).max(5000),
  occurred_at: z.string().datetime({ offset: true }),
  event_id: uuidSchema.nullable().optional().default(null),
});

const reviewBody = z.object({
  approve: z.boolean(),
});

const contributionBandBody = z
  .object({
    currency: z
      .string()
      .min(3)
      .max(3)
      .regex(/^[A-Z]{3}$/)
      .default('NGN'),
    minimum_amount: z.coerce.number().gte(0),
    maximum_amount: z.coerce.number().gte(0).nullable().optional().default(null),
    points: z.number().int().min(0).max(100000),
    per_user_period_cap: z.number().int().min(1).max(1000000).nullable().optional().default(null),
    is_active: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    if (val.maximum_amount !== null && val.maximum_amount < val.minimum_amount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'maximum must be greater than or equal to minimum',
      });
    }
  });

// Engagement cycles
router.get(
  '/communities/:communityId/engagement/cycles',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(engagementController.listCycles)
);

router.post(
  '/communities/:communityId/engagement/cycles',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: cycleBody,
  }),
  asyncHandler(engagementController.createCycle)
);

router.put(
  '/communities/:communityId/engagement/cycles/:cycleId',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema, cycleId: uuidSchema }),
    body: cycleBody,
  }),
  asyncHandler(engagementController.updateCycle)
);

// Engagement submissions (before parameterized :kind)
router.post(
  '/communities/:communityId/engagement/contributions',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: contributionBody,
  }),
  asyncHandler(engagementController.submitContribution)
);

router.post(
  '/communities/:communityId/engagement/activities',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: activityBody,
  }),
  asyncHandler(engagementController.submitActivity)
);

router.get(
  '/communities/:communityId/engagement/:kind',
  requireAuth,
  validate({
    params: z.object({
      communityId: uuidSchema,
      kind: z.enum(['activities', 'contributions']),
    }),
    query: z.object({
      review: boolQuery(false),
      offset: z.coerce.number().int().min(0).default(0),
    }),
  }),
  asyncHandler(engagementController.listRecords)
);

router.post(
  '/communities/:communityId/engagement/:kind/:itemId/review',
  requireAuth,
  validate({
    params: z.object({
      communityId: uuidSchema,
      kind: z.enum(['activities', 'contributions']),
      itemId: uuidSchema,
    }),
    body: reviewBody,
  }),
  asyncHandler(engagementController.reviewRecord)
);

// Contribution bands administration
router.get(
  '/admin/communities/:communityId/contribution-bands',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(engagementController.listContributionBands)
);

router.post(
  '/admin/communities/:communityId/contribution-bands',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: contributionBandBody,
  }),
  asyncHandler(engagementController.createContributionBand)
);

router.patch(
  '/admin/communities/:communityId/contribution-bands/:bandId',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema, bandId: uuidSchema }),
    body: contributionBandBody,
  }),
  asyncHandler(engagementController.updateContributionBand)
);

export default router;
