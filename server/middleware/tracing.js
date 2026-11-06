'use strict';

/**
 * ============================================================
 * AirIsDrop — middleware/tracing.js
 * Phase 3: OpenTelemetry Distributed Tracing
 * ============================================================
 *
 * Implements W3C Trace Context (traceparent header) for
 * distributed tracing across microservices:
 * - Node.js signaling API
 * - Python FastAPI vision server
 * - External vision processing services
 *
 * Trace format: 00-traceId-spanId-flags
 * Example: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
 *
 * Usage:
 *   const { tracingMiddleware, getTraceContext } = require('./tracing');
 *   app.use(tracingMiddleware);
 *   
 *   // In request handlers:
 *   const traceContext = getTraceContext(req);
 *   // Pass traceContext to downstream services
 * ============================================================
 */

const crypto = require('crypto');

// ── Trace Context Constants ─────────────────────────────────────────────────

const TRACE_VERSION = '00';
const TRACE_FLAGS_SAMPLED = '01';
const TRACE_FLAGS_NOT_SAMPLED = '00';

// ── Trace State Storage ─────────────────────────────────────────────────────

// Store trace context per request (using WeakMap to avoid memory leaks)
const traceContextMap = new WeakMap();

// ── Trace ID & Span ID Generation ───────────────────────────────────────────

/**
 * Generate a random 128-bit trace ID (32 hex chars).
 * Must not be all zeros.
 */
function generateTraceId() {
  let traceId;
  do {
    traceId = crypto.randomBytes(16).toString('hex');
  } while (traceId === '00000000000000000000000000000000');
  return traceId;
}

/**
 * Generate a random 64-bit span ID (16 hex chars).
 * Must not be all zeros.
 */
function generateSpanId() {
  let spanId;
  do {
    spanId = crypto.randomBytes(8).toString('hex');
  } while (spanId === '0000000000000000');
  return spanId;
}

/**
 * Parse W3C traceparent header.
 * Format: 00-traceId-spanId-flags
 * 
 * Returns: { traceId, parentSpanId, flags, isValid }
 */
function parseTraceparent(header) {
  if (!header || typeof header !== 'string') {
    return { isValid: false };
  }

  const parts = header.trim().split('-');
  if (parts.length < 4) {
    return { isValid: false };
  }

  const [version, traceId, spanId, flags] = parts;

  // Validate format
  if (version !== TRACE_VERSION) {
    console.warn('[tracing] Invalid trace version:', version);
    return { isValid: false };
  }

  if (!/^[a-f0-9]{32}$/.test(traceId)) {
    console.warn('[tracing] Invalid trace ID format:', traceId);
    return { isValid: false };
  }

  if (!/^[a-f0-9]{16}$/.test(spanId)) {
    console.warn('[tracing] Invalid span ID format:', spanId);
    return { isValid: false };
  }

  if (!/^[01]{2}$/.test(flags)) {
    console.warn('[tracing] Invalid flags:', flags);
    return { isValid: false };
  }

  return {
    isValid: true,
    traceId,
    parentSpanId: spanId,
    isSampled: flags === TRACE_FLAGS_SAMPLED,
    flags,
  };
}

/**
 * Build W3C traceparent header string.
 */
function buildTraceparent(traceId, spanId, isSampled = true) {
  const flags = isSampled ? TRACE_FLAGS_SAMPLED : TRACE_FLAGS_NOT_SAMPLED;
  return `${TRACE_VERSION}-${traceId}-${spanId}-${flags}`;
}

// ── Trace Context Object ────────────────────────────────────────────────────

/**
 * Represents a single trace context.
 */
class TraceContext {
  constructor(traceId, spanId, parentSpanId = null, isSampled = true) {
    this.traceId = traceId;
    this.spanId = spanId;
    this.parentSpanId = parentSpanId;
    this.isSampled = isSampled;
    this.startTime = Date.now();
    this.attributes = {};
  }

  /**
   * Get traceparent header value for downstream requests.
   */
  toHeader() {
    // Generate new span ID for the child span
    const childSpanId = generateSpanId();
    return buildTraceparent(this.traceId, childSpanId, this.isSampled);
  }

  /**
   * Get tracestate header (vendor-specific, optional).
   */
  toTracestate() {
    // Format: vendorName=value,vendorName2=value2
    // Example: "airisdrop=sampled:true,region:us-west-2"
    const parts = [];
    if (this.attributes.region) parts.push(`airisdrop:region=${this.attributes.region}`);
    if (this.attributes.userId) parts.push(`airisdrop:user=${this.attributes.userId}`);
    return parts.length > 0 ? parts.join(',') : '';
  }

  /**
   * Set custom attribute on trace.
   */
  setAttribute(key, value) {
    this.attributes[key] = value;
  }

  /**
   * Get duration in milliseconds.
   */
  getDuration() {
    return Date.now() - this.startTime;
  }
}

