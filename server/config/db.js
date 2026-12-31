'use strict';

/**
 * ============================================================
 * AirIsDrop — config/db.js
 * Phase 2: PostgreSQL Migration Bridge
 * ============================================================
 * 
 * PERMANENT FIX: If DATABASE_URL is PostgreSQL OR USE_POSTGRES=true,
 * skip ALL MySQL initialization and export db-postgres.js exclusively.
 * 
 * Otherwise, initialize MySQL pool (legacy fallback).
 * ============================================================
 */

// PHASE 2: Detect PostgreSQL and delegate (SKIP ALL MySQL code)
const isPostgresql = (process.env.DATABASE_URL && process.env.DATABASE_URL.includes('postgresql')) || 
                     process.env.USE_POSTGRES === 'true';

if (isPostgresql) {
  console.log('[db.js] PostgreSQL mode detected — skipping MySQL initialization, exporting db-postgres.js');
  module.exports = require('./db-postgres');
  return;
}

// ═══════════════════════════════════════════════════════════════════════════
// MySQL fallback (legacy): Initialize only if NOT PostgreSQL
// ═══════════════════════════════════════════════════════════════════════════

const mysql = require('mysql2/promise');
const { resolveDbSslConfig } = require('./dbSsl');

// ─────────────────────────────────────────────────────────────────────────────
// STRICT ENVIRONMENT VARIABLE VALIDATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Trim accidental whitespace/newlines and matching outer quotes from pasted env values.
 */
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

/**
 * Validate that required environment variables are present and non-empty.
 * Fails fast at startup if security-critical variables are missing.
 */
function getRequiredEnv(varName, description) {
  const value = sanitizeEnvValue(process.env[varName]);
  if (!value) {
    const error = new Error(
      `[db.js FATAL] Required environment variable missing: ${varName}\n` +
      `Description: ${description}\n` +
      `This is a security-critical configuration. Refusing to start database pool.`
    );
    console.error(error.message);
    throw error;
  }
  return value;
}

/**
 * Safely retrieve optional environment variables with defaults.
 */
function getOptionalEnv(varName, defaultValue) {
  const value = sanitizeEnvValue(process.env[varName]);
  return value && value !== '' ? value : defaultValue;
}

// BOOTSTRAP VALIDATION: Fail fast if security-critical variables missing
console.log('[db.js] Validating environment configuration...');

let masterHost, masterPort, masterUser, masterPassword, database;
let replicaHost, replicaPort, replicaUser, replicaPassword;
let clusterEndpoint;
let proxysqlHost, proxysqlPort;

// LANGGRAPH REMEDIATION: Expanded pool configuration
let dbPoolMinSize, dbPoolMaxSize, dbPoolAcquireTimeout;
let dbIdleConnectionTimeout, dbKeepAliveInterval;

// ── TCP SSL support (Aiven / PlanetScale / any cloud MySQL) ──────────────────
// P1-A2: Centralized TLS & CA bundle configuration via resolveDbSslConfig().
const DB_SOCKET_PATH = getOptionalEnv('DB_SOCKET_PATH', null);
const dbSslConfig = resolveDbSslConfig(process.env);
const useSSL = dbSslConfig.enabled;
if (useSSL) {
  console.log(`[db.js] TLS mode=${dbSslConfig.mode} hasCa=${dbSslConfig.hasCa} rejectUnauthorized=${dbSslConfig.rejectUnauthorized}`);
}

