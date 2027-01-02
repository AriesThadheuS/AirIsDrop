'use strict';

/**
 * ============================================================
 * AirIsDrop — config/db-postgres.js
 * Phase 2: Supabase PostgreSQL Migration
 * ============================================================
 *
 * Replaces MySQL connection logic with PostgreSQL via pg client.
 * Maintains API parity with db.js:
 *   - query(sql, params) -> Promise<{rows, fields}>
 *   - withTransaction(fn) -> Promise<result>
 *   - getConnection() -> Promise<PoolClient>
 *   - getStatus() -> object
 *   - healthCheck() -> object
 *
 * Key Differences from MySQL (db.js):
 *   1. Parameter syntax: ? → $1, $2, ... (positional)
 *   2. AUTO_INCREMENT → SERIAL or BIGSERIAL
 *   3. ENUM type handling (native PostgreSQL support)
 *   4. JSON column handling (JSONB is better)
 *   5. CURRENT_TIMESTAMP (same, but check timezone)
 *   6. No ON DUPLICATE KEY UPDATE (use ON CONFLICT instead)
 *   7. Connection via DATABASE_URL (Supabase)
 * ============================================================
 */

const { Pool, PoolClient } = require('pg');

// ─────────────────────────────────────────────────────────────────────────────
// ENVIRONMENT VALIDATION
// ─────────────────────────────────────────────────────────────────────────────

