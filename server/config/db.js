'use strict';

/**
 * ============================================================
 * AirIsDrop — config/db.js
 * Phase 2 HA: Dual-Pool Read/Write Splitting with Circuit Breaker
 * ============================================================
 *
 * Features:
 * - Separate Master Pool (Read/Write) and Replica Pool (Read-Only)
 * - Automatic query routing: SELECT → Replica, INSERT/UPDATE/DELETE → Master
 * - Circuit breaker: Replica failure → fallback to Master Pool
 * - Graceful connection management with retry strategy
 *
 * Configuration:
 * - Master: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME
 * - Replica: DB_REPLICA_HOST, DB_REPLICA_PORT, DB_REPLICA_USER, DB_REPLICA_PASS
 * - If Replica not configured, all queries use Master Pool
 * ============================================================
 */

const mysql = require('mysql2/promise');

// Master Pool Configuration (Read/Write)
const masterHost     = process.env.DB_HOST     || '127.0.0.1';
const masterPort     = parseInt(process.env.DB_PORT  || '3306', 10);
const masterUser     = process.env.DB_USER     || 'root';
const masterPassword = process.env.DB_PASSWORD;
const database       = process.env.DB_NAME     || 'airisdrop';

// Replica Pool Configuration (Read-Only)
const replicaHost     = process.env.DB_REPLICA_HOST || null;
const replicaPort     = parseInt(process.env.DB_REPLICA_PORT  || '3306', 10);
const replicaUser     = process.env.DB_REPLICA_USER || masterUser;
const replicaPassword = process.env.DB_REPLICA_PASS || masterPassword;

if (!masterPassword) {
  throw new Error('[db.js] DB_PASSWORD not set');
}

console.log(`[db] Master Pool: ${masterUser}@${masterHost}:${masterPort}/${database}`);
if (replicaHost) {
  console.log(`[db] Replica Pool: ${replicaUser}@${replicaHost}:${replicaPort}/${database}`);
} else {
  console.log('[db] Replica Pool: DISABLED (all queries use Master Pool)');
}

// ── Connection Pool Factory ────────────────────────────────────────────────

function createMasterPool() {
  return mysql.createPool({
    host:                  masterHost,
    port:                  masterPort,
    user:                  masterUser,
    password:              masterPassword,
    database,
    waitForConnections:    true,
    connectionLimit:       15,           // Master handles both read and write
    queueLimit:            0,
    enableKeepAlive:       true,
    keepAliveInitialDelay: 0,
  });
}

function createReplicaPool() {
  if (!replicaHost) return null;  // Replica disabled
  
  return mysql.createPool({
    host:                  replicaHost,
    port:                  replicaPort,
    user:                  replicaUser,
    password:              replicaPassword,
    database,
    waitForConnections:    true,
    connectionLimit:       10,           // Replica read-only
    queueLimit:            0,
    enableKeepAlive:       true,
    keepAliveInitialDelay: 0,
  });
}

const masterPool   = createMasterPool();
const replicaPool  = createReplicaPool();

// ── Circuit Breaker State ────────────────────────────────────────────────

let replicaCircuitOpen = false;       // true = Replica failed, bypass
let replicaLastFailTime = 0;          // Timestamp of last failure
const CIRCUIT_BREAKER_RESET_MS = 30000;  // Reset after 30 seconds

/**
 * Check if we should attempt replica query (circuit breaker logic).
 * If circuit was open 30+ seconds ago, attempt to reset it.
 */
function shouldUseReplica() {
  if (!replicaPool) return false;  // Replica not configured
  if (!replicaCircuitOpen) return true;  // Circuit closed, use replica
  
  // Circuit is open — check if enough time has passed to retry
  const timeSinceFailure = Date.now() - replicaLastFailTime;
  if (timeSinceFailure >= CIRCUIT_BREAKER_RESET_MS) {
    console.log('[db] Circuit breaker: attempting replica recovery after 30s');
    replicaCircuitOpen = false;
    return true;
  }
  
  return false;  // Circuit still open, use master
}

/**
 * Mark replica as failed and open circuit breaker.
 */
function openReplicaCircuit(error, query) {
  if (replicaCircuitOpen) return;  // Already open
  
  replicaCircuitOpen = true;
  replicaLastFailTime = Date.now();
  
  console.warn('[db] Circuit breaker OPEN: Replica failed, falling back to Master Pool', {
    error: error.message,
    code: error.code,
    query: query.slice(0, 50),
  });
}

// ── Query Router ────────────────────────────────────────────────────────────

/**
 * Determine if a query is a read operation (SELECT).
 * Routes all other operations (INSERT, UPDATE, DELETE, REPLACE, ALTER, etc.) to Master.
 */
function isReadQuery(sql) {
  // Trim and uppercase first word
  const trimmed = sql.trim().toUpperCase();
  return trimmed.startsWith('SELECT') || trimmed.startsWith('WITH');  // WITH for CTEs
}

/**
 * Unified query execution with automatic pool selection.
 * 
 * - SELECT queries: attempt Replica Pool first, fallback to Master on failure
 * - Write queries: always use Master Pool
 * - Transactions: always use Master Pool
 * 
 * @param {string} sql - SQL query
 * @param {array} params - Query parameters
 * @returns {Promise<[rows, fields]>} - Query result from mysql2
 */
async function query(sql, params = []) {
  const isRead = isReadQuery(sql);
  
  // Write queries always go to Master
  if (!isRead) {
    try {
      return await masterPool.query(sql, params);
    } catch (err) {
      console.error('[db] Master Pool error (WRITE):', {
        code: err.code,
        message: err.message,
        query: sql.slice(0, 100),
      });
      throw err;
    }
  }
  
  // Read queries: try Replica first, fallback to Master
  if (shouldUseReplica()) {
    try {
      return await replicaPool.query(sql, params);
    } catch (err) {
      // Replica failed — open circuit and fallback to Master
      openReplicaCircuit(err, sql);
    }
  }
  
  // Use Master (either circuit open, replica disabled, or as fallback)
  try {
    return await masterPool.query(sql, params);
  } catch (err) {
    console.error('[db] Master Pool error (READ fallback):', {
      code: err.code,
      message: err.message,
      query: sql.slice(0, 100),
    });
    throw err;
  }
}

/**
 * Get a raw connection for transaction handling.
 * Always returns a Master connection (transactions must go to Master).
 * 
 * @returns {Promise<Connection>}
 */
async function getConnection() {
  return await masterPool.getConnection();
}

/**
 * Get pool status for health checks.
 */
function getStatus() {
  return {
    masterPoolConnections: masterPool.pool.length,
    replicaPoolConnections: replicaPool?.pool?.length || 0,
    replicaAvailable: !replicaCircuitOpen && !!replicaPool,
    circuitBreakerOpen: replicaCircuitOpen,
  };
}

// ── Graceful Shutdown ────────────────────────────────────────────────────

async function closeConnections() {
  console.log('[db] Closing connection pools...');
  try {
    await masterPool.end();
    if (replicaPool) await replicaPool.end();
    console.log('[db] Connection pools closed');
  } catch (err) {
    console.error('[db] Error closing pools:', err);
  }
}

process.on('SIGTERM', closeConnections);
process.on('SIGINT', closeConnections);

module.exports = {
  query,
  getConnection,
  getStatus,
  closeConnections,
  _masterPool: masterPool,    // Private — for testing only
  _replicaPool: replicaPool,  // Private — for testing only
};
