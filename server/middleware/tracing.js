/**
 * ============================================================
 * AirIsDrop — server/middleware/tracing.js
 * Phase 3 Observability: OpenTelemetry W3C Distributed Tracing
 * ============================================================
 *
 * DISTRIBUTED TRACING ARCHITECTURE:
 * ✓ W3C Traceparent (trace-id, parent-id, flags) header propagation
 * ✓ TraceState for vendor-specific trace metadata
 * ✓ Express middleware for automatic request tracing
 * ✓ Context correlation injection into all application logs
 * ✓ Cross-service trace context propagation (Express → FastAPI → Redis → MySQL)
 *
 * W3C TRACEPARENT FORMAT:
 *   traceparent: 00-{traceId}-{spanId}-{traceFlags}
 *
 *   - version (00): W3C Trace Context v1
 *   - traceId: 32 hex digits (128-bit trace identifier)
 *   - spanId: 16 hex digits (64-bit span identifier)
 *   - traceFlags: 2 hex digits (sampled flag, debug flag)
 *
 * EXAMPLE:
 *   traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
 *
 * USAGE:
 *   const express = require('express');
 *   const { initializeTracing, tracingMiddleware } = require('./middleware/tracing');
 *
 *   initializeTracing();
 *   app.use(tracingMiddleware);
 *
 * CONTEXT PROPAGATION:
 *   - Automatic injection into Express request.traceContext
 *   - Available in logs via logger.traceContext()
 *   - Forwarded in upstream HTTP calls (fetch/axios)
 *   - Passed to Redis/MySQL queries for correlation
 * ============================================================
 */

'use strict';

const { trace, context, propagation } = require('@opentelemetry/api');
const crypto = require('crypto');
const logger = require('../services/logger');

// ──────────────────────────────────────────────────────────────────────────────
// TRACE CONTEXT HOLDER (AsyncLocalStorage for Node.js)
// ──────────────────────────────────────────────────────────────────────────────

const { AsyncLocalStorage } = require('async_hooks');
const traceContextStorage = new AsyncLocalStorage();

/**
 * Get the current trace context from async context.
 * Returns null if no context is active.
 */
function getCurrentTraceContext() {
  return traceContextStorage.getStore() || null;
}

/**
 * Set trace context for the current async context.
 * This is automatically called by the middleware.
 */
function setTraceContext(context) {
  traceContextStorage.enterWith(context);
}

// ──────────────────────────────────────────────────────────────────────────────
// TRACE CONTEXT GENERATION & PARSING
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Generate a new trace context (when incoming request has no traceparent).
 * 
 * Returns object:
 *   {
 *     traceId: "4bf92f3577b34da6a3ce929d0e0e4736",     (32 hex)
 *     spanId: "00f067aa0ba902b7",                      (16 hex)
 *     tracestate: "",                                  (vendor extensions)
 *     traceFlags: "01",                                (01 = sampled)
 *     traceparent: "00-{traceId}-{spanId}-{traceFlags}"
 *   }
 */
function generateTraceContext() {
  const version = '00';
  const traceId = crypto.randomBytes(16).toString('hex');
  const spanId = crypto.randomBytes(8).toString('hex');
  const traceFlags = '01';  // Sampled (not debug)

  return {
    version,
    traceId,
    spanId,
    tracestate: '',
    traceFlags,
    traceparent: `${version}-${traceId}-${spanId}-${traceFlags}`,
    sampled: true,
    isNewTrace: true,
  };
}

/**
 * Parse incoming traceparent header.
 * 
 * Expected format: 00-{traceId}-{spanId}-{traceFlags}
 * 
 * Returns object or null if parsing fails.
 */
function parseTraceparent(headerValue) {
  if (!headerValue || typeof headerValue !== 'string') {
    return null;
  }

  const parts = headerValue.split('-');
  if (parts.length !== 4) {
    return null;
  }

  const [version, traceId, spanId, traceFlags] = parts;

  // Validate version (we support 00 only)
  if (version !== '00') {
    return null;
  }

  // Validate hex lengths
  if (traceId.length !== 32 || spanId.length !== 16 || traceFlags.length !== 2) {
    return null;
  }

  // Validate hex characters
  if (!/^[0-9a-f]{32}$/.test(traceId) || !/^[0-9a-f]{16}$/.test(spanId) || !/^[0-9a-f]{2}$/.test(traceFlags)) {
    return null;
  }

  return {
    version,
    traceId,
    spanId,
    tracestate: '',
    traceFlags,
    traceparent: headerValue,
    sampled: (parseInt(traceFlags, 16) & 0x01) === 1,
    isNewTrace: false,
  };
}

/**
 * Generate child span ID from parent trace context.
 * Used when forwarding requests to downstream services.
 */
