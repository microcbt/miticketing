"""Basic in-process rate limiting and secure response headers."""

import time
from collections import defaultdict, deque
from hashlib import sha256

from fastapi import HTTPException, Request
from redis import Redis
from redis.exceptions import RedisError

from src.config import settings

INCREMENT_WITH_EXPIRY = """
local value = redis.call('INCR', KEYS[1])
if value == 1 or redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return value
"""


class RateLimiter:
    def __init__(self, limit: int = 60, window_seconds: int = 60):
        self.limit = limit
        self.window_seconds = window_seconds
        self._requests: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str) -> None:
        now = time.monotonic()
        if len(self._requests) >= 1000:
            for expired in [name for name, values in self._requests.items()
                            if not values or values[-1] <= now - self.window_seconds]:
                del self._requests[expired]
        if key not in self._requests and len(self._requests) >= 10000:
            raise HTTPException(429, "Too many requests", headers={"Retry-After": str(self.window_seconds)})
        bucket = self._requests[key]
        while bucket and bucket[0] <= now - self.window_seconds:
            bucket.popleft()
        if len(bucket) >= self.limit:
            raise HTTPException(status_code=429, detail="Too many requests", headers={"Retry-After": str(self.window_seconds)})
        bucket.append(now)


class RedisRateLimiter:
    """Atomic fixed-window limiter for horizontally scaled deployments."""

    def __init__(self, url: str, limit: int = 60, window_seconds: int = 60):
        self.redis = Redis.from_url(url, decode_responses=True, socket_timeout=1, socket_connect_timeout=1)
        self.limit = limit
        self.window_seconds = window_seconds

    def check(self, key: str) -> None:
        bucket = f"tickvendor:rate:{key}"
        try:
            count = self.redis.eval(INCREMENT_WITH_EXPIRY, 1, bucket, self.window_seconds)
        except RedisError as exc:
            raise HTTPException(status_code=503, detail="Rate limiting service unavailable") from exc
        if count > self.limit:
            raise HTTPException(status_code=429, detail="Too many requests", headers={"Retry-After": str(self.window_seconds)})


class LoginAttemptLimiter:
    def __init__(self, max_failures: int = 5, window_seconds: int = 900):
        self.max_failures = max_failures
        self.window_seconds = window_seconds
        self._failures: dict[str, deque[float]] = defaultdict(deque)

    def _bucket(self, key: str) -> deque[float]:
        now = time.monotonic()
        bucket = self._failures[key]
        while bucket and bucket[0] <= now - self.window_seconds:
            bucket.popleft()
        return bucket

    def check(self, key: str) -> None:
        if len(self._bucket(key)) >= self.max_failures:
            raise HTTPException(status_code=429, detail="Too many failed login attempts")

    def record_failure(self, key: str) -> None:
        self._bucket(key).append(time.monotonic())

    def record_success(self, key: str) -> None:
        self._failures.pop(key, None)


class RedisLoginAttemptLimiter(RedisRateLimiter):
    """Shared failed-login budget without storing email addresses in Redis keys."""

    def _key(self, key: str) -> str:
        return "tickvendor:login:" + sha256(key.encode()).hexdigest()

    def check(self, key: str) -> None:
        try:
            failures = int(self.redis.get(self._key(key)) or 0)
        except RedisError as exc:
            raise HTTPException(503, "Rate limiting service unavailable") from exc
        if failures >= self.limit:
            raise HTTPException(429, "Too many failed login attempts", headers={"Retry-After": str(self.window_seconds)})

    def record_failure(self, key: str) -> None:
        try:
            self.redis.eval(INCREMENT_WITH_EXPIRY, 1, self._key(key), self.window_seconds)
        except RedisError as exc:
            raise HTTPException(503, "Rate limiting service unavailable") from exc

    def record_success(self, key: str) -> None:
        try:
            self.redis.delete(self._key(key))
        except RedisError as exc:
            raise HTTPException(503, "Rate limiting service unavailable") from exc


rate_limiter = RedisRateLimiter(settings.redis_url) if settings.distributed_rate_limit_enabled and settings.redis_url else RateLimiter()
login_attempt_limiter = (RedisLoginAttemptLimiter(settings.redis_url, limit=5, window_seconds=900)
                        if settings.distributed_rate_limit_enabled and settings.redis_url else LoginAttemptLimiter())
auth_rate_limiter = (RedisRateLimiter(settings.redis_url, limit=10, window_seconds=60)
                     if settings.distributed_rate_limit_enabled and settings.redis_url
                     else RateLimiter(limit=10, window_seconds=60))


def auth_rate_limit(request: Request) -> None:
    """Reuse the deployed limiter implementation for recovery/provider endpoints."""
    auth_rate_limiter.check("auth:" + request_key(request))


def request_key(request: Request) -> str:
    host = request.client.host if request.client else "unknown"
    # Group resource identifiers into one budget; arbitrary ids must not allocate
    # unlimited buckets or bypass the event/ticket route family's request limit.
    family = "/".join(request.url.path.strip("/").split("/")[:3])
    return f"{host}:{family}"
