import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import {
  BrevoEmailSender,
  getEmailSender,
  InMemoryEmailSender,
  ResendEmailSender,
  SMTPEmailSender,
} from '../src/integrations/notifications/email.js';
import { createRateLimiters } from '../src/middleware/rateLimit.middleware.js';
import * as googleIdentityService from '../src/services/googleIdentity.service.js';
import { hashPasswordSync, hashToken } from '../src/utils/crypto.js';

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe('M2a Auth & Google OIDC API', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let emailSender;
  let rateLimiters;

  before(async () => {
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-auth-suite-only-1234',
      CORS_ORIGINS: 'http://localhost:5173',
      FRONTEND_URL: 'http://localhost:5173',
      BCRYPT_ROUNDS: '12',
      GOOGLE_AUTH_ENABLED: 'true',
      GOOGLE_CLIENT_ID: 'test-google-client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
      GOOGLE_REDIRECT_URI: 'http://127.0.0.1:8000/api/v1/auth/google/callback',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    rateLimiters = createRateLimiters(testEnv);
    emailSender = new InMemoryEmailSender(testEnv);
    app = await createApp({ db, env: testEnv, rateLimiters });
    app.locals.emailSender = emailSender;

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

  it('registers user, validates password 8..72B & username rules, redacts auth 422 details, and rolls back on email failure', async () => {
    // 1. Validation error (< 8 chars) redacts input/ctx on /api/v1/auth/*
    const shortRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'short@example.com',
        password: 'short7!',
        username: 'shortuser',
        display_name: 'Short User',
      }),
    });
    assert.equal(shortRes.status, 422);
    const shortBody = await shortRes.json();
    assert.equal(shortBody.error.code, 'validation_error');
    assert.match(shortBody.error.details[0].msg, /at least 8 characters/i);
    for (const d of shortBody.error.details) {
      assert.equal('input' in d, false);
      assert.equal('ctx' in d, false);
    }

    // 1b. Double-slash /api/v1//auth/register still redacts password & sets auth headers
    const dblSlashRes = await fetch(`${baseUrl}/api/v1//auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'dbl@example.com',
        password: 'short7!',
        username: 'dbluser',
        display_name: 'Dbl User',
      }),
    });
    assert.equal(dblSlashRes.status, 422);
    assert.equal(dblSlashRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(dblSlashRes.headers.get('cache-control'), 'no-store');
    const dblBody = await dblSlashRes.json();
    for (const d of dblBody.error.details) {
      assert.equal('input' in d, false);
      assert.equal('ctx' in d, false);
    }
    // Reset register bucket before continuing main registration scenarios
    rateLimiters.authRateLimiter.reset();

    // 2. Password > 72 UTF-8 bytes rejected (20 emojis = 80 bytes, <= 40 chars)
    const multiByte = '🔒'.repeat(20);
    const longRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'bytes@example.com',
        password: multiByte,
        username: 'bytesuser',
        display_name: 'Bytes User',
      }),
    });
    assert.equal(longRes.status, 422);

    // 3. Email send failure rolls back registration cleanly (503)
    const failingSender = {
      async sendToken() {
        throw new Error('SMTP down');
      },
    };
    app.locals.emailSender = failingSender;
    const failRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'rollback@example.com',
        password: 'ValidPassword!2026',
        username: 'rollbackuser',
        display_name: 'Rollback User',
      }),
    });
    assert.equal(failRes.status, 503);
    const rolledBackUser = await db.queryOne(
      `SELECT id FROM users WHERE email = 'rollback@example.com'`
    );
    assert.equal(rolledBackUser, null);
    app.locals.emailSender = emailSender;

    // 4. Successful registration (including exact 8-char password) returns 201 TokenResponse and sends verification token
    emailSender.clear();
    const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'Alice@Example.com',
        password: 'Pass8Chr',
        username: 'Alice_One',
        display_name: 'Alice One',
      }),
    });
    assert.equal(regRes.status, 201);
    const regBody = await regRes.json();
    assert.ok(regBody.access_token);
    assert.ok(regBody.refresh_token);
    assert.equal(regBody.token_type, 'bearer');
    assert.equal(regBody.user.email, 'alice@example.com');
    assert.equal(regBody.user.username, 'alice_one');
    assert.equal(regBody.user.is_email_verified, false);
    assert.equal(emailSender.messages.length, 1);
    const verificationToken = emailSender.messages[0].token;
    assert.ok(verificationToken);

    // 5. Duplicate email vs duplicate username return distinct 409 messages
    const dupRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        password: 'ValidPassword!2026',
        username: 'alice_two',
        display_name: 'Alice Two',
      }),
    });
    assert.equal(dupRes.status, 409);
    const dupEmailBody = await dupRes.json();
    assert.match(dupEmailBody.detail, /email address is already registered/i);

    const dupUsernameRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'fresh-alice@example.com',
        password: 'ValidPassword!2026',
        username: 'alice_one',
        display_name: 'Fresh Alice',
      }),
    });
    assert.equal(dupUsernameRes.status, 409);
    const dupUsernameBody = await dupUsernameRes.json();
    assert.match(dupUsernameBody.detail, /username is already in use/i);

    // 5b. Username format, minimum length, and sensitive/reserved word validations return clear 422 messages
    rateLimiters.authRateLimiter.reset();
    for (const [badUsername, expectedPattern] of [
      ['ab', /at least 3 characters/i],
      ['john.doe', /only contain letters, numbers, underscores/i],
      ['john doe', /only contain letters, numbers, underscores/i],
      ['_johndoe', /must start with a letter or number/i],
      ['admin', /reserved/i],
      ['miticketing_official', /reserved/i],
      ['bad_fuck_user', /sensitive or restricted word/i],
      ['scam2026', /sensitive or restricted word/i],
    ]) {
      rateLimiters.authRateLimiter.reset();
      const badRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'check@example.com',
          password: 'ValidPassword!8',
          username: badUsername,
          display_name: 'Check User',
        }),
      });
      assert.equal(badRes.status, 422, `Expected 422 for username "${badUsername}"`);
      const badBody = await badRes.json();
      assert.match(badBody.error.details[0].msg, expectedPattern);
    }

    // Normal names with embedded substrings (e.g. hassan, dickson) remain permitted
    rateLimiters.authRateLimiter.reset();
    const validNameRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'hassan@example.com',
        password: 'ValidPassword!8',
        username: 'hassan_dickson',
        display_name: 'Hassan Dickson',
      }),
    });
    assert.equal(validNameRes.status, 201);
    rateLimiters.authRateLimiter.reset();

    // 6. Verify email -> 204, replay -> 400
    const verifyRes = await fetch(`${baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verificationToken }),
    });
    assert.equal(verifyRes.status, 204);

    const replayVerify = await fetch(`${baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verificationToken }),
    });
    assert.equal(replayVerify.status, 400);

    // 7. /auth/me shows verified email
    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${regBody.access_token}` },
    });
    assert.equal(meRes.status, 200);
    const meBody = await meRes.json();
    assert.equal(meBody.is_email_verified, true);

    // 8. Resend verification returns 202 enumeration-safe
    const resendRes = await fetch(`${baseUrl}/api/v1/auth/verification/resend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nonexistent@example.com' }),
    });
    assert.equal(resendRes.status, 202);
  });

  it('enforces login failure limiter, suspended 403 only after valid password, atomic refresh rotation, and password reset revocation', async () => {
    rateLimiters.rateLimiter.reset();
    rateLimiters.authRateLimiter.reset();
    rateLimiters.loginAttemptLimiter.reset();

    const activeId = crypto.randomUUID();
    const suspendedId = crypto.randomUUID();
    const now = new Date();
    const hash = hashPasswordSync('StrongPass!2026', 12);

    await db.execute(
      `INSERT INTO users (id, email, password_hash, role, is_active, email_verified_at, created_at, updated_at)
       VALUES (?, 'bob@example.com', ?, 'participant', 1, ?, ?, ?)`,
      [activeId, hash, now, now, now]
    );
    await db.execute(
      `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
       VALUES (?, ?, 'bobuser', 'Bob User', '[]', '[]', 'public', ?, ?)`,
      [crypto.randomUUID(), activeId, now, now]
    );
    await db.execute(
      `INSERT INTO users (id, email, password_hash, role, is_active, email_verified_at, created_at, updated_at)
       VALUES (?, 'suspended@example.com', ?, 'participant', 0, ?, ?, ?)`,
      [suspendedId, hash, now, now, now]
    );
    await db.execute(
      `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
       VALUES (?, ?, 'suspuser', 'Suspended User', '[]', '[]', 'public', ?, ?)`,
      [crypto.randomUUID(), suspendedId, now, now]
    );

    // Suspended user with WRONG password gets 401 (no status leakage)
    const suspWrong = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'suspended@example.com', password: 'WrongPassword!' }),
    });
    assert.equal(suspWrong.status, 401);

    // Suspended user with VALID password gets 403
    const suspRight = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'suspended@example.com', password: 'StrongPass!2026' }),
    });
    assert.equal(suspRight.status, 403);

    // 5 failed logins for bob -> 6th blocked with 429
    for (let i = 0; i < 5; i += 1) {
      const bad = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bob@example.com', password: 'WrongPassword!' }),
      });
      assert.equal(bad.status, 401);
    }
    const locked = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: 'StrongPass!2026' }),
    });
    assert.equal(locked.status, 429);

    rateLimiters.loginAttemptLimiter.reset();

    // Successful login
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: 'StrongPass!2026' }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = await loginRes.json();

    // Concurrent refresh rotation: only 1 succeeds
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: loginBody.refresh_token }),
      }),
      fetch(`${baseUrl}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: loginBody.refresh_token }),
      }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 401]);
    const rotatedBody = r1.status === 200 ? await r1.json() : await r2.json();

    // Password reset revokes all active sessions
    emailSender.clear();
    const resetReq = await fetch(`${baseUrl}/api/v1/auth/password-reset/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com' }),
    });
    assert.equal(resetReq.status, 202);
    assert.equal(emailSender.messages.length, 1);
    const resetToken = emailSender.messages[0].token;

    const resetConfirm = await fetch(`${baseUrl}/api/v1/auth/password-reset/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetToken, new_password: 'NewStrongPass!2026' }),
    });
    assert.equal(resetConfirm.status, 204);

    // Rotated access token and refresh token are both revoked now
    const meAfterReset = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${rotatedBody.access_token}` },
    });
    assert.equal(meAfterReset.status, 401);

    const refreshAfterReset = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: rotatedBody.refresh_token }),
    });
    assert.equal(refreshAfterReset.status, 401);

    // New password works, then logout revokes session
    const newLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', password: 'NewStrongPass!2026' }),
    });
    assert.equal(newLoginRes.status, 200);
    const newLoginBody = await newLoginRes.json();

    const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: newLoginBody.refresh_token }),
    });
    assert.equal(logoutRes.status, 204);

    const meAfterLogout = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${newLoginBody.access_token}` },
    });
    assert.equal(meAfterLogout.status, 401);
  });

  it('supports Google OIDC PKCE flow, new user provisioning, and password-confirmed account linking', async () => {
    rateLimiters.rateLimiter.reset();
    rateLimiters.authRateLimiter.reset();

    const cfgRes = await fetch(`${baseUrl}/api/v1/auth/google/config`);
    assert.equal(cfgRes.status, 200);
    assert.deepEqual(await cfgRes.json(), { enabled: true });

    // Inject mock exchangeCode into app.locals.googleIdentity
    let nextGoogleClaims = {
      sub: 'google-sub-new-user',
      email: 'googleuser@example.com',
      name: 'Google User',
    };
    app.locals.googleIdentity = {
      ...googleIdentityService,
      async exchangeCode() {
        return nextGoogleClaims;
      },
    };

    const verifier1 = 'a'.repeat(43);
    const challenge1 = googleIdentityService.challenge(verifier1);
    const startRes = await fetch(
      `${baseUrl}/api/v1/auth/google/start?handoff_challenge=${challenge1}`,
      { redirect: 'manual' }
    );
    assert.equal(startRes.status, 303);
    const location = startRes.headers.get('location');
    assert.ok(location.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'));
    const googleUrl = new URL(location);
    const state = googleUrl.searchParams.get('state');
    assert.ok(state);
    const setCookie = startRes.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('miticketing_google_state='));
    const cookieValue = setCookie.split(';')[0];

    const callbackRes = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?state=${encodeURIComponent(state)}&code=auth-code-123`,
      {
        headers: { Cookie: cookieValue },
        redirect: 'manual',
      }
    );
    assert.equal(callbackRes.status, 303);
    const returnLoc = callbackRes.headers.get('location');
    assert.ok(returnLoc.startsWith('http://localhost:5173/auth/google/return#grant='));
    const grant1 = new URLSearchParams(returnLoc.split('#')[1]).get('grant');
    assert.ok(grant1);

    const completeRes = await fetch(`${baseUrl}/api/v1/auth/google/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant: grant1, verifier: verifier1 }),
    });
    assert.equal(completeRes.status, 200);
    const completeBody = await completeRes.json();
    assert.equal(completeBody.user.email, 'googleuser@example.com');
    assert.equal(completeBody.user.username, 'googleuser');
    assert.equal(completeBody.user.is_email_verified, true);

    // Second new Google user with same email first name gets email first name + 3 random digits (0-9)
    rateLimiters.authRateLimiter.reset();
    nextGoogleClaims = {
      sub: 'google-sub-collision-user',
      email: 'googleuser.okafor@otherdomain.com',
      name: 'Google User Two',
    };
    const verifierCollision = 'c'.repeat(43);
    const challengeCollision = googleIdentityService.challenge(verifierCollision);
    const startCollision = await fetch(
      `${baseUrl}/api/v1/auth/google/start?handoff_challenge=${challengeCollision}`,
      { redirect: 'manual' }
    );
    const stateCollision = new URL(startCollision.headers.get('location')).searchParams.get('state');
    const cookieCollision = startCollision.headers.get('set-cookie').split(';')[0];
    const cbCollision = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?state=${encodeURIComponent(stateCollision)}&code=auth-code-collision`,
      { headers: { Cookie: cookieCollision }, redirect: 'manual' }
    );
    const grantCollision = new URLSearchParams(cbCollision.headers.get('location').split('#')[1]).get('grant');
    const completeCollision = await fetch(`${baseUrl}/api/v1/auth/google/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant: grantCollision, verifier: verifierCollision }),
    });
    assert.equal(completeCollision.status, 200);
    const collisionBody = await completeCollision.json();
    assert.match(collisionBody.user.username, /^googleuser[0-9]{3}$/);
    rateLimiters.authRateLimiter.reset();

    // Account linking to existing password-backed local user requires password confirmation
    const localId = crypto.randomUUID();
    const now = new Date();
    await db.execute(
      `INSERT INTO users (id, email, password_hash, role, is_active, created_at, updated_at)
       VALUES (?, 'linkme@example.com', ?, 'participant', 1, ?, ?)`,
      [localId, hashPasswordSync('LocalSecret!2026', 12), now, now]
    );
    await db.execute(
      `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
       VALUES (?, ?, 'linkme', 'Link Me', '[]', '[]', 'public', ?, ?)`,
      [crypto.randomUUID(), localId, now, now]
    );

    nextGoogleClaims = {
      sub: 'google-sub-link-user',
      email: 'linkme@example.com',
      name: 'Link Me',
    };

    const verifier2 = 'b'.repeat(43);
    const challenge2 = googleIdentityService.challenge(verifier2);
    const start2 = await fetch(
      `${baseUrl}/api/v1/auth/google/start?handoff_challenge=${challenge2}`,
      { redirect: 'manual' }
    );
    const state2 = new URL(start2.headers.get('location')).searchParams.get('state');
    const cookie2 = start2.headers.get('set-cookie').split(';')[0];
    const cb2 = await fetch(
      `${baseUrl}/api/v1/auth/google/callback?state=${encodeURIComponent(state2)}&code=auth-code-456`,
      { headers: { Cookie: cookie2 }, redirect: 'manual' }
    );
    const grant2 = new URLSearchParams(cb2.headers.get('location').split('#')[1]).get('grant');

    // Without password -> 409 prompt
    const promptRes = await fetch(`${baseUrl}/api/v1/auth/google/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant: grant2, verifier: verifier2 }),
    });
    assert.equal(promptRes.status, 409);

    // Wrong password -> 401
    const wrongLinkRes = await fetch(`${baseUrl}/api/v1/auth/google/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant: grant2, verifier: verifier2, password: 'WrongPassword!' }),
    });
    assert.equal(wrongLinkRes.status, 401);

    // Correct password -> 200 and links external_identities
    const okLinkRes = await fetch(`${baseUrl}/api/v1/auth/google/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant: grant2, verifier: verifier2, password: 'LocalSecret!2026' }),
    });
    assert.equal(okLinkRes.status, 200);
    const linked = await db.queryOne(
      `SELECT * FROM external_identities WHERE user_id = ? AND provider = 'google'`,
      [localId]
    );
    assert.equal(linked.provider_subject, 'google-sub-link-user');
  });

  it('supports SMTP body preservation, Brevo/Resend HTTPS senders, and deployed email validation', async () => {
    // 1. SMTPEmailSender.send preserves body text before footer
    const smtpSender = new SMTPEmailSender({
      host: 'smtp.example.com',
      port: 2525,
      username: 'user',
      password: 'secret',
      fromAddress: 'noreply@example.com',
      config: testEnv,
    });
    const sentMail = [];
    smtpSender.transporter = {
      async sendMail(msg) {
        sentMail.push(msg);
      },
    };
    await smtpSender.send('user@example.com', 'Event Update', 'Your ticket is confirmed.');
    assert.equal(sentMail.length, 1);
    assert.match(sentMail[0].text, /^Your ticket is confirmed\./);

    // 2. BrevoEmailSender sends HTTPS payload and surfaces HTTP errors with responseCode
    const brevoCalls = [];
    const brevoSender = new BrevoEmailSender({
      apiKey: 'xkeysib-test-key',
      fromAddress: 'noreply@example.com',
      config: testEnv,
      fetchImpl: async (url, init) => {
        brevoCalls.push({ url, init: { ...init, body: JSON.parse(init.body) } });
        return { ok: true, status: 201 };
      },
    });
    await brevoSender.sendToken('newuser@example.com', 'Verify your MiTicketing email', 'tok-123');
    assert.equal(brevoCalls.length, 1);
    assert.equal(brevoCalls[0].url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(brevoCalls[0].init.headers['api-key'], 'xkeysib-test-key');
    assert.equal(brevoCalls[0].init.body.to[0].email, 'newuser@example.com');
    assert.match(brevoCalls[0].init.body.textContent, /verify-email\?token=tok-123/);

    const failingBrevo = new BrevoEmailSender({
      apiKey: 'xkeysib-test-key',
      fromAddress: 'noreply@example.com',
      config: testEnv,
      fetchImpl: async () => ({ ok: false, status: 401 }),
    });
    await assert.rejects(
      () => failingBrevo.send('user@example.com', 'Subj', 'Body'),
      (err) => err.code === 'BREVO_HTTP_ERROR' && err.responseCode === 401
    );

    // 3. ResendEmailSender sends HTTPS payload and getEmailSender selects providers
    const resendCalls = [];
    const resendSender = new ResendEmailSender({
      apiKey: 're_test_key',
      fromAddress: 'noreply@example.com',
      config: testEnv,
      fetchImpl: async (url, init) => {
        resendCalls.push({ url, init: { ...init, body: JSON.parse(init.body) } });
        return { ok: true, status: 200 };
      },
    });
    await resendSender.send('user@example.com', 'Reset', 'Hello world');
    assert.equal(resendCalls[0].url, 'https://api.resend.com/emails');
    assert.equal(resendCalls[0].init.headers.Authorization, 'Bearer re_test_key');
    assert.match(resendCalls[0].init.body.text, /^Hello world/);

    const stagingBase = {
      ENVIRONMENT: 'staging',
      DEBUG: 'false',
      DB_CLIENT: 'mysql',
      DATABASE_URL: 'mysql://u:p@db.example.com:3306/app?ssl-mode=REQUIRED',
      SECRET_KEY: 's'.repeat(40),
      CANONICAL_URL: 'https://staging.example.com',
      FRONTEND_URL: 'https://staging.example.com',
      STORAGE_PROVIDER: 's3',
      STORAGE_BUCKET: 'bucket',
      DISTRIBUTED_RATE_LIMIT_ENABLED: 'true',
      REDIS_URL: 'rediss://:pass@redis.example.com:6380/0',
      PAYMENT_PROVIDER: 'paystack',
      PAYSTACK_SECRET_KEY: 'sk_test_123',
      EMAIL_FROM_ADDRESS: 'noreply@example.com',
    };
    const brevoEnv = loadEnv({ ...stagingBase, EMAIL_PROVIDER: 'brevo', BREVO_API_KEY: 'xkeysib-1' });
    assert.ok(getEmailSender(brevoEnv) instanceof BrevoEmailSender);
    const resendEnv = loadEnv({ ...stagingBase, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_1' });
    assert.ok(getEmailSender(resendEnv) instanceof ResendEmailSender);

    assert.throws(
      () => loadEnv({ ...stagingBase, EMAIL_PROVIDER: 'brevo' }),
      /BREVO_API_KEY/
    );
    assert.throws(
      () => loadEnv({ ...stagingBase, EMAIL_PROVIDER: 'unknown' }),
      /Unsupported EMAIL_PROVIDER/
    );
  });
});
