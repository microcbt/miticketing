export function toMinorUnits(value) {
  if (value === null || value === undefined || value === '') return 0n;
  const str = String(value).trim();
  const negative = str.startsWith('-');
  const clean = negative ? str.slice(1) : str;
  const [wholePart = '0', fracPart = ''] = clean.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const minor = BigInt(wholePart || '0') * 100n + BigInt(paddedFrac);
  return negative ? -minor : minor;
}

export function fromMinorUnits(minor) {
  const value = typeof minor === 'bigint' ? minor : BigInt(minor);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

export function formatDecimal(value, decimals = 2) {
  if (value === null || value === undefined) return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return '0.00';
  return num.toFixed(decimals);
}

export function addDecimal(a, b) {
  return fromMinorUnits(toMinorUnits(a) + toMinorUnits(b));
}

export function multiplyDecimal(value, count) {
  return fromMinorUnits(toMinorUnits(value) * BigInt(count));
}

export function compareDecimal(a, b) {
  const ma = toMinorUnits(a);
  const mb = toMinorUnits(b);
  if (ma < mb) return -1;
  if (ma > mb) return 1;
  return 0;
}

export function toDecimalNumber(value) {
  if (value === null || value === undefined) return null;
  return Number(formatDecimal(value, 2));
}
