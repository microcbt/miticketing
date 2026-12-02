import { Router } from 'express';
import { z } from 'zod';
import * as governanceController from '../controllers/governance.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { PlatformRole, requirePlatformRoles } from '../middleware/role.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = Router();
const governanceOfficerOnly = [
  requireAuth,
  requirePlatformRoles(PlatformRole.SUPER_ADMIN, PlatformRole.OPS_ADMIN),
];
const superAdminOnly = [requireAuth, requirePlatformRoles(PlatformRole.SUPER_ADMIN)];

const kindSchema = z.enum(['user', 'community', 'event', 'opportunity', 'task']);

const reasonSchema = z
  .string()
  .min(3)
  .max(1000)
  .transform((val) => val.trim())
  .refine((val) => val.length >= 3, 'A meaningful reason is required');

const boolQuerySchema = z.preprocess((val) => {
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val === 'boolean') return val;
  const norm = String(val).toLowerCase();
  if (norm === 'true' || norm === '1') return true;
  if (norm === 'false' || norm === '0') return false;
  return val;
}, z.boolean().optional());

const dateQuerySchema = z.preprocess((val) => {
  if (val === undefined || val === null || val === '') return undefined;
  if (val instanceof Date) return val;
  const parsed = new Date(String(val));
  return Number.isNaN(parsed.getTime()) ? val : parsed;
}, z.date().optional());

const historyQuerySchema = z.object({
  target_id: z.string().uuid().optional(),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

const directoryParamsSchema = z.object({
  kind: kindSchema,
});

const directoryQuerySchema = z.object({
  q: z.string().max(100).optional().default(''),
  community_id: z.string().uuid().optional(),
  creator_id: z.string().uuid().optional(),
  status: z.string().optional(),
  suspended: boolQuerySchema,
  after: dateQuerySchema,
  before: dateQuerySchema,
  offset: z.coerce.number().int().min(0).optional().default(0),
});

const targetParamsSchema = z.object({
  kind: kindSchema,
  targetId: z.string().uuid(),
});

const platformRoleChangeSchema = z.object({
  role: z.enum(['participant', 'ops_admin']),
  reason: reasonSchema,
});

const platformUserParamsSchema = z.object({
  userId: z.string().uuid(),
});

const inspectQuerySchema = z.object({
  membership_offset: z.coerce.number().int().min(0).optional().default(0),
});

const moderationBodySchema = z.object({
  suspended: z.boolean(),
  reason: reasonSchema,
});

const communityIdParamsSchema = z.object({
  communityId: z.string().uuid(),
});

const adminAssignmentBodySchema = z.object({
  user_id: z.string().uuid(),
  reason: reasonSchema,
});

const communityReviewBodySchema = z.object({
  approve: z.boolean(),
  reason: reasonSchema,
  initial_admin_user_id: z.string().uuid().nullable().optional().default(null),
});

const communityMembershipParamsSchema = z.object({
  communityId: z.string().uuid(),
  membershipId: z.string().uuid(),
});

const membershipChangeBodySchema = z.object({
  action: z.enum(['role_changed', 'activated', 'deactivated']),
  role: z.enum(['member', 'organizer', 'admin']).nullable().optional().default(null),
  reason: reasonSchema,
});

// Static/specific paths registered BEFORE parameterized /:kind routes
router.get(
  '/admin/platform/governance/history',
  ...governanceOfficerOnly,
  validate({ query: historyQuerySchema }),
  asyncHandler(governanceController.history)
);

router.patch(
  '/admin/platform/users/:userId/role',
  ...superAdminOnly,
  validate({ params: platformUserParamsSchema, body: platformRoleChangeSchema }),
  asyncHandler(governanceController.changePlatformRole)
);

router.post(
  '/admin/platform/governance/community/:communityId/administrators',
  ...superAdminOnly,
  validate({ params: communityIdParamsSchema, body: adminAssignmentBodySchema }),
  asyncHandler(governanceController.assignAdministrator)
);

router.post(
  '/admin/platform/governance/community/:communityId/review',
  ...governanceOfficerOnly,
  validate({ params: communityIdParamsSchema, body: communityReviewBodySchema }),
  asyncHandler(governanceController.reviewCommunity)
);

router.patch(
  '/admin/platform/governance/community/:communityId/memberships/:membershipId',
  ...governanceOfficerOnly,
  validate({ params: communityMembershipParamsSchema, body: membershipChangeBodySchema }),
  asyncHandler(governanceController.updateMembership)
);

router.get(
  '/admin/platform/governance/:kind',
  ...governanceOfficerOnly,
  validate({ params: directoryParamsSchema, query: directoryQuerySchema }),
  asyncHandler(governanceController.directory)
);

router.get(
  '/admin/platform/governance/:kind/:targetId',
  ...governanceOfficerOnly,
  validate({ params: targetParamsSchema, query: inspectQuerySchema }),
  asyncHandler(governanceController.inspectTarget)
);

router.post(
  '/admin/platform/governance/:kind/:targetId/moderation',
  ...governanceOfficerOnly,
  validate({ params: targetParamsSchema, body: moderationBodySchema }),
  asyncHandler(governanceController.moderateTarget)
);

export default router;
