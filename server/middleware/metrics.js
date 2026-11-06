'use strict';

/**
 * ============================================================
 * AirIsDrop — middleware/metrics.js
 * Phase 3: Prometheus Observability & Metrics Exporter
 * ============================================================
 *
 * Exports comprehensive metrics for Prometheus scraping:
 * - HTTP request latency by route & status code
 * - Active P2P sessions gauge
 * - Redis session lookup latency
 * - FSK demodulation success rate
 * - Database query duration
 * - Rate limiter rejections
 *
 * Endpoint: GET /metrics (gated by METRICS_TOKEN or internal subnet)
 * Scrape interval: 15 seconds (recommended)
 *
 * Usage:
 *   const metricsMiddleware = require('./metrics');
 *   app.use(metricsMiddleware.middleware);
 *   app.get('/metrics', metricsMiddleware.metricsHandler);
 * ============================================================
 */

const client = require('prom-client');

// ── Prometheus Registry ────────────────────────────────────────────────────

// Use default registry (global)
const register = client.register;

// ── Metric Definitions ─────────────────────────────────────────────────────

/**
 * HTTP Request Duration (Histogram)
 * Tracks response time by route and status code
 */
const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request latency in seconds by route and status code',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.001, 0.01, 0.05, 0.1, 0.5, 1, 2, 5],
});

/**
 * Active P2P Sessions (Gauge)
 * Current count of live transfer sessions
 */
const p2pActiveSessions = new client.Gauge({
  name: 'p2p_active_sessions_total',
  help: 'Number of active P2P transfer sessions',
  labelNames: ['signal_type'],  // ULTRASONIC_FSK, QR_CODE, NFC, MANUAL
});

/**
 * Redis Session Lookup Latency (Histogram)
 * Measures performance of session store retrieval
 */
const redisSessionLatency = new client.Histogram({
  name: 'redis_session_lookup_latency_seconds',
  help: 'Redis session lookup latency in seconds',
  labelNames: ['operation'],  // get, set, delete, update
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1],
});

/**
 * FSK Demodulation Success Rate (Counter)
 * Tracks ultrasonic FSK demodulation outcomes
 */
const fskDemodulationSuccess = new client.Counter({
  name: 'fsk_demodulation_success_total',
  help: 'FSK demodulation successful decodes (counter)',
});

const fskDemodulationFailure = new client.Counter({
  name: 'fsk_demodulation_failure_total',
  help: 'FSK demodulation failed decodes (counter)',
});

/**
 * FSK Demodulation Bit Error Rate (Histogram)
 */
const fskBitErrorRate = new client.Histogram({
  name: 'fsk_bit_error_rate',
  help: 'FSK bit error rate (0.0-1.0)',
  buckets: [0.0, 0.01, 0.05, 0.1, 0.2, 0.5],
});

/**
 * Database Query Duration (Histogram)
 * Tracks Master vs Replica query performance
 */
const dbQueryDuration = new client.Histogram({
  name: 'db_query_duration_seconds',
  help: 'Database query latency by pool type',
  labelNames: ['pool_type', 'operation'],  // master/replica, select/insert/update/delete
  buckets: [0.001, 0.01, 0.05, 0.1, 0.5, 1],
});

/**
 * Rate Limiter Rejections (Counter)
 * Tracks requests rejected by rate limiting
 */
const rateLimiterRejections = new client.Counter({
  name: 'rate_limiter_rejections_total',
  help: 'Requests rejected by rate limiter',
  labelNames: ['limiter_type', 'ip'],  // auth/session/api/health
});

/**
 * Circuit Breaker State (Gauge)
 * 1 = Open (failing), 0 = Closed (healthy)
 */
const circuitBreakerState = new client.Gauge({
  name: 'circuit_breaker_state',
  help: 'Circuit breaker state (1=open/failing, 0=closed/healthy)',
  labelNames: ['component'],  // replica_pool, redis, vision_api
});

/**
 * Session Storage Size (Gauge)
 * Tracks memory usage of active sessions
 */
const sessionStorageSize = new client.Gauge({
  name: 'session_storage_size_bytes',
  help: 'Estimated size of active sessions in memory (bytes)',
});

/**
 * Authentication Events (Counter)
 * Tracks login attempts, token refreshes, logout
 */
const authTokenEvents = new client.Counter({
  name: 'auth_token_events_total',
  help: 'Authentication events (login/refresh/logout)',
  labelNames: ['event_type'],  // login/refresh/logout/failure
});

/**
 * Fingerprint Mismatch Detections (Counter)
 * Tracks suspected token theft attempts
 */
const fingerprintMismatches = new client.Counter({
  name: 'fingerprint_mismatch_detections_total',
  help: 'Fingerprint mismatch events (possible token theft)',
});

// ── Middleware: Request Tracking ────────────────────────────────────────────

/**
 * Express middleware to track HTTP metrics.
 * Place early in middleware stack to capture all routes.
 */
function metricsMiddleware(req, res, next) {
  // Skip metrics endpoint itself
  if (req.path === '/metrics') {
    return next();
  }

  const startTime = Date.now();

  // Capture response when headers are sent
  res.on('finish', () => {
    const duration = (Date.now() - startTime) / 1000;  // Convert to seconds
    
    // Normalize route (e.g., /api/users/123 → /api/users/:id)
    const route = normalizeRoute(req.path);
    const statusCode = res.statusCode;
    const method = req.method;

    // Record metric
    httpRequestDuration
      .labels(method, route, statusCode)
      .observe(duration);
  });

  next();
}

