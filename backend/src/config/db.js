import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { DatabaseSync } from 'node:sqlite';
import { env } from '../config/env.js';
import { toMySqlDatetime } from '../utils/datetime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sqlDir = path.resolve(__dirname, '..', '..', 'sql');

class AsyncMutex {
  constructor() {
    this._queue = [];
    this._locked = false;
  }

  async runExclusive(fn) {
    await this._acquire();
    try {
      return await fn();
    } finally {
      this._release();
    }
  }

  _acquire() {
    if (!this._locked) {
      this._locked = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this._queue.push(resolve);
    });
  }

  _release() {
    if (this._queue.length > 0) {
      const next = this._queue.shift();
      next();
    } else {
      this._locked = false;
    }
  }
}

export function stripSqliteLockClauses(sql) {
  return String(sql).replace(
    /\bFOR\s+(?:UPDATE|SHARE)(?:\s+(?:NOWAIT|SKIP\s+LOCKED))?\b|\bLOCK\s+IN\s+SHARE\s+MODE\b/gi,
    ''
  );
}

function normalizeParam(value, client) {
  if (value === undefined) return null;
  if (value === null) return null;
  if (value instanceof Date) {
    return client === 'mysql' ? toMySqlDatetime(value) : value.toISOString();
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return value;
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return value;
}

function normalizeParams(params, client) {
  if (!Array.isArray(params)) return [];
  return params.map((param) => normalizeParam(param, client));
}

function normalizeRow(row) {
  if (!row || typeof row !== 'object') return row;
  return { ...row };
}

export function parseJsonColumn(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export function isUniqueConstraintError(err) {
  if (!err) return false;
  if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) return true;
  if (err.code === 'ERR_SQLITE_ERROR') {
    const msg = String(err.message || '');
    return msg.includes('UNIQUE constraint failed') || msg.includes('PRIMARY KEY constraint failed');
  }
  return (
    err.errcode === 2067 ||
    err.errcode === 1555 ||
    String(err.message || '').includes('UNIQUE constraint failed')
  );
}

export function isForeignKeyError(err) {
  if (!err) return false;
  if (err.code === 'ER_NO_REFERENCED_ROW_2' || err.code === 'ER_ROW_IS_REFERENCED_2') return true;
  return (
    err.errcode === 787 ||
    String(err.message || '').includes('FOREIGN KEY constraint failed')
  );
}

function validateSavepointName(name) {
  const safe = String(name || 'sp').replace(/[^a-zA-Z0-9_]/g, '_');
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(safe)) {
    throw new Error(`Invalid savepoint name: ${name}`);
  }
  return safe;
}

function resolveSqlitePath(config) {
  if (config.sqlitePath) return config.sqlitePath;
  const rawUrl = config.databaseUrl || '';
  if (rawUrl === 'sqlite:///:memory:' || rawUrl === ':memory:') {
    return ':memory:';
  }
  if (rawUrl.startsWith('sqlite:///')) {
    return rawUrl.slice('sqlite:///'.length);
  }
  if (rawUrl.startsWith('sqlite://')) {
    return rawUrl.slice('sqlite://'.length);
  }
  return './miticketing.db';
}

function resolveMysqlSsl(parsedUrl, config) {
  let sslEnabled = Boolean(config.mysqlSsl || config.mysqlSslCa);
  let rejectUnauthorized = config.mysqlSslRejectUnauthorized !== false;

  if (parsedUrl) {
    const rawSsl = parsedUrl.searchParams.get('ssl');
    const rawMode =
      parsedUrl.searchParams.get('ssl-mode') ||
      parsedUrl.searchParams.get('sslmode') ||
      parsedUrl.searchParams.get('sslaccept');

    if (rawSsl !== null) {
      const trimmed = rawSsl.trim();
      const lower = trimmed.toLowerCase();
      if (['false', '0', 'off', 'no', 'disabled'].includes(lower)) {
        sslEnabled = false;
      } else if (trimmed.startsWith('{')) {
        sslEnabled = true;
        try {
          const parsedJson = JSON.parse(trimmed);
          if (typeof parsedJson.rejectUnauthorized === 'boolean') {
            rejectUnauthorized = parsedJson.rejectUnauthorized;
          }
        } catch {
          // keep default rejectUnauthorized
        }
      } else {
        sslEnabled = true;
      }
    }

    if (rawMode !== null) {
      const upper = rawMode.trim().toUpperCase();
      if (upper === 'DISABLED' || upper === 'DISABLE') {
        sslEnabled = false;
      } else {
        sslEnabled = true;
        if (upper === 'ACCEPT_INVALID_CERTS') {
          rejectUnauthorized = false;
        }
      }
    }
  }

  if (!sslEnabled) return undefined;
  const sslOptions = { rejectUnauthorized };
  if (config.mysqlSslCa) {
    sslOptions.ca = config.mysqlSslCa;
  }
  return sslOptions;
}