function sanitizeEnvValue(raw) {
  if (typeof raw !== 'string') return raw;
  let trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function getRequiredEnv(varName, description) {
  const value = sanitizeEnvValue(process.env[varName]);
  if (!value) {
    const error = new Error(
      `[db-postgres.js FATAL] Required environment variable missing: ${varName}\n` +
      `Description: ${description}\n` +
      `This is a security-critical configuration. Refusing to start database pool.`
    );
    console.error(error.message);
    throw error;
  }
  return value;
}

function getOptionalEnv(varName, defaultValue) {
  const value = sanitizeEnvValue(process.env[varName]);
  return value && value !== '' ? value : defaultValue;
}

console.log('[db-postgres.js] Validating PostgreSQL environment configuration...');

let databaseUrl;
let dbPoolMinSize, dbPoolMaxSize, dbPoolAcquireTimeout;
let dbIdleConnectionTimeout, dbKeepAliveInterval;

try {
  const isProd = getOptionalEnv('NODE_ENV', 'development') === 'production';

  // ── Supabase CONNECTION STRING ───────────────────────────────────────────
  // Format: postgresql://postgres:PASSWORD@db.PROJECT.supabase.co:5432/postgres
  // Or use DATABASE_URL env var directly
  if (process.env.DATABASE_URL) {
    databaseUrl = getRequiredEnv('DATABASE_URL', 'PostgreSQL connection string (Supabase)');
  } else if (isProd) {
    // In production, require DATABASE_URL to be explicitly set
    databaseUrl = getRequiredEnv('DATABASE_URL', 'PostgreSQL connection string (Supabase)');
  } else {
    // Dev: allow local PostgreSQL
    const dbHost = getOptionalEnv('DB_HOST', 'localhost');
    const dbPort = getOptionalEnv('DB_PORT', '5432');
    const dbUser = getOptionalEnv('DB_USER', 'postgres');
    const dbPassword = getOptionalEnv('DB_PASSWORD', 'postgres');
    const dbName = getOptionalEnv('DB_NAME', 'airisdrop');
    databaseUrl = `postgresql://${dbUser}:${dbPassword}@${dbHost}:${dbPort}/${dbName}`;
  }

  // ── Pool sizing configuration ────────────────────────────────────────────
  dbPoolMinSize = parseInt(getOptionalEnv('DB_POOL_MIN_SIZE', '10'), 10);
  dbPoolMaxSize = parseInt(getOptionalEnv('DB_POOL_MAX_SIZE', '20'), 10);  // pg default is 10, we use 20
  dbPoolAcquireTimeout = parseInt(getOptionalEnv('DB_POOL_ACQUIRE_TIMEOUT', '2000'), 10);
  dbIdleConnectionTimeout = parseInt(getOptionalEnv('DB_IDLE_CONNECTION_TIMEOUT', '30000'), 10);
  dbKeepAliveInterval = parseInt(getOptionalEnv('DB_KEEP_ALIVE_INTERVAL', '45000'), 10);

  // Validate pool sizing
  if (dbPoolMinSize < 1) {
    console.warn('[db-postgres.js] DB_POOL_MIN_SIZE too low (min 1), using 10');
    dbPoolMinSize = 10;
  }
  if (dbPoolMaxSize < dbPoolMinSize) {
    console.warn('[db-postgres.js] DB_POOL_MAX_SIZE < DB_POOL_MIN_SIZE, using min=10, max=20');
    dbPoolMinSize = 10;
    dbPoolMaxSize = 20;
  }

  console.info('[db-postgres.js] Environment validation PASSED');
  console.log('[db-postgres.js] PostgreSQL pool config: min=%d, max=%d, acquire_timeout=%dms, idle_timeout=%dms',
    dbPoolMinSize, dbPoolMaxSize, dbPoolAcquireTimeout, dbIdleConnectionTimeout);

} catch (err) {
  console.error('[db-postgres.js FATAL]', err.message);
  process.exit(1);
}

console.log(`[db-postgres] Connection: ${databaseUrl.split('@')[1] || databaseUrl.slice(0, 50)}...`);

// ─────────────────────────────────────────────────────────────────────────────
// SSL PARAMETER HANDLING
// ─────────────────────────────────────────────────────────────────────────────
// Supabase URLs include ?sslmode=require. pg v8.23.1 auto-converts this to 
// verify-full, which rejects self-signed certificate chains.
// Add uselibpqcompat=true to prevent auto-upgrade, or strip sslmode entirely.

let connectionStringForPool = databaseUrl;
if (connectionStringForPool.includes('?')) {
  // URL has query params already
  if (!connectionStringForPool.includes('uselibpqcompat=true')) {
    connectionStringForPool += '&uselibpqcompat=true';
  }
} else if (connectionStringForPool.includes('sslmode=')) {
  // sslmode is in the URL without ?
  connectionStringForPool += '?uselibpqcompat=true';
} else if (connectionStringForPool.includes('postgresql://') || connectionStringForPool.includes('postgres://')) {
  // No SSL params yet, but add uselibpqcompat=true as safety
  connectionStringForPool += '?uselibpqcompat=true';
}

console.log('[db-postgres.js] SSL handling: uselibpqcompat=true appended to prevent verify-full auto-upgrade');

// ─────────────────────────────────────────────────────────────────────────────
// CONNECTION POOL INITIALIZATION
// ─────────────────────────────────────────────────────────────────────────────

const pool = new Pool({
  connectionString: connectionStringForPool,
  min: dbPoolMinSize,
  max: dbPoolMaxSize,
  idleTimeoutMillis: dbIdleConnectionTimeout,
  connectionTimeoutMillis: dbPoolAcquireTimeout,
  query_timeout: undefined,
  reapIntervalMillis: 10000,
  // CRITICAL SSL FIX: pg v8.23.1 auto-converts sslmode=require to verify-full.
  // Even with ssl: {...} config, the connectionString URL params take precedence.
  // Solution: Pass ssl config that explicitly allows Supabase's self-signed chain
  // AND append uselibpqcompat=true to URL to prevent verify-full upgrade.
  ssl: {
    rejectUnauthorized: false,  // Allow Supabase self-signed chain
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// QUERY TIMEOUT GUARD (same as MySQL implementation)
// ─────────────────────────────────────────────────────────────────────────────

const QUERY_TIMEOUT_MS = parseInt(getOptionalEnv('DB_QUERY_TIMEOUT_MS', '8000'), 10);

function withQueryTimeout(promise, sql) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`[db-postgres] Query timeout after ${QUERY_TIMEOUT_MS}ms: ${sql.slice(0, 80)}`);
      err.code = 'QUERY_TIMEOUT';
      reject(err);
    }, QUERY_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ─────────────────────────────────────────────────────────────────────────────
// QUERY SYNTAX CONVERSION: MySQL → PostgreSQL
// ─────────────────────────────────────────────────────────────────────────────

function convertMySqlSyntax(sql) {
  if (!sql || typeof sql !== 'string') {
    throw new Error(`[db-postgres] Invalid SQL: ${sql}`);
  }

  let converted = sql;
  
  // Replace ? placeholders with $1, $2, $3, ... (pg requires numbered params)
  let paramIndex = 1;
  converted = converted.replace(/\?/g, () => `$${paramIndex++}`);
  
  // DATE_ADD(NOW(), INTERVAL X SECOND) → CURRENT_TIMESTAMP + INTERVAL 'X seconds'
  converted = converted.replace(
    /DATE_ADD\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+SECOND\s*\)/gi,
    (match, interval) => {
      return `(CURRENT_TIMESTAMP + INTERVAL '1 second' * ${interval})`;
    }
  );
  
  // DATE_SUB(NOW(), INTERVAL X SECOND) → CURRENT_TIMESTAMP - INTERVAL 'X seconds'
  // This handles both parameterized intervals: DATE_SUB(NOW(), INTERVAL $1 SECOND)
  // and literal intervals: DATE_SUB(NOW(), INTERVAL 60 SECOND)
  converted = converted.replace(
    /DATE_SUB\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+SECOND\s*\)/gi,
    (match, interval) => {
      return `(CURRENT_TIMESTAMP - INTERVAL '1 second' * ${interval})`;
    }
  );
  
  // DATE_ADD(NOW(), INTERVAL X MINUTE) → CURRENT_TIMESTAMP + INTERVAL 'X minutes'
  converted = converted.replace(
    /DATE_ADD\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+MINUTE\s*\)/gi,
    (match, interval) => {
      return `(CURRENT_TIMESTAMP + INTERVAL '1 minute' * ${interval})`;
    }
  );
  
  // DATE_SUB(NOW(), INTERVAL X MINUTE) → CURRENT_TIMESTAMP - INTERVAL 'X minutes'
  converted = converted.replace(
    /DATE_SUB\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+MINUTE\s*\)/gi,
    (match, interval) => {
      return `(CURRENT_TIMESTAMP - INTERVAL '1 minute' * ${interval})`;
    }
  );
  
  // DATE_ADD(NOW(), INTERVAL X HOUR) → CURRENT_TIMESTAMP + INTERVAL 'X hours'
  converted = converted.replace(
    /DATE_ADD\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+HOUR\s*\)/gi,
    (match, interval) => {
      return `(CURRENT_TIMESTAMP + INTERVAL '1 hour' * ${interval})`;
    }
  );
  
  // DATE_SUB(NOW(), INTERVAL X HOUR) → CURRENT_TIMESTAMP - INTERVAL 'X hours'
  converted = converted.replace(
    /DATE_SUB\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\$\d+|\d+)\s+HOUR\s*\)/gi,
    (match, interval) => {
      return `(CURRENT_TIMESTAMP - INTERVAL '1 hour' * ${interval})`;
    }
  );
  
  // INTERVAL N DAY → INTERVAL 'N days'
  converted = converted.replace(
    /INTERVAL\s+(\$\d+|\d+)\s+DAY/gi,
    (match, days) => {
      if (days.startsWith('$')) {
        // Parameterized: INTERVAL $1 DAY → (INTERVAL '1 day' * $1)
        return `(INTERVAL '1 day' * ${days})`;
      }
      // Literal: INTERVAL 30 DAY → INTERVAL '30 days'
      return `INTERVAL '${days} days'`;
    }
  );
  
  // INTERVAL N MINUTE → INTERVAL 'N minutes'
  converted = converted.replace(
    /INTERVAL\s+(\$\d+|\d+)\s+MINUTE/gi,
    (match, mins) => {
      if (mins.startsWith('$')) {
        return `(INTERVAL '1 minute' * ${mins})`;
      }
      return `INTERVAL '${mins} minutes'`;
    }
  );
  
  // INTERVAL N HOUR → INTERVAL 'N hours'
  converted = converted.replace(
    /INTERVAL\s+(\$\d+|\d+)\s+HOUR/gi,
    (match, hours) => {
      if (hours.startsWith('$')) {
        return `(INTERVAL '1 hour' * ${hours})`;
      }
      return `INTERVAL '${hours} hours'`;
    }
  );

  // P1-1 FIX: YEAR(expr) → EXTRACT(YEAR FROM expr)
  converted = converted.replace(
    /\bYEAR\s*\(\s*([^)]+?)\s*\)/gi,
    (_, expr) => `EXTRACT(YEAR FROM ${expr.trim()})`
  );

  // P1-1 FIX: MONTH(expr) → EXTRACT(MONTH FROM expr)
  converted = converted.replace(
    /\bMONTH\s*\(\s*([^)]+?)\s*\)/gi,
    (_, expr) => `EXTRACT(MONTH FROM ${expr.trim()})`
  );

  // P1-2 FIX: Strip MySQL COLLATE clauses — PostgreSQL has no collation suffix syntax
  converted = converted.replace(/\s+COLLATE\s+\w+/gi, '');

  // ─────────────────────────────────────────────────────────────────────────────
  // BUG-01 FIX: ON DUPLICATE KEY UPDATE → ON CONFLICT (...) DO UPDATE SET
  // ─────────────────────────────────────────────────────────────────────────────
  
  // Pattern: INSERT ... ON DUPLICATE KEY UPDATE col1 = VALUES(col1), col2 = VALUES(col2), ...
  // Convert to: INSERT ... ON CONFLICT (constraint_col) DO UPDATE SET col1 = EXCLUDED.col1, col2 = EXCLUDED.col2, ...
  
  // Detect constraint column from INSERT clause (PRIMARY KEY or UNIQUE constraint)
  const insertMatch = converted.match(/INSERT\s+INTO\s+(\w+)\s*\([^)]*?\)/i);
  if (insertMatch && converted.includes('ON DUPLICATE KEY UPDATE')) {
    const tableName = insertMatch[1];
    
    // Constraint detection (hardcoded for known tables with UNIQUE/PRIMARY KEY constraints)
    const constraintMap = {
      'transfer_audit_history': 'session_id',  // PRIMARY KEY
      'hand_biometrics': '(user_id, chirality)',      // UNIQUE (user_id, chirality)
      'user_hand_biometrics': '(user_id)',            // PRIMARY KEY — P0-5
      'gemini_key_pool_slots': 'slot_index',          // PRIMARY KEY — P0-5 FIX
    };
    
    const constraintCol = constraintMap[tableName] || 'id';  // Default to 'id' if unknown
    
    // Replace ON DUPLICATE KEY UPDATE with ON CONFLICT (...) DO UPDATE SET
    converted = converted.replace(
      /ON\s+DUPLICATE\s+KEY\s+UPDATE\s+(.+?)(?=;|$)/gi,
      (match, updateClause) => {
        // Replace VALUES(col) with EXCLUDED.col
        const pgUpdateClause = updateClause.replace(
          /VALUES\s*\(\s*(\w+)\s*\)/g,
          'EXCLUDED.$1'
        );
        // Also handle COALESCE(VALUES(...)) patterns
        const pgUpdateClause2 = pgUpdateClause.replace(
          /COALESCE\s*\(\s*VALUES\s*\(\s*(\w+)\s*\)\s*,\s*(\w+)\s*\)/g,
          'COALESCE(EXCLUDED.$1, $2)'
        );
        return `ON CONFLICT (${constraintCol}) DO UPDATE SET ${pgUpdateClause2}`;
      }
    );
  }
  
  // ─────────────────────────────────────────────────────────────────────────────
  // BUG-02 FIX: DELETE ... LIMIT → DELETE WHERE id IN (SELECT id ... LIMIT)
  // PostgreSQL does NOT support DELETE ... LIMIT syntax
  // ─────────────────────────────────────────────────────────────────────────────
  
  if (converted.includes('DELETE') && converted.includes('LIMIT')) {
    // Pattern: DELETE FROM table WHERE ... LIMIT ?
    // Convert to: DELETE FROM table WHERE id IN (SELECT id FROM table WHERE ... LIMIT $X)
    converted = converted.replace(
      /DELETE\s+FROM\s+(\w+)\s+WHERE\s+(.+?)\s+LIMIT\s+(\$\d+|\d+)(?=;|$)/gi,
      (match, tableName, whereClause, limit) => {
        return `DELETE FROM ${tableName} WHERE ctid IN (SELECT ctid FROM ${tableName} WHERE ${whereClause} LIMIT ${limit})`;
      }
    );
  }
  
  // NOW() is compatible with PostgreSQL, but optionally convert to CURRENT_TIMESTAMP
  // Keep NOW() as-is since PostgreSQL supports it and it's idiomatic
  
  return converted;
}

