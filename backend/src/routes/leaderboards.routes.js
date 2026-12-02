import express from 'express';
import { z } from 'zod';
import * as leaderboardsController from '../controllers/leaderboards.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = express.Router();

const uuidSchema = z.string().uuid();
const leaderboardBody = z.object({
  name: z.string().min(2).max(160),
  slug: z
    .string()
    .min(2)
    .max(100)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  metric: z.enum(['overall', 'attendance', 'tasks', 'service', 'leadership', 'event']),
  period: z.enum(['all_time', 'weekly', 'monthly']),
  max_entries: z.number().int().min(1).max(500).default(100),
  is_enabled: z.boolean().default(false),
  event_id: uuidSchema.nullable().optional().default(null),
});

router.get(
  '/leaderboards/:communityId',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    query: z.object({
      leaderboard_id: uuidSchema.optional(),
      event_id: uuidSchema.optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }),
  }),
  asyncHandler(leaderboardsController.communityLeaderboard)
);

router.get(
  '/admin/communities/:communityId/leaderboards',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(leaderboardsController.listLeaderboards)
);

router.post(
  '/admin/communities/:communityId/leaderboards',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: leaderboardBody,
  }),
  asyncHandler(leaderboardsController.createLeaderboard)
);

router.patch(
  '/admin/communities/:communityId/leaderboards/:leaderboardId',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema, leaderboardId: uuidSchema }),
    body: leaderboardBody,
  }),
  asyncHandler(leaderboardsController.updateLeaderboard)
);

export default router;
