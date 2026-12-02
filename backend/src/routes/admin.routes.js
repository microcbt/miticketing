import express from 'express';
import { z } from 'zod';
import * as adminController from '../controllers/admin.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { PlatformRole, requirePlatformRoles } from '../middleware/role.middleware.js';
import { formatZodIssues, RequestValidationError, validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = express.Router();

const uuidSchema = z.string().uuid();
const slugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const boolQuery = (defaultVal = true) =>
  z.preprocess((val) => {
    if (val === undefined || val === null || val === '') return defaultVal;
    if (typeof val === 'boolean') return val;
    const s = String(val).toLowerCase();
    if (s === 'true' || s === '1') return true;
    if (s === 'false' || s === '0') return false;
    return val;
  }, z.boolean());

const metricRequirementSchema = z.object({
  metric: z.string().min(2).max(80),
  operator: z.enum(['>=', '<=', '=']),
  threshold: z.number().int().min(0),
});

const milestoneCreateSchema = z.object({
  name: z.string().min(2).max(160),
  slug: z.string().min(2).max(100).regex(slugRegex),
  description: z.string().max(5000).nullable().optional().default(null),
  icon_url: z.string().max(2048).nullable().optional().default(null),
  reward_points: z.number().int().min(0).max(100000).default(0),
  requirements: z.array(metricRequirementSchema).min(1).max(20),
});

const rankRequirementSchema = z.object({
  requirement_type: z.enum([
    'attendance_count',
    'task_count',
    'contribution_count',
    'service_activities',
    'leadership_activities',
    'peer_confirmations',
    'milestone',
    'badge',
  ]),
  reference_id: uuidSchema.nullable().optional().default(null),
  threshold: z.number().int().min(1).default(1),
});

const rankCreateSchema = z.object({
  name: z.string().min(2).max(120),
  slug: z.string().min(2).max(100).regex(slugRegex),
  description: z.string().max(5000).nullable().optional().default(null),
  icon_url: z.string().max(2048).nullable().optional().default(null),
  minimum_points: z.number().int().min(0),
  sort_order: z.number().int().min(0),
  requirements: z.array(rankRequirementSchema).max(20).default([]),
});

const rankUpdateSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  description: z.string().max(5000).nullable().optional(),
  minimum_points: z.number().int().min(0).optional(),
  sort_order: z.number().int().min(0).optional(),
  is_active: z.boolean().optional(),
});

const badgeCreateSchema = z.object({
  name: z.string().min(2).max(160),
  slug: z.string().min(2).max(100).regex(slugRegex),
  description: z.string().max(5000).nullable().optional().default(null),
  icon_url: z.string().max(2048).nullable().optional().default(null),
  category: z.string().min(2).max(64),
  requirements: z.record(z.any()),
  reward_points: z.number().int().min(0).max(100000).default(0),
  is_visible: z.boolean().default(true),
});

const achievementRuleCreateSchema = z.object({
  name: z.string().min(2).max(160),
  slug: z.string().min(2).max(100).regex(slugRegex),
  description: z.string().max(5000).nullable().optional().default(null),
  condition_tree: z.record(z.any()),
  reward_definition: z.record(z.any()),
});

const achievementRuleUpdateSchema = z.object({
  is_active: z.boolean(),
});

const categoryCreateSchema = z.object({
  slug: z.string().min(2).max(80).regex(slugRegex),
  name: z.string().min(2).max(120),
  description: z.string().max(5000).nullable().optional().default(null),
  is_active: z.boolean().default(true),
});

const categoryUpdateSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  description: z.string().max(5000).nullable().optional(),
  is_active: z.boolean().optional(),
});

const badgeRevokeSchema = z.object({
  reason: z.string().min(3).max(1000),
});

const membershipRoleUpdateSchema = z.object({
  role: z.enum(['member', 'organizer', 'admin']),
  reason: z.string().min(3).max(1000),
});

const pointRuleSchema = z.object({
  source_type: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  points: z.number().int().min(-100000).max(100000),
  max_awards_per_user: z.number().int().min(1).nullable().optional().default(null),
  is_active: z.boolean().default(true),
});

const pointAdjustmentSchema = z.object({
  target_user_id: uuidSchema,
  amount: z
    .number()
    .int()
    .min(-100000)
    .max(100000)
    .refine((v) => v !== 0, { message: 'amount must not be zero' }),
  reason: z.string().min(3).max(1000),
});

const pointCeilingSchema = z.object({
  source_type: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  maximum_points: z.number().int().min(0).max(100000),
  reason: z
    .string()
    .min(3)
    .max(1000)
    .transform((v) => v.trim())
    .refine((v) => v.length >= 3, { message: 'Provide a meaningful reason' }),
});

const definitionKindEnum = z.enum(['achievement-rules', 'badges', 'milestones', 'ranks']);

const DEFINITION_SCHEMAS = {
  'achievement-rules': achievementRuleCreateSchema,
  badges: badgeCreateSchema,
  milestones: milestoneCreateSchema,
  ranks: rankCreateSchema,
};