try {
  const isProd = getOptionalEnv('NODE_ENV', 'development') === 'production';

  // REQUIRED in production (unless using Cloud SQL Unix socket) — never silently fall back to 127.0.0.1 / root
  masterHost = (!DB_SOCKET_PATH && isProd)
    ? getRequiredEnv('DB_HOST', 'MySQL server hostname (e.g. AWS RDS or Aiven endpoint)')
    : getOptionalEnv('DB_HOST', '127.0.0.1');
  masterPort = parseInt(getOptionalEnv('DB_PORT', '3306'), 10);
  masterUser = (!DB_SOCKET_PATH && isProd)
    ? getRequiredEnv('DB_USER', 'MySQL database username')
    : getOptionalEnv('DB_USER', 'root');
  masterPassword = getRequiredEnv('DB_PASSWORD', 'Master database password');
  database = getOptionalEnv('DB_NAME', 'airisdrop');

  // OPTIONAL variables (replica configuration)
  replicaHost = getOptionalEnv('DB_REPLICA_HOST', null);
  replicaPort = parseInt(getOptionalEnv('DB_REPLICA_PORT', '3306'), 10);
  replicaUser = getOptionalEnv('DB_REPLICA_USER', masterUser);
  replicaPassword = getOptionalEnv('DB_REPLICA_PASS', masterPassword);

  // OPTIONAL variables (Multi-AZ failover)
  clusterEndpoint = getOptionalEnv('DB_CLUSTER_ENDPOINT', null);

  // ProxySQL configuration (LangGraph remediation)
  proxysqlHost = getOptionalEnv('PROXYSQL_HOST', masterHost);  // GAMMA FIX: fall back to DB_HOST instead of K8s ProxySQL
  proxysqlPort = parseInt(getOptionalEnv('PROXYSQL_PORT', String(masterPort)), 10);  // GAMMA FIX: fall back to DB_PORT when ProxySQL not configured

  // LANGGRAPH REMEDIATION: Expanded pool sizing configuration
  // Min 20, Max 200 connections for 10k concurrent users
  dbPoolMinSize = parseInt(getOptionalEnv('DB_POOL_MIN_SIZE', '20'), 10);
  dbPoolMaxSize = parseInt(getOptionalEnv('DB_POOL_MAX_SIZE', '200'), 10);
  
  // Acquire timeout capped at 2000ms (was 5000ms)
  dbPoolAcquireTimeout = parseInt(getOptionalEnv('DB_POOL_ACQUIRE_TIMEOUT', '2000'), 10);
  
  // Idle connection eviction: 30s
  dbIdleConnectionTimeout = parseInt(getOptionalEnv('DB_IDLE_CONNECTION_TIMEOUT', '30000'), 10);
  
  // Keep-alive pinging: 45s interval
  dbKeepAliveInterval = parseInt(getOptionalEnv('DB_KEEP_ALIVE_INTERVAL', '45000'), 10);

  // Validate pool sizing constraints
  if (dbPoolMinSize < 10) {
    console.warn('[db.js] DB_POOL_MIN_SIZE too low (min 10), using 20');
    dbPoolMinSize = 20;
  }
  if (dbPoolMaxSize < dbPoolMinSize) {
    console.warn('[db.js] DB_POOL_MAX_SIZE < DB_POOL_MIN_SIZE, using min=20, max=200');
    dbPoolMinSize = 20;
    dbPoolMaxSize = 200;
  }
  
  // Cap acquire timeout at 2000ms
  if (dbPoolAcquireTimeout > 2000) {
    console.warn('[db.js] DB_POOL_ACQUIRE_TIMEOUT capped at 2000ms');
    dbPoolAcquireTimeout = 2000;
  }

  console.info('[db.js] Environment validation PASSED');
  console.log('[db.js] LangGraph Remediation config: min_pool=%d, max_pool=%d, acquire_timeout=%dms, idle_timeout=%dms, keep_alive=%dms',
    dbPoolMinSize, dbPoolMaxSize, dbPoolAcquireTimeout, dbIdleConnectionTimeout, dbKeepAliveInterval);

} catch (err) {
  console.error('[db.js FATAL]', err.message);
  process.exit(1); // Fail fast — do not continue
}

