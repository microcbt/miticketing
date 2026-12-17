import crypto from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { isUniqueConstraintError } from '../config/db.js';
import { env } from '../config/env.js';
import { verifyPassword } from '../utils/crypto.js';
import { HttpError } from '../utils/http.js';
import { generateGoogleUsername } from '../utils/username.js';
import { audit } from './audit.service.js';

export const SUSPENDED_MESSAGE =
  'Your account is suspended. Contact platform support for assistance.';
export const CONFLICT_MESSAGE =
  "We couldn't safely connect this Google account. Sign in using your existing method or contact support.";

export function challenge(value) {
  return crypto
    .createHash('sha256')
    .update(String(value), 'utf8')
    .digest('base64url');
}

export function pkceVerifier(state, secretKey = env.secretKey) {
  return crypto
    .createHmac('sha256', secretKey)
    .update(`google-pkce:${state}`, 'utf8')
    .digest('base64url');
}

export async function verifyIdentity(encodedIdToken, nonceHash, config = env) {
  const client = new OAuth2Client(config.googleClientId);
  const ticket = await client.verifyIdToken({
    idToken: encodedIdToken,
    audience: config.googleClientId,
  });
  const claims = ticket.getPayload();
  if (!claims) {
    throw new Error('Invalid Google identity claims');
  }

  const sub = claims.sub;
  const emailVerified = claims.email_verified === true;
  const nonce = String(claims.nonce || '');
  const expectedNonceHash = crypto.createHash('sha256').update(nonce, 'utf8').digest('hex');
  const azp = claims.azp ?? config.googleClientId;

  const nonceBufA = Buffer.from(expectedNonceHash, 'utf8');
  const nonceBufB = Buffer.from(String(nonceHash || ''), 'utf8');
  const nonceMatches =
    nonceBufA.length === nonceBufB.length && crypto.timingSafeEqual(nonceBufA, nonceBufB);

  if (
    typeof sub !== 'string' ||
    sub.length < 1 ||
    sub.length > 255 ||
    !emailVerified ||
    !nonceMatches ||
    azp !== config.googleClientId
  ) {
    throw new Error('Invalid Google identity claims');
  }

  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!email || !email.includes('@')) {
    throw new Error('Invalid Google identity email');
  }

  return {
    sub,
    email,
    name: String(claims.name || 'Member').slice(0, 120),
  };
}

export async function exchangeCode(code, state, nonceHash, config = env) {
  const params = new URLSearchParams({
    code,
    client_id: config.googleClientId,
    client_secret: config.googleClientSecret,
    redirect_uri: config.googleRedirectUri,
    grant_type: 'authorization_code',
    code_verifier: pkceVerifier(state, config.secretKey),
  });

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error('Google exchange failed');
  }
  const payload = await response.json();
  if (!payload || typeof payload.id_token !== 'string') {
    throw new Error('Google exchange missing id_token');
  }
  return verifyIdentity(payload.id_token, nonceHash, config);
}

export async function resolveIdentity(conn, flow, password = null) {
  const existingIdentity = await conn.queryOne(
    `SELECT id, user_id
     FROM external_identities
     WHERE provider = 'google' AND provider_subject = ?`,
    [flow.provider_subject]
  );

  if (existingIdentity) {
    const user = await conn.queryOne(
      `SELECT id, email, password_hash, role, is_active, email_verified_at
       FROM users
       WHERE id = ?
       FOR UPDATE`,
      [existingIdentity.user_id]
    );
    if (!user || !user.is_active) {
      throw new HttpError(403, SUSPENDED_MESSAGE);
    }
    const now = new Date();
    await conn.execute(
      `UPDATE external_identities SET provider_email = ?, updated_at = ? WHERE id = ?`,
      [flow.provider_email, now, existingIdentity.id]
    );
    return user;
  }

  const matches = await conn.query(
    `SELECT id, email, password_hash, role, is_active, email_verified_at
     FROM users
     WHERE LOWER(email) = ?
     FOR UPDATE`,
    [String(flow.provider_email || '').toLowerCase()]
  );

  if (matches.length > 1) {
    throw new HttpError(409, CONFLICT_MESSAGE);
  }

  let user = matches.length === 1 ? matches[0] : null;
  const now = new Date();

  if (user) {
    const otherGoogle = await conn.queryOne(
      `SELECT id FROM external_identities WHERE user_id = ? AND provider = 'google'`,
      [user.id]
    );
    if (otherGoogle) {
      throw new HttpError(409, CONFLICT_MESSAGE);
    }
    if (!user.password_hash) {
      throw new HttpError(409, CONFLICT_MESSAGE);
    }
    if (password === null || password === undefined) {
      throw new HttpError(409, 'Confirm your existing MiTicketing password to link Google.');
    }
    const valid = await verifyPassword(password, user.password_hash);
    if (!valid) {
      throw new HttpError(401, 'Unable to confirm account ownership.');
    }
    if (!user.is_active) {
      throw new HttpError(403, SUSPENDED_MESSAGE);
    }
  } else {
    const userId = crypto.randomUUID();
    const profileId = crypto.randomUUID();
    const displayName = (flow.provider_name || 'Member').slice(0, 120);

    await conn.execute(
      `INSERT INTO users (id, email, password_hash, role, is_active, email_verified_at, created_at, updated_at)
       VALUES (?, ?, NULL, 'participant', 1, ?, ?, ?)`,
      [userId, flow.provider_email, now, now, now]
    );

    let insertedProfile = false;
    for (let attempt = 0; attempt < 5 && !insertedProfile; attempt += 1) {
      const username = await generateGoogleUsername(conn, flow.provider_email, flow.provider_name);
      try {
        await conn.savepoint(`sp_google_profile_${attempt}`, async (spConn) => {
          await spConn.execute(
            `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
             VALUES (?, ?, ?, ?, '[]', '[]', 'public', ?, ?)`,
            [profileId, userId, username, displayName, now, now]
          );
        });
        insertedProfile = true;
      } catch (err) {
        if (!isUniqueConstraintError(err) || attempt === 4) {
          throw err;
        }
      }
    }

    user = await conn.queryOne(
      `SELECT id, email, password_hash, role, is_active, email_verified_at FROM users WHERE id = ?`,
      [userId]
    );
  }

  if (!user.email_verified_at) {
    await conn.execute(
      `UPDATE users SET email_verified_at = ?, updated_at = ? WHERE id = ?`,
      [now, now, user.id]
    );
    user.email_verified_at = now;
  }

  await conn.execute(
    `INSERT INTO external_identities
       (id, user_id, provider, provider_subject, provider_email, created_at, updated_at)
     VALUES (?, ?, 'google', ?, ?, ?, ?)`,
    [crypto.randomUUID(), user.id, flow.provider_subject, flow.provider_email, now, now]
  );

  await audit(conn, {
    actorId: user.id,
    action: 'auth.external_identity_linked',
    targetType: 'user',
    targetId: user.id,
    metadata: { provider: 'google' },
  });

  return user;
}