export function parseMysqlConfig(config) {
  if (config.databaseUrl && (config.databaseUrl.startsWith('mysql://') || config.databaseUrl.startsWith('mysql2://'))) {
    const parsed = new URL(config.databaseUrl);
    const ssl = resolveMysqlSsl(parsed, config);
    return {
      host: parsed.hostname || config.mysqlHost,
      port: parsed.port ? Number(parsed.port) : config.mysqlPort,
      user: decodeURIComponent(parsed.username || config.mysqlUser),
      password: decodeURIComponent(parsed.password || config.mysqlPassword),
      database: parsed.pathname ? parsed.pathname.replace(/^\//, '') : config.mysqlDatabase,
      ...(ssl ? { ssl } : {}),
    };
  }
  const ssl = resolveMysqlSsl(null, config);
  return {
    host: config.mysqlHost,
    port: config.mysqlPort,
    user: config.mysqlUser,
    password: config.mysqlPassword,
    database: config.mysqlDatabase,
    ...(ssl ? { ssl } : {}),
  };
}

export function splitSqlStatements(sqlText) {
  // Strip single-line -- comments and split on semicolons outside string literals
  const lines = String(sqlText)
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('--'));
  const cleaned = lines.join('\n');
  const statements = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    const prev = i > 0 ? cleaned[i - 1] : '';
    if (ch === "'" && !inDoubleQuote && prev !== '\\') {
      if (inSingleQuote && cleaned[i + 1] === "'") {
        current += "''";
        i += 1;
        continue;
      }
      inSingleQuote = !inSingleQuote;
    } else if (ch === '"' && !inSingleQuote && prev !== '\\') {
      inDoubleQuote = !inDoubleQuote;
    } else if (ch === ';' && !inSingleQuote && !inDoubleQuote) {
      const stmt = current.trim();
      if (stmt) statements.push(stmt);
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function createSqliteAdapter(config) {
  const dbPath = resolveSqlitePath(config);
  if (dbPath !== ':memory:') {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, { recursive: true });
  }
  const nativeDb = new DatabaseSync(dbPath);
  nativeDb.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    nativeDb.exec('PRAGMA journal_mode = WAL;');
  }
  nativeDb.exec('PRAGMA busy_timeout = 5000;');

  const mutex = new AsyncMutex();

  function runRawQuery(sql, params = []) {
    const normalizedSql = stripSqliteLockClauses(sql);
    const stmt = nativeDb.prepare(normalizedSql);
    const bound = normalizeParams(params, 'sqlite');
    const rows = stmt.all(...bound);
    return rows.map(normalizeRow);
  }

  function runRawExecute(sql, params = []) {
    const normalizedSql = stripSqliteLockClauses(sql);
    const stmt = nativeDb.prepare(normalizedSql);
    const bound = normalizeParams(params, 'sqlite');
    const result = stmt.run(...bound);
    return {
      rowCount: Number(result.changes ?? 0),
    };
  }

  function makeConnection() {
    const conn = {
      client: 'sqlite',
      isSqlite: true,
      isMySql: false,
      async query(sql, params = []) {
        return runRawQuery(sql, params);
      },
      async queryOne(sql, params = []) {
        const rows = runRawQuery(sql, params);
        return rows.length > 0 ? rows[0] : null;
      },
      async execute(sql, params = []) {
        return runRawExecute(sql, params);
      },
      async savepoint(name, fn) {
        const safeName = validateSavepointName(name);
        nativeDb.exec(`SAVEPOINT ${safeName}`);
        try {
          const result = await fn(conn);
          nativeDb.exec(`RELEASE SAVEPOINT ${safeName}`);
          return result;
        } catch (err) {
          try {
            nativeDb.exec(`ROLLBACK TO SAVEPOINT ${safeName}`);
            nativeDb.exec(`RELEASE SAVEPOINT ${safeName}`);
          } catch {
            // preserve original error if savepoint was already invalidated
          }
          throw err;
        }
      },
    };
    return conn;
  }

  return {
    client: 'sqlite',
    isSqlite: true,
    isMySql: false,
    dbPath,
    async query(sql, params = []) {
      return mutex.runExclusive(async () => runRawQuery(sql, params));
    },
    async queryOne(sql, params = []) {
      return mutex.runExclusive(async () => {
        const rows = runRawQuery(sql, params);
        return rows.length > 0 ? rows[0] : null;
      });
    },
    async execute(sql, params = []) {
      return mutex.runExclusive(async () => runRawExecute(sql, params));
    },
    async transaction(fn) {
      return mutex.runExclusive(async () => {
        nativeDb.exec('BEGIN IMMEDIATE');
        const conn = makeConnection();
        try {
          const result = await fn(conn);
          nativeDb.exec('COMMIT');
          return result;
        } catch (err) {
          try {
            nativeDb.exec('ROLLBACK');
          } catch {
            // ignore rollback error if already rolled back
          }
          throw err;
        }
      });
    },
    async savepoint(conn, name, fn) {
      return conn.savepoint(name, fn);
    },
    async execScript(sqlText) {
      return mutex.runExclusive(async () => {
        nativeDb.exec(sqlText);
      });
    },
    async applySchema({ seed = false } = {}) {
      const schemaSql = fs.readFileSync(path.join(sqlDir, 'schema.sqlite.sql'), 'utf8');
      await this.execScript(schemaSql);
      if (seed) {
        const seedSql = fs.readFileSync(path.join(sqlDir, 'seed.sqlite.sql'), 'utf8');
        await this.execScript(seedSql);
      }
    },
    async close() {
      nativeDb.close();
    },
  };
}

