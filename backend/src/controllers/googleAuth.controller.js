import crypto from 'node:crypto';
import { getDb, isUniqueConstraintError } from '../config/db.js';
import { env } from '../config/env.js';
import * as defaultGoogleIdentity from '../services/googleIdentity.service.js';
import { createOpaqueToken, hashToken, timingSafeEqualStr } from '../utils/crypto.js';
import { addMinutes } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { emit } from '../utils/logger.js';
import { issueTokens } from './auth.controller.js';

export const GOOGLE_STATE_COOKIE = 'miticketing_google_state';

export function isGoogleConfigured(config = env) {
  if (
    !config.googleAuthEnabled ||
    !config.googleClientId ||
    !config.googleClientSecret ||
    !config.googleRedirectUri
  ) {
    return false;
  }
  try {
    const redirect = new URL(config.googleRedirectUri);
    const frontend = new URL(config.frontendUrl || config.canonicalUrl);
    const local = config.environment === 'development' || config.environment === 'test';
    const expectedPath = `${config.apiV1Prefix}/auth/google/callback`;
    const validSchemeHost = (u) =>
      Boolean(u.hostname) &&
      (u.protocol === 'https:' ||
        (local &&
          u.protocol === 'http:' &&
          (u.hostname === 'localhost' || u.hostname === '127.0.0.1')));

    return (
      redirect.pathname === expectedPath &&
      (frontend.pathname === '' || frontend.pathname === '/') &&
      validSchemeHost(redirect) &&
      validSchemeHost(frontend) &&
      !redirect.search &&
      !redirect.hash &&
      !redirect.username &&
      !frontend.search &&
      !frontend.hash &&
      !frontend.username
    );
  } catch {
    return false;
  }
}

function requireGoogleConfig(config) {
  if (!isGoogleConfigured(config)) {
    throw new HttpError(503, 'Google sign-in is not configured. Use email and password.');
  }
}

function finishRedirect(res, config, values) {
  const baseUrl = (config.frontendUrl || config.canonicalUrl).replace(/\/+$/, '');
  const hash = new URLSearchParams(values).toString();
  res.clearCookie(GOOGLE_STATE_COOKIE, { path: `${config.apiV1Prefix}/auth/google` });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  return res.redirect(303, `${baseUrl}/auth/google/return#${hash}`);
}

export async function googleConfig(req, res) {
  const config = req.app?.locals?.env || env;
  return res.status(200).json({ enabled: Boolean(isGoogleConfigured(config)) });
}

