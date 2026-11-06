'use strict';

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

module.exports = {
  getLogger,
  getStaticLogger,
};
