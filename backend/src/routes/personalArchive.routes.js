import { Router } from 'express';
import { z } from 'zod';
import * as personalArchiveController from '../controllers/personalArchive.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = Router();

const kindSchema = z.enum(['notification', 'ticket', 'task', 'opportunity']);

const kindParamsSchema = z.object({
  kind: kindSchema,
});

const itemParamsSchema = z.object({
  kind: kindSchema,
  itemId: z.string().uuid(),
});

const itemsQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).optional().default(0),
});

router.get('/me/archive', requireAuth, asyncHandler(personalArchiveController.getArchives));

router.get(
  '/me/personal-items/:kind',
  requireAuth,
  validate({ params: kindParamsSchema, query: itemsQuerySchema }),
  asyncHandler(personalArchiveController.getPersonalItems)
);

router.post(
  '/me/archive/:kind/:itemId',
  requireAuth,
  validate({ params: itemParamsSchema }),
  asyncHandler(personalArchiveController.archiveItem)
);

router.delete(
  '/me/archive/:kind/:itemId',
  requireAuth,
  validate({ params: itemParamsSchema }),
  asyncHandler(personalArchiveController.unarchiveItem)
);

export default router;
