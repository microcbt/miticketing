import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';

import { provisionFirstSuperAdmin } from '../scripts/provision-first-super-admin.js';
import { seedDemo } from '../scripts/seed-demo.js';
import { createApp } from '../src/app.js';
import { createDatabase, parseMysqlConfig, splitSqlStatements } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { authenticatedUser, optionalAuth, requireAuth } from '../src/middleware/auth.middleware.js';
import {
  LoginAttemptLimiter,
  RateLimiter,
  requestKey,
} from '../src/middleware/rateLimit.middleware.js';
import {
  EVENT_ADMISSION_STAFF_ROLES,
  requireCommunityRole,
  requireEventStaffAuthority,
  requirePlatformRoles,
  requireTaskManagementAuthority,
} from '../src/middleware/role.middleware.js';
import { validateImageUpload } from '../src/middleware/upload.middleware.js';
import { validate } from '../src/middleware/validate.middleware.js';
import {
  evaluateCondition,
  validateCondition,
  validateReward,
} from '../src/services/achievement.service.js';
import { audit } from '../src/services/audit.service.js';
import { validateNigeriaLocation } from '../src/services/geography.service.js';
import { awardPoints } from '../src/services/impact.service.js';
import { notify } from '../src/services/notification.service.js';
import { canViewProfile } from '../src/services/profileVisibility.service.js';
import {
  createAccessToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from '../src/utils/crypto.js';
import { addDays } from '../src/utils/datetime.js';
import { redactUrl } from '../src/utils/logger.js';

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

describe('M1 Foundation, Schema, Middleware & Core Shared Services', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-foundation-suite-only',
      CORS_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173',
      BCRYPT_ROUNDS: '12',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });

    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (db) {
      await db.close();
    }
  });

  it('creates all 58 SQLite tables with PRAGMA foreign_keys = ON and point_rules partial unique index', async () => {
    const tables = await db.query(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    );
    assert.equal(tables.length, 58);

    const names = new Set(tables.map((t) => t.name));
    assert.ok(names.has('users'));
    assert.ok(names.has('organiser_profiles'));
    assert.ok(names.has('point_rules'));
    assert.ok(names.has('payment_refunds'));
    assert.ok(names.has('personal_archives'));

    const fkPragma = await db.queryOne(`PRAGMA foreign_keys`);
    assert.equal(fkPragma.foreign_keys, 1);

    // Foreign key enforcement check
    await assert.rejects(async () => {
      await db.execute(
        `INSERT INTO organiser_profiles (id, user_id, organisation_name, social_links, is_verified, created_at, updated_at)
         VALUES (?, ?, 'Bad Org', '{}', 0, ?, ?)`,
        [crypto.randomUUID(), crypto.randomUUID(), new Date(), new Date()]
      );
    });

    // Duplicate active global point_rule rejected by generated column unique index
    await assert.rejects(async () => {
      await db.execute(
        `INSERT INTO point_rules (id, community_id, source_type, points, is_active, created_at, updated_at)
         VALUES (?, NULL, 'attendance', 99, 1, ?, ?)`,
        [crypto.randomUUID(), new Date(), new Date()]
      );
    });
  });

  it('runs seed idempotently without duplicating categories, point rules, or contribution bands', async () => {
    await db.applySchema({ seed: true });
    await db.applySchema({ seed: true });

    const catCount = await db.queryOne(`SELECT COUNT(*) AS cnt FROM event_categories`);
    const ruleCount = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM point_rules WHERE community_id IS NULL`
    );
    const bandCount = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM contribution_bands WHERE community_id IS NULL`
    );
    assert.equal(catCount.cnt, 13);
    assert.equal(ruleCount.cnt, 5);
    assert.equal(bandCount.cnt, 4);
  });

  it('supports transaction rollback, savepoints, FOR UPDATE stripping, and concurrent mutex serialization', async () => {
    const userId = crypto.randomUUID();
    const now = new Date();
    await db.execute(
      `INSERT INTO users (id, email, role, is_active, created_at, updated_at)
       VALUES (?, 'tx-test@example.com', 'participant', 1, ?, ?)`,
      [userId, now, now]
    );

    // Outer transaction rollback
    await assert.rejects(async () => {
      await db.transaction(async (conn) => {
        await conn.execute(
          `UPDATE users SET role = 'super_admin' WHERE id = ?`,
          [userId]
        );
        throw new Error('force rollback');
      });
    });
    const afterRollback = await db.queryOne(`SELECT role FROM users WHERE id = ?`, [userId]);
    assert.equal(afterRollback.role, 'participant');

    // Savepoint partial rollback inside outer transaction
    await db.transaction(async (conn) => {
      await conn.execute(
        `INSERT INTO event_categories (id, slug, name, is_active, created_at, updated_at)
         VALUES (?, 'sp-outer', 'SP Outer', 1, ?, ?)`,
        [crypto.randomUUID(), now, now]
      );
      await assert.rejects(async () => {
        await conn.savepoint('sp_inner', async () => {
          await conn.execute(
            `INSERT INTO event_categories (id, slug, name, is_active, created_at, updated_at)
             VALUES (?, 'sp-inner', 'SP Inner', 1, ?, ?)`,
            [crypto.randomUUID(), now, now]
          );
          throw new Error('inner fail');
        });
      });
    });

    assert.ok(await db.queryOne(`SELECT id FROM event_categories WHERE slug = 'sp-outer'`));
    assert.equal(
      await db.queryOne(`SELECT id FROM event_categories WHERE slug = 'sp-inner'`),
      null
    );

    // Concurrent transaction serialization + FOR UPDATE stripping
    const ceilingId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO point_ceilings (id, source_type, maximum_points, created_at, updated_at)
       VALUES (?, 'concurrency_probe', 0, ?, ?)`,
      [ceilingId, now, now]
    );

    await Promise.all(
      Array.from({ length: 10 }, () =>
        db.transaction(async (conn) => {
          const row = await conn.queryOne(
            `SELECT maximum_points FROM point_ceilings WHERE id = ? FOR UPDATE`,
            [ceilingId]
          );
          await new Promise((r) => setTimeout(r, 5));
          await conn.execute(
            `UPDATE point_ceilings SET maximum_points = ? WHERE id = ?`,
            [row.maximum_points + 1, ceilingId]
          );
        })
      )
    );

    const finalCeiling = await db.queryOne(
      `SELECT maximum_points FROM point_ceilings WHERE id = ?`,
      [ceilingId]
    );
    assert.equal(finalCeiling.maximum_points, 10);
  });

  it('serves /health, /health/validate FastAPI 422 envelope, security headers, and JSON /api/* 404', async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { status: 'ok', database: 'ok' });
    assert.ok(healthRes.headers.get('x-request-id'));
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(healthRes.headers.get('permissions-policy'), 'geolocation=(self), camera=(self)');

    const okProbe = await fetch(`${baseUrl}/health/validate?value=5`);
    assert.equal(okProbe.status, 200);
    assert.deepEqual(await okProbe.json(), { value: 5 });

    const badProbe = await fetch(`${baseUrl}/health/validate?value=0`);
    assert.equal(badProbe.status, 422);
    const badJson = await badProbe.json();
    assert.equal(badJson.error.code, 'validation_error');
    assert.equal(badJson.error.message, 'The request contains invalid data.');
    assert.ok(Array.isArray(badJson.error.details));
    assert.deepEqual(badJson.error.details[0].loc, ['query', 'value']);

    const unknownApi = await fetch(`${baseUrl}/api/v1/does-not-exist`);
    assert.equal(unknownApi.status, 404);
    assert.deepEqual(await unknownApi.json(), { detail: 'Not found' });
  });

  it('redacts input/ctx on /api/v1/auth/* 422 validation errors and sets auth security headers', async () => {
    const authApp = await createApp({
      db,
      env: testEnv,
      setupRoutes: (targetApp) => {
        targetApp.post(
          `${testEnv.apiV1Prefix}/auth/probe`,
          validate({
            body: z.object({
              email: z.string().email(),
              password: z.string().min(12),
            }),
          }),
          (_req, res) => res.json({ ok: true })
        );
      },
    });
    const started = await startTestServer(authApp);
    try {
      const res = await fetch(`${started.baseUrl}/api/v1/auth/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bad', password: 'short-secret-password' }),
      });
      assert.equal(res.status, 422);
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const body = await res.json();
      assert.equal(body.error.code, 'validation_error');
      for (const item of body.error.details) {
        assert.equal('input' in item, false);
        assert.equal('ctx' in item, false);
      }
    } finally {
      await new Promise((resolve) => started.server.close(resolve));
    }
  });

  it('enforces cookie CSRF guard and rate limiters', async () => {
    // CSRF failure when access_token cookie present without matching origin + X-CSRF-Token
    const csrfFail = await fetch(`${baseUrl}/api/v1/nonexistent-mutating`, {
      method: 'POST',
      headers: {
        Cookie: 'access_token=abc; csrf_token=secret123',
        Origin: 'https://evil.example.com',
        'X-CSRF-Token': 'secret123',
      },
    });
    assert.equal(csrfFail.status, 403);
    assert.deepEqual(await csrfFail.json(), { detail: 'CSRF validation failed' });

    const csrfMismatch = await fetch(`${baseUrl}/api/v1/nonexistent-mutating`, {
      method: 'POST',
      headers: {
        Cookie: 'access_token=abc; csrf_token=secret123',
        Origin: 'http://localhost:5173',
        'X-CSRF-Token': 'wrong',
      },
    });
    assert.equal(csrfMismatch.status, 403);

    // Valid CSRF passes guard and reaches route / 404 handler
    const csrfPass = await fetch(`${baseUrl}/api/v1/nonexistent-mutating`, {
      method: 'POST',
      headers: {
        Cookie: 'access_token=abc; csrf_token=secret123',
        Origin: 'http://localhost:5173',
        'X-CSRF-Token': 'secret123',
      },
    });
    assert.equal(csrfPass.status, 404);

    // RateLimiter unit behavior
    const rl = new RateLimiter(3, 60);
    rl.check('127.0.0.1:api/v1/events');
    rl.check('127.0.0.1:api/v1/events');
    rl.check('127.0.0.1:api/v1/events');
    assert.throws(() => rl.check('127.0.0.1:api/v1/events'), (err) => {
      assert.equal(err.status, 429);
      assert.equal(err.headers['Retry-After'], '60');
      return true;
    });

    // LoginAttemptLimiter
    const lal = new LoginAttemptLimiter(5, 900);
    for (let i = 0; i < 5; i += 1) {
      lal.recordFailure('127.0.0.1:user@example.com');
    }
    assert.throws(() => lal.check('127.0.0.1:user@example.com'), (err) => err.status === 429);
    lal.recordSuccess('127.0.0.1:user@example.com');
    lal.check('127.0.0.1:user@example.com');

    assert.equal(
      requestKey({ ip: '1.2.3.4', path: '/api/v1/events/123/orders' }),
      '1.2.3.4:api/v1/events'
    );
  });

  it('sanitizes valid PNG/JPEG with sharp (strips EXIF) and rejects invalid/oversized/animated images', async () => {
    const pngBuffer = await sharp({
      create: { width: 32, height: 32, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const sanitizedPng = await validateImageUpload({
      mimetype: 'image/png',
      buffer: pngBuffer,
    });
    assert.ok(Buffer.isBuffer(sanitizedPng));
    assert.equal(sanitizedPng.subarray(0, 4).toString('hex'), '89504e47');

    // JPEG with EXIF metadata -> EXIF stripped on re-encode
    const jpegWithExif = await sharp({
      create: { width: 24, height: 24, channels: 3, background: { r: 200, g: 50, b: 10 } },
    })
      .withExif({ IFD0: { ImageDescription: 'SecretCameraSerial123' } })
      .jpeg()
      .toBuffer();
    assert.ok(jpegWithExif.includes(Buffer.from('SecretCameraSerial123')));

    const sanitizedJpeg = await validateImageUpload({
      mimetype: 'image/jpeg',
      buffer: jpegWithExif,
    });
    assert.equal(sanitizedJpeg.includes(Buffer.from('SecretCameraSerial123')), false);
    const meta = await sharp(sanitizedJpeg).metadata();
    assert.equal(meta.exif, undefined);

    // Reject corrupt buffer
    await assert.rejects(
      () =>
        validateImageUpload({
          mimetype: 'image/png',
          buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]),
        }),
      (err) => err.status === 422
    );

    // Reject magic byte mismatch
    await assert.rejects(
      () =>
        validateImageUpload({
          mimetype: 'image/jpeg',
          buffer: pngBuffer,
        }),
      (err) => err.status === 422
    );

    // Reject oversized buffer (> 5MB)
    await assert.rejects(
      () =>
        validateImageUpload({
          mimetype: 'image/png',
          buffer: Buffer.alloc(5 * 1024 * 1024 + 10, 0),
        }),
      (err) => err.status === 413
    );

    // Reject animated WebP (2 distinct frames)
    const frame1 = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
    })
      .raw()
      .toBuffer();
    const frame2 = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } },
    })
      .raw()
      .toBuffer();
    const stacked = Buffer.concat([frame1, frame2]);
    const animatedWebp = await sharp(stacked, {
      raw: { width: 16, height: 32, channels: 4, pages: 2, pageHeight: 16 },
    })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer();
    await assert.rejects(
      () =>
        validateImageUpload({
          mimetype: 'image/webp',
          buffer: animatedWebp,
        }),
      (err) => err.status === 422
    );
  });

  it('hashes bcrypt passwords, signs HS256 JWTs, and enforces auth_sessions sid revocation', async () => {
    await assert.rejects(() => hashPassword('short'));
    const hash = await hashPassword('StrongPassword!2026');
    assert.equal(await verifyPassword('StrongPassword!2026', hash), true);
    assert.equal(await verifyPassword('WrongPassword!2026', hash), false);

    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const now = new Date();

    await db.execute(
      `INSERT INTO users (id, email, password_hash, role, is_active, email_verified_at, created_at, updated_at)
       VALUES (?, 'jwt-user@example.com', ?, 'participant', 1, ?, ?, ?)`,
      [userId, hash, now, now, now]
    );
    await db.execute(
      `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
       VALUES (?, ?, 'jwtuser', 'JWT User', '[]', '[]', 'public', ?, ?)`,
      [crypto.randomUUID(), userId, now, now]
    );
    await db.execute(
      `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [sessionId, userId, hashToken('refresh-token-1'), addDays(now, 7), now, now]
    );

    const jwtToken = createAccessToken(userId, 'participant', {
      sessionId,
      secretKey: testEnv.secretKey,
      expiresInMinutes: 30,
      environment: 'test',
    });

    const authed = await authenticatedUser(db, jwtToken, testEnv);
    assert.equal(authed.id, userId);
    assert.equal(authed.username, 'jwtuser');

    // Revoke session -> token immediately rejected
    await db.execute(`UPDATE auth_sessions SET revoked_at = ? WHERE id = ?`, [now, sessionId]);
    const revokedAuthed = await authenticatedUser(db, jwtToken, testEnv);
    assert.equal(revokedAuthed, null);

    // requireAuth middleware check on a protected route
    const protectedApp = await createApp({
      db,
      env: testEnv,
      setupRoutes: (targetApp) => {
        targetApp.get('/protected-probe', requireAuth, (req, res) => res.json({ id: req.user.id }));
      },
    });
    const started = await startTestServer(protectedApp);
    try {
      const res401 = await fetch(`${started.baseUrl}/protected-probe`, {
        headers: { Authorization: `Bearer ${jwtToken}` },
      });
      assert.equal(res401.status, 401);
    } finally {
      await new Promise((resolve) => started.server.close(resolve));
    }
  });

  it('validates deployed env guard and core shared services (geography, audit, notify, impact, recognition)', async () => {
    assert.throws(() =>
      loadEnv({
        ENVIRONMENT: 'production',
        SECRET_KEY: 'short',
      })
    );

    validateNigeriaLocation('Lagos', 'Ikeja', 'NG');
    assert.throws(() => validateNigeriaLocation('Lagos', 'NonExistentLGA', 'NG'));

    const actorId = crypto.randomUUID();
    const orgId = crypto.randomUUID();
    const commId = crypto.randomUUID();
    const now = new Date();
    await db.execute(
      `INSERT INTO users (id, email, role, is_active, created_at, updated_at)
       VALUES (?, 'svc@example.com', 'participant', 1, ?, ?)`,
      [actorId, now, now]
    );
    await db.execute(
      `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
       VALUES (?, ?, 'svcuser', 'Svc User', '[]', '[]', 'members', ?, ?)`,
      [crypto.randomUUID(), actorId, now, now]
    );
    await db.execute(
      `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
       VALUES (?, ?, 'Svc Org', 'svc-org', 0, 1, ?, ?)`,
      [orgId, actorId, now, now]
    );
    await db.execute(
      `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
       VALUES (?, ?, 'Svc Comm', 'svc-comm', 1, 1, 'active', 'open', ?, ?)`,
      [commId, orgId, now, now]
    );

    // Members-only profile hidden from anonymous viewer
    assert.equal(await canViewProfile(db, actorId, null), false);

    // Audit & Notification deduplication
    const logItem = await audit(db, {
      actorId,
      communityId: commId,
      action: 'test.action',
      targetType: 'community',
      targetId: commId,
      metadata: { ok: true },
    });
    assert.equal(logItem.action, 'test.action');

    const n1 = await notify(db, {
      userId: actorId,
      notificationType: 'info',
      title: 'Hello',
      message: 'World',
      deduplicationKey: 'dedup-1',
    });
    const n2 = await notify(db, {
      userId: actorId,
      notificationType: 'info',
      title: 'Hello',
      message: 'World',
      deduplicationKey: 'dedup-1',
    });
    assert.equal(n1.id, n2.id);

    // Impact point award idempotency
    const tx1 = await awardPoints(db, {
      userId: actorId,
      communityId: commId,
      sourceType: 'attendance',
      sourceId: commId,
      idempotencyKey: 'impact-dedup-1',
      reason: 'Attended event',
    });
    const tx2 = await awardPoints(db, {
      userId: actorId,
      communityId: commId,
      sourceType: 'attendance',
      sourceId: commId,
      idempotencyKey: 'impact-dedup-1',
      reason: 'Attended event',
    });
    assert.equal(tx1.id, tx2.id);
    assert.equal(tx1.points, 10);

    // Achievement condition validation & evaluation
    const cond = {
      operator: 'AND',
      conditions: [
        { operator: '>=', metric: 'attendance_count', value: 2 },
        { operator: 'Streak', metric: 'weekly_activity', value: 2, comparison: '>=' },
      ],
    };
    validateCondition(cond);
    validateReward({ impact_points: 50, badge: 'community-champion' });
    assert.equal(
      evaluateCondition(cond, { attendance_count: 3, weekly_activity: [false, true, true] }),
      true
    );
    assert.equal(
      evaluateCondition(cond, { attendance_count: 1, weekly_activity: [false, true, true] }),
      false
    );
  });

  it('verifies schema.mysql.sql has identical 58 tables and runs seedDemo + provisionFirstSuperAdmin + RBAC', async () => {
    const mysqlSchemaText = fs.readFileSync(
      path.resolve('sql/schema.mysql.sql'),
      'utf8'
    );
    const mysqlSeedText = fs.readFileSync(
      path.resolve('sql/seed.mysql.sql'),
      'utf8'
    );
    const mysqlStmts = splitSqlStatements(mysqlSchemaText);
    const mysqlTables = mysqlStmts
      .map((s) => s.match(/CREATE TABLE IF NOT EXISTS\s+([a-z0-9_]+)/i)?.[1])
      .filter(Boolean);
    assert.equal(mysqlTables.length, 58);
    assert.ok(mysqlTables.includes('organiser_profiles'));
    assert.ok(splitSqlStatements(mysqlSeedText).length >= 22);

    // Seed demo in an isolated in-memory DB
    const demoDb = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    try {
      await seedDemo(demoDb);
      const demoEvent = await demoDb.queryOne(
        `SELECT * FROM events WHERE slug = 'demo-community-event'`
      );
      assert.ok(demoEvent);
      const participant = await demoDb.queryOne(
        `SELECT * FROM users WHERE email = 'demo-participant@example.com'`
      );
      assert.ok(participant);

      // Provision first super_admin fails because demo-admin already exists
      await assert.rejects(
        () => provisionFirstSuperAdmin(demoDb, 'demo-participant@example.com'),
        /Super Administrator already exists/
      );

      // RBAC checks
      const membership = await requireCommunityRole(
        demoDb,
        demoEvent.community_id,
        participant,
        'member'
      );
      assert.equal(membership.role, 'member');
      await assert.rejects(
        () => requireCommunityRole(demoDb, demoEvent.community_id, participant, 'admin'),
        (err) => err.status === 403
      );
      await assert.rejects(
        () =>
          requireEventStaffAuthority(demoDb, demoEvent, participant, {
            staffRoles: EVENT_ADMISSION_STAFF_ROLES,
          }),
        (err) => err.status === 403
      );
      const task = await demoDb.queryOne(
        `SELECT * FROM tasks WHERE community_id = ?`,
        [demoEvent.community_id]
      );
      await assert.rejects(
        () => requireTaskManagementAuthority(demoDb, task, participant),
        (err) => err.status === 403
      );
    } finally {
      await demoDb.close();
    }
  });

  it('serves static frontend SPA fallback when SERVE_STATIC_FRONTEND=true while keeping /api/* JSON 404', async () => {
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-spa-'));
    fs.writeFileSync(path.join(tmpDist, 'index.html'), '<html><body>MiTicketing SPA</body></html>');
    try {
      const spaEnv = loadEnv({
        ...testEnv,
        ENVIRONMENT: 'test',
        DB_CLIENT: 'sqlite',
        DATABASE_URL: 'sqlite:///:memory:',
        SERVE_STATIC_FRONTEND: 'true',
      });
      const spaApp = await createApp({
        db,
        env: spaEnv,
        frontendDistDir: tmpDist,
        setupRoutes: (targetApp) => {
          targetApp.get('/opt-auth-probe', optionalAuth, (req, res) =>
            res.json({ user: req.user })
          );
          targetApp.get(
            '/admin-only-probe',
            requireAuth,
            requirePlatformRoles('super_admin'),
            (_req, res) => res.json({ ok: true })
          );
        },
      });
      const started = await startTestServer(spaApp);
      try {
        const spaRes = await fetch(`${started.baseUrl}/discover/events`);
        assert.equal(spaRes.status, 200);
        assert.match(await spaRes.text(), /MiTicketing SPA/);

        const api404 = await fetch(`${started.baseUrl}/api/v1/unknown-endpoint`);
        assert.equal(api404.status, 404);
        assert.deepEqual(await api404.json(), { detail: 'Not found' });

        const optRes = await fetch(`${started.baseUrl}/opt-auth-probe`, {
          headers: { Authorization: 'Bearer invalid.jwt.token' },
        });
        assert.equal(optRes.status, 200);
        assert.deepEqual(await optRes.json(), { user: null });
      } finally {
        await new Promise((resolve) => started.server.close(resolve));
      }
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('parses MySQL SSL/TLS configuration from DATABASE_URL and MYSQL_SSL* env and redacts transfer tokens in URLs', () => {
    const plain = parseMysqlConfig(
      loadEnv({
        ENVIRONMENT: 'development',
        DATABASE_URL: 'mysql://u:p@db.example.com:3306/miticketing',
      })
    );
    assert.equal(plain.ssl, undefined);

    const requiredTls = parseMysqlConfig(
      loadEnv({
        ENVIRONMENT: 'development',
        DATABASE_URL: 'mysql://u:p@db.example.com:3306/miticketing?ssl-mode=REQUIRED',
      })
    );
    assert.deepEqual(requiredTls.ssl, { rejectUnauthorized: true });

    const customCa = parseMysqlConfig(
      loadEnv({
        ENVIRONMENT: 'development',
        DATABASE_URL: 'mysql://u:p@db.example.com:3306/miticketing?ssl={"rejectUnauthorized":false}',
        MYSQL_SSL_CA: '-----BEGIN CERTIFICATE-----\\nTEST\\n-----END CERTIFICATE-----',
      })
    );
    assert.deepEqual(customCa.ssl, {
      rejectUnauthorized: false,
      ca: '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----',
    });

    assert.equal(
      redactUrl('/api/v1/tickets/transfers/opaque-secret-token-123/claim'),
      '/api/v1/tickets/transfers/[REDACTED]/claim'
    );
  });
});
