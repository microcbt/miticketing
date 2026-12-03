import crypto from 'node:crypto';
import { timingSafeEqualStr } from '../utils/crypto.js';
import { emit, runWithRequestId } from '../utils/logger.js';
import { requestKey } from './rateLimit.middleware.js';
import { normalizeReqPath } from './validate.middleware.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);
const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export function createContextMiddleware(config, rateLimiter) {
  return function requestContextMiddleware(req, res, next) {
    const rawRequestId = req.get('X-Request-ID');
    const requestId =
      rawRequestId && SAFE_REQUEST_ID_RE.test(rawRequestId)
        ? rawRequestId
        : crypto.randomUUID();
    req.requestId = requestId;
    const started = performance.now();

    runWithRequestId(requestId, async () => {
      const fullPath = normalizeReqPath(req.originalUrl || req.path || '/');
      const isAuthPath = fullPath.startsWith(`${config.apiV1Prefix}/auth/`);

      res.setHeader('X-Request-ID', requestId);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader(
        'Referrer-Policy',
        isAuthPath ? 'no-referrer' : 'strict-origin-when-cross-origin'
      );
      if (req.get('Authorization') || req.get('Cookie') || isAuthPath) {
        res.setHeader('Cache-Control', 'no-store');
      }
      res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self)');

      res.on('finish', () => {
        const durationMs = Math.round((performance.now() - started) * 100) / 100;
        emit(
          'api_request',
          {
            path: fullPath,
            method: req.method,
            status_code: res.statusCode,
            duration_ms: durationMs,
          },
          config
        );
      });

      let limitError = null;
      try {
        const activeLimiter = req.app?.locals?.rateLimiter || rateLimiter;
        if (activeLimiter) {
          await activeLimiter.check(requestKey(req));
        }
      } catch (err) {
        limitError = err;
      }

      if (!SAFE_METHODS.has(req.method) && req.cookies?.access_token) {
        const origin = req.get('Origin');
        const csrfCookie = req.cookies?.csrf_token || '';
        const csrfHeader = req.get('X-CSRF-Token') || '';
        const validOrigin = Boolean(origin && config.corsOrigins.includes(origin));
        if (!validOrigin || !csrfCookie || !timingSafeEqualStr(csrfCookie, csrfHeader)) {
          return res.status(403).json({ detail: 'CSRF validation failed' });
        }
      }

      if (limitError) {
        if (limitError.headers) {
          for (const [key, value] of Object.entries(limitError.headers)) {
            res.setHeader(key, value);
          }
        }
        return res
          .status(limitError.status || 429)
          .json({ detail: limitError.detail || 'Too many requests' });
      }

      return next();
    });
  };
}
