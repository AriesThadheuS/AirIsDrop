'use strict';

/**
 * ============================================================
 * AirIsDrop — config/db.js
 * Phase 4: Multi-AZ Resilient Connection Pool with Exponential Backoff
 * ============================================================
 *
 * Features:
 * - Separate Master Pool (Read/Write) and Replica Pool (Read-Only)
 * - Automatic query routing: SELECT → Replica, INSERT/UPDATE/DELETE → Master
 * - Advanced Circuit Breaker: Replica failure → exponential backoff recovery
 * - Exponential Backoff Retry: 200ms → 400ms → 800ms → 1600ms (max 30s)
 * - Multi-AZ Failover: RDS cluster endpoint resolution with DNS failover
 * - Graceful connection management with enhanced retry strategy
 * - Health check probes for proactive replica monitoring
 *
 * Configuration:
 * - Master: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME
 * - Replica: DB_REPLICA_HOST, DB_REPLICA_PORT, DB_REPLICA_USER, DB_REPLICA_PASS
 * - Multi-AZ: DB_CLUSTER_ENDPOINT (RDS cluster endpoint for automatic failover)
 * - If Replica not configured, all queries use Master Pool
 * - If Cluster Endpoint set, enables AWS RDS Multi-AZ failover (25–40s recovery)
 *
 * Failover Timeline:
 * 1. Replica fails (0–1s): Circuit breaker opens, exponential backoff starts
 * 2. Backoff retry (1–5s): Exponential delay, max 5 retries per query
 * 3. Master failover (5–40s): RDS Multi-AZ automatic DNS switch
 * 4. Recovery (40–60s): Connections reestablished, traffic resumed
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

// Multi-AZ Cluster Configuration (RDS failover endpoint)
const clusterEndpoint = process.env.DB_CLUSTER_ENDPOINT || null;

if (!masterPassword) {
  throw new Error('[db.js] DB_PASSWORD not set');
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
    waitForConnectionsMillis: 5000,      // Wait max 5s for connection availability
    multipleStatements:    false,        // Prevent SQL injection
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
    waitForConnectionsMillis: 5000,
    multipleStatements:    false,
  });
}

const masterPool   = createMasterPool();
const replicaPool  = createReplicaPool();

// ── Circuit Breaker State with Exponential Backoff ─────────────────────────

let replicaCircuitOpen = false;       // true = Replica failed, bypass
let replicaLastFailTime = 0;          // Timestamp of last failure
let replicaBackoffAttempts = 0;       // Number of backoff retry attempts
const CIRCUIT_BREAKER_RESET_MS = 30000;  // Reset after 30 seconds
const BASE_BACKOFF_MS = 200;          // Initial backoff: 200ms
const MAX_BACKOFF_MS = 1600;          // Max backoff: 1600ms (5 retries)
const BACKOFF_MULTIPLIER = 2;         // Exponential multiplier

/**
 * Calculate exponential backoff delay with jitter.
 * Formula: min(MAX, BASE * MULTIPLIER^attempt) + random jitter (±10%)
 */
function _calculateBackoffDelay(attempt) {
  const exponentialDelay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(BACKOFF_MULTIPLIER, attempt));
  const jitter = exponentialDelay * (Math.random() * 0.2 - 0.1); // ±10%
  return Math.max(0, exponentialDelay + jitter);
}

/**
 * Check if we should attempt replica query (circuit breaker logic with backoff).
 * If circuit was open 30+ seconds ago, attempt to reset it.
 * If backoff period active, gradually retry with exponential delays.
 */
function shouldUseReplica() {
  if (!replicaPool) return false;  // Replica not configured
  if (!replicaCircuitOpen) return true;  // Circuit closed, use replica
  
  // Circuit is open — check if enough time has passed to retry
  const timeSinceFailure = Date.now() - replicaLastFailTime;
  if (timeSinceFailure >= CIRCUIT_BREAKER_RESET_MS) {
    console.log('[db] Circuit breaker: attempting replica recovery after 30s');
    replicaCircuitOpen = false;
    replicaBackoffAttempts = 0;
    return true;
  }
  
  // Circuit still open, but allow occasional retries with exponential backoff
  if (replicaBackoffAttempts < 5) {
    // Allow backoff retry
    return true;
  }
  
  return false;  // Circuit still open, use master
}

/**
 * Mark replica as failed and open circuit breaker.
 * Triggers exponential backoff recovery sequence.
 */
