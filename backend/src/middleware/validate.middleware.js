import { ZodError } from 'zod';
import { env } from '../config/env.js';

export class RequestValidationError extends Error {
  constructor(details) {
    super('The request contains invalid data.');
    this.name = 'RequestValidationError';
    this.status = 422;
    this.details = details;
  }
}

function mapZodIssueType(issue) {
  if (issue.code === 'too_small') {
    if (issue.type === 'string') return 'string_too_short';
    if (issue.type === 'array') return 'too_short';
    if (issue.type === 'number' || issue.type === 'bigint') return 'greater_than_equal';
  }
  if (issue.code === 'too_big') {
    if (issue.type === 'string') return 'string_too_long';
    if (issue.type === 'array') return 'too_long';
    if (issue.type === 'number' || issue.type === 'bigint') return 'less_than_equal';
  }
  if (issue.code === 'invalid_type') {
    if (issue.received === 'undefined') return 'missing';
    return `${issue.expected}_type`;
  }
  if (issue.code === 'invalid_string') {
    if (issue.validation === 'email') return 'value_error';
    return 'string_pattern_mismatch';
  }
  return issue.code || 'value_error';
}

function getInputAtPath(container, pathArr) {
  let cursor = container;
  for (const seg of pathArr) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') {
      return undefined;
    }
    cursor = cursor[seg];
  }
  return cursor;
}

const SENSITIVE_FIELD_NAMES = new Set([
  'password',
  'new_password',
  'current_password',
  'token',
  'refresh_token',
  'access_token',
  'id_token',
  'grant',
  'verifier',
  'secret',
  'secret_key',
  'client_secret',
  'code',
]);

export function normalizeReqPath(rawUrl) {
  return String(rawUrl || '/')
    .split('?')[0]
    .replace(/\/+/g, '/');
}

function hasSensitiveSegment(segments = []) {
  return segments.some((seg) => SENSITIVE_FIELD_NAMES.has(String(seg).toLowerCase()));
}

export function formatZodIssues(zodError, source, rawContainer, { redactInput = false } = {}) {
  return zodError.issues.map((issue) => {
    const item = {
      type: mapZodIssueType(issue),
      loc: [source, ...issue.path],
      msg: issue.message,
    };
    if (!redactInput && !hasSensitiveSegment(issue.path)) {
      const input = getInputAtPath(rawContainer, issue.path);
      if (input !== undefined) {
        item.input = input;
      }
    }
    return item;
  });
}

export function formatValidationEnvelope(details, reqPath = '', apiV1Prefix = env.apiV1Prefix) {
  const normalizedPath = normalizeReqPath(reqPath);
  const isAuthPath = normalizedPath.startsWith(`${apiV1Prefix}/auth/`);
  const sanitizedDetails = details.map((item) => {
    if (isAuthPath || hasSensitiveSegment(item.loc)) {
      const copy = { ...item };
      delete copy.input;
      delete copy.ctx;
      return copy;
    }
    return item;
  });
  return {
    error: {
      code: 'validation_error',
      message: 'The request contains invalid data.',
      details: sanitizedDetails,
    },
  };
}

export function validate(schemas = {}) {
  return function validateRequest(req, _res, next) {
    const config = req.app?.locals?.env || env;
    const fullPath = normalizeReqPath(req.originalUrl || req.path || '/');
    const isAuthPath = fullPath.startsWith(`${config.apiV1Prefix}/auth/`);
    const allDetails = [];

    try {
      if (schemas.params) {
        const parsed = schemas.params.safeParse(req.params);
        if (!parsed.success) {
          allDetails.push(
            ...formatZodIssues(parsed.error, 'path', req.params, { redactInput: isAuthPath })
          );
        } else {
          req.params = parsed.data;
        }
      }

      if (schemas.query) {
        const parsed = schemas.query.safeParse(req.query);
        if (!parsed.success) {
          allDetails.push(
            ...formatZodIssues(parsed.error, 'query', req.query, { redactInput: isAuthPath })
          );
        } else {
          req.validatedQuery = parsed.data;
          try {
            req.query = parsed.data;
          } catch {
            // Express 5 req.query getter may be read-only in some environments
          }
        }
      }

      if (schemas.body) {
        const parsed = schemas.body.safeParse(req.body);
        if (!parsed.success) {
          allDetails.push(
            ...formatZodIssues(parsed.error, 'body', req.body, { redactInput: isAuthPath })
          );
        } else {
          req.body = parsed.data;
        }
      }

      if (allDetails.length > 0) {
        return next(new RequestValidationError(allDetails));
      }
      return next();
    } catch (err) {
      if (err instanceof ZodError) {
        return next(
          new RequestValidationError(
            formatZodIssues(err, 'body', req.body, { redactInput: isAuthPath })
          )
        );
      }
      return next(err);
    }
  };
}
