import crypto from 'node:crypto';
import { z } from 'zod';

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 50;

// System, platform, and impersonation handles blocked on public registration.
const RESERVED_USERNAMES = new Set([
  'abuse',
  'admin',
  'administrator',
  'anonymous',
  'api',
  'auth',
  'billing',
  'dashboard',
  'help',
  'helpdesk',
  'hostmaster',
  'login',
  'logout',
  'microcbt',
  'miticketing',
  'mod',
  'moderator',
  'no-reply',
  'no_reply',
  'noreply',
  'null',
  'official',
  'ops-admin',
  'ops_admin',
  'opsadmin',
  'paystack',
  'platform',
  'postmaster',
  'register',
  'root',
  'security',
  'settings',
  'super-admin',
  'super_admin',
  'superadmin',
  'support',
  'sysadmin',
  'system',
  'tickeven',
  'tickvendor',
  'undefined',
  'webhook',
  'webhooks',
  'webmaster',
]);

// Unambiguous severe profanity/slurs matched anywhere inside the collapsed username.
const SUBSTRING_SENSITIVE_WORDS = [
  'asshole',
  'bastard',
  'bitch',
  'blowjob',
  'bullshit',
  'cocksucker',
  'cunt',
  'dickhead',
  'faggot',
  'fuck',
  'hitler',
  'motherfucker',
  'nazi',
  'nigga',
  'nigger',
  'pedophile',
  'phishing',
  'porn',
  'pussy',
  'rapist',
  'shit',
  'slut',
  'terrorist',
  'whore',
];

// Sensitive words matched on token boundaries (split on _ / - / digit boundaries)
// to avoid false positives on names like Hassan, Bassey, Dickson, or Sussex.
const TOKEN_SENSITIVE_WORDS = new Set([
  'anal',
  'anus',
  'ass',
  'boobs',
  'cock',
  'cum',
  'dick',
  'dildo',
  'fag',
  'fraud',
  'isis',
  'jerkoff',
  'kike',
  'kill',
  'murder',
  'nude',
  'nudes',
  'penis',
  'prick',
  'rape',
  'retard',
  'scam',
  'scammer',
  'sex',
  'sexy',
  'suicidal',
  'suicide',
  'tit',
  'tits',
  'twat',
  'vagina',
  'wank',
  'wanker',
  'xxx',
]);

function normalizeLeetspeak(value) {
  return value
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't')
    .replace(/8/g, 'b');
}

export function checkSensitiveUsername(rawUsername) {
  const lower = String(rawUsername || '').trim().toLowerCase();
  if (!lower) return null;

  const collapsed = lower.replace(/[_-]+/g, '');
  if (RESERVED_USERNAMES.has(lower) || RESERVED_USERNAMES.has(collapsed)) {
    return 'This username is reserved. Please choose another username.';
  }

  // Block platform impersonation combinations such as miticketing_official, admin_microcbt, etc.
  const segments = lower.split(/[_-]+/).filter(Boolean);
  const hasBrand = segments.some((s) =>
    ['miticketing', 'microcbt', 'tickvendor', 'tickeven'].includes(s)
  );
  const hasAuthority = segments.some((s) =>
    ['admin', 'administrator', 'official', 'support', 'security', 'staff', 'system', 'ops'].includes(s)
  );
  if (hasBrand && hasAuthority) {
    return 'This username is reserved. Please choose another username.';
  }

  const leetCollapsed = normalizeLeetspeak(collapsed);
  for (const word of SUBSTRING_SENSITIVE_WORDS) {
    if (collapsed.includes(word) || leetCollapsed.includes(word)) {
      return 'This username contains a sensitive or restricted word. Please choose another username.';
    }
  }

  // Token-boundary check: split on separators and strip leading/trailing digits per token
  for (const seg of segments) {
    const alphaOnly = seg.replace(/^\d+|\d+$/g, '');
    if (
      TOKEN_SENSITIVE_WORDS.has(seg) ||
      (alphaOnly && TOKEN_SENSITIVE_WORDS.has(alphaOnly))
    ) {
      return 'This username contains a sensitive or restricted word. Please choose another username.';
    }
  }

  return null;
}