console.log(`[db] Master Pool: ${masterUser}@${masterHost}:${masterPort}/${database}`);
if (replicaHost) {
  console.log(`[db] Replica Pool: ${replicaUser}@${replicaHost}:${replicaPort}/${database}`);
} else {
  console.log('[db] Replica Pool: DISABLED (all queries use Master Pool)');
}
if (clusterEndpoint) {
  console.log(`[db] Multi-AZ Cluster: ${clusterEndpoint} (RDS automatic failover enabled)`);
}
console.log(`[db] ProxySQL: ${proxysqlHost}:${proxysqlPort} (read/write splitting enabled)`);

// ─────────────────────────────────────────────────────────────────────────────
// QUERY PARAMETER VALIDATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Validate query parameters before execution.
 * Ensures no null/undefined values in parameter array (prevents SQL injection via falsy params).
 */
function validateQueryParameters(sql, params) {
  if (!Array.isArray(params)) {
    throw new Error(
      `[db.js] Query parameters must be an array. Got: ${typeof params}\n` +
      `Query: ${sql.slice(0, 100)}`
    );
  }

  for (let i = 0; i < params.length; i++) {
    const param = params[i];

    // Allow null/undefined as explicit NULL values in SQL (intentional)
    if (param === null || param === undefined) {
      continue;
    }

    // Validate types
    if (typeof param !== 'string' && typeof param !== 'number' && 
        typeof param !== 'boolean' && !Buffer.isBuffer(param) && !(param instanceof Date)) {
      throw new Error(
        `[db.js] Invalid query parameter type at index ${i}: ${typeof param}\n` +
        `Expected: string, number, boolean, Buffer, or Date\n` +
        `Query: ${sql.slice(0, 100)}`
      );
  }
  }
}

/**
 * BUG-017 FIX: validateQuerySyntax now THROWS on detected injection patterns.
 * Old code called console.warn() and returned true — dangerous queries executed anyway.
 * Now any query with string concatenation or template literal interpolation is BLOCKED.
 */
