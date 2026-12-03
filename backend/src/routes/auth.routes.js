import { Router } from 'express';
import { z } from 'zod';
import * as authController from '../controllers/auth.controller.js';
import * as googleAuthController from '../controllers/googleAuth.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { authRateLimit } from '../middleware/rateLimit.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = Router();

const passwordValueSchema = z
  .string()
  .min(12, 'String should have at least 12 characters')
  .max(72, 'String should have at most 72 characters')
  .superRefine((val, ctx) => {
    if (Buffer.byteLength(val, 'utf8') > 72) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Password must not exceed 72 UTF-8 bytes',
      });
    }
  });

const normalizedEmailSchema = z
  .string()
  .trim()
  .email('Invalid email address')
  .transform((v) => v.toLowerCase());

const registerBodySchema = z.object({
  email: normalizedEmailSchema,
  password: passwordValueSchema,
  username: z
    .string()
    .trim()
    .min(3)
    .max(50)
    .regex(/^[A-Za-z0-9_-]+$/, 'Username may contain only letters, numbers, underscores, and hyphens')
    .transform((v) => v.toLowerCase()),
  display_name: z.string().min(1).max(120),
});

const loginBodySchema = z.object({
  email: normalizedEmailSchema,
  password: z.string().min(1).max(72),
});

const tokenBodySchema = z.object({
  token: z.string().min(32).max(256),
});

const refreshBodySchema = z.object({
  refresh_token: z.string().min(32).max(256),
});

const emailOnlyBodySchema = z.object({
  email: normalizedEmailSchema,
});

const passwordResetConfirmBodySchema = z.object({
  token: z.string().min(32).max(256),
  new_password: passwordValueSchema,
});

const googleStartQuerySchema = z.object({
  handoff_challenge: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid handoff_challenge'),
});

const googleCompleteBodySchema = z.object({
  grant: z.string().min(32).max(256),
  verifier: z
    .string()
    .min(43)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/, 'Invalid verifier'),
  password: z.string().min(1).max(72).nullable().optional(),
});

router.post(
  '/auth/register',
  authRateLimit,
  validate({ body: registerBodySchema }),
  asyncHandler(authController.register)
);

router.post(
  '/auth/login',
  authRateLimit,
  validate({ body: loginBodySchema }),
  asyncHandler(authController.login)
);

router.post(
  '/auth/verify-email',
  authRateLimit,
  validate({ body: tokenBodySchema }),
  asyncHandler(authController.verifyEmail)
);

router.post(
  '/auth/verification/resend',
  authRateLimit,
  validate({ body: emailOnlyBodySchema }),
  asyncHandler(authController.resendVerification)
);

router.post(
  '/auth/refresh',
  authRateLimit,
  validate({ body: refreshBodySchema }),
  asyncHandler(authController.refresh)
);

router.post(
  '/auth/logout',
  authRateLimit,
  validate({ body: refreshBodySchema }),
  asyncHandler(authController.logout)
);

router.post(
  '/auth/password-reset/request',
  authRateLimit,
  validate({ body: emailOnlyBodySchema }),
  asyncHandler(authController.requestPasswordReset)
);

router.post(
  '/auth/password-reset/confirm',
  authRateLimit,
  validate({ body: passwordResetConfirmBodySchema }),
  asyncHandler(authController.confirmPasswordReset)
);

router.get('/auth/me', requireAuth, asyncHandler(authController.me));

// Google OIDC endpoints (all protected by authRateLimit)
router.get('/auth/google/config', authRateLimit, asyncHandler(googleAuthController.googleConfig));

router.get(
  '/auth/google/start',
  authRateLimit,
  validate({ query: googleStartQuerySchema }),
  asyncHandler(googleAuthController.googleStart)
);

router.get(
  '/auth/google/callback',
  authRateLimit,
  asyncHandler(googleAuthController.googleCallback)
);

router.post(
  '/auth/google/complete',
  authRateLimit,
  validate({ body: googleCompleteBodySchema }),
  asyncHandler(googleAuthController.googleComplete)
);

export default router;