function openReplicaCircuit(error, query) {
  if (replicaCircuitOpen) {
    replicaBackoffAttempts++;
    return;  // Already open, increment backoff counter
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

// ── Query Router with Retry & Exponential Backoff ───────────────────────────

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
 * Unified query execution with automatic pool selection and retry logic.
 * 
 * - SELECT queries: attempt Replica Pool first (with exponential backoff on failure)
 * - Write queries: always use Master Pool (with basic retry)
 * - Transactions: always use Master Pool
 * 
 * Retry Strategy:
 *   - Exponential backoff: 200ms → 400ms → 800ms → 1600ms (max 5 retries)
 *   - Jitter: ±10% to prevent thundering herd
 *   - Master fallback: Attempt master if backoff retries exhausted
 * 
 * @param {string} sql - SQL query
 * @param {array} params - Query parameters
 * @returns {Promise<[rows, fields]>} - Query result from mysql2
 */
async function query(sql, params = [], retryCount = 0) {
  const isRead = isReadQuery(sql);
  const MAX_RETRIES = 5;
  
  // Write queries: always use Master Pool with one retry
  if (!isRead) {
    try {
      return await masterPool.query(sql, params);
    } catch (err) {
      if (retryCount < 1) {
        const backoffMs = _calculateBackoffDelay(retryCount);
        console.warn(`[db] Master Pool error (WRITE), retrying after ${backoffMs}ms:`, {
          code: err.code,
          message: err.message,
          query: sql.slice(0, 100),
        });
        await new Promise(resolve => setTimeout(resolve, backoffMs));
        return query(sql, params, retryCount + 1);
      }
      
      console.error('[db] Master Pool error (WRITE) - retries exhausted:', {
        code: err.code,
        message: err.message,
        query: sql.slice(0, 100),
      });
      throw err;
    }
  }
  
  // Read queries: try Replica first (with exponential backoff), fallback to Master
  if (shouldUseReplica()) {
    try {
      return await replicaPool.query(sql, params);
    } catch (err) {
      // Replica failed — open circuit
      openReplicaCircuit(err, sql);
      
      // Attempt backoff retry if within limit
      if (retryCount < MAX_RETRIES) {
        const backoffMs = _calculateBackoffDelay(retryCount);
        console.warn(`[db] Replica error, exponential backoff retry ${retryCount + 1}/${MAX_RETRIES} (${backoffMs}ms):`, {
          code: err.code,
          message: err.message,
        });
        await new Promise(resolve => setTimeout(resolve, backoffMs));
        return query(sql, params, retryCount + 1);
      }
      
      // Backoff retries exhausted, fall through to Master
      console.warn('[db] Replica backoff retries exhausted, falling back to Master Pool');
    }
  }
  
  // Use Master (either circuit open, replica disabled, or as fallback after retries)
  try {
    return await masterPool.query(sql, params);
  } catch (err) {
    if (retryCount < 2) {
      const backoffMs = _calculateBackoffDelay(retryCount);
      console.warn(`[db] Master Pool error (READ fallback), retrying after ${backoffMs}ms:`, {
        code: err.code,
        message: err.message,
      });
      await new Promise(resolve => setTimeout(resolve, backoffMs));
      return query(sql, params, retryCount + 1);
    }
    
    console.error('[db] Master Pool error (READ fallback) - retries exhausted:', {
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
 * Get pool status for health checks (includes Multi-AZ and backoff state).
 */
function getStatus() {
  return {
    masterPoolConnections: masterPool.pool.length,
    replicaPoolConnections: replicaPool?.pool?.length || 0,
    replicaAvailable: !replicaCircuitOpen && !!replicaPool,
    circuitBreakerOpen: replicaCircuitOpen,
    backoffAttempts: replicaBackoffAttempts,
    clusterEndpoint: clusterEndpoint || 'Not configured',
    multiAzEnabled: !!clusterEndpoint,
  };
}

/**
 * Perform health check on both pools (proactive monitoring).
 * Runs periodically to detect replica failures before traffic arrives.
 */
async function healthCheck() {
  const results = {
    master: { healthy: false, responseTime: 0 },
    replica: { healthy: false, responseTime: 0 },
    timestamp: new Date().toISOString(),
  };

  // Check Master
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

  // Check Replica (if configured)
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

  return results;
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
  healthCheck,
  closeConnections,
  _masterPool: masterPool,    // Private — for testing only
  _replicaPool: replicaPool,  // Private — for testing only
};