// ── Express Middleware ──────────────────────────────────────────────────────

/**
 * Express middleware to extract or create trace context.
 * Must be placed early in middleware stack.
 */
function tracingMiddleware(req, res, next) {
  let traceContext;

  // Try to extract trace context from request headers
  const incomingTraceparent = req.headers['traceparent'];
  
  if (incomingTraceparent) {
    const parsed = parseTraceparent(incomingTraceparent);
    if (parsed.isValid) {
      // Use incoming trace ID, but generate new span ID for this request
      traceContext = new TraceContext(
        parsed.traceId,
        generateSpanId(),
        parsed.parentSpanId,
        parsed.isSampled
      );
      console.log(`[tracing] Propagated trace: ${parsed.traceId}`);
    } else {
      // Invalid header, create new trace
      traceContext = new TraceContext(generateTraceId(), generateSpanId());
      console.warn('[tracing] Invalid incoming traceparent, creating new trace');
    }
  } else {
    // No trace context, create new one
    traceContext = new TraceContext(generateTraceId(), generateSpanId());
  }

  // Extract tracestate for vendor-specific data
  const incomingTracestate = req.headers['tracestate'] || '';
  if (incomingTracestate) {
    // Parse tracestate and extract relevant info
    // Format: vendorName=value,vendorName2=value2
    const pairs = incomingTracestate.split(',');
    pairs.forEach(pair => {
      const [vendor, value] = pair.trim().split('=');
      if (vendor === 'airisdrop' && value) {
        const [key, val] = value.split(':');
        traceContext.setAttribute(key, val);
      }
    });
  }

  // Attach trace context to request
  traceContextMap.set(req, traceContext);

  // Attach to res for response headers
  traceContextMap.set(res, traceContext);

  // Add trace headers to response
  res.setHeader('traceparent', buildTraceparent(traceContext.traceId, traceContext.spanId, traceContext.isSampled));
  
  const tracestate = traceContext.toTracestate();
  if (tracestate) {
    res.setHeader('tracestate', tracestate);
  }

  // Log request with trace ID
  const method = req.method;
  const path = req.path;
  const traceId = traceContext.traceId.substring(0, 8);
  console.log(`[${traceId}] ${method} ${path}`);

  next();
}

/**
 * Get trace context for a request.
 */
function getTraceContext(req) {
  return traceContextMap.get(req) || null;
}

/**
 * Get trace context for a response.
 */
function getTraceContextFromResponse(res) {
  return traceContextMap.get(res) || null;
}

// ── HTTP Client Integration ─────────────────────────────────────────────────

/**
 * Build trace headers for downstream HTTP requests.
 * Use this when making calls to other services.
 */
function buildTraceHeaders(req) {
  const traceContext = getTraceContext(req);
  if (!traceContext) {
    // No trace context, create one
    const newContext = new TraceContext(generateTraceId(), generateSpanId());
    return {
      traceparent: newContext.toHeader(),
      tracestate: newContext.toTracestate(),
    };
  }

  return {
    traceparent: traceContext.toHeader(),
    tracestate: traceContext.toTracestate(),
  };
}

/**
 * Convenience function to make traced HTTP request.
 * Example usage:
 *   const result = await makeTracedRequest(req, {
 *     method: 'POST',
 *     url: 'http://vision-service/analyze',
 *     body: imageData,
 *   });
 */
async function makeTracedRequest(req, options = {}) {
  const https = require('https');
  const http = require('http');

  return new Promise((resolve, reject) => {
    const url = new URL(options.url);
    const isHttps = url.protocol === 'https:';
    const httpModule = isHttps ? https : http;

    // Add trace headers to request
    const headers = {
      ...options.headers,
      ...buildTraceHeaders(req),
    };

    const requestOptions = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: options.method || 'GET',
      headers,
      timeout: options.timeout || 30000,
    };

    const clientReq = httpModule.request(requestOptions, (res) => {
      let data = '';

      res.on('data', (chunk) => {
        data += chunk;
      });

      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: data,
        });
      });
    });

    clientReq.on('error', reject);
    clientReq.on('timeout', () => {
      clientReq.destroy();
      reject(new Error('Request timeout'));
    });

    if (options.body) {
      clientReq.write(options.body);
    }

    clientReq.end();
  });
}

// ── Exports ─────────────────────────────────────────────────────────────────

module.exports = {
  // Middleware
  tracingMiddleware,

  // Trace context access
  getTraceContext,
  getTraceContextFromResponse,

  // Trace header utilities
  buildTraceHeaders,
  buildTraceparent,
  parseTraceparent,

  // ID generation
  generateTraceId,
  generateSpanId,

  // HTTP integration
  makeTracedRequest,

  // Classes
  TraceContext,

  // Constants
  TRACE_VERSION,
  TRACE_FLAGS_SAMPLED,
  TRACE_FLAGS_NOT_SAMPLED,
};
