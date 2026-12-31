'use strict';

/**
 * ============================================================
 * AirIsDrop — config/db.js
 * Phase 2: PostgreSQL Migration Bridge (Permanent Fix)
 * ============================================================
 * 
 * CRITICAL: Check for PostgreSQL FIRST.
 * - If DATABASE_URL is PostgreSQL OR USE_POSTGRES=true → export db-postgres ONLY
 * - If NOT PostgreSQL → initialize MySQL (legacy fallback)
 * - MySQL code ONLY runs if PostgreSQL not detected
 * ============================================================
 */

// DETECT PostgreSQL FIRST (before any other code)
// Check multiple PostgreSQL indicators: DATABASE_URL prefix, PGHOST, SUPABASE_DB_URL, USE_POSTGRES
function isPostgresqlMode() {
  // Explicit flag
  if (process.env.USE_POSTGRES === 'true') return true;
  
  // DATABASE_URL prefix check (handles postgres://, postgresql://, with/without whitespace)
  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://')) return true;
  
  // Supabase-specific env vars
  if (process.env.SUPABASE_DB_URL || process.env.PGHOST || process.env.PGUSER) return true;
  
  return false;
}

const isPostgresql = isPostgresqlMode();

if (isPostgresql) {
  // PostgreSQL mode: export db-postgres, skip ALL MySQL code
  console.log('[db.js] PostgreSQL mode active — delegating to db-postgres.js');
  module.exports = require('./db-postgres');
} else {
  // MySQL mode: delegate to original MySQL implementation
  console.log('[db.js] MySQL mode — initializing MySQL pool');
  
  // Import the original MySQL db.js implementation
  // (This file would be the full MySQL code from before)
  const mysql = require('mysql2/promise');
  const { resolveDbSslConfig } = require('./dbSsl');

  // ── Env helpers ──
  function sanitizeEnvValue(raw) {
    if (typeof raw !== 'string') return raw;
    let trimmed = raw.trim();
    if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
      trimmed = trimmed.slice(1, -1).trim();
    }
    return trimmed;
  }

  function getRequiredEnv(varName, description) {
    const value = sanitizeEnvValue(process.env[varName]);
    if (!value) {
      const error = new Error(`[db.js FATAL] Required environment variable missing: ${varName}\nDescription: ${description}\nThis is a security-critical configuration. Refusing to start database pool.`);
      console.error(error.message);
      throw error;
    }
    return value;
  }

  function getOptionalEnv(varName, defaultValue) {
    const value = sanitizeEnvValue(process.env[varName]);
    return value && value !== '' ? value : defaultValue;
  }

  // ── Validation ──
  console.log('[db.js] Validating environment configuration...');

  const DB_SOCKET_PATH = getOptionalEnv('DB_SOCKET_PATH', null);
  const dbSslConfig = resolveDbSslConfig(process.env);

  try {
    const isProd = getOptionalEnv('NODE_ENV', 'development') === 'production';
    const masterHost = (!DB_SOCKET_PATH && isProd)
      ? getRequiredEnv('DB_HOST', 'MySQL server hostname (e.g. AWS RDS or Aiven endpoint)')
      : getOptionalEnv('DB_HOST', '127.0.0.1');
    const masterPort = parseInt(getOptionalEnv('DB_PORT', '3306'), 10);
    const masterUser = (!DB_SOCKET_PATH && isProd)
      ? getRequiredEnv('DB_USER', 'MySQL database username')
      : getOptionalEnv('DB_USER', 'root');
    const masterPassword = getRequiredEnv('DB_PASSWORD', 'Master database password');
    const database = getOptionalEnv('DB_NAME', 'airisdrop');

    console.info('[db.js] Environment validation PASSED');
    console.log(`[db] Master Pool: ${masterUser}@${masterHost}:${masterPort}/${database}`);

    // ── Create pool ──
    const baseConfig = DB_SOCKET_PATH
      ? { socketPath: DB_SOCKET_PATH, user: masterUser, password: masterPassword, database }
      : {
          host: masterHost,
          port: masterPort,
          user: masterUser,
          password: masterPassword,
          database,
          ...(dbSslConfig.enabled && dbSslConfig.ssl ? { ssl: dbSslConfig.ssl } : {}),
        };

    const pool = mysql.createPool({
      ...baseConfig,
      waitForConnections: true,
      connectionLimit: 200,
      queueLimit: 0,
      enableKeepAlive: true,
      keepAliveInitialDelay: 45000,
      multipleStatements: false,
      connectTimeout: 5000,
    });

    // ── Query function ──
    async function query(sql, params = []) {
      return await pool.query(sql, params);
    }

    async function withTransaction(fn) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const result = await fn(conn);
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback().catch(() => {});
        throw err;
      } finally {
        conn.release();
      }
    }

    async function getConnection() {
      return await pool.getConnection();
    }

    function getStatus() {
      return { status: 'mysql', pool_size: 200, timestamp: new Date().toISOString() };
    }

    async function healthCheck() {
      try {
        const conn = await pool.getConnection();
        await conn.ping();
        await conn.release();
        return { mysql: { healthy: true } };
      } catch (err) {
        return { mysql: { healthy: false, error: err.message } };
      }
    }

    async function closeConnections() {
      await pool.end();
    }

    module.exports = {
      query,
      execute: query,
      withTransaction,
      getConnection,
      getStatus,
      healthCheck,
      closeConnections,
      _masterPool: pool,
    };

  } catch (err) {
    console.error('[db.js FATAL]', err.message);
    process.exit(1);
  }
}
