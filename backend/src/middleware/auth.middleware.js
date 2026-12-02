import { env } from '../config/env.js';
import { getDb, parseJsonColumn } from '../config/db.js';
import { decodeAccessToken, InvalidTokenError } from '../utils/crypto.js';
import { toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';

export function extractBearerToken(req) {
  const authHeader = req.get('Authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  if (req.cookies?.access_token) {
    return String(req.cookies.access_token);
  }
  return null;
}

export async function authenticatedUser(db, token, config = env) {
  const payload = decodeAccessToken(token, { secretKey: config.secretKey });
  const userId = String(payload.sub || '');
  const sessionId = payload.sid ? String(payload.sid) : null;
  if (!userId) {
    throw new InvalidTokenError('Invalid access token claims');
  }

  if (!sessionId) {
    if (config.environment === 'production' || config.environment === 'staging') {
      return null;
    }
  } else {
    const sessionRow = await db.queryOne(
      `SELECT id
       FROM auth_sessions
       WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?`,
      [sessionId, userId, new Date()]
    );
    if (!sessionRow) {
      return null;
    }
  }

  const row = await db.queryOne(
    `SELECT u.id, u.email, u.role, u.is_active, u.email_verified_at, u.last_login_at,
            u.created_at, u.updated_at,
            p.id AS profile_id, p.username, p.display_name, p.photo_url, p.bio,
            p.location, p.interests, p.skills, p.visibility
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.id = ?`,
    [userId]
  );

  if (!row || !row.is_active) {
    return null;
  }

  return {
    id: row.id,
    email: row.email,
    role: row.role,
    is_active: Boolean(row.is_active),
    email_verified_at: toIsoUtc(row.email_verified_at),
    last_login_at: toIsoUtc(row.last_login_at),
    created_at: toIsoUtc(row.created_at),
    updated_at: toIsoUtc(row.updated_at),
    session_id: sessionId,
    username: row.username ?? null,
    display_name: row.display_name ?? null,
    profile: row.profile_id
      ? {
          id: row.profile_id,
          user_id: row.id,
          username: row.username,
          display_name: row.display_name,
          photo_url: row.photo_url ?? null,
          bio: row.bio ?? null,
          location: row.location ?? null,
          interests: parseJsonColumn(row.interests, []),
          skills: parseJsonColumn(row.skills, []),
          visibility: row.visibility,
        }
      : null,
  };
}

export async function requireAuth(req, _res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new HttpError(401, 'Not authenticated');
    }
    const db = req.app?.locals?.db || getDb();
    const config = req.app?.locals?.env || env;
    let user;
    try {
      user = await authenticatedUser(db, token, config);
    } catch (err) {
      if (err instanceof InvalidTokenError) {
        throw new HttpError(401, err.message);
      }
      throw err;
    }
    if (!user) {
      throw new HttpError(401, 'User is unavailable');
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export async function optionalAuth(req, _res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      req.user = null;
      return next();
    }
    const db = req.app?.locals?.db || getDb();
    const config = req.app?.locals?.env || env;
    try {
      req.user = await authenticatedUser(db, token, config);
    } catch (err) {
      if (err instanceof InvalidTokenError) {
        req.user = null;
      } else {
        throw err;
      }
    }
    return next();
  } catch (err) {
    return next(err);
  }
}
