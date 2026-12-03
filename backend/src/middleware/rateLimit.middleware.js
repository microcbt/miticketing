import crypto from 'node:crypto';
import Redis from 'ioredis';
import { env } from '../config/env.js';
import { getClientIp, HttpError } from '../utils/http.js';

const INCREMENT_WITH_EXPIRY_LUA = `
local value = redis.call('INCR', KEYS[1])
if value == 1 or redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return value
`;

export class RateLimiter {
  constructor(limit = 60, windowSeconds = 60) {
    this.limit = limit;
    this.windowSeconds = windowSeconds;
    this._requests = new Map();
  }

  check(key) {
    const now = Date.now() / 1000;
    const cutoff = now - this.windowSeconds;

    if (this._requests.size >= 1000) {
      for (const [name, timestamps] of this._requests.entries()) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoff) {
          this._requests.delete(name);
        }
      }
    }

    if (!this._requests.has(key) && this._requests.size >= 10000) {
      throw new HttpError(429, 'Too many requests', {
        'Retry-After': String(this.windowSeconds),
      });
    }

    let bucket = this._requests.get(key);
    if (!bucket) {
      bucket = [];
      this._requests.set(key, bucket);
    }

    while (bucket.length > 0 && bucket[0] <= cutoff) {
      bucket.shift();
    }

    if (bucket.length >= this.limit) {
      throw new HttpError(429, 'Too many requests', {
        'Retry-After': String(this.windowSeconds),
      });
    }

    bucket.push(now);
  }

  reset() {
    this._requests.clear();
  }
}

export class RedisRateLimiter {
  constructor(url, limit = 60, windowSeconds = 60) {
    this.redis = new Redis(url, {
      connectTimeout: 1000,
      commandTimeout: 1000,
      maxRetriesPerRequest: 1,
      lazyConnect: true,
    });
    this.redis.on('error', () => {});
    this.limit = limit;
    this.windowSeconds = windowSeconds;
  }

  async check(key) {
    const bucket = `miticketing:rate:${key}`;
    let count;
    try {
      count = Number(
        await this.redis.eval(INCREMENT_WITH_EXPIRY_LUA, 1, bucket, this.windowSeconds)
      );
    } catch (err) {
      throw new HttpError(503, 'Rate limiting service unavailable', undefined);
    }
    if (count > this.limit) {
      throw new HttpError(429, 'Too many requests', {
        'Retry-After': String(this.windowSeconds),
      });
    }
  }

  async close() {
    await this.redis.quit().catch(() => {});
  }
}

export class LoginAttemptLimiter {
  constructor(maxFailures = 5, windowSeconds = 900) {
    this.maxFailures = maxFailures;
    this.windowSeconds = windowSeconds;
    this._failures = new Map();
  }

  _bucket(key) {
    const now = Date.now() / 1000;
    const cutoff = now - this.windowSeconds;
    let bucket = this._failures.get(key);
    if (!bucket) {
      bucket = [];
      this._failures.set(key, bucket);
    }
    while (bucket.length > 0 && bucket[0] <= cutoff) {
      bucket.shift();
    }
    return bucket;
  }

  check(key) {
    if (this._bucket(key).length >= this.maxFailures) {
      throw new HttpError(429, 'Too many failed login attempts');
    }
  }

  recordFailure(key) {
    this._bucket(key).push(Date.now() / 1000);
  }

  recordSuccess(key) {
    this._failures.delete(key);
  }

  reset() {
    this._failures.clear();
  }
}

export class RedisLoginAttemptLimiter extends RedisRateLimiter {
  _key(key) {
    return 'miticketing:login:' + crypto.createHash('sha256').update(key).digest('hex');
  }

  async check(key) {
    let failures;
    try {
      failures = Number((await this.redis.get(this._key(key))) || 0);
    } catch {
      throw new HttpError(503, 'Rate limiting service unavailable');
    }
    if (failures >= this.limit) {
      throw new HttpError(429, 'Too many failed login attempts', {
        'Retry-After': String(this.windowSeconds),
      });
    }
  }

  async recordFailure(key) {
    try {
      await this.redis.eval(INCREMENT_WITH_EXPIRY_LUA, 1, this._key(key), this.windowSeconds);
    } catch {
      throw new HttpError(503, 'Rate limiting service unavailable');
    }
  }

  async recordSuccess(key) {
    try {
      await this.redis.del(this._key(key));
    } catch {
      throw new HttpError(503, 'Rate limiting service unavailable');
    }
  }
}

export function requestKey(req, depth = 3) {
  const host = getClientIp(req);
  const fullPath = String(req.originalUrl || req.path || '/')
    .split('?')[0]
    .replace(/\/+/g, '/');
  const rawPath = fullPath.replace(/^\/+|\/+$/g, '');
  const family = rawPath ? rawPath.split('/').slice(0, depth).join('/') : '';
  return `${host}:${family}`;
}

export function authRequestKey(req) {
  return requestKey(req, 4);
}

export function createRateLimiters(config = env) {
  const useRedis = Boolean(config.distributedRateLimitEnabled && config.redisUrl);
  return {
    rateLimiter: useRedis ? new RedisRateLimiter(config.redisUrl, 60, 60) : new RateLimiter(60, 60),
    authRateLimiter: useRedis
      ? new RedisRateLimiter(config.redisUrl, 10, 60)
      : new RateLimiter(10, 60),
    loginAttemptLimiter: useRedis
      ? new RedisLoginAttemptLimiter(config.redisUrl, 5, 900)
      : new LoginAttemptLimiter(5, 900),
  };
}

export async function closeRateLimiters(limiters) {
  if (!limiters) return;
  for (const limiter of [
    limiters.rateLimiter,
    limiters.authRateLimiter,
    limiters.loginAttemptLimiter,
  ]) {
    if (limiter && typeof limiter.close === 'function') {
      await limiter.close();
    }
  }
}

export const rateLimiter = new RateLimiter(60, 60);
export const authRateLimiter = new RateLimiter(10, 60);
export const loginAttemptLimiter = new LoginAttemptLimiter(5, 900);

export function authRateLimitMiddleware(limiter = authRateLimiter) {
  return async function checkAuthRateLimit(req, _res, next) {
    try {
      const activeLimiter = req.app?.locals?.authRateLimiter || limiter;
      await activeLimiter.check(`auth:${authRequestKey(req)}`);
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const authRateLimit = authRateLimitMiddleware();
