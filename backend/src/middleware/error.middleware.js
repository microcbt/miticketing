import multer from 'multer';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { HttpError } from '../utils/http.js';
import { captureException } from '../utils/logger.js';
import {
  formatValidationEnvelope,
  formatZodIssues,
  normalizeReqPath,
  RequestValidationError,
} from './validate.middleware.js';

export function createErrorMiddleware(config = env) {
  return function errorHandler(err, req, res, _next) {
    const activeConfig = req.app?.locals?.env || config;
    const fullPath = normalizeReqPath(req.originalUrl || req.path || '/');

    if (err instanceof RequestValidationError) {
      return res
        .status(422)
        .json(formatValidationEnvelope(err.details, fullPath, activeConfig.apiV1Prefix));
    }

    if (err instanceof ZodError) {
      const isAuthPath = fullPath.startsWith(`${activeConfig.apiV1Prefix}/auth/`);
      const details = formatZodIssues(err, 'body', req.body, { redactInput: isAuthPath });
      return res
        .status(422)
        .json(formatValidationEnvelope(details, fullPath, activeConfig.apiV1Prefix));
    }

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ detail: 'File exceeds 5 MB' });
      }
      return res.status(422).json({ detail: err.message || 'Invalid file upload' });
    }

    if (err instanceof HttpError || (err && typeof err.status === 'number' && err.detail !== undefined)) {
      if (err.headers) {
        for (const [key, value] of Object.entries(err.headers)) {
          res.setHeader(key, value);
        }
      }
      return res.status(err.status).json({ detail: err.detail });
    }

    if (err && err.type === 'entity.parse.failed') {
      return res.status(422).json(
        formatValidationEnvelope(
          [{ type: 'json_invalid', loc: ['body'], msg: 'JSON decode error' }],
          fullPath,
          activeConfig.apiV1Prefix
        )
      );
    }

    captureException(err, { path: fullPath }, activeConfig);
    return res.status(500).json({
      error: {
        code: 'internal_error',
        message: 'An unexpected error occurred.',
      },
    });
  };
}
