/**
 * ============================================================
 * Phase 1: Request Correlation & Distributed Tracing
 * ============================================================
 *
 * Implements request correlation IDs for end-to-end tracing:
 * - Generates UUID v4 for each request (if not present)
 * - Attaches to req.correlationId for use in handlers
 * - Returned in X-Correlation-ID response header
 * - Integrated into structured logging
 *
 * This enables:
 * - Cross-service request tracing in distributed systems
 * - Better debugging of multi-step flows
 * - Audit trail linking
 * ============================================================
 */

'use strict';

const crypto = require('crypto');

/**
 * Generate a UUID v4 string.
 */
function generateUUIDv4() {
  return crypto.randomUUID();
}

/**
 * Extract correlation ID from incoming request.
 * If missing, generate a new UUID v4.
 */
function extractOrGenerateCorrelationId(req) {
  // Check for incoming correlation ID (from client or upstream service)
  const incomingId =
    req.headers['x-correlation-id'] ||
    req.headers['x-request-id'] ||
    req.headers['correlation-id'];

  if (incomingId && typeof incomingId === 'string' && incomingId.length < 256) {
    return incomingId; // Trust upstream
  }

  // Generate new UUID v4
  return generateUUIDv4();
}

/**
 * Middleware: Attach correlation ID to request and response.
 * Call this early in the middleware stack (after body parsing).
 */
function correlationMiddleware(req, res, next) {
  req.correlationId = extractOrGenerateCorrelationId(req);

  // Set response header immediately
  res.setHeader('X-Correlation-ID', req.correlationId);

  // Attach to res.locals for template rendering (if needed)
  res.locals.correlationId = req.correlationId;

  // Log correlation ID for this request
  console.log(`[Correlation] ${req.correlationId} ${req.method} ${req.path}`);

  next();
}

/**
 * Decorator: Add correlation ID to log messages.
 * Used by structured logging (see ../utils/logger.js).
 */
function formatLogWithCorrelationId(correlationId, level, message, context = {}) {
  return {
    timestamp: new Date().toISOString(),
    correlationId,
    level,
    message,
    ...context,
  };
}

/**
 * Retrieve correlation ID from request (for use in handlers/services).
 */
function getCorrelationId(req) {
  return req?.correlationId || 'unknown';
}

module.exports = {
  generateUUIDv4,
  extractOrGenerateCorrelationId,
  correlationMiddleware,
  formatLogWithCorrelationId,
  getCorrelationId,
};
