/**
 * ============================================================
 * AirIsDrop — server/services/metricsExporter.js
 * Phase 3 Observability: Prometheus Metrics Exporter
 * ============================================================
 *
 * PROMETHEUS METRICS ARCHITECTURE:
 * ✓ Custom P2P operational metrics (active sessions, transfer rates)
 * ✓ System gauges (pool connections, memory usage)
 * ✓ HTTP request histograms (latency p50/p90/p99)
 * ✓ Database pool health (active/idle/waiting connections)
 * ✓ Redis pipeline performance (latency, throughput)
 * ✓ /metrics endpoint with token-based authentication
 *
 * PROMETHEUS EXPOSITION FORMAT:
 *   # HELP metric_name Human-readable metric description
 *   # TYPE metric_name metric_type
 *   metric_name{label="value"} 42
 *
 * METRIC TYPES:
 *   - Gauge: can go up/down (pool size, active users)
 *   - Counter: monotonically increasing (total requests)
 *   - Histogram: observe latencies, auto-generates buckets
 *   - Summary: percentiles without predefined buckets
 *
 * USAGE:
 *   const { registerMetrics, getMetricsEndpoint } = require('./services/metricsExporter');
 *
 *   // Register custom metrics once at startup
 *   registerMetrics();
 *
 *   // In Express:
 *   app.get('/metrics', getMetricsEndpoint);
 *
 * ============================================================
 */

'use strict';

const promClient = require('prom-client');

// ──────────────────────────────────────────────────────────────────────────────
// METRICS REGISTRY
// ──────────────────────────────────────────────────────────────────────────────

const register = new promClient.Registry();

// Auto-collect default metrics (CPU, memory, GC)
promClient.collectDefaultMetrics({ register });

// ──────────────────────────────────────────────────────────────────────────────
// P2P OPERATIONAL METRICS
// ──────────────────────────────────────────────────────────────────────────────

let p2pActiveSessions = null;
let p2pTotalTransfers = null;
let p2pTransferErrors = null;
let p2pBiometricHashMatches = null;