function validateDefinitionBody(req, _res, next) {
  const schema = DEFINITION_SCHEMAS[req.params.kind];
  if (!schema) {
    return next();
  }
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return next(new RequestValidationError(formatZodIssues(parsed.error, 'body', req.body)));
  }
  req.body = parsed.data;
  return next();
}

// ── Event categories ──────────────────────────────────────────────────────────
router.get(
  '/admin/categories',
  validate({ query: z.object({ active_only: boolQuery(true) }) }),
  asyncHandler(adminController.listCategories)
);

router.post(
  '/admin/categories',
  requireAuth,
  requirePlatformRoles(PlatformRole.SUPER_ADMIN),
  validate({ body: categoryCreateSchema }),
  asyncHandler(adminController.createCategory)
);

router.patch(
  '/admin/categories/:categoryId',
  requireAuth,
  requirePlatformRoles(PlatformRole.SUPER_ADMIN),
  validate({
    params: z.object({ categoryId: uuidSchema }),
    body: categoryUpdateSchema,
  }),
  asyncHandler(adminController.updateCategory)
);

// ── Platform-wide admin endpoints ─────────────────────────────────────────────
router.get(
  '/admin/platform/users',
  requireAuth,
  requirePlatformRoles(PlatformRole.SUPER_ADMIN),
  validate({
    query: z.object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }),
  }),
  asyncHandler(adminController.listPlatformUsers)
);

router.get(
  '/admin/platform/communities',
  requireAuth,
  requirePlatformRoles(PlatformRole.SUPER_ADMIN),
  validate({
    query: z.object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }),
  }),
  asyncHandler(adminController.listPlatformCommunities)
);

// ── Point ceilings ────────────────────────────────────────────────────────────
router.get('/point-ceilings', requireAuth, asyncHandler(adminController.listCeilings));

router.put(
  '/point-ceilings',
  requireAuth,
  validate({ body: pointCeilingSchema }),
  asyncHandler(adminController.saveCeiling)
);

// ── Community recognition definitions & configuration ─────────────────────────
router.get(
  '/admin/communities/:communityId/definitions/:kind/:itemId',
  requireAuth,
  validate({
    params: z.object({
      communityId: uuidSchema,
      kind: definitionKindEnum,
      itemId: uuidSchema,
    }),
  }),
  asyncHandler(adminController.getDefinition)
);

router.put(
  '/admin/communities/:communityId/definitions/:kind/:itemId',
  requireAuth,
  validate({
    params: z.object({
      communityId: uuidSchema,
      kind: definitionKindEnum,
      itemId: uuidSchema,
    }),
  }),
  validateDefinitionBody,
  asyncHandler(adminController.replaceDefinition)
);

router.get(
  '/admin/communities/:communityId/badge-awards',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(adminController.listBadgeAwards)
);

router.post(
  '/admin/communities/:communityId/badge-awards/:awardId/revoke',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema, awardId: uuidSchema }),
    body: badgeRevokeSchema,
  }),
  asyncHandler(adminController.revokeBadgeAward)
);

router.get(
  '/admin/communities/:communityId/milestones',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(adminController.listMilestones)
);

router.post(
  '/admin/communities/:communityId/milestones',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: milestoneCreateSchema,
  }),
  asyncHandler(adminController.createMilestone)
);

router.get(
  '/admin/communities/:communityId/ranks',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(adminController.listRanks)
);

router.post(
  '/admin/communities/:communityId/ranks',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: rankCreateSchema,
  }),
  asyncHandler(adminController.createRank)
);

router.patch(
  '/admin/communities/:communityId/ranks/:rankId',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema, rankId: uuidSchema }),
    body: rankUpdateSchema,
  }),
  asyncHandler(adminController.updateRank)
);

router.get(
  '/admin/communities/:communityId/badges',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(adminController.listBadges)
);

router.post(
  '/admin/communities/:communityId/badges',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: badgeCreateSchema,
  }),
  asyncHandler(adminController.createBadge)
);

router.get(
  '/admin/communities/:communityId/achievement-rules',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(adminController.listAchievementRules)
);

router.post(
  '/admin/communities/:communityId/achievement-rules',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: achievementRuleCreateSchema,
  }),
  asyncHandler(adminController.createAchievementRule)
);

router.patch(
  '/admin/communities/:communityId/achievement-rules/:ruleId',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema, ruleId: uuidSchema }),
    body: achievementRuleUpdateSchema,
  }),
  asyncHandler(adminController.updateAchievementRule)
);

router.patch(
  '/admin/communities/:communityId/memberships/:membershipId/role',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema, membershipId: uuidSchema }),
    body: membershipRoleUpdateSchema,
  }),
  asyncHandler(adminController.updateMembershipRole)
);

router.get(
  '/admin/communities/:communityId/point-rules',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(adminController.listPointRules)
);

router.put(
  '/admin/communities/:communityId/point-rules',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: pointRuleSchema,
  }),
  asyncHandler(adminController.upsertPointRule)
);

router.post(
  '/admin/communities/:communityId/point-adjustments',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: pointAdjustmentSchema,
  }),
  asyncHandler(adminController.manualAdjustment)
);

export default router;