/**
 * Normalize route paths to reduce cardinality.
 * Converts /api/users/123 → /api/users/:id
 */
function normalizeRoute(path) {
  // Remove numeric IDs and UUIDs
  return path
    .replace(/\/\d+/g, '/:id')
    .replace(/\/[a-f0-9-]{36}/g, '/:uuid')
    .split('?')[0];  // Remove query string
}

// ── Metrics Handler ────────────────────────────────────────────────────────

/**
 * Express handler for /metrics endpoint.
 * Gate with METRICS_TOKEN or internal subnet check.
 */
async function metricsHandler(req, res) {
  try {
    // ── Security: Verify token or internal IP ──────────────────────────────

    const metricsToken = process.env.METRICS_TOKEN || null;
    const authHeader = req.headers['authorization'] || '';

    if (metricsToken) {
      const tokenMatch = authHeader.match(/^Bearer (.+)$/);
      if (!tokenMatch || tokenMatch[1] !== metricsToken) {
        console.warn('[metrics] Unauthorized /metrics access attempt from', req.ip);
        return res.status(401).json({ error: 'Unauthorized' });
      }
    } else {
      // Fall back to internal subnet check (127.0.0.1, 10.x, 172.16.x, 192.168.x)
      const clientIp = req.ip || '';
      if (!isInternalIp(clientIp)) {
        console.warn('[metrics] /metrics access denied for external IP:', clientIp);
        return res.status(403).json({ error: 'Forbidden' });
      }
    }

    // ── Collect metrics ────────────────────────────────────────────────────

    // Add custom gauges/counters here as needed
    // Example: sessionStorageSize.set(calculateSessionMemory());

    // ── Return Prometheus text format ──────────────────────────────────────

    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());

  } catch (err) {
    console.error('[metrics] Error collecting metrics:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Check if IP is internal (private network or loopback).
 */
function isInternalIp(ip) {
  // Remove IPv6 prefix if present
  const normalized = ip.replace(/^::ffff:/, '');
  
  // Loopback
  if (normalized === '127.0.0.1' || normalized === '::1') return true;
  
  // Private ranges
  if (/^10\./.test(normalized)) return true;           // 10.0.0.0/8
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(normalized)) return true;  // 172.16.0.0/12
  if (/^192\.168\./.test(normalized)) return true;     // 192.168.0.0/16
  
  return false;
}

// ── Metric Helpers (for application use) ────────────────────────────────────

/**
 * Record P2P session start/stop.
 */
function recordP2pSessionStart(signalType = 'ULTRASONIC_FSK') {
  p2pActiveSessions.labels(signalType).inc();
}

function recordP2pSessionEnd(signalType = 'ULTRASONIC_FSK') {
  p2pActiveSessions.labels(signalType).dec();
}

/**
 * Record Redis operation latency.
 */
function recordRedisLatency(operation, latencySeconds) {
  redisSessionLatency.labels(operation).observe(latencySeconds);
}

/**
 * Record FSK demodulation result.
 */
function recordFskDemodulation(success, bitErrorRate = null) {
  if (success) {
    fskDemodulationSuccess.inc();
  } else {
    fskDemodulationFailure.inc();
  }
  
  if (bitErrorRate !== null && bitErrorRate >= 0 && bitErrorRate <= 1) {
    fskBitErrorRate.observe(bitErrorRate);
  }
}

/**
 * Record database query.
 */
function recordDbQuery(poolType, operation, latencySeconds) {
  dbQueryDuration.labels(poolType, operation).observe(latencySeconds);
}

/**
 * Record rate limiter rejection.
 */
function recordRateLimitRejection(limiterType, ip) {
  rateLimiterRejections.labels(limiterType, ip).inc();
}

/**
 * Update circuit breaker state.
 */
function updateCircuitBreakerState(component, isOpen) {
  circuitBreakerState.labels(component).set(isOpen ? 1 : 0);
}

/**
 * Record authentication event.
 */
function recordAuthEvent(eventType) {
  authTokenEvents.labels(eventType).inc();
}

/**
 * Record fingerprint mismatch.
 */
function recordFingerprintMismatch() {
  fingerprintMismatches.inc();
}

// ── Exports ────────────────────────────────────────────────────────────────

module.exports = {
  // Middleware & handlers
  middleware: metricsMiddleware,
  metricsHandler,

  // Metric recording functions
  recordP2pSessionStart,
  recordP2pSessionEnd,
  recordRedisLatency,
  recordFskDemodulation,
  recordDbQuery,
  recordRateLimitRejection,
  updateCircuitBreakerState,
  recordAuthEvent,
  recordFingerprintMismatch,

  // Prometheus registry (for testing)
  register,

  // Metric objects (for direct access if needed)
  metrics: {
    httpRequestDuration,
    p2pActiveSessions,
    redisSessionLatency,
    fskDemodulationSuccess,
    fskDemodulationFailure,
    fskBitErrorRate,
    dbQueryDuration,
    rateLimiterRejections,
    circuitBreakerState,
    sessionStorageSize,
    authTokenEvents,
    fingerprintMismatches,
  },
};
