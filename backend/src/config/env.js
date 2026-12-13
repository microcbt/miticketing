import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');

dotenv.config({ path: path.join(repoRoot, '.env'), quiet: true });
dotenv.config({ quiet: true });

function parseBool(value, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  const norm = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(norm)) return true;
  if (['0', 'false', 'no', 'off'].includes(norm)) return false;
  return defaultValue;
}

function parseIntBounded(value, defaultValue, min, max, name) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const parsed = Number.parseInt(String(value), 10);
  if (Number.isNaN(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

export function parseCorsOrigins(value) {
  const defaultOrigins = [
    'http://localhost:3000',
    'http://localhost:5173',
    'https://tickvendor.com',
    'https://www.tickvendor.com',
  ];
  if (value === undefined || value === null || String(value).trim() === '') {
    return defaultOrigins;
  }
  let items;
  if (Array.isArray(value)) {
    items = value;
  } else {
    const text = String(value).trim();
    if (text.startsWith('[')) {
      items = JSON.parse(text);
    } else {
      items = text.split(',');
    }
  }
  return items
    .map((origin) => String(origin).trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function resolveDbClient(raw, environment) {
  const explicit = raw.DB_CLIENT ? String(raw.DB_CLIENT).trim().toLowerCase() : '';
  if (explicit === 'mysql' || explicit === 'sqlite') {
    return explicit;
  }
  const dbUrl = raw.DATABASE_URL ? String(raw.DATABASE_URL).trim() : '';
  if (dbUrl.startsWith('mysql://') || dbUrl.startsWith('mysql2://')) {
    return 'mysql';
  }
  if (dbUrl.startsWith('sqlite')) {
    return 'sqlite';
  }
  if (raw.MYSQL_HOST && environment !== 'test') {
    return 'mysql';
  }
  if (environment === 'test' || raw.NODE_ENV === 'test') {
    return 'sqlite';
  }
  return 'sqlite';
}

export function loadEnv(overrides = {}) {
  const raw = { ...process.env, ...overrides };

  const validEnvs = new Set(['development', 'test', 'staging', 'production']);
  const defaultEnv = raw.NODE_ENV === 'test' ? 'test' : 'development';
  const environment = String(raw.ENVIRONMENT || defaultEnv).trim().toLowerCase();
  if (!validEnvs.has(environment)) {
    throw new Error(`Invalid ENVIRONMENT: ${environment}`);
  }

  const dbClient = resolveDbClient(raw, environment);
  const databaseUrl =
    raw.DATABASE_URL ||
    (dbClient === 'sqlite' ? 'sqlite:///./miticketing.db' : 'mysql://miticketing:@127.0.0.1:3306/miticketing');

  const config = {
    appName: raw.APP_NAME || 'MiTicketing',
    environment,
    debug: parseBool(raw.DEBUG, false),
    port: parseIntBounded(raw.PORT, 8000, 1, 65535, 'PORT'),
    apiV1Prefix: (raw.API_V1_PREFIX || '/api/v1').replace(/\/+$/, ''),
    canonicalUrl: raw.CANONICAL_URL || 'https://tickvendor.com',
    frontendUrl: raw.FRONTEND_URL ? String(raw.FRONTEND_URL).trim() : null,
    serveStaticFrontend: parseBool(raw.SERVE_STATIC_FRONTEND, false),

    dbClient,
    databaseUrl,
    databaseEcho: parseBool(raw.DATABASE_ECHO, false),
    mysqlHost: raw.MYSQL_HOST || '127.0.0.1',
    mysqlPort: parseIntBounded(raw.MYSQL_PORT, 3306, 1, 65535, 'MYSQL_PORT'),
    mysqlUser: raw.MYSQL_USER || 'miticketing',
    mysqlPassword: raw.MYSQL_PASSWORD || '',
    mysqlDatabase: raw.MYSQL_DATABASE || 'miticketing',
    mysqlSsl: parseBool(raw.MYSQL_SSL, false),
    mysqlSslRejectUnauthorized: parseBool(raw.MYSQL_SSL_REJECT_UNAUTHORIZED, true),
    mysqlSslCa: raw.MYSQL_SSL_CA ? String(raw.MYSQL_SSL_CA).replace(/\\n/g, '\n') : null,

    secretKey: raw.SECRET_KEY || 'miticketing-development-only-secret',
    accessTokenExpireMinutes: parseIntBounded(
      raw.ACCESS_TOKEN_EXPIRE_MINUTES,
      30,
      5,
      1440,
      'ACCESS_TOKEN_EXPIRE_MINUTES'
    ),
    refreshTokenExpireDays: parseIntBounded(
      raw.REFRESH_TOKEN_EXPIRE_DAYS,
      7,
      1,
      90,
      'REFRESH_TOKEN_EXPIRE_DAYS'
    ),
    googleAuthEnabled: parseBool(raw.GOOGLE_AUTH_ENABLED, false),
    googleClientId: raw.GOOGLE_CLIENT_ID || null,
    googleClientSecret: raw.GOOGLE_CLIENT_SECRET || null,
    googleRedirectUri: raw.GOOGLE_REDIRECT_URI || null,

    bcryptRounds: parseIntBounded(raw.BCRYPT_ROUNDS, 12, 12, 16, 'BCRYPT_ROUNDS'),

    logLevel: String(raw.LOG_LEVEL || 'INFO').toUpperCase(),
    corsOrigins: parseCorsOrigins(raw.CORS_ORIGINS),

    paymentProvider: String(raw.PAYMENT_PROVIDER || 'paystack').toLowerCase(),
    paystackSecretKey: raw.PAYSTACK_SECRET_KEY || null,
    paystackWebhookSecret: raw.PAYSTACK_WEBHOOK_SECRET || null,
    flutterwaveSecretKey: raw.FLUTTERWAVE_SECRET_KEY || null,
    flutterwaveWebhookSecret: raw.FLUTTERWAVE_WEBHOOK_SECRET || null,
    stripeSecretKey: raw.STRIPE_SECRET_KEY || null,
    stripeWebhookSecret: raw.STRIPE_WEBHOOK_SECRET || null,

    emailProvider: String(raw.EMAIL_PROVIDER || 'memory').toLowerCase(),
    emailFromAddress: raw.EMAIL_FROM_ADDRESS || raw.SMTP_FROM_ADDRESS || null,
    brevoApiKey: raw.BREVO_API_KEY || null,
    resendApiKey: raw.RESEND_API_KEY || null,
    smtpHost: raw.SMTP_HOST || null,
    smtpPort: parseIntBounded(raw.SMTP_PORT, 587, 1, 65535, 'SMTP_PORT'),
    smtpUsername: raw.SMTP_USERNAME || null,
    smtpPassword: raw.SMTP_PASSWORD || null,
    smtpFromAddress: raw.SMTP_FROM_ADDRESS || null,

    pushProvider: String(raw.PUSH_PROVIDER || 'memory').toLowerCase(),
    pushEndpoint: raw.PUSH_ENDPOINT || null,
    pushApiToken: raw.PUSH_API_TOKEN || null,

    redisUrl: raw.REDIS_URL || null,
    distributedRateLimitEnabled: parseBool(raw.DISTRIBUTED_RATE_LIMIT_ENABLED, false),

    storageProvider: String(raw.STORAGE_PROVIDER || 'local').toLowerCase(),
    storageLocalRoot: raw.STORAGE_LOCAL_ROOT || 'uploads',
    storageBucket: raw.STORAGE_BUCKET || null,
    storageRegion: raw.STORAGE_REGION || null,
    storageEndpoint: raw.STORAGE_ENDPOINT || null,
    storageAccessKey: raw.STORAGE_ACCESS_KEY || null,
    storageSecretKey: raw.STORAGE_SECRET_KEY || null,
    storageSignedUrlTtlSeconds: parseIntBounded(
      raw.STORAGE_SIGNED_URL_TTL_SECONDS,
      900,
      60,
      86400,
      'STORAGE_SIGNED_URL_TTL_SECONDS'
    ),

    metricsEndpoint: raw.METRICS_ENDPOINT || null,
    monitoringApiToken: raw.MONITORING_API_TOKEN || null,
    notificationWorkerBatchSize: parseIntBounded(
      raw.NOTIFICATION_WORKER_BATCH_SIZE,
      100,
      1,
      1000,
      'NOTIFICATION_WORKER_BATCH_SIZE'
    ),
  };

  validateDeployedConfig(config);
  return config;
}

export function validateDeployedConfig(config) {
  if (config.environment !== 'staging' && config.environment !== 'production') {
    return;
  }
  const secret = config.secretKey || '';
  if (secret.length < 32 || secret.includes('development') || secret.includes('change-me')) {
    throw new Error('SECRET_KEY must be a strong deployment secret');
  }
  if (config.debug) {
    throw new Error('DEBUG must be disabled outside development and test');
  }
  if (config.dbClient === 'sqlite' || String(config.databaseUrl).startsWith('sqlite')) {
    throw new Error('SQLite is not allowed for staging or production');
  }
  for (const [name, url] of [
    ['CANONICAL_URL', config.canonicalUrl],
    ['FRONTEND_URL', config.frontendUrl],
  ]) {
    if (url !== null && url !== undefined && !String(url).startsWith('https://')) {
      throw new Error(`${name} must use HTTPS outside development and test`);
    }
  }
  if (config.storageProvider !== 's3') {
    throw new Error('S3 object storage is required outside development and test');
  }
  if (!config.storageBucket) {
    throw new Error('STORAGE_BUCKET is required for S3 storage');
  }
  if (!config.distributedRateLimitEnabled || !config.redisUrl) {
    throw new Error('Distributed Redis rate limiting is required outside development and test');
  }
  if (config.paymentProvider === 'test') {
    throw new Error('The test payment provider is forbidden in staging and production');
  }
  const supportedEmailProviders = new Set(['memory', 'smtp', 'brevo', 'resend']);
  if (!supportedEmailProviders.has(config.emailProvider)) {
    throw new Error(`Unsupported EMAIL_PROVIDER: ${config.emailProvider}`);
  }
  if (config.emailProvider === 'memory') {
    throw new Error('A real email delivery provider is required in staging and production');
  }
  if (config.paymentProvider === 'paystack' && !config.paystackSecretKey) {
    throw new Error('PAYSTACK_SECRET_KEY is required for deployed Paystack');
  }
  if (config.paymentProvider === 'flutterwave' && !config.flutterwaveSecretKey) {
    throw new Error('FLUTTERWAVE_SECRET_KEY is required for deployed Flutterwave');
  }
  if (config.paymentProvider === 'stripe' && !config.stripeSecretKey) {
    throw new Error('STRIPE_SECRET_KEY is required for deployed Stripe');
  }
  if (config.emailProvider === 'smtp' && (!config.smtpHost || !config.smtpFromAddress)) {
    throw new Error('SMTP_HOST and SMTP_FROM_ADDRESS are required for SMTP');
  }
  if (
    config.emailProvider === 'brevo' &&
    (!config.brevoApiKey || !(config.emailFromAddress || config.smtpFromAddress))
  ) {
    throw new Error('BREVO_API_KEY and EMAIL_FROM_ADDRESS (or SMTP_FROM_ADDRESS) are required for Brevo');
  }
  if (
    config.emailProvider === 'resend' &&
    (!config.resendApiKey || !(config.emailFromAddress || config.smtpFromAddress))
  ) {
    throw new Error('RESEND_API_KEY and EMAIL_FROM_ADDRESS (or SMTP_FROM_ADDRESS) are required for Resend');
  }
  if (config.pushProvider === 'http' && !config.pushEndpoint) {
    throw new Error('PUSH_ENDPOINT is required for HTTP push');
  }
}

export const env = loadEnv();
export default env;
