'use strict';

const crypto = require('crypto');

const SENSITIVE_KEY_RE = /(password|pass|secret|token|authorization|cookie|private_key|api_key|jwt|hash|salt|pin|ca_pem|service_account|biometric_cipher_key|dek)/i;

const MAX_LOG_BUFFER = 200;
const _recentLogs = [];
const _statusMetrics = {
  totalRequests: 0,
  status401: 0,
  status403: 0,
  status413: 0,
  status5xx: 0,
  status5xxUnhandled: 0,
  status503FailClosed: 0,
  last5xx: null,
};

/**
 * P1-A4: Recursively redact secret/PII fields before emitting structured JSON logs.
 */
function redactSensitiveData(value, depth = 0) {
  if (depth > 4) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Redact inline Bearer tokens or JWTs
    return value
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[JWT_REDACTED]');
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * P1-A4: Emit a single-line structured JSON log with redaction.
 */
function logStructured(level, message, meta = {}) {
  const safeMeta = redactSensitiveData(meta) || {};
  const entry = {
    timestamp: new Date().toISOString(),
    level: String(level || 'INFO').toUpperCase(),
    service: 'airisdrop-api',
    message: redactSensitiveData(String(message || '')),
    ...safeMeta,
  };
  const line = JSON.stringify(entry);
  _recentLogs.push(entry);
  if (_recentLogs.length > MAX_LOG_BUFFER) {
    _recentLogs.shift();
  }
  if (entry.level === 'ERROR' || entry.level === 'FATAL') {
    console.error(line);
  } else if (entry.level === 'WARN') {
    console.warn(line);
  } else {
    console.log(line);
  }
  return entry;
}

/**
 * P1-A4: Express middleware attaching requestId/traceId and logging completion.
 */
function requestLoggingMiddleware(req, res, next) {
  const start = req.startTime || Date.now();
  const requestId = req.correlationId || req.headers['x-request-id'] || crypto.randomUUID();
  const traceId = req.headers['x-trace-id'] || req.headers['x-cloud-trace-context'] || requestId;

  req.requestId = requestId;
  req.traceId = traceId;
  if (!res.headersSent) {
    res.setHeader('X-Request-ID', requestId);
  }

  res.on('finish', () => {
    const durationMs = Date.now() - start;
    const status = res.statusCode;
    const reqPath = req.originalUrl ? req.originalUrl.split('?')[0] : req.path;
    _statusMetrics.totalRequests += 1;
    if (status === 401) _statusMetrics.status401 += 1;
    else if (status === 403) _statusMetrics.status403 += 1;
    else if (status === 413) _statusMetrics.status413 += 1;
    else if (status >= 500) {
      _statusMetrics.status5xx += 1;
      if (status === 503) {
        _statusMetrics.status503FailClosed += 1;
      } else {
        _statusMetrics.status5xxUnhandled += 1;
      }
      _statusMetrics.last5xx = {
        status,
        path: String(reqPath || '').slice(0, 120),
        errorCode: res.locals?.errorCode || null,
        requestId,
        traceId,
        kind: status === 503 ? 'FAIL_CLOSED_503' : 'UNHANDLED_5XX',
        timestamp: new Date().toISOString(),
      };
    }
    const level = status === 503 ? 'WARN' : status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'INFO';
    logStructured(level, 'http_request', {
      requestId,
      traceId,
      method: req.method,
      path: reqPath,
      status,
      durationMs,
      ...(status >= 500 ? { errorCode: res.locals?.errorCode || null, kind: status === 503 ? 'FAIL_CLOSED_503' : 'UNHANDLED_5XX' } : {}),
    });
  });

  next();
}

/**
 * ============================================================
 * AirIsDrop — services/logger.js
 * Structured logging with correlation ID integration
 * ============================================================
 *
 * Provides a structured logger that:
 * - Automatically includes correlation ID from req context
 * - Sanitizes sensitive data for production logging
 * - Maintains consistent log format across all services
 * - Integrates with request correlation tracking (Phase 1)
 *
 * Usage:
 *   const { getLogger } = require('../services/logger');
 *   const log = getLogger(req);
 *   
 *   log.info('User authenticated', { userId: user.id, email: user.email });
 *   log.warn('Rate limit exceeded', { ip: req.ip, limit: 'auth' });
 *   log.error('Database error', { code: err.code, message: err.message });
 * ============================================================
 */

/**
 * Get a logger instance bound to a request context.
 * Includes correlation ID in all log entries.
 * 
 * @param {Object} req - Express request object (optional)
 * @returns {Object} Logger with info/warn/error methods
 */
function getLogger(req) {
  const correlationId = req?.correlationId || 'unknown';
  const userId = req?.user?.id || req?.user?.uid || 'anonymous';
  const ip = req?.ip || 'unknown';

  return {
    /**
     * Log info level message with context
     * @param {string} message - Log message
     * @param {Object} context - Additional context to log
     */
    info(message, context = {}) {
      const logEntry = {
        level: 'INFO',
        timestamp: new Date().toISOString(),
        correlationId,
        userId,
        ip,
        message,
        ...context,
      };
      console.log(JSON.stringify(logEntry));
    },

    /**
     * Log warning level message with context
     * @param {string} message - Log message
     * @param {Object} context - Additional context to log
     */
    warn(message, context = {}) {
      const logEntry = {
        level: 'WARN',
        timestamp: new Date().toISOString(),
        correlationId,
        userId,
        ip,
        message,
        ...context,
      };
      console.warn(JSON.stringify(logEntry));
    },

    /**
     * Log error level message with context
     * @param {string} message - Log message
     * @param {Object} error - Error object or context
     */
    error(message, error = {}) {
      const logEntry = {
        level: 'ERROR',
        timestamp: new Date().toISOString(),
        correlationId,
        userId,
        ip,
        message,
        errorCode: error.code || error.name || 'UNKNOWN',
        errorMessage: error.message || String(error),
        errorStack: error.stack ? error.stack.split('\n').slice(0, 3) : undefined,
        ...error,
      };
      console.error(JSON.stringify(logEntry));
    },

    /**
     * Log security event (authentication, authorization, rate limiting)
     * @param {string} eventType - Type of security event
     * @param {Object} context - Event details
     */
    security(eventType, context = {}) {
      const logEntry = {
        level: 'SECURITY',
        timestamp: new Date().toISOString(),
        correlationId,
        userId,
        ip,
        eventType,
        ...context,
      };
      console.warn(JSON.stringify(logEntry));
    },

    /**
     * Log audit event (user actions, token rotation, revocation)
     * @param {string} eventType - Type of audit event
     * @param {Object} context - Event details
     */
    audit(eventType, context = {}) {
      const logEntry = {
        level: 'AUDIT',
        timestamp: new Date().toISOString(),
        correlationId,
        userId,
        ip,
        eventType,
        ...context,
      };
      console.log(JSON.stringify(logEntry));
    },

    /**
     * Get correlation ID for this logger instance
     * @returns {string} Correlation ID
     */
    getCorrelationId() {
      return correlationId;
    },
  };
}

/**
 * Create a logger with static correlation ID (for non-request contexts)
 * Used for background jobs, cron tasks, etc.
 * 
 * @param {string} correlationId - Static correlation ID
 * @param {string} context - Additional context (job name, etc.)
 * @returns {Object} Logger instance
 */
function getStaticLogger(correlationId = 'static', context = {}) {
  return {
    info(message, ctx = {}) {
      console.log(JSON.stringify({
        level: 'INFO',
        timestamp: new Date().toISOString(),
        correlationId,
        message,
        ...context,
        ...ctx,
      }));
    },

    warn(message, ctx = {}) {
      console.warn(JSON.stringify({
        level: 'WARN',
        timestamp: new Date().toISOString(),
        correlationId,
        message,
        ...context,
        ...ctx,
      }));
    },

    error(message, error = {}) {
      console.error(JSON.stringify({
        level: 'ERROR',
        timestamp: new Date().toISOString(),
        correlationId,
        message,
        errorCode: error.code || error.name || 'UNKNOWN',
        errorMessage: error.message || String(error),
        ...context,
      }));
    },

    audit(eventType, ctx = {}) {
      console.log(JSON.stringify({
        level: 'AUDIT',
        timestamp: new Date().toISOString(),
        correlationId,
        eventType,
        ...context,
        ...ctx,
      }));
    },

    getCorrelationId() {
      return correlationId;
    },
  };
}

function getRecentLogs(limit = 50) {
  const n = Math.max(1, Math.min(MAX_LOG_BUFFER, parseInt(limit, 10) || 50));
  return _recentLogs.slice(-n).reverse();
}

function getObservabilityMetrics() {
  return { ..._statusMetrics, bufferedLogs: _recentLogs.length };
}

function _resetMetricsForTests() {
  _statusMetrics.totalRequests = 0;
  _statusMetrics.status401 = 0;
  _statusMetrics.status403 = 0;
  _statusMetrics.status413 = 0;
  _statusMetrics.status5xx = 0;
  _statusMetrics.status5xxUnhandled = 0;
  _statusMetrics.status503FailClosed = 0;
  _statusMetrics.last5xx = null;
}

module.exports = {
  getLogger,
  getStaticLogger,
  redactSensitiveData,
  logStructured,
  requestLoggingMiddleware,
  getRecentLogs,
  getObservabilityMetrics,
  _resetMetricsForTests,
};
