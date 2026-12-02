import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export const ALGORITHM = 'HS256';

export class InvalidTokenError extends Error {
  constructor(message = 'Invalid or expired access token') {
    super(message);
    this.name = 'InvalidTokenError';
  }
}

export function validatePasswordStrength(password) {
  if (typeof password !== 'string' || password.length < 12) {
    throw new Error('Password must contain at least 12 characters');
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    throw new Error('Password must not exceed 72 UTF-8 bytes');
  }
}

export async function hashPassword(password, rounds = env.bcryptRounds) {
  validatePasswordStrength(password);
  return bcrypt.hash(password, rounds);
}

export function hashPasswordSync(password, rounds = env.bcryptRounds) {
  validatePasswordStrength(password);
  return bcrypt.hashSync(password, rounds);
}

export async function verifyPassword(password, passwordHash) {
  if (typeof password !== 'string' || !passwordHash || Buffer.byteLength(password, 'utf8') > 72) {
    return false;
  }
  try {
    return await bcrypt.compare(password, passwordHash);
  } catch {
    return false;
  }
}

export function verifyPasswordSync(password, passwordHash) {
  if (typeof password !== 'string' || !passwordHash || Buffer.byteLength(password, 'utf8') > 72) {
    return false;
  }
  try {
    return bcrypt.compareSync(password, passwordHash);
  } catch {
    return false;
  }
}

export function createAccessToken(
  userId,
  role,
  {
    sessionId = null,
    secretKey = env.secretKey,
    expiresInMinutes = env.accessTokenExpireMinutes,
    environment = env.environment,
  } = {}
) {
  const payload = {
    sub: String(userId),
    role,
    type: 'access',
  };
  if (sessionId !== null && sessionId !== undefined) {
    payload.sid = String(sessionId);
  } else if (environment === 'production' || environment === 'staging') {
    throw new Error('Deployed access tokens require a revocable session');
  }
  return jwt.sign(payload, secretKey, {
    algorithm: ALGORITHM,
    expiresIn: expiresInMinutes * 60,
  });
}

export function decodeAccessToken(token, { secretKey = env.secretKey } = {}) {
  let payload;
  try {
    payload = jwt.verify(token, secretKey, { algorithms: [ALGORITHM] });
  } catch (err) {
    throw new InvalidTokenError('Invalid or expired access token', { cause: err });
  }
  if (!payload || typeof payload !== 'object' || payload.type !== 'access' || !payload.sub) {
    throw new InvalidTokenError('Invalid access token claims');
  }
  return payload;
}

export function createOpaqueToken(byteLength = 48) {
  return crypto.randomBytes(byteLength).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

export function hmacSha256Hex(secret, message) {
  return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

export function timingSafeEqualStr(a, b) {
  const strA = String(a ?? '');
  const strB = String(b ?? '');
  const bufA = Buffer.from(strA, 'utf8');
  const bufB = Buffer.from(strB, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}
