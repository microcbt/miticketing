import crypto from 'node:crypto';
import { getDb, isUniqueConstraintError } from '../config/db.js';
import { env } from '../config/env.js';
import { getEmailSender } from '../integrations/notifications/index.js';
import { loginAttemptLimiter as defaultLoginLimiter } from '../middleware/rateLimit.middleware.js';
import { audit } from '../services/audit.service.js';
import {
  createAccessToken,
  createOpaqueToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from '../utils/crypto.js';
import { addDays, addHours, addMinutes } from '../utils/datetime.js';
import { getClientIp, HttpError } from '../utils/http.js';
import { captureException, emit } from '../utils/logger.js';

function logEmailDeliveryError(operation, err, config) {
  captureException(
    err,
    {
      operation,
      email_provider: config.emailProvider,
      error_code: err?.code || null,
      response_code: err?.responseCode || null,
      command: err?.command || null,
    },
    config
  );
}

export function serializeUser(user, profile) {
  return {
    id: String(user.id),
    email: user.email,
    role: user.role,
    username: profile ? profile.username : user.username,
    display_name: profile ? profile.display_name : user.display_name,
    is_email_verified: Boolean(user.email_verified_at),
  };
}

export async function issueTokens(conn, user, profile, config = env) {
  const now = new Date();
  const refreshToken = createOpaqueToken();
  const sessionId = crypto.randomUUID();
  const expiresAt = addDays(now, config.refreshTokenExpireDays);

  await conn.execute(
    `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sessionId, user.id, hashToken(refreshToken), expiresAt, now, now]
  );

  const accessToken = createAccessToken(user.id, user.role, {
    sessionId,
    secretKey: config.secretKey,
    expiresInMinutes: config.accessTokenExpireMinutes,
    environment: config.environment,
  });

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'bearer',
    user: serializeUser(user, profile),
    _sessionId: sessionId,
  };
}

async function createOneTimeToken(conn, userId, purpose, hours) {
  const now = new Date();
  const token = createOpaqueToken();
  await conn.execute(
    `INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [crypto.randomUUID(), userId, purpose, hashToken(token), addHours(now, hours), now, now]
  );
  return token;
}

export async function register(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const emailSender = req.app?.locals?.emailSender || getEmailSender(config);
  const { email, password, username, display_name: displayName } = req.body;

  const passwordHash = await hashPassword(password, config.bcryptRounds);
  const userId = crypto.randomUUID();
  const profileId = crypto.randomUUID();
  const now = new Date();

  const tokenPayload = await db.transaction(async (conn) => {
    const existingEmail = await conn.queryOne(
      `SELECT id FROM users WHERE LOWER(email) = ?`,
      [email]
    );
    if (existingEmail) {
      throw new HttpError(409, 'This email address is already registered. Try signing in instead.');
    }

    const existingUsername = await conn.queryOne(
      `SELECT id FROM profiles WHERE LOWER(username) = ?`,
      [username]
    );
    if (existingUsername) {
      throw new HttpError(409, 'This username is already in use. Please choose another username.');
    }

    try {
      await conn.execute(
        `INSERT INTO users (id, email, password_hash, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'participant', 1, ?, ?)`,
        [userId, email, passwordHash, now, now]
      );
      await conn.execute(
        `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
         VALUES (?, ?, ?, ?, '[]', '[]', 'public', ?, ?)`,
        [profileId, userId, username, displayName, now, now]
      );
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        const msg = String(err?.message || '').toLowerCase();
        if (msg.includes('username') || msg.includes('profiles')) {
          throw new HttpError(
            409,
            'This username is already in use. Please choose another username.'
          );
        }
        if (msg.includes('email') || msg.includes('users')) {
          throw new HttpError(
            409,
            'This email address is already registered. Try signing in instead.'
          );
        }
        throw new HttpError(409, 'Email or username is already registered.');
      }
      throw err;
    }

    const verificationToken = await createOneTimeToken(conn, userId, 'email_verification', 24);
    const user = { id: userId, email, role: 'participant', email_verified_at: null };
    const profile = { username, display_name: displayName };
    const issued = await issueTokens(conn, user, profile, config);

    try {
      await emailSender.sendToken(email, 'Verify your MiTicketing email', verificationToken);
    } catch (err) {
      logEmailDeliveryError('auth.register.verification_email', err, config);
      throw new HttpError(503, 'Verification email could not be sent; account was not created');
    }

    const { _sessionId, ...publicResponse } = issued;
    return publicResponse;
  });

  return res.status(201).json(tokenPayload);
}