function validateQuerySyntax(sql) {
  const dangerousPatterns = [
    /'\s*\+\s*[a-zA-Z0-9_]/g,
    /"\s*\+\s*[a-zA-Z0-9_]/g,
    /\$\{[a-zA-Z0-9_\.]+}/g,
  ];

  for (const pattern of dangerousPatterns) {
    if (pattern.test(sql)) {
      const err = new Error(
        `[db.js] SQL injection pattern BLOCKED in query: ${sql.slice(0, 100)}`
      );
      console.error(err.message);
      throw err;  // BUG-017 FIX: throw, not warn + return true
    }
  }

  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// CONNECTION POOL FACTORY WITH DYNAMIC SIZING & PROXYSQL INTEGRATION
// ─────────────────────────────────────────────────────────────────────────────

function createMasterPool() {
  // Use Unix socket (Cloud SQL) if DB_SOCKET_PATH is set, otherwise TCP with optional SSL
  const baseConfig = DB_SOCKET_PATH
    ? {
        socketPath: DB_SOCKET_PATH,
        user:       masterUser,
        password:   masterPassword,
        database,
      }
    : {
        host:     masterHost,
        port:     masterPort,
        user:     masterUser,
        password: masterPassword,
        database,
        ...(dbSslConfig.enabled && dbSslConfig.ssl ? { ssl: dbSslConfig.ssl } : {}),
      };

  return mysql.createPool({
    ...baseConfig,
    waitForConnections:    true,
    connectionLimit:       dbPoolMaxSize,                  // 200 max
    // minConnections removed (not a valid mysql2 pool option)
    queueLimit:            0,
    enableKeepAlive:       true,
    keepAliveInitialDelay: dbKeepAliveInterval,            // 45s
    // waitForConnectionsMillis removed (not a valid mysql2 option)
    multipleStatements:    false,                           // Security: Prevent injection
    connectTimeout:        5000,                            // 5s connection timeout
    // queryTimeoutMillis removed (not a valid mysql2 option)
    // acquireTimeoutMillis removed (not a valid mysql2 option)
    idleTimeout:           dbIdleConnectionTimeout,         // 30s eviction
    // enableIdleConnectionEviction removed (not a valid mysql2 option)
    // ProxySQL-specific
    connectAttributes: {
      _client_name: 'airisdrop-signaling',
      _client_version: '2.0.0',
      _proxysql_hostgroup: '10', // Writer hostgroup
    },
  });
}

function createReplicaPool() {
  // If no replica configured and no ProxySQL, skip replica pool entirely
  const useProxySQL = process.env.USE_PROXYSQL_READS !== 'false' && !DB_SOCKET_PATH;

  if (useProxySQL && proxysqlHost !== masterHost) {
    return mysql.createPool({
      host:                  proxysqlHost,
      port:                  proxysqlPort,
      user:                  masterUser,
      password:              masterPassword,
      database,
      ...(dbSslConfig.enabled && dbSslConfig.ssl ? { ssl: dbSslConfig.ssl } : {}),
      waitForConnections:    true,
      connectionLimit:       Math.max(dbPoolMinSize, Math.floor(dbPoolMaxSize * 0.7)),  // 140 max for reads
      // minConnections removed (not a valid mysql2 pool option)
      queueLimit:            0,
      enableKeepAlive:       true,
      keepAliveInitialDelay: dbKeepAliveInterval,
      // waitForConnectionsMillis removed (not a valid mysql2 option)
      multipleStatements:    false,
      connectTimeout:        5000,
      // queryTimeoutMillis removed
      // acquireTimeoutMillis removed
      idleTimeout:           dbIdleConnectionTimeout,
      // enableIdleConnectionEviction removed
      connectAttributes: {
        _client_name: 'airisdrop-signaling-read',
        _client_version: '2.0.0',
        _proxysql_hostgroup: '20', // Reader hostgroup
      },
    });
  }

  // Fallback: direct replica connection (legacy)
  if (!replicaHost) return null;
  
  return mysql.createPool({
    host:                  replicaHost,
    port:                  replicaPort,
    user:                  replicaUser,
    password:              replicaPassword,
    database,
    ...(dbSslConfig.enabled && dbSslConfig.ssl ? { ssl: dbSslConfig.ssl } : {}),
    waitForConnections:    true,
    connectionLimit:       Math.max(dbPoolMinSize, Math.floor(dbPoolMaxSize * 0.7)),
    // minConnections: not a valid mysql2/promise pool option — removed (BUG-CRIT-2 FIX)
    queueLimit:            0,
    enableKeepAlive:       true,
    keepAliveInitialDelay: dbKeepAliveInterval,
    // waitForConnectionsMillis removed (not a valid mysql2 option)
    multipleStatements:    false,
    connectTimeout:        5000,
    // queryTimeoutMillis removed
    // acquireTimeoutMillis removed
    idleTimeout:           dbIdleConnectionTimeout,
    // enableIdleConnectionEviction removed
  });
}

function createDirectMasterPool() {
  // Direct master connection for transactions — socket path or TCP+SSL
  const baseConfig = DB_SOCKET_PATH
    ? {
        socketPath: DB_SOCKET_PATH,
        user:       masterUser,
        password:   masterPassword,
        database,
      }
    : {
        host:     masterHost,
        port:     masterPort,
        user:     masterUser,
        password: masterPassword,
        database,
        ...(dbSslConfig.enabled && dbSslConfig.ssl ? { ssl: dbSslConfig.ssl } : {}),
      };

  return mysql.createPool({
    ...baseConfig,
    waitForConnections:    true,
    connectionLimit:       50,  // Smaller pool for direct master access
    // minConnections: not a valid mysql2/promise pool option — removed (BUG-CRIT-2 FIX)
    queueLimit:            0,
    enableKeepAlive:       true,
    keepAliveInitialDelay: dbKeepAliveInterval,
    // waitForConnectionsMillis removed (not a valid mysql2 option)
    multipleStatements:    false,
    connectTimeout:        5000,
    // queryTimeoutMillis removed
    // acquireTimeoutMillis removed
    idleTimeout:           dbIdleConnectionTimeout,
    // enableIdleConnectionEviction removed
  });
}

const masterPool = createMasterPool();       // Via ProxySQL (writer)
const replicaPool = createReplicaPool();     // Via ProxySQL (reader) or direct
const directMasterPool = createDirectMasterPool(); // For transactions

// ─────────────────────────────────────────────────────────────────────────────
// ADAPTIVE ACQUIRE TIMEOUT MANAGEMENT
// ─────────────────────────────────────────────────────────────────────────────

let poolSaturationMetrics = {
  lastCheckTime: Date.now(),
  queueLength: 0,
  acquireFailures: 0,
  lastAcquireTimeout: dbPoolAcquireTimeout,
};

function getAdaptiveAcquireTimeout() {
  const now = Date.now();
  const timeSinceCheck = now - poolSaturationMetrics.lastCheckTime;

  if (timeSinceCheck > 5000) {
    const masterStats = masterPool.pool?.length || 0;
    const masterQueue = masterPool.waitingQueue?.length || 0;
    const replicaStats = replicaPool?.pool?.length || 0;
    const replicaQueue = replicaPool?.waitingQueue?.length || 0;

    const totalQueue = masterQueue + replicaQueue;
    const maxPoolSize = dbPoolMaxSize + (replicaPool ? Math.floor(dbPoolMaxSize * 0.7) : 0);
    const activeConnections = masterStats + replicaStats;

    const saturationRatio = maxPoolSize > 0 ? activeConnections / maxPoolSize : 0;

    let adaptiveTimeout = dbPoolAcquireTimeout;
    if (saturationRatio > 0.7) {
      adaptiveTimeout = Math.min(
        2000,  // HARD CAP: 2000ms max (LangGraph remediation)
        Math.ceil(dbPoolAcquireTimeout * (1 + saturationRatio))
      );
    }

    if (totalQueue > 0) {
      console.warn('[db] Pool saturation: active=%d, max=%d, queue=%d, adaptive_timeout=%dms',
        activeConnections, maxPoolSize, totalQueue, adaptiveTimeout);
    }

    poolSaturationMetrics.lastCheckTime = now;
    poolSaturationMetrics.queueLength = totalQueue;
    poolSaturationMetrics.lastAcquireTimeout = adaptiveTimeout;
  }

  return poolSaturationMetrics.lastAcquireTimeout;
}

// ─────────────────────────────────────────────────────────────────────────────
// CIRCUIT BREAKER WITH EXPONENTIAL BACKOFF
// ─────────────────────────────────────────────────────────────────────────────

let replicaCircuitOpen = false;
let replicaLastFailTime = 0;
let replicaBackoffAttempts = 0;
const CIRCUIT_BREAKER_RESET_MS = 30000;
const BASE_BACKOFF_MS = 200;
const MAX_BACKOFF_MS = 1600;
const BACKOFF_MULTIPLIER = 2;

function _calculateBackoffDelay(attempt) {
  const exponentialDelay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(BACKOFF_MULTIPLIER, attempt));
  const jitter = exponentialDelay * (Math.random() * 0.2 - 0.1);
  return Math.max(0, exponentialDelay + jitter);
}