export async function googleStart(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const googleIdentity = req.app?.locals?.googleIdentity || defaultGoogleIdentity;
  requireGoogleConfig(config);

  const handoffChallenge = req.validatedQuery.handoff_challenge;
  const now = new Date();
  const state = createOpaqueToken();
  const browser = createOpaqueToken();
  const nonce = createOpaqueToken();

  await db.transaction(async (conn) => {
    await conn.execute(`DELETE FROM google_auth_flows WHERE expires_at < ?`, [now]);
    await conn.execute(
      `INSERT INTO google_auth_flows
         (id, state_hash, browser_hash, nonce_hash, handoff_challenge, expires_at, link_failures, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      [
        crypto.randomUUID(),
        hashToken(state),
        hashToken(browser),
        hashToken(nonce),
        handoffChallenge,
        addMinutes(now, 10),
        now,
        now,
      ]
    );
  });

  const verifier = googleIdentity.pkceVerifier(state, config.secretKey);
  const codeChallenge = googleIdentity.challenge(verifier);
  const params = new URLSearchParams({
    client_id: config.googleClientId,
    redirect_uri: config.googleRedirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });

  res.cookie(GOOGLE_STATE_COOKIE, browser, {
    maxAge: 600 * 1000,
    httpOnly: true,
    sameSite: 'lax',
    secure: String(config.googleRedirectUri).startsWith('https://'),
    path: `${config.apiV1Prefix}/auth/google`,
  });
  res.setHeader('Cache-Control', 'no-store');
  return res.redirect(303, `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
}

export async function googleCallback(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const googleIdentity = req.app?.locals?.googleIdentity || defaultGoogleIdentity;

  if (!isGoogleConfigured(config)) {
    return finishRedirect(res, config, { error: 'unavailable' });
  }

  const state = String(req.query.state || '');
  const code = String(req.query.code || '');
  const error = String(req.query.error || '');

  if (state.length < 32 || state.length > 256) {
    return finishRedirect(res, config, { error: 'invalid_state' });
  }

  const now = new Date();
  const stateHash = hashToken(state);
  const flow = await db.queryOne(
    `SELECT * FROM google_auth_flows WHERE state_hash = ?`,
    [stateHash]
  );
  const browser = String(req.cookies?.[GOOGLE_STATE_COOKIE] || '');
  if (!flow || !browser || !timingSafeEqualStr(flow.browser_hash, hashToken(browser))) {
    return finishRedirect(res, config, { error: 'invalid_state' });
  }

  const claimed = await db.execute(
    `UPDATE google_auth_flows
     SET callback_at = ?, updated_at = ?
     WHERE id = ? AND callback_at IS NULL AND expires_at > ?`,
    [now, now, flow.id, now]
  );
  if (claimed.rowCount !== 1) {
    return finishRedirect(res, config, { error: 'invalid_state' });
  }

  if (error) {
    return finishRedirect(res, config, {
      error: error === 'access_denied' ? 'cancelled' : 'provider_denied',
    });
  }

  if (!code || code.length > 4096) {
    return finishRedirect(res, config, { error: 'provider_failure' });
  }

  let claims;
  try {
    claims = await googleIdentity.exchangeCode(code, state, flow.nonce_hash, config);
  } catch {
    emit('authentication_failure', { reason: 'google_verification_failed' }, config);
    return finishRedirect(res, config, { error: 'provider_failure' });
  }

  const grant = createOpaqueToken();
  const updatedAt = new Date();
  await db.execute(
    `UPDATE google_auth_flows
     SET provider_subject = ?,
         provider_email = ?,
         provider_name = ?,
         handoff_hash = ?,
         expires_at = ?,
         updated_at = ?
     WHERE id = ?`,
    [
      claims.sub,
      claims.email,
      claims.name,
      hashToken(grant),
      addMinutes(updatedAt, 2),
      updatedAt,
      flow.id,
    ]
  );

  return finishRedirect(res, config, { grant });
}

export async function googleComplete(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const googleIdentity = req.app?.locals?.googleIdentity || defaultGoogleIdentity;
  requireGoogleConfig(config);

  const { grant, verifier, password = null } = req.body;
  const grantHash = hashToken(grant);
  const now = new Date();

  let flowId = null;
  try {
    const result = await db.transaction(async (conn) => {
      const flow = await conn.queryOne(
        `SELECT * FROM google_auth_flows
         WHERE handoff_hash = ? AND consumed_at IS NULL AND expires_at > ?
         FOR UPDATE`,
        [grantHash, now]
      );

      if (
        !flow ||
        !flow.provider_subject ||
        Number(flow.link_failures) >= 5 ||
        !timingSafeEqualStr(flow.handoff_challenge, googleIdentity.challenge(verifier))
      ) {
        throw new HttpError(400, 'Google sign-in expired or is invalid. Please start again.');
      }

      flowId = flow.id;
      const user = await googleIdentity.resolveIdentity(conn, flow, password);
      const profile = await conn.queryOne(
        `SELECT username, display_name FROM profiles WHERE user_id = ?`,
        [user.id]
      );

      const claimed = await conn.execute(
        `UPDATE google_auth_flows
         SET consumed_at = ?, updated_at = ?
         WHERE id = ? AND consumed_at IS NULL AND expires_at > ?`,
        [now, now, flow.id, now]
      );
      if (claimed.rowCount !== 1) {
        throw new HttpError(400, 'Google sign-in expired or is invalid. Please start again.');
      }

      const issued = await issueTokens(conn, user, profile, config);
      const { _sessionId, ...publicResponse } = issued;
      return publicResponse;
    });

    return res.status(200).json(result);
  } catch (err) {
    if (err instanceof HttpError) {
      if (flowId && password !== null && password !== undefined) {
        await db.execute(
          `UPDATE google_auth_flows SET link_failures = link_failures + 1, updated_at = ? WHERE id = ?`,
          [new Date(), flowId]
        );
      }
      emit('authentication_failure', { reason: 'google_link_or_status_rejected' }, config);
      throw err;
    }
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, googleIdentity.CONFLICT_MESSAGE);
    }
    throw err;
  }
}
