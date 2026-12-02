import { Router } from 'express';
import { z } from 'zod';
import * as communitiesController from '../controllers/communities.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = Router();

const communityIdParamsSchema = z.object({
  communityId: z.string().uuid(),
});

const communityMembershipParamsSchema = z.object({
  communityId: z.string().uuid(),
  membershipId: z.string().uuid(),
});

const communityActionParamsSchema = z.object({
  communityId: z.string().uuid(),
  action: z.string().min(1).max(32),
});

const communityReviewParamsSchema = z.object({
  communityId: z.string().uuid(),
  membershipId: z.string().uuid(),
  action: z.string().min(1).max(32),
});

const discoverQuerySchema = z.object({
  q: z.string().max(100).optional().default(''),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

const memberSearchQuerySchema = z.object({
  q: z.string().min(2).max(320),
});

const createCommunityBodySchema = z.object({
  name: z.string().min(2).max(160),
  slug: z
    .string()
    .min(2)
    .max(100)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Invalid slug format'),
  description: z.string().max(5000).nullable().optional().default(null),
  logo_url: z.string().max(2048).nullable().optional().default(null),
  is_public: z.boolean().optional().default(true),
  membership_access: z
    .enum(['open', 'request_to_join', 'invite_only'])
    .optional()
    .default('invite_only'),
  organization_id: z.string().uuid().nullable().optional().default(null),
  initial_admin_user_id: z.string().uuid().nullable().optional().default(null),
  submit_for_review: z.boolean().optional().default(true),
});

const updateCommunityBodySchema = z
  .object({
    name: z.string().min(2).max(160).nullable().optional(),
    description: z.string().max(5000).nullable().optional(),
    logo_url: z.string().max(2048).nullable().optional(),
    is_public: z.boolean().nullable().optional(),
    membership_access: z.enum(['open', 'request_to_join', 'invite_only']).nullable().optional(),
  })
  .strict();

const memberAddBodySchema = z.object({
  user_id: z.string().uuid(),
  role: z.enum(['member', 'organizer', 'admin']).optional().default('member'),
});

const memberInviteBodySchema = z.object({
  identifier: z.string().min(1).max(255),
  role: z.enum(['member', 'organizer', 'admin']).optional().default('member'),
});

const memberRoleBodySchema = z.object({
  role: z.enum(['member', 'organizer', 'admin']),
  reason: z.string().min(3).max(1000),
});

const memberStatusBodySchema = z.object({
  status: z.enum(['invited', 'pending', 'declined', 'active', 'suspended', 'left']),
  reason: z.string().min(3).max(1000),
});

const membershipActionBodySchema = z.object({
  reason: z.string().min(3).max(1000),
});

// Static routes MUST be registered BEFORE parameterized /:communityId routes
router.get('/communities/me', requireAuth, asyncHandler(communitiesController.myCommunities));

router.get(
  '/communities/discover',
  requireAuth,
  validate({ query: discoverQuerySchema }),
  asyncHandler(communitiesController.discoverCommunities)
);

router.get(
  '/communities/organizer/dashboard',
  requireAuth,
  asyncHandler(communitiesController.organizerDashboard)
);

router.get(
  '/communities/organizer/events',
  requireAuth,
  asyncHandler(communitiesController.organizerEvents)
);

router.post(
  '/communities',
  requireAuth,
  validate({ body: createCommunityBodySchema }),
  asyncHandler(communitiesController.createCommunity)
);

router.post(
  '/communities/:communityId/application/submit',
  requireAuth,
  validate({ params: communityIdParamsSchema }),
  asyncHandler(communitiesController.submitCommunityApplication)
);

router.get(
  '/communities/:communityId/analytics',
  requireAuth,
  validate({ params: communityIdParamsSchema }),
  asyncHandler(communitiesController.communityAnalytics)
);

router.get(
  '/communities/:communityId/members/search',
  requireAuth,
  validate({ params: communityIdParamsSchema, query: memberSearchQuerySchema }),
  asyncHandler(communitiesController.searchMembers)
);

router.get(
  '/communities/:communityId/members',
  requireAuth,
  validate({ params: communityIdParamsSchema }),
  asyncHandler(communitiesController.listMembers)
);

router.post(
  '/communities/:communityId/members/invite',
  requireAuth,
  validate({ params: communityIdParamsSchema, body: memberInviteBodySchema }),
  asyncHandler(communitiesController.inviteMemberByIdentifier)
);

router.post(
  '/communities/:communityId/members',
  requireAuth,
  validate({ params: communityIdParamsSchema, body: memberAddBodySchema }),
  asyncHandler(communitiesController.addMember)
);

router.patch(
  '/communities/:communityId/members/:membershipId/role',
  requireAuth,
  validate({ params: communityMembershipParamsSchema, body: memberRoleBodySchema }),
  asyncHandler(communitiesController.changeMemberRole)
);

router.patch(
  '/communities/:communityId/members/:membershipId/status',
  requireAuth,
  validate({ params: communityMembershipParamsSchema, body: memberStatusBodySchema }),
  asyncHandler(communitiesController.changeMemberStatus)
);

router.post(
  '/communities/:communityId/membership/:action',
  requireAuth,
  validate({ params: communityActionParamsSchema }),
  asyncHandler(communitiesController.participantMembership)
);

router.post(
  '/communities/:communityId/membership-requests/:membershipId/:action',
  requireAuth,
  validate({ params: communityReviewParamsSchema, body: membershipActionBodySchema }),
  asyncHandler(communitiesController.reviewMembership)
);

router.get(
  '/communities/:communityId',
  requireAuth,
  validate({ params: communityIdParamsSchema }),
  asyncHandler(communitiesController.communityDetail)
);

router.patch(
  '/communities/:communityId',
  requireAuth,
  validate({ params: communityIdParamsSchema, body: updateCommunityBodySchema }),
  asyncHandler(communitiesController.updateCommunity)
);

export default router;
