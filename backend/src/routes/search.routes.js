import { Router } from 'express';
import { z } from 'zod';
import * as searchController from '../controllers/search.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = Router();

const searchQuerySchema = z.object({
  q: z.string().min(2).max(100),
});

router.get(
  '/search',
  requireAuth,
  validate({ query: searchQuerySchema }),
  asyncHandler(searchController.globalSearch)
);

export default router;