function generateChildSpanId(parentTraceContext) {
  const childSpanId = crypto.randomBytes(8).toString('hex');
  return {
    ...parentTraceContext,
    spanId: childSpanId,
    traceparent: `${parentTraceContext.version}-${parentTraceContext.traceId}-${childSpanId}-${parentTraceContext.traceFlags}`,
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// EXPRESS MIDDLEWARE
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Express middleware that:
 * 1. Extracts traceparent from incoming request (or generates new)
 * 2. Stores trace context in AsyncLocalStorage
 * 3. Attaches trace context to Express request object
 * 4. Injects traceparent into response headers
 * 5. Logs request with trace context
 */
function tracingMiddleware(req, res, next) {
  // Extract incoming traceparent (or generate new)
  const incomingTraceparent = req.get('traceparent');
  const incomingTracestate = req.get('tracestate') || '';

  let traceContext;
  if (incomingTraceparent) {
    traceContext = parseTraceparent(incomingTraceparent);
    if (!traceContext) {
      // If parsing fails, generate new context
      traceContext = generateTraceContext();
    } else {
      // Inherit trace, but generate new span ID for this request
      traceContext = generateChildSpanId(traceContext);
      traceContext.tracestate = incomingTracestate;
    }
  } else {
    // No incoming traceparent, generate new trace
    traceContext = generateTraceContext();
  }

  // Store in AsyncLocalStorage for all downstream code
  setTraceContext(traceContext);

  // Attach to Express request object
  req.traceContext = traceContext;

  // Inject traceparent into response headers
  res.set('traceparent', traceContext.traceparent);
  if (traceContext.tracestate) {
    res.set('tracestate', traceContext.tracestate);
  }

  // Log request with trace context
  logger.info('[Tracing] Incoming request', {
    traceId: traceContext.traceId,
    spanId: traceContext.spanId,
    method: req.method,
    path: req.path,
    isNewTrace: traceContext.isNewTrace,
    sampled: traceContext.sampled,
  });

  // Hook response to log completion
  const originalSend = res.send;
  res.send = function (data) {
    logger.info('[Tracing] Request completed', {
      traceId: traceContext.traceId,
      spanId: traceContext.spanId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      duration: req.startTime ? Date.now() - req.startTime : null,
    });
    return originalSend.call(this, data);
  };

  // Record request start time for latency tracking
  req.startTime = Date.now();

  next();
}

// ──────────────────────────────────────────────────────────────────────────────
// HELPER: INJECT TRACE CONTEXT INTO HTTP CLIENT REQUESTS
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Utility function to inject trace context into outbound HTTP requests.
 * 
 * Usage with axios:
 *   const headers = injectTraceHeaders({});
 *   axios.get('http://downstream-service/api', { headers });
 * 
 * Usage with fetch:
 *   const headers = injectTraceHeaders({});
 *   fetch('http://downstream-service/api', { headers });
 */
function injectTraceHeaders(headers = {}) {
  const traceContext = getCurrentTraceContext();

  if (!traceContext) {
    return headers;
  }

  // Generate child span for downstream request
  const childContext = generateChildSpanId(traceContext);

  return {
    ...headers,
    'traceparent': childContext.traceparent,
    'tracestate': traceContext.tracestate || '',
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// HELPER: INJECT TRACE CONTEXT INTO DATABASE CALLS
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Utility to get trace context as database query comment.
 * Some databases (MySQL, PostgreSQL) support inline query comments.
 * 
 * Usage:
 *   const dbComment = getTraceCommentForDatabase();
 *   db.query(`SELECT /* ${dbComment} */ * FROM users WHERE id = ?`, [userId]);
 */
function getTraceCommentForDatabase() {
  const traceContext = getCurrentTraceContext();
  if (!traceContext) {
    return '';
  }
  return `trace_id=${traceContext.traceId} span_id=${traceContext.spanId}`;
}

// ──────────────────────────────────────────────────────────────────────────────
// INITIALIZATION (Optional: Full OpenTelemetry Setup)
// ──────────────────────────────────────────────────────────────────────────────

let isInitialized = false;

/**
 * Initialize full OpenTelemetry tracing (exporters, processors, etc).
 * This is optional; the middleware works without it for local tracing.
 * 
 * For production, you'd typically:
 * 1. Configure OTLP HTTP exporter to send traces to Jaeger/DataDog/etc
 * 2. Set up trace sampling policies
 * 3. Enable automatic instrumentation (Express, MySQL, Redis)
 */
function initializeTracing() {
  if (isInitialized) {
    return;
  }

  const { NodeSDK } = require('@opentelemetry/sdk-node');
  const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
  const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
  const { Resource } = require('@opentelemetry/resources');
  const { SemanticResourceAttributes } = require('@opentelemetry/semantic-conventions');

  const otlpExporter = new OTLPTraceExporter({
    url: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318/v1/traces',
  });

  const sdk = new NodeSDK({
    resource: new Resource({
      [SemanticResourceAttributes.SERVICE_NAME]: 'airisdrop-backend',
      [SemanticResourceAttributes.SERVICE_VERSION]: '1.1.0',
      environment: process.env.NODE_ENV || 'development',
    }),
    traceExporter: otlpExporter,
    instrumentations: [getNodeAutoInstrumentations()],
  });

  sdk.start();

  console.log('[Tracing] OpenTelemetry SDK initialized');
  isInitialized = true;

  // Graceful shutdown
  process.on('SIGTERM', () => {
    sdk.shutdown()
      .then(() => console.log('[Tracing] OpenTelemetry SDK shut down cleanly'))
      .catch(err => console.error('[Tracing] Error shutting down SDK:', err));
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// EXPORTS
// ──────────────────────────────────────────────────────────────────────────────

module.exports = {
  // Middleware
  tracingMiddleware,

  // Configuration
  initializeTracing,

  // Context access
  getCurrentTraceContext,
  setTraceContext,

  // Utilities
  generateTraceContext,
  parseTraceparent,
  generateChildSpanId,
  injectTraceHeaders,
  getTraceCommentForDatabase,
};