function createMysqlAdapter(config) {
  const mysqlConf = parseMysqlConfig(config);
  const pool = mysql.createPool({
    host: mysqlConf.host,
    port: mysqlConf.port,
    user: mysqlConf.user,
    password: mysqlConf.password,
    database: mysqlConf.database,
    ...(mysqlConf.ssl ? { ssl: mysqlConf.ssl } : {}),
    waitForConnections: true,
    connectionLimit: config.connectionLimit || 10,
    maxPreparedStatements: config.maxPreparedStatements || 256,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    timezone: 'Z',
    decimalNumbers: false,
    multipleStatements: false,
  });

  function makeConnection(poolConn) {
    const conn = {
      client: 'mysql',
      isSqlite: false,
      isMySql: true,
      async query(sql, params = []) {
        const [rows] = await poolConn.query(sql, normalizeParams(params, 'mysql'));
        return Array.isArray(rows) ? rows.map(normalizeRow) : [];
      },
      async queryOne(sql, params = []) {
        const [rows] = await poolConn.query(sql, normalizeParams(params, 'mysql'));
        return Array.isArray(rows) && rows.length > 0 ? normalizeRow(rows[0]) : null;
      },
      async execute(sql, params = []) {
        const [result] = await poolConn.execute(sql, normalizeParams(params, 'mysql'));
        return {
          rowCount: Number(result?.affectedRows ?? 0),
        };
      },
      async savepoint(name, fn) {
        const safeName = validateSavepointName(name);
        await poolConn.query(`SAVEPOINT ${safeName}`);
        try {
          const result = await fn(conn);
          await poolConn.query(`RELEASE SAVEPOINT ${safeName}`);
          return result;
        } catch (err) {
          try {
            await poolConn.query(`ROLLBACK TO SAVEPOINT ${safeName}`);
            await poolConn.query(`RELEASE SAVEPOINT ${safeName}`);
          } catch {
            // preserve original error (e.g. ER_LOCK_DEADLOCK implicitly ends transaction)
          }
          throw err;
        }
      },
    };
    return conn;
  }

  return {
    client: 'mysql',
    isSqlite: false,
    isMySql: true,
    async query(sql, params = []) {
      const [rows] = await pool.query(sql, normalizeParams(params, 'mysql'));
      return Array.isArray(rows) ? rows.map(normalizeRow) : [];
    },
    async queryOne(sql, params = []) {
      const [rows] = await pool.query(sql, normalizeParams(params, 'mysql'));
      return Array.isArray(rows) && rows.length > 0 ? normalizeRow(rows[0]) : null;
    },
    async execute(sql, params = []) {
      const [result] = await pool.execute(sql, normalizeParams(params, 'mysql'));
      return {
        rowCount: Number(result?.affectedRows ?? 0),
      };
    },
    async transaction(fn) {
      const poolConn = await pool.getConnection();
      let begun = false;
      try {
        await poolConn.beginTransaction();
        begun = true;
        const conn = makeConnection(poolConn);
        const result = await fn(conn);
        await poolConn.commit();
        return result;
      } catch (err) {
        if (begun) {
          try {
            await poolConn.rollback();
          } catch {
            // ignore rollback error
          }
        }
        throw err;
      } finally {
        poolConn.release();
      }
    },
    async savepoint(conn, name, fn) {
      return conn.savepoint(name, fn);
    },
    async execScript(sqlText) {
      const statements = splitSqlStatements(sqlText);
      const poolConn = await pool.getConnection();
      try {
        for (const stmt of statements) {
          await poolConn.query(stmt);
        }
      } finally {
        poolConn.release();
      }
    },
    async applySchema({ seed = false } = {}) {
      const schemaSql = fs.readFileSync(path.join(sqlDir, 'schema.mysql.sql'), 'utf8');
      await this.execScript(schemaSql);
      if (seed) {
        const seedSql = fs.readFileSync(path.join(sqlDir, 'seed.mysql.sql'), 'utf8');
        await this.execScript(seedSql);
      }
    },
    async close() {
      await pool.end();
    },
  };
}

export function createDatabase(options = {}) {
  const merged = { ...env, ...options };
  const client = (options.client || merged.dbClient || 'sqlite').toLowerCase();
  if (client === 'mysql') {
    return createMysqlAdapter(merged);
  }
  return createSqliteAdapter(merged);
}

let defaultDb = null;

export function getDb() {
  if (!defaultDb) {
    defaultDb = createDatabase();
  }
  return defaultDb;
}

export async function closeDb() {
  if (defaultDb) {
    await defaultDb.close();
    defaultDb = null;
  }
}

export default getDb;