export async function login(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const limiter = req.app?.locals?.loginAttemptLimiter || defaultLoginLimiter;
  const { email, password } = req.body;

  const host = getClientIp(req);
  const attemptKey = `${host}:${email.toLowerCase()}`;
  await limiter.check(attemptKey);

  const row = await db.queryOne(
    `SELECT u.id, u.email, u.password_hash, u.role, u.is_active, u.email_verified_at,
            p.username, p.display_name
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.email = ?`,
    [email]
  );

  const valid = row && (await verifyPassword(password, row.password_hash));
  if (!row || !valid) {
    await limiter.recordFailure(attemptKey);
    emit('authentication_failure', { reason: 'invalid_credentials' }, config);
    throw new HttpError(401, 'Invalid email or password');
  }

  if (!row.is_active) {
    await limiter.recordFailure(attemptKey);
    emit('authentication_failure', { reason: 'account_suspended' }, config);
    throw new HttpError(
      403,
      'Your account is suspended. Contact platform support for assistance.'
    );
  }

  await limiter.recordSuccess(attemptKey);

  const response = await db.transaction(async (conn) => {
    const issued = await issueTokens(conn, row, row, config);
    const { _sessionId, ...publicResponse } = issued;
    return publicResponse;
  });

  return res.status(200).json(response);
}

export async function verifyEmail(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { token } = req.body;
  const tokenHash = hashToken(token);
  const now = new Date();

  await db.transaction(async (conn) => {
    const authToken = await conn.queryOne(
      `SELECT id, user_id
       FROM auth_tokens
       WHERE token_hash = ?
         AND purpose = 'email_verification'
         AND consumed_at IS NULL
         AND expires_at > ?`,
      [tokenHash, now]
    );
    if (!authToken) {
      throw new HttpError(400, 'Invalid or expired verification token');
    }

    const claimed = await conn.execute(
      `UPDATE auth_tokens
       SET consumed_at = ?, updated_at = ?
       WHERE id = ? AND consumed_at IS NULL AND expires_at > ?`,
      [now, now, authToken.id, now]
    );
    if (claimed.rowCount !== 1) {
      throw new HttpError(400, 'Invalid or expired verification token');
    }

    await conn.execute(
      `UPDATE users SET email_verified_at = ?, updated_at = ? WHERE id = ?`,
      [now, now, authToken.user_id]
    );
  });

  return res.status(204).send();
}

export async function resendVerification(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const emailSender = req.app?.locals?.emailSender || getEmailSender(config);
  const { email } = req.body;
  const message = 'If the account exists and needs verification, instructions were sent.';

  const user = await db.queryOne(
    `SELECT id, email, is_active, email_verified_at FROM users WHERE email = ?`,
    [email]
  );
  if (!user || !user.is_active || user.email_verified_at !== null) {
    return res.status(202).json({ message });
  }

  await db.transaction(async (conn) => {
    const token = await createOneTimeToken(conn, user.id, 'email_verification', 24);
    try {
      await emailSender.sendToken(user.email, 'Verify your MiTicketing email', token);
    } catch (err) {
      logEmailDeliveryError('auth.resend_verification.verification_email', err, config);
      throw new HttpError(503, 'Verification email could not be sent');
    }
  });

  return res.status(202).json({ message });
}