function registerP2PMetrics() {
  // Active concurrent P2P sessions (sender-receiver handshakes)
  p2pActiveSessions = new promClient.Gauge({
    name: 'p2p_active_sessions_total',
    help: 'Number of active P2P biometric transfer sessions (WebRTC handshakes)',
    registers: [register],
  });

  // Total completed P2P transfers (counter)
  p2pTotalTransfers = new promClient.Counter({
    name: 'p2p_transfers_completed_total',
    help: 'Total number of completed P2P biometric transfers',
    labelNames: ['status'],  // success, failed, timeout
    registers: [register],
  });

  // P2P transfer errors
  p2pTransferErrors = new promClient.Counter({
    name: 'p2p_transfer_errors_total',
    help: 'Total P2P transfer errors by error type',
    labelNames: ['error_type'],  // crypto_mismatch, network_timeout, validation_error
    registers: [register],
  });

  // Biometric hash matching success rate
  p2pBiometricHashMatches = new promClient.Gauge({
    name: 'p2p_biometric_hash_match_rate',
    help: 'Biometric hash match success rate (0-100)',
    registers: [register],
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// HTTP REQUEST METRICS
// ──────────────────────────────────────────────────────────────────────────────

let httpRequestDuration = null;
let httpRequestsTotal = null;
let httpRequestSize = null;
let httpResponseSize = null;

function registerHttpMetrics() {
  // HTTP request latency histogram with standard buckets (ms)
  httpRequestDuration = new promClient.Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request latency in seconds',
    labelNames: ['method', 'path', 'status'],
    buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0],  // 1ms to 5s
    registers: [register],
  });

  // Total HTTP requests by method, path, status
  httpRequestsTotal = new promClient.Counter({
    name: 'http_requests_total',
    help: 'Total HTTP requests',
    labelNames: ['method', 'path', 'status'],
    registers: [register],
  });

  // HTTP request body size (bytes)
  httpRequestSize = new promClient.Histogram({
    name: 'http_request_size_bytes',
    help: 'HTTP request body size in bytes',
    labelNames: ['method', 'path'],
    buckets: [100, 1024, 10240, 102400, 1048576],  // 100B to 1MB
    registers: [register],
  });

  // HTTP response body size (bytes)
  httpResponseSize = new promClient.Histogram({
    name: 'http_response_size_bytes',
    help: 'HTTP response body size in bytes',
    labelNames: ['method', 'path', 'status'],
    buckets: [100, 1024, 10240, 102400, 1048576],
    registers: [register],
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// DATABASE POOL METRICS
// ──────────────────────────────────────────────────────────────────────────────

let dbPoolActiveConnections = null;
let dbPoolIdleConnections = null;
let dbPoolWaitingQueue = null;
let dbQueryDuration = null;
let dbQueryErrors = null;

function registerDatabaseMetrics() {
  // Active (in-use) database connections
  dbPoolActiveConnections = new promClient.Gauge({
    name: 'db_pool_active_connections',
    help: 'Number of active database connections',
    labelNames: ['pool_type'],  // master, replica
    registers: [register],
  });

  // Idle (available) database connections
  dbPoolIdleConnections = new promClient.Gauge({
    name: 'db_pool_idle_connections',
    help: 'Number of idle database connections',
    labelNames: ['pool_type'],
    registers: [register],
  });

  // Waiting requests in queue
  dbPoolWaitingQueue = new promClient.Gauge({
    name: 'db_pool_waiting_queue_depth',
    help: 'Number of requests waiting for available connection',
    labelNames: ['pool_type'],
    registers: [register],
  });

  // Database query latency
  dbQueryDuration = new promClient.Histogram({
    name: 'db_query_duration_seconds',
    help: 'Database query execution time in seconds',
    labelNames: ['query_type'],  // select, insert, update, delete
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1.0, 5.0],
    registers: [register],
  });

  // Query errors
  dbQueryErrors = new promClient.Counter({
    name: 'db_query_errors_total',
    help: 'Total database query errors',
    labelNames: ['query_type', 'error_code'],
    registers: [register],
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// REDIS PIPELINE METRICS
// ──────────────────────────────────────────────────────────────────────────────

let redisPipelineLatency = null;
let redisPipelineThroughput = null;
let redisConnectionPoolSize = null;
let redisErrors = null;

function registerRedisMetrics() {
  // Redis pipeline operation latency
  redisPipelineLatency = new promClient.Histogram({
    name: 'redis_pipeline_latency_seconds',
    help: 'Redis pipeline operation latency in seconds',
    labelNames: ['operation', 'pool_type'],  // operation: get, set, del; pool_type: read, write
    buckets: [0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1],  // 0.1ms to 100ms
    registers: [register],
  });

  // Redis pipeline throughput (operations per second)
  redisPipelineThroughput = new promClient.Gauge({
    name: 'redis_pipeline_throughput_ops_per_second',
    help: 'Redis pipeline throughput in operations per second',
    labelNames: ['pool_type'],
    registers: [register],
  });

  // Redis connection pool size
  redisConnectionPoolSize = new promClient.Gauge({
    name: 'redis_pool_size',
    help: 'Redis connection pool size',
    labelNames: ['pool_type', 'state'],  // state: active, idle
    registers: [register],
  });

  // Redis errors
  redisErrors = new promClient.Counter({
    name: 'redis_errors_total',
    help: 'Total Redis operation errors',
    labelNames: ['operation', 'error_type'],
    registers: [register],
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// MEMORY & SYSTEM METRICS
// ──────────────────────────────────────────────────────────────────────────────

let memoryUsagePercentage = null;
let gcCollectionsTotal = null;
let workerMemory = null;

function registerMemoryMetrics() {
  // Worker process memory usage as percentage
  memoryUsagePercentage = new promClient.Gauge({
    name: 'process_memory_usage_percent',
    help: 'Process memory usage as percentage of total',
    registers: [register],
  });

  // Garbage collection collections
  gcCollectionsTotal = new promClient.Counter({
    name: 'nodejs_gc_collections_total',
    help: 'Total garbage collection collections',
    labelNames: ['gc_type'],  // scavenge, mark_sweep, mark_sweep_compact
    registers: [register],
  });

  // Per-worker memory tracking (for multi-worker scenarios)
  workerMemory = new promClient.Gauge({
    name: 'worker_memory_mb',
    help: 'Worker process memory usage in MB',
    labelNames: ['worker_id', 'memory_type'],  // memory_type: rss, heap_used, heap_total
    registers: [register],
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// INITIALIZATION
// ──────────────────────────────────────────────────────────────────────────────

let isRegistered = false;

/**
 * Register all custom metrics.
 * Call this once at application startup.
 */
function registerMetrics() {
  if (isRegistered) {
    return;
  }

  registerP2PMetrics();
  registerHttpMetrics();
  registerDatabaseMetrics();
  registerRedisMetrics();
  registerMemoryMetrics();

  isRegistered = true;
  console.log('[Metrics] Prometheus metrics registered');
}

// ──────────────────────────────────────────────────────────────────────────────
// EXPRESS ENDPOINT HANDLER
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Express handler for GET /metrics endpoint.
 * Requires METRICS_AUTH_TOKEN env variable for authentication.
 * 
 * Usage in Express:
 *   app.get('/metrics', getMetricsEndpoint);
 * 
 * Request:
 *   curl -H "Authorization: Bearer YOUR_TOKEN" http://localhost:8000/metrics
 */
async function getMetricsEndpoint(req, res) {
  // Token-based authentication
  const authToken = process.env.METRICS_AUTH_TOKEN;
  if (authToken) {
    const authHeader = req.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/, '');

    if (token !== authToken) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
  }

  try {
    const metrics = await register.metrics();
    res.set('Content-Type', register.contentType);
    res.end(metrics);
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate metrics' });
    console.error('[Metrics] Error generating metrics:', err);
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// UPDATE FUNCTIONS (Called by application code)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Update P2P active sessions gauge.
 */
function setActiveSessions(count) {
  if (p2pActiveSessions) {
    p2pActiveSessions.set(count);
  }
}

/**
 * Increment P2P transfer counter.
 */
function recordTransferCompletion(status = 'success') {
  if (p2pTotalTransfers) {
    p2pTotalTransfers.inc({ status });
  }
}

/**
 * Record P2P transfer error.
 */
function recordTransferError(errorType = 'unknown') {
  if (p2pTransferErrors) {
    p2pTransferErrors.inc({ error_type: errorType });
  }
}

/**
 * Set biometric hash match rate (0-100).
 */
function setBiometricMatchRate(percentage) {
  if (p2pBiometricHashMatches) {
    p2pBiometricHashMatches.set(Math.min(100, Math.max(0, percentage)));
  }
}

/**
 * Record HTTP request with latency, size metrics.
 */
function recordHttpRequest(method, path, statusCode, durationMs, requestSizeBytes = 0, responseSizeBytes = 0) {
  if (httpRequestDuration) {
    httpRequestDuration.observe(
      { method, path, status: statusCode },
      durationMs / 1000  // Convert to seconds
    );
  }

  if (httpRequestsTotal) {
    httpRequestsTotal.inc({ method, path, status: statusCode });
  }

  if (requestSizeBytes > 0 && httpRequestSize) {
    httpRequestSize.observe({ method, path }, requestSizeBytes);
  }

  if (responseSizeBytes > 0 && httpResponseSize) {
    httpResponseSize.observe({ method, path, status: statusCode }, responseSizeBytes);
  }
}

/**
 * Update database pool connections.
 */
function updateDbPoolMetrics(poolType, active, idle, waiting) {
  if (dbPoolActiveConnections) {
    dbPoolActiveConnections.set({ pool_type: poolType }, active);
  }
  if (dbPoolIdleConnections) {
    dbPoolIdleConnections.set({ pool_type: poolType }, idle);
  }
  if (dbPoolWaitingQueue) {
    dbPoolWaitingQueue.set({ pool_type: poolType }, waiting);
  }
}

/**
 * Record database query latency.
 */
function recordDbQuery(queryType, durationMs) {
  if (dbQueryDuration) {
    dbQueryDuration.observe({ query_type: queryType }, durationMs / 1000);
  }
}

/**
 * Record database query error.
 */
function recordDbError(queryType, errorCode = 'unknown') {
  if (dbQueryErrors) {
    dbQueryErrors.inc({ query_type: queryType, error_code: errorCode });
  }
}

/**
 * Record Redis operation latency.
 */
function recordRedisOperation(operation, poolType, durationMs) {
  if (redisPipelineLatency) {
    redisPipelineLatency.observe(
      { operation, pool_type: poolType },
      durationMs / 1000
    );
  }
}

/**
 * Update Redis pipeline throughput.
 */
function setRedisThroughput(poolType, opsPerSecond) {
  if (redisPipelineThroughput) {
    redisPipelineThroughput.set({ pool_type: poolType }, opsPerSecond);
  }
}

/**
 * Update Redis pool size.
 */
function updateRedisPoolSize(poolType, active, idle) {
  if (redisConnectionPoolSize) {
    redisConnectionPoolSize.set({ pool_type: poolType, state: 'active' }, active);
    redisConnectionPoolSize.set({ pool_type: poolType, state: 'idle' }, idle);
  }
}

/**
 * Record Redis error.
 */
function recordRedisError(operation, errorType = 'unknown') {
  if (redisErrors) {
    redisErrors.inc({ operation, error_type: errorType });
  }
}

/**
 * Update process memory usage percentage.
 */
function updateMemoryMetrics(percentageUsed) {
  if (memoryUsagePercentage) {
    memoryUsagePercentage.set(Math.min(100, Math.max(0, percentageUsed)));
  }
}

/**
 * Record GC collection.
 */
function recordGCCollection(gcType = 'unknown') {
  if (gcCollectionsTotal) {
    gcCollectionsTotal.inc({ gc_type: gcType });
  }
}

/**
 * Update per-worker memory stats.
 */
function updateWorkerMemory(workerId, heapUsedMb, heapTotalMb, rssMb) {
  if (workerMemory) {
    workerMemory.set({ worker_id: workerId, memory_type: 'heap_used' }, heapUsedMb);
    workerMemory.set({ worker_id: workerId, memory_type: 'heap_total' }, heapTotalMb);
    workerMemory.set({ worker_id: workerId, memory_type: 'rss' }, rssMb);
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// EXPORTS
// ──────────────────────────────────────────────────────────────────────────────

module.exports = {
  // Registry and endpoint
  register,
  getMetricsEndpoint,

  // Initialization
  registerMetrics,

  // P2P metrics
  setActiveSessions,
  recordTransferCompletion,
  recordTransferError,
  setBiometricMatchRate,

  // HTTP metrics
  recordHttpRequest,

  // Database metrics
  updateDbPoolMetrics,
  recordDbQuery,
  recordDbError,

  // Redis metrics
  recordRedisOperation,
  setRedisThroughput,
  updateRedisPoolSize,
  recordRedisError,

  // Memory metrics
  updateMemoryMetrics,
  recordGCCollection,
  updateWorkerMemory,
};