export function getUsernameValidationError(rawValue) {
  if (typeof rawValue !== 'string') {
    return 'Username is required.';
  }
  const trimmed = rawValue.trim();
  if (trimmed.length < USERNAME_MIN_LENGTH) {
    return `Username must be at least ${USERNAME_MIN_LENGTH} characters long.`;
  }
  if (trimmed.length > USERNAME_MAX_LENGTH) {
    return `Username must be ${USERNAME_MAX_LENGTH} characters or fewer.`;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    return 'Username can only contain letters, numbers, underscores (_), and hyphens (-). Spaces and special characters are not allowed.';
  }
  if (!/^[A-Za-z0-9]/.test(trimmed)) {
    return 'Username must start with a letter or number.';
  }
  const sensitiveError = checkSensitiveUsername(trimmed);
  if (sensitiveError) {
    return sensitiveError;
  }
  return null;
}

export const usernameSchema = z
  .string({ required_error: 'Username is required.', invalid_type_error: 'Username must be text.' })
  .trim()
  .superRefine((val, ctx) => {
    const error = getUsernameValidationError(val);
    if (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: error,
      });
    }
  })
  .transform((v) => v.toLowerCase());

function sanitizeAlphaNumericToken(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function extractEmailFirstNameBase(email, fallbackDisplayName = '') {
  const localPart = String(email || '')
    .trim()
    .toLowerCase()
    .split('@')[0]
    .split('+')[0];

  const rawTokens = localPart
    .split(/[^a-z0-9]+/)
    .map(sanitizeAlphaNumericToken)
    .filter(Boolean);

  let candidate = rawTokens[0] || '';
  if (candidate.length < USERNAME_MIN_LENGTH && rawTokens.length > 1) {
    candidate = rawTokens.join('');
  }

  // Reserve 3 characters for a 3-digit collision suffix within the 50-char limit.
  candidate = candidate.slice(0, USERNAME_MAX_LENGTH - 3);

  if (!candidate || checkSensitiveUsername(candidate)) {
    const nameToken = sanitizeAlphaNumericToken(String(fallbackDisplayName || '').trim().split(/\s+/)[0]).slice(
      0,
      USERNAME_MAX_LENGTH - 3
    );
    if (nameToken.length >= USERNAME_MIN_LENGTH && !checkSensitiveUsername(nameToken)) {
      candidate = nameToken;
    } else {
      candidate = 'member';
    }
  }

  return candidate;
}

export function randomThreeDigits() {
  return `${crypto.randomInt(0, 10)}${crypto.randomInt(0, 10)}${crypto.randomInt(0, 10)}`;
}

export async function generateGoogleUsername(conn, email, fallbackDisplayName = '') {
  const base = extractEmailFirstNameBase(email, fallbackDisplayName);

  // Use the email's first name directly if it meets minimum length, passes validation, and is unused.
  if (base.length >= USERNAME_MIN_LENGTH && !getUsernameValidationError(base)) {
    const existing = await conn.queryOne(
      `SELECT id FROM profiles WHERE LOWER(username) = ?`,
      [base]
    );
    if (!existing) {
      return base;
    }
  }

  // Already exists (or shorter than 3 chars): append 3 random numbers between 0 and 9.
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const candidate = `${base}${randomThreeDigits()}`;
    if (getUsernameValidationError(candidate)) {
      continue;
    }
    const existing = await conn.queryOne(
      `SELECT id FROM profiles WHERE LOWER(username) = ?`,
      [candidate]
    );
    if (!existing) {
      return candidate;
    }
  }

  // Extreme collision fallback (>25 taken 3-digit suffixes for the same base)
  const fallbackSuffix = `${randomThreeDigits()}${randomThreeDigits()}`;
  return `${base.slice(0, USERNAME_MAX_LENGTH - 6)}${fallbackSuffix}`;
}
