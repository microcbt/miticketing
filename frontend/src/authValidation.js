export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_BYTES = 72;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 50;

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

  for (const seg of segments) {
    const alphaOnly = seg.replace(/^\d+|\d+$/g, '');
    if (TOKEN_SENSITIVE_WORDS.has(seg) || (alphaOnly && TOKEN_SENSITIVE_WORDS.has(alphaOnly))) {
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
  return checkSensitiveUsername(trimmed);
}

export function getPasswordValidationError(rawValue) {
  if (typeof rawValue !== 'string' || rawValue.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`;
  }
  if (new TextEncoder().encode(rawValue).length > PASSWORD_MAX_BYTES) {
    return `Password must not exceed ${PASSWORD_MAX_BYTES} UTF-8 bytes.`;
  }
  return null;
}

export function extractAuthErrorMessage(status, data, fallback = 'Unable to complete request.') {
  if (status === 401) {
    return typeof data?.detail === 'string' && data.detail
      ? data.detail
      : 'Invalid email or password.';
  }
  if (typeof data?.detail === 'string' && data.detail.trim()) {
    return data.detail;
  }
  const firstIssue = Array.isArray(data?.error?.details) ? data.error.details[0] : null;
  if (typeof firstIssue?.msg === 'string' && firstIssue.msg.trim()) {
    return firstIssue.msg;
  }
  if (typeof data?.error?.message === 'string' && data.error.message.trim()) {
    return data.error.message;
  }
  if (status === 409) {
    return 'Email or username is already registered.';
  }
  if (status === 503) {
    return 'Verification email could not be sent. Please try again.';
  }
  return fallback;
}
