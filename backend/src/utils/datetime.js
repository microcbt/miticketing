export function nowUtc() {
  return new Date();
}

export function parseUtcDate(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  const str = String(value).trim();
  if (!str) return null;
  // MySQL DATETIME(6) strings like "2026-12-01 12:30:00.000000" have no Z suffix
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(str)) {
    return new Date(str.replace(' ', 'T') + 'Z');
  }
  return new Date(str);
}

export function toIsoUtc(value) {
  const date = parseUtcDate(value);
  if (!date || Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function toMySqlDatetime(value) {
  const date = parseUtcDate(value);
  if (!date || Number.isNaN(date.getTime())) return null;
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  return iso.slice(0, 19).replace('T', ' ') + '.' + iso.slice(20, 23) + '000';
}

export function addSeconds(date, seconds) {
  return new Date(parseUtcDate(date).getTime() + seconds * 1000);
}

export function addMinutes(date, minutes) {
  return addSeconds(date, minutes * 60);
}

export function addHours(date, hours) {
  return addSeconds(date, hours * 3600);
}

export function addDays(date, days) {
  return addSeconds(date, days * 86400);
}
