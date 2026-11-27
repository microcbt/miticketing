"""Isolate process-local throttle state between independent test clients.

Limits are unchanged and remain active within each test, including rate-limit tests.
Redis adapter tests continue to own their own fake/real store.
"""
import pytest


@pytest.fixture(autouse=True)
def isolated_throttle_state():
    from src import security_middleware
    for limiter in (security_middleware.rate_limiter, security_middleware.auth_rate_limiter,
                    security_middleware.login_attempt_limiter):
        for attribute in ('_requests', '_failures'):
            values = getattr(limiter, attribute, None)
            if values is not None:
                values.clear()