export async function refresh(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const { refresh_token: refreshToken } = req.body;
  const tokenHash = hashToken(refreshToken);
  const now = new Date();

  const response = await db.transaction(async (conn) => {
    const session = await conn.queryOne(
      `SELECT id, user_id
       FROM auth_sessions
       WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
      [tokenHash, now]
    );
    if (!session) {
      throw new HttpError(401, 'Invalid or expired refresh token');
    }

    const user = await conn.queryOne(
      `SELECT u.id, u.email, u.role, u.is_active, u.email_verified_at,
              p.username, p.display_name
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.id = ?
       FOR UPDATE`,
      [session.user_id]
    );
    if (!user || !user.is_active) {
      throw new HttpError(401, 'User is unavailable');
    }

    const claimed = await conn.execute(
      `UPDATE auth_sessions
       SET revoked_at = ?, updated_at = ?
       WHERE id = ? AND revoked_at IS NULL AND expires_at > ?`,
      [now, now, session.id, now]
    );
    if (claimed.rowCount !== 1) {
      throw new HttpError(401, 'Invalid or expired refresh token');
    }

    const issued = await issueTokens(conn, user, user, config);
    await conn.execute(
      `UPDATE auth_sessions SET replaced_by_id = ?, updated_at = ? WHERE id = ?`,
      [issued._sessionId, now, session.id]
    );

    const { _sessionId, ...publicResponse } = issued;
    return publicResponse;
  });

  return res.status(200).json(response);
}

export async function logout(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { refresh_token: refreshToken } = req.body;
  const now = new Date();

  await db.execute(
    `UPDATE auth_sessions
     SET revoked_at = ?, updated_at = ?
     WHERE token_hash = ? AND revoked_at IS NULL`,
    [now, now, hashToken(refreshToken)]
  );

  return res.status(204).send();
}

export async function requestPasswordReset(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const emailSender = req.app?.locals?.emailSender || getEmailSender(config);
  const email = String(req.body.email || '').trim().toLowerCase();
  const message =
    "If an account exists for that email, we'll send password reset instructions.";

  try {
    await db.transaction(async (conn) => {
      const user = await conn.queryOne(
        `SELECT id, email, is_active FROM users WHERE email = ? FOR UPDATE`,
        [email]
      );
      if (!user || !user.is_active) {
        return;
      }
      const now = new Date();
      const recent = await conn.queryOne(
        `SELECT id FROM auth_tokens
         WHERE user_id = ? AND purpose = 'password_reset' AND created_at > ?`,
        [user.id, addMinutes(now, -1)]
      );
      if (recent) {
        return;
      }
      const token = await createOneTimeToken(conn, user.id, 'password_reset', 1);
      await emailSender.sendToken(user.email, 'Reset your MiTicketing password', token);
    });
  } catch {
    emit('password_reset_delivery_failed', {}, config);
  }

  return res.status(202).json({ message });
}

export async function confirmPasswordReset(req, res) {
  const db = req.app?.locals?.db || getDb();
  const config = req.app?.locals?.env || env;
  const { token, new_password: newPassword } = req.body;
  const tokenHash = hashToken(token);
  const now = new Date();
  const newPasswordHash = await hashPassword(newPassword, config.bcryptRounds);

  await db.transaction(async (conn) => {
    const authToken = await conn.queryOne(
      `SELECT id, user_id
       FROM auth_tokens
       WHERE token_hash = ?
         AND purpose = 'password_reset'
         AND consumed_at IS NULL
         AND expires_at > ?`,
      [tokenHash, now]
    );
    if (!authToken) {
      throw new HttpError(400, 'This password reset link is invalid or has expired.');
    }

    const user = await conn.queryOne(
      `SELECT id FROM users WHERE id = ? FOR UPDATE`,
      [authToken.user_id]
    );
    if (!user) {
      throw new HttpError(400, 'This password reset link is invalid or has expired.');
    }

    const claimed = await conn.execute(
      `UPDATE auth_tokens
       SET consumed_at = ?, updated_at = ?
       WHERE id = ? AND consumed_at IS NULL AND expires_at > ?`,
      [now, now, authToken.id, now]
    );
    if (claimed.rowCount !== 1) {
      throw new HttpError(400, 'This password reset link is invalid or has expired.');
    }

    await conn.execute(
      `UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`,
      [newPasswordHash, now, user.id]
    );
    await conn.execute(
      `UPDATE auth_tokens
       SET consumed_at = ?, updated_at = ?
       WHERE user_id = ? AND purpose = 'password_reset' AND consumed_at IS NULL`,
      [now, now, user.id]
    );
    await conn.execute(
      `UPDATE auth_sessions
       SET revoked_at = ?, updated_at = ?
       WHERE user_id = ? AND revoked_at IS NULL`,
      [now, now, user.id]
    );
    await audit(conn, {
      actorId: user.id,
      action: 'auth.password_reset_completed',
      targetType: 'user',
      targetId: user.id,
      metadata: { refresh_sessions_revoked: true },
    });
  });

  return res.status(204).send();
}

export async function me(req, res) {
  return res.status(200).json(serializeUser(req.user, req.user.profile));
}