// ─────────────────────────────────────────────────────────────────────────────

function validateQueryParameters(sql, params) {
  if (!Array.isArray(params)) {
    throw new Error(
      `[db-postgres.js] Query parameters must be an array. Got: ${typeof params}\n` +
      `Query: ${sql.slice(0, 100)}`
    );
  }

  for (let i = 0; i < params.length; i++) {
    const param = params[i];

    // Allow null/undefined as explicit NULL values in SQL
    if (param === null || param === undefined) {
      continue;
    }

    // Validate types
    if (typeof param !== 'string' && typeof param !== 'number' && 
        typeof param !== 'boolean' && !Buffer.isBuffer(param) && !(param instanceof Date)) {
      throw new Error(
        `[db-postgres.js] Invalid query parameter type at index ${i}: ${typeof param}\n` +
        `Expected: string, number, boolean, Buffer, or Date\n` +
        `Query: ${sql.slice(0, 100)}`
      );
    }
  }
}

function validateQuerySyntax(sql) {
  const dangerousPatterns = [
    /'\s*\+\s*[a-zA-Z0-9_]/g,
    /"\s*\+\s*[a-zA-Z0-9_]/g,
    /\$\{[a-zA-Z0-9_\.]+}/g,
  ];

  for (const pattern of dangerousPatterns) {
    if (pattern.test(sql)) {
      const err = new Error(
        `[db-postgres.js] SQL injection pattern BLOCKED in query: ${sql.slice(0, 100)}`
      );
      console.error(err.message);
      throw err;
    }
  }

  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// QUERY EXECUTION
// ─────────────────────────────────────────────────────────────────────────────

async function query(sql, params = [], retryCount = 0) {
  const MAX_RETRIES = 5;

  // PHASE 1: Convert MySQL syntax to PostgreSQL
  let convertedSql = sql;
  try {
    convertedSql = convertMySqlSyntax(sql);
  } catch (conversionErr) {
    console.error('[db-postgres] SQL conversion failed:', {
      error: conversionErr.message,
      sqlPrefix: sql ? sql.slice(0, 100) : 'NO_SQL',
    });
    throw conversionErr;
  }

  // PHASE 2 SECURITY: Validate parameters before execution
  try {
    validateQueryParameters(convertedSql, params);
    validateQuerySyntax(convertedSql);
  } catch (validationErr) {
    console.error('[db-postgres] Query validation failed:', validationErr.message);
    throw validationErr;
  }

  try {
    const result = await withQueryTimeout(
      pool.query(convertedSql, params),
      convertedSql
    );
    
    // Convert pg result format to match MySQL format for compatibility
    return {
      rows: result.rows,
      fields: result.fields,
      rowCount: result.rowCount,
    };
  } catch (err) {
    if (retryCount < MAX_RETRIES) {
      const backoffMs = Math.min(2000, Math.pow(2, retryCount) * 100 + Math.random() * 100);
      console.warn(`[db-postgres] Query error, retry ${retryCount + 1}/${MAX_RETRIES} (${backoffMs}ms):`, {
        code: err.code,
        message: err.message,
        query: convertedSql.slice(0, 100),
      });
      await new Promise(resolve => setTimeout(resolve, backoffMs));
      return query(sql, params, retryCount + 1);
    }

    console.error('[db-postgres] Query error - retries exhausted:', {
      code: err.code,
      message: err.message,
      query: convertedSql.slice(0, 100),
    });
    throw err;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CONNECTION MANAGEMENT
// ─────────────────────────────────────────────────────────────────────────────

async function getConnection() {
  return await pool.connect();
}

/**
 * Safe transaction helper with guaranteed connection release.
 * Wraps the entire transaction lifecycle in try/finally.
 *
 * Usage:
 *   const result = await db.withTransaction(async (conn) => {
 *     await conn.query('INSERT INTO ...', [...]);
 *     await conn.query('UPDATE ...', [...]);
 *     return result;
 *   });
 */
async function withTransaction(fn) {
  const conn = await pool.connect();
  try {
    await conn.query('BEGIN');
    const result = await fn(conn);
    await conn.query('COMMIT');
    return result;
  } catch (err) {
    await conn.query('ROLLBACK').catch(() => {});  // Ignore rollback errors
    throw err;
  } finally {
    conn.release();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// POOL STATUS & HEALTH CHECKS
// ─────────────────────────────────────────────────────────────────────────────

function getStatus() {
  const poolState = pool._clients ? {
    totalClientCount: pool._clients.length,
    idleClientCount: pool._idleClients ? pool._idleClients.length : 0,
    waitingRequestCount: pool._waitingClients ? pool._waitingClients.length : 0,
  } : {
    totalClientCount: 0,
    idleClientCount: 0,
    waitingRequestCount: 0,
  };

  return {
    // Connection pool metrics
    poolConnections: poolState.totalClientCount,
    poolIdle: poolState.idleClientCount,
    poolWaiting: poolState.waitingRequestCount,
    poolMax: dbPoolMaxSize,
    poolMin: dbPoolMinSize,
    saturation: ((poolState.totalClientCount) / dbPoolMaxSize).toFixed(2),

    // Configuration
    keepAliveIntervalMs: dbKeepAliveInterval,
    idleConnectionTimeoutMs: dbIdleConnectionTimeout,
    acquireTimeoutMs: dbPoolAcquireTimeout,

    // Database type
    databaseType: 'postgresql',
    supabase: true,

    // Timestamp
    timestamp: new Date().toISOString(),
  };
}

async function healthCheck() {
  const results = {
    postgresql: { healthy: false, responseTime: 0 },
    timestamp: new Date().toISOString(),
  };

  try {
    const start = Date.now();
    await query('SELECT 1');
    results.postgresql.healthy = true;
    results.postgresql.responseTime = Date.now() - start;
  } catch (err) {
    console.error('[db-postgres] Health check failed:', err.message);
  }

  return results;
}

// ─────────────────────────────────────────────────────────────────────────────
// GRACEFUL SHUTDOWN
// ─────────────────────────────────────────────────────────────────────────────

async function closeConnections() {
  console.log('[db-postgres] Closing connection pool...');
  try {
    await pool.end();
    console.log('[db-postgres] Connection pool closed');
  } catch (err) {
    console.error('[db-postgres] Error closing pool:', err);
  }
}

process.on('SIGTERM', closeConnections);
process.on('SIGINT', closeConnections);

module.exports = {
  query,
  execute: async function pgExecute(sql, params = []) {
    // P0-4 FIX: Routes use `const [rows] = await pool.execute(...)` (MySQL2 array destructuring).
    // Routes also read result.affectedRows on UPDATE/DELETE statements.
    // Return a MySQL2-compatible [rows_or_header, fields] tuple.
    const result = await query(sql, params);
    const isWrite = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql);
    if (isWrite) {
      const header = {
        affectedRows: result.rowCount ?? 0,
        rowCount:     result.rowCount ?? 0,
        insertId:     0,
        rows:         result.rows,
      };
      return [header, result.fields || []];
    }
    return [result.rows, result.fields || []];
  },
  withTransaction,
  getConnection,
  getStatus,
  healthCheck,
  closeConnections,
  _pool: pool,
};
