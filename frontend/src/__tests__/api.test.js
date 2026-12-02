import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// In-memory sessionStorage mock for Node test environment
const storage = new Map();
globalThis.sessionStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => { storage.set(key, String(value)); },
  removeItem: (key) => { storage.delete(key); },
  clear: () => { storage.clear(); },
};

const { apiJson, ApiError, clearSession: clearApiSession } = await import('../api.js');

function makeSession(accessToken = 'access-1', refreshToken = 'refresh-1') {
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    user: { id: 'u1', email: 'test@example.com', role: 'participant', username: 'test', display_name: 'Test' },
  };
}

function seedSession(accessToken = 'access-1', refreshToken = 'refresh-1') {
  sessionStorage.setItem('miticketing.session', JSON.stringify(makeSession(accessToken, refreshToken)));
}

function clearStoredSession() {
  clearApiSession();
  storage.clear();
}

function createMockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push([url, init]);
    return handler(url, init, calls.length - 1);
  };
  fn.calls = calls;
  return fn;
}

const originalFetch = globalThis.fetch;

describe('apiJson — refresh-on-401', () => {
  beforeEach(() => {
    clearStoredSession();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearStoredSession();
  });

  it('returns data directly when first request succeeds (200)', async () => {
    seedSession();
    const fetchMock = createMockFetch(async () => ({
      status: 200,
      ok: true,
      headers: { get: (h) => (h === 'content-type' ? 'application/json' : null) },
      json: async () => ({ hello: 'world' }),
    }));
    globalThis.fetch = fetchMock;

    const result = await apiJson('some/path');
    assert.equal(result.hello, 'world');
    assert.equal(fetchMock.calls.length, 1);
  });

  it('retries exactly once after 401 with refreshed token', async () => {
    seedSession('old-access', 'valid-refresh');
    const responses = [
      {
        status: 401,
        ok: false,
        headers: { get: () => 'application/json' },
        json: async () => ({ detail: 'Unauthorized' }),
      },
      {
        status: 200,
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          user: { id: 'u1', email: 'test@example.com', role: 'participant', username: 'test', display_name: 'Test' },
        }),
      },
      {
        status: 200,
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ data: 'success' }),
      },
    ];
    const fetchMock = createMockFetch(async (_url, _init, idx) => responses[idx]);
    globalThis.fetch = fetchMock;

    const result = await apiJson('protected/resource');
    assert.equal(result.data, 'success');
    assert.equal(fetchMock.calls.length, 3);
    const retryHeaders = fetchMock.calls[2][1]?.headers;
    const authHeader = retryHeaders?.get?.('Authorization') ?? retryHeaders?.Authorization;
    assert.ok(authHeader.includes('new-access'));
  });

  it('does NOT retry a second time if retry also returns 401', async () => {
    seedSession('old-access', 'valid-refresh');
    const responses = [
      { status: 401, ok: false, headers: { get: () => 'application/json' }, json: async () => ({}) },
      { status: 200, ok: true, headers: { get: () => 'application/json' }, json: async () => ({ access_token: 'new-access', refresh_token: 'new-refresh', user: {} }) },
      { status: 401, ok: false, headers: { get: () => 'application/json' }, json: async () => ({ detail: 'Still unauthorized' }) },
    ];
    const fetchMock = createMockFetch(async (_url, _init, idx) => responses[idx]);
    globalThis.fetch = fetchMock;

    await assert.rejects(() => apiJson('protected/resource'), ApiError);
    assert.equal(fetchMock.calls.length, 3);
    assert.equal(sessionStorage.getItem('miticketing.session'), null);
  });

  it('concurrent requests share a single refresh promise (dedup)', async () => {
    seedSession('old-access', 'valid-refresh');
    let refreshCallCount = 0;
    const fetchMock = createMockFetch(async (url) => {
      if (String(url).includes('auth/refresh')) {
        refreshCallCount++;
        return {
          status: 200,
          ok: true,
          headers: { get: () => 'application/json' },
          json: async () => ({ access_token: 'new-access', refresh_token: 'new-refresh', user: {} }),
        };
      }
      return {
        status: 401,
        ok: false,
        headers: { get: () => 'application/json' },
        json: async () => ({}),
      };
    });
    globalThis.fetch = fetchMock;

    const results = await Promise.allSettled([
      apiJson('resource/1'),
      apiJson('resource/2'),
      apiJson('resource/3'),
    ]);
    assert.equal(refreshCallCount, 1);
    results.forEach((r) => assert.equal(r.status, 'rejected'));
  });

  it('clears session when refresh endpoint returns 401', async () => {
    seedSession('old-access', 'invalid-refresh');
    const responses = [
      { status: 401, ok: false, headers: { get: () => 'application/json' }, json: async () => ({}) },
      { status: 401, ok: false, headers: { get: () => 'application/json' }, json: async () => ({}) },
    ];
    const fetchMock = createMockFetch(async (_url, _init, idx) => responses[idx]);
    globalThis.fetch = fetchMock;

    await assert.rejects(() => apiJson('protected/resource'), ApiError);
    assert.equal(sessionStorage.getItem('miticketing.session'), null);
  });

  it('does NOT retry FormData body (prevents double-consumption)', async () => {
    seedSession();
    const fetchMock = createMockFetch(async () => ({
      status: 401,
      ok: false,
      headers: { get: () => 'application/json' },
      json: async () => ({}),
    }));
    globalThis.fetch = fetchMock;

    const formData = new FormData();
    formData.append('file', new Blob(['data']), 'test.jpg');

    await assert.rejects(() => apiJson('upload/endpoint', { method: 'POST', body: formData }), ApiError);
    assert.equal(fetchMock.calls.length, 1);
  });

  it('does NOT attempt refresh for auth/login endpoint', async () => {
    seedSession();
    const fetchMock = createMockFetch(async () => ({
      status: 401,
      ok: false,
      headers: { get: () => 'application/json' },
      json: async () => ({ detail: 'Invalid credentials' }),
    }));
    globalThis.fetch = fetchMock;

    await assert.rejects(
      () => apiJson('auth/login', { method: 'POST', body: JSON.stringify({ email: 'x', password: 'y' }) }),
      ApiError,
    );
    assert.equal(fetchMock.calls.length, 1);
  });

  it('does NOT attempt refresh for auth/refresh endpoint', async () => {
    seedSession();
    const fetchMock = createMockFetch(async () => ({
      status: 401,
      ok: false,
      headers: { get: () => 'application/json' },
      json: async () => ({ detail: 'Invalid refresh token' }),
    }));
    globalThis.fetch = fetchMock;

    await assert.rejects(
      () => apiJson('auth/refresh', { method: 'POST', body: JSON.stringify({ refresh_token: 'bad' }) }),
      ApiError,
    );
    assert.equal(fetchMock.calls.length, 1);
  });
});
