import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from '../config/env.js';

export const requestContext = new AsyncLocalStorage();

export const SENSITIVE_KEYS = new Set([
  'authorization',
  'cookie',
  'password',
  'password_hash',
  'refresh_token',
  'secret',
  'secret_key',
  'token',
  'id_token',
  'access_token',
  'new_password',
  'client_secret',
  'code',
  'grant',
  'verifier',
]);

const LOG_LEVELS = {
  DEBUG: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
  CRITICAL: 50,
};

export function getRequestId() {
  return requestContext.getStore()?.requestId || '-';
}

export function runWithRequestId(requestId, fn) {
  return requestContext.run({ requestId }, fn);
}

export function redactUrl(url) {
  if (typeof url !== 'string') return url;
  const redactedTransfers = url.replace(
    /(\/tickets\/transfers\/)[^/?#]+/gi,
    '$1[REDACTED]'
  );
  if (redactedTransfers.includes('/auth/') && redactedTransfers.includes('?')) {
    return `${redactedTransfers.split('?')[0]}?[REDACTED]`;
  }
  return redactedTransfers;
}

export function redact(value, key = null) {
  if (key && SENSITIVE_KEYS.has(String(key).toLowerCase())) {
    return '[REDACTED]';
  }
  if (typeof value === 'string') {
    return redactUrl(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const result = {};
    for (const [k, v] of Object.entries(value)) {
      result[k] = redact(v, k);
    }
    return result;
  }
  return value;
}

function shouldLog(level, configuredLevel = env.logLevel) {
  const target = LOG_LEVELS[String(level).toUpperCase()] ?? LOG_LEVELS.INFO;
  const threshold = LOG_LEVELS[String(configuredLevel).toUpperCase()] ?? LOG_LEVELS.INFO;
  return target >= threshold;
}

export function formatLogRecord(level, loggerName, message, extra = {}) {
  const payload = {
    timestamp: new Date().toISOString(),
    level: String(level).toUpperCase(),
    logger: loggerName,
    request_id: getRequestId(),
    message: redact(message),
    ...redact(extra),
  };
  return JSON.stringify(payload);
}

export function log(level, loggerName, message, extra = {}, config = env) {
  if (!shouldLog(level, config.logLevel)) return;
  const line = formatLogRecord(level, loggerName, message, extra);
  if (level === 'ERROR' || level === 'CRITICAL') {
    process.stderr.write(line + '\n');
  } else {
    process.stdout.write(line + '\n');
  }
}

function deliverMetrics(payload, config = env) {
  if (!config.metricsEndpoint) return;
  const headers = { 'Content-Type': 'application/json' };
  if (config.monitoringApiToken) {
    headers.Authorization = `Bearer ${config.monitoringApiToken}`;
  }
  fetch(config.metricsEndpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(redact(payload)),
    signal: AbortSignal.timeout(3000),
  })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    })
    .catch((err) => {
      log(
        'WARNING',
        'miticketing.monitoring',
        {
          event: 'monitoring_delivery_failed',
          request_id: getRequestId(),
          exception_type: err?.name || 'Error',
        },
        {},
        config
      );
    });
}

export function emit(event, fields = {}, config = env) {
  const payload = {
    event,
    request_id: getRequestId(),
    ...fields,
  };
  log('INFO', 'miticketing.monitoring', payload, {}, config);
  deliverMetrics(payload, config);
}

export function captureException(err, fields = {}, config = env) {
  const payload = {
    event: 'exception',
    request_id: getRequestId(),
    exception_type: err?.name || 'Error',
    ...fields,
  };
  log('ERROR', 'miticketing.monitoring', payload, {}, config);
  try {
    deliverMetrics(payload, config);
  } catch {
    log('WARNING', 'miticketing.monitoring', { event: 'monitoring_delivery_failed' }, {}, config);
  }
}
