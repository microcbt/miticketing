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

function emptyStringToNull(schema) {
  return z.preprocess((val) => {
    if (typeof val === 'string' && val.trim() === '') return null;
    return val;
  }, schema);
}

const httpUrlSchema = z
  .string()
  .max(2048)
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Must be a valid http or https URL');

const socialLinksSchema = z.preprocess(
  (val) => {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return val;
    const cleaned = {};
    for (const [k, v] of Object.entries(val)) {
      if (typeof v === 'string' && v.trim() === '') continue;
      cleaned[k] = typeof v === 'string' ? v.trim() : v;
    }
    return cleaned;
  },
  z.record(z.string().regex(/^[a-z0-9_-]{1,40}$/i, 'Invalid social network key'), httpUrlSchema)
);

const profileUpdateBodySchema = z.object({
  display_name: z.string().min(1).max(120).nullable().optional(),
  bio: z.string().max(5000).nullable().optional(),
  location: z.string().max(255).nullable().optional(),
  photo_url: emptyStringToNull(httpUrlSchema.nullable().optional()),
  visibility: z.enum(['public', 'members', 'private']).nullable().optional(),
  interests: z.array(z.string().min(1).max(80)).max(20).nullable().optional(),
  skills: z.array(z.string().min(1).max(80)).max(20).nullable().optional(),
});

const organiserProfileBodySchema = z.object({
  organisation_name: z.string().trim().min(1).max(160),
  tagline: emptyStringToNull(z.string().max(240).nullable().optional()),
  bio: emptyStringToNull(z.string().max(5000).nullable().optional()),
  website_url: emptyStringToNull(httpUrlSchema.nullable().optional()),
  contact_email: emptyStringToNull(z.string().email().max(320).nullable().optional()),
  contact_phone: emptyStringToNull(z.string().max(40).nullable().optional()),
  logo_url: emptyStringToNull(httpUrlSchema.nullable().optional()),
  banner_url: emptyStringToNull(httpUrlSchema.nullable().optional()),
  social_links: socialLinksSchema.optional(),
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