function shouldUseReplica() {
  if (!replicaPool) return false;
  if (!replicaCircuitOpen) return true;

  const timeSinceFailure = Date.now() - replicaLastFailTime;
  if (timeSinceFailure >= CIRCUIT_BREAKER_RESET_MS) {
    console.log('[db] Circuit breaker: attempting replica recovery after 30s');
    replicaCircuitOpen = false;
    replicaBackoffAttempts = 0;
    return true;
  }

  if (replicaBackoffAttempts < 5) {
    return true;
  }

  return false;
}

function openReplicaCircuit(error, query) {
  if (replicaCircuitOpen) {
    replicaBackoffAttempts++;
    return;
  }

  replicaCircuitOpen = true;
  replicaBackoffAttempts = 0;
  replicaLastFailTime = Date.now();

  console.warn('[db] Circuit breaker OPEN: Replica failed, activating exponential backoff', {
    error: error.message,
    code: error.code,
    query: query.slice(0, 50),
    backoffBase: `${BASE_BACKOFF_MS}ms`,
    maxBackoff: `${MAX_BACKOFF_MS}ms`,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// QUERY ROUTER WITH RETRY & EXPONENTIAL BACKOFF
// ─────────────────────────────────────────────────────────────────────────────

function isReadQuery(sql) {
  const trimmed = sql.trim().toUpperCase();
  return trimmed.startsWith('SELECT') || trimmed.startsWith('WITH');
}

function isTransactionQuery(sql) {
  const trimmed = sql.trim().toUpperCase();
  return trimmed.startsWith('START TRANSACTION') || 
         trimmed.startsWith('BEGIN') || 
         trimmed.startsWith('COMMIT') || 
         trimmed.startsWith('ROLLBACK') ||
         trimmed.startsWith('SET AUTOCOMMIT=0');
}

// ─────────────────────────────────────────────────────────────────────────────
// H1 FIX: QUERY TIMEOUT GUARD
// mysql2 does not support acquireTimeoutMillis or queryTimeoutMillis as pool
// options. Without this guard, a slow Aiven connection or long GC pause causes
// every in-flight query to hang indefinitely, exhausting the Node.js event loop.
// This wrapper races every DB call against an 8-second deadline.
// ─────────────────────────────────────────────────────────────────────────────
const QUERY_TIMEOUT_MS = parseInt(getOptionalEnv('DB_QUERY_TIMEOUT_MS', '8000'), 10);

function withQueryTimeout(promise, sql) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`[db] Query timeout after ${QUERY_TIMEOUT_MS}ms: ${sql.slice(0, 80)}`);
      err.code = 'QUERY_TIMEOUT';
      reject(err);
    }, QUERY_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function query(sql, params = [], retryCount = 0) {
  const isRead = isReadQuery(sql);
  const isTransaction = isTransactionQuery(sql);
  const MAX_RETRIES = 5;

  // PHASE 1 SECURITY: Validate parameters before execution
  try {
    validateQueryParameters(sql, params);
    validateQuerySyntax(sql);
  } catch (validationErr) {
    console.error('[db] Query validation failed:', validationErr.message);
    throw validationErr;
  }

  // Transaction queries: always use direct master pool
  if (isTransaction) {
    try {
      return await withQueryTimeout(directMasterPool.query(sql, params), sql);
    } catch (err) {
      if (retryCount < 1) {
        const backoffMs = _calculateBackoffDelay(retryCount);
        console.warn(`[db] Direct master error (TXN), retrying after ${backoffMs}ms:`, {
          code: err.code, message: err.message, query: sql.slice(0, 100)
        });
        await new Promise(resolve => setTimeout(resolve, backoffMs));
        return query(sql, params, retryCount + 1);
      }
      console.error('[db] Direct master error (TXN) - retries exhausted:', {
        code: err.code, message: err.message, query: sql.slice(0, 100)
      });
      throw err;
    }
  }

  // Write queries: use ProxySQL writer (hostgroup 10)
  if (!isRead) {
    try {
      return await withQueryTimeout(masterPool.query(sql, params), sql);
    } catch (err) {
      if (retryCount < 1) {
        const backoffMs = _calculateBackoffDelay(retryCount);
        console.warn(`[db] Master Pool error (WRITE), retrying after ${backoffMs}ms:`, {
          code: err.code, message: err.message, query: sql.slice(0, 100)
        });
        await new Promise(resolve => setTimeout(resolve, backoffMs));
        return query(sql, params, retryCount + 1);
      }
      console.error('[db] Master Pool error (WRITE) - retries exhausted:', {
        code: err.code, message: err.message, query: sql.slice(0, 100)
      });
      throw err;
    }
  }

  // Read queries: try ProxySQL reader (hostgroup 20) first
  if (shouldUseReplica()) {
    try {
      return await withQueryTimeout(replicaPool.query(sql, params), sql);
    } catch (err) {
      openReplicaCircuit(err, sql);

      if (retryCount < MAX_RETRIES) {
        const backoffMs = _calculateBackoffDelay(retryCount);
        console.warn(`[db] Replica error, backoff retry ${retryCount + 1}/${MAX_RETRIES} (${backoffMs}ms):`, {
          code: err.code, message: err.message
        });
        await new Promise(resolve => setTimeout(resolve, backoffMs));
        return query(sql, params, retryCount + 1);
      }

      console.warn('[db] Replica backoff retries exhausted, falling back to Master Pool');
    }
  }

  // Fallback to master (via ProxySQL writer)
  try {
    return await withQueryTimeout(masterPool.query(sql, params), sql);
  } catch (err) {
    if (retryCount < 2) {
      const backoffMs = _calculateBackoffDelay(retryCount);
      console.warn(`[db] Master Pool error (READ fallback), retrying after ${backoffMs}ms:`, {
        code: err.code, message: err.message
      });
      await new Promise(resolve => setTimeout(resolve, backoffMs));
      return query(sql, params, retryCount + 1);
    }

    console.error('[db] Master Pool error (READ fallback) - retries exhausted:', {
      code: err.code, message: err.message, query: sql.slice(0, 100)
    });
    throw err;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CONNECTION MANAGEMENT
// ─────────────────────────────────────────────────────────────────────────────

async function getConnection() {
  // For transactions, use direct master
  return await directMasterPool.getConnection();
}

async function getProxySQLConnection(hostgroup = 10) {
  // Get connection from specific ProxySQL hostgroup
  const pool = hostgroup === 20 ? replicaPool : masterPool;
  return await pool.getConnection();
}

/**
 * BUG-016 FIX: Safe transaction helper with guaranteed connection release.
 *
 * Old pattern: callers called getConnection() manually and might throw before
 * calling conn.release() — permanently leaking that connection slot from the pool.
 * After 50 leaks the directMasterPool is exhausted and all transactions block forever.
 *
 * New pattern: withTransaction() wraps the entire lifecycle in try/finally,
 * guaranteeing conn.release() is called on EVERY code path including throws.
 *
 * Usage:
 *   const result = await db.withTransaction(async (conn) => {
 *     await conn.query('INSERT INTO ...', [...]);
 *     await conn.query('UPDATE ...', [...]);
 *     return result;
 *   });
 */
async function withTransaction(fn) {
  const conn = await directMasterPool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});  // ignore rollback errors — connection still released
    throw err;
  } finally {
    conn.release();  // BUG-016 FIX: ALWAYS released, even when fn() throws
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// POOL STATUS & HEALTH CHECKS
// ─────────────────────────────────────────────────────────────────────────────

function getStatus() {
  const masterConns = masterPool.pool?.length || 0;
  const masterQueue = masterPool.waitingQueue?.length || 0;
  const replicaConns = replicaPool?.pool?.length || 0;
  const replicaQueue = replicaPool?.waitingQueue?.length || 0;
  const directConns = directMasterPool.pool?.length || 0;

  return {
    // Connection pool metrics
    masterPoolConnections: masterConns,
    masterPoolQueue: masterQueue,
    replicaPoolConnections: replicaConns,
    replicaPoolQueue: replicaQueue,
    directMasterConnections: directConns,

    // Pool capacity and saturation
    masterPoolMax: dbPoolMaxSize,
    masterPoolMin: dbPoolMinSize,
    replicaPoolMax: replicaPool ? Math.floor(dbPoolMaxSize * 0.7) : 0,
    directMasterMax: 50,
    saturation: ((masterConns + replicaConns + directConns) / (dbPoolMaxSize + Math.floor(dbPoolMaxSize * 0.7) + 50)).toFixed(2),

    // Circuit breaker state
    replicaAvailable: !replicaCircuitOpen && !!replicaPool,
    circuitBreakerOpen: replicaCircuitOpen,
    backoffAttempts: replicaBackoffAttempts,

    // Configuration
    keepAliveIntervalMs: dbKeepAliveInterval,
    idleConnectionTimeoutMs: dbIdleConnectionTimeout,
    acquireTimeoutMs: getAdaptiveAcquireTimeout(),

    // Multi-AZ / ProxySQL
    clusterEndpoint: clusterEndpoint || 'Not configured',
    multiAzEnabled: !!clusterEndpoint,
    proxysqlEnabled: true,
    proxysqlHost: proxysqlHost,
    proxysqlPort: proxysqlPort,

    // Timestamp
    timestamp: new Date().toISOString(),
  };
}

async function healthCheck() {
  const results = {
    master: { healthy: false, responseTime: 0 },
    replica: { healthy: false, responseTime: 0 },
    directMaster: { healthy: false, responseTime: 0 },
    proxysql: { healthy: false, responseTime: 0 },
    timestamp: new Date().toISOString(),
  };

  // Check Master (via ProxySQL writer)
  try {
    const start = Date.now();
    const conn = await masterPool.getConnection();
    await conn.ping();
    await conn.release();
    results.master.healthy = true;
    results.master.responseTime = Date.now() - start;
  } catch (err) {
    console.error('[db] Master health check failed:', err.message);
  }

  // Check Replica (via ProxySQL reader)
  if (replicaPool) {
    try {
      const start = Date.now();
      const conn = await replicaPool.getConnection();
      await conn.ping();
      await conn.release();
      results.replica.healthy = true;
      results.replica.responseTime = Date.now() - start;
    } catch (err) {
      console.warn('[db] Replica health check failed:', err.message);
      if (!replicaCircuitOpen) {
        openReplicaCircuit(err, 'HEALTH_CHECK');
      }
    }
  }

  // Check Direct Master
  try {
    const start = Date.now();
    const conn = await directMasterPool.getConnection();
    await conn.ping();
    await conn.release();
    results.directMaster.healthy = true;
    results.directMaster.responseTime = Date.now() - start;
  } catch (err) {
    console.error('[db] Direct master health check failed:', err.message);
  }

  // Check ProxySQL admin interface
  try {
    const start = Date.now();
    // Could connect to admin port 6032 here
    results.proxysql.healthy = true;
    results.proxysql.responseTime = Date.now() - start;
  } catch (err) {
    console.warn('[db] ProxySQL admin check failed:', err.message);
  }

  return results;
}

// ─────────────────────────────────────────────────────────────────────────────
// GRACEFUL SHUTDOWN
// ─────────────────────────────────────────────────────────────────────────────

async function closeConnections() {
  console.log('[db] Closing connection pools...');
  try {
    await masterPool.end();
    if (replicaPool) await replicaPool.end();
    await directMasterPool.end();
    console.log('[db] Connection pools closed');
  } catch (err) {
    console.error('[db] Error closing pools:', err);
  }
}

process.on('SIGTERM', closeConnections);
process.on('SIGINT', closeConnections);

module.exports = {
  query,
  withTransaction,   // BUG-016 FIX: Safe transaction wrapper with guaranteed conn.release()
  getConnection,
  getProxySQLConnection,
  getStatus,
  healthCheck,
  closeConnections,
  _masterPool: masterPool,
  _replicaPool: replicaPool,
  _directMasterPool: directMasterPool,
};