import { Router } from 'express';
import { z } from 'zod';
import * as profilesController from '../controllers/profiles.controller.js';
import { optionalAuth, requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = Router();

const userIdParamsSchema = z.object({
  userId: z.string().uuid(),
});

const myProfileQuerySchema = z.object({
  community_id: z.string().uuid().optional(),
});

const profileUpdateBodySchema = z.object({
  display_name: z.string().min(1).max(120).nullable().optional(),
  bio: z.string().max(5000).nullable().optional(),
  location: z.string().max(255).nullable().optional(),
  photo_url: z.string().max(2048).nullable().optional(),
  visibility: z.enum(['public', 'members', 'private']).nullable().optional(),
  interests: z.array(z.string().min(1).max(80)).max(20).nullable().optional(),
  skills: z.array(z.string().min(1).max(80)).max(20).nullable().optional(),
});

function emptyStringToNull(schema) {
  return z.preprocess((val) => {
    if (typeof val === 'string' && val.trim() === '') return null;
    return val;
  }, schema);
}

const organiserProfileBodySchema = z.object({
  organisation_name: z.string().trim().min(1).max(160),
  tagline: emptyStringToNull(z.string().max(240).nullable().optional()),
  bio: emptyStringToNull(z.string().max(5000).nullable().optional()),
  website_url: emptyStringToNull(z.string().url().max(2048).nullable().optional()),
  contact_email: emptyStringToNull(z.string().email().max(320).nullable().optional()),
  contact_phone: emptyStringToNull(z.string().max(40).nullable().optional()),
  logo_url: emptyStringToNull(z.string().max(2048).nullable().optional()),
  banner_url: emptyStringToNull(z.string().max(2048).nullable().optional()),
  social_links: z.record(z.string().max(2048)).optional(),
});

// Static/specific routes registered BEFORE parameterized /:userId
router.get(
  '/profiles/organiser/me',
  requireAuth,
  asyncHandler(profilesController.getMyOrganiserProfile)
);

router.put(
  '/profiles/organiser/me',
  requireAuth,
  validate({ body: organiserProfileBodySchema }),
  asyncHandler(profilesController.upsertMyOrganiserProfile)
);

router.get(
  '/profiles/organizers/:userId',
  optionalAuth,
  validate({ params: userIdParamsSchema }),
  asyncHandler(profilesController.organizerProfile)
);

router.get(
  '/profiles/me',
  requireAuth,
  validate({ query: myProfileQuerySchema }),
  asyncHandler(profilesController.myProfile)
);

router.patch(
  '/profiles/me',
  requireAuth,
  validate({ body: profileUpdateBodySchema }),
  asyncHandler(profilesController.updateMyProfile)
);

router.get(
  '/profiles/:userId',
  optionalAuth,
  validate({ params: userIdParamsSchema }),
  asyncHandler(profilesController.publicProfile)
);

export default router;
