import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = Router();

const validateProbeSchema = {
  query: z.object({
    value: z.preprocess(
      (val) => (val === undefined || val === '' ? undefined : val),
      z
        .string({ required_error: 'Field required' })
        .refine((s) => /^-?\d+$/.test(s.trim()), {
          message: 'Input should be a valid integer',
        })
        .transform((s) => Number.parseInt(s.trim(), 10))
        .pipe(z.number().int().min(1, 'Input should be greater than or equal to 1'))
    ),
  }),
};

router.get(
  '/health',
  asyncHandler(async (req, res) => {
    const db = req.app?.locals?.db || getDb();
    await db.queryOne('SELECT 1 AS ok');
    res.json({ status: 'ok', database: 'ok' });
  })
);

router.get(
  '/health/validate',
  validate(validateProbeSchema),
  (req, res) => {
    const query = req.validatedQuery || req.query;
    res.json({ value: query.value });
  }
);

export default router;
