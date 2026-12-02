import crypto from 'node:crypto';

export function slugify(text, maxLength = 100) {
  const base = String(text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (base || 'item').slice(0, maxLength);
}

export function uniqueSlug(text, maxLength = 100) {
  const suffix = crypto.randomBytes(3).toString('hex');
  const maxBase = Math.max(1, maxLength - suffix.length - 1);
  return `${slugify(text, maxBase)}-${suffix}`;
}

export function escapeLike(term) {
  return String(term || '')
    .replace(/!/g, '!!')
    .replace(/%/g, '!%')
    .replace(/_/g, '!_');
}
