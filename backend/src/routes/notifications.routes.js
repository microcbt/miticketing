import express from 'express';
import { z } from 'zod';
import * as notificationsController from '../controllers/notifications.controller.js';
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

const preferencesBody = z.object({
  in_app_enabled: z.boolean().nullable().optional(),
  email_enabled: z.boolean().nullable().optional(),
  push_enabled: z.boolean().nullable().optional(),
  muted_types: z.array(z.string()).max(100).nullable().optional(),
});

const notificationRuleBody = z.object({
  notification_type: z.string().min(2).max(64),
  in_app_enabled: z.boolean().default(true),
  email_enabled: z.boolean().default(false),
  push_enabled: z.boolean().default(false),
  is_active: z.boolean().default(true),
});

router.get(
  '/notifications/preferences',
  requireAuth,
  asyncHandler(notificationsController.getPreferences)
);

router.put(
  '/notifications/preferences',
  requireAuth,
  validate({ body: preferencesBody }),
  asyncHandler(notificationsController.updatePreferences)
);

router.get(
  '/notifications',
  requireAuth,
  validate({ query: z.object({ unread_only: boolQuery(false) }) }),
  asyncHandler(notificationsController.listNotifications)
);

router.post(
  '/notifications/:notificationId/read',
  requireAuth,
  validate({ params: z.object({ notificationId: uuidSchema }) }),
  asyncHandler(notificationsController.markRead)
);

router.get(
  '/admin/communities/:communityId/notification-rules',
  requireAuth,
  validate({ params: z.object({ communityId: uuidSchema }) }),
  asyncHandler(notificationsController.listNotificationRules)
);

router.put(
  '/admin/communities/:communityId/notification-rules',
  requireAuth,
  validate({
    params: z.object({ communityId: uuidSchema }),
    body: notificationRuleBody,
  }),
  asyncHandler(notificationsController.upsertNotificationRule)
);

export default router;
