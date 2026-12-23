'use strict';

/**
 * ============================================================
 * AirIsDrop — P2-A4: Global Request Validation & Boundary Middleware
 * ============================================================
 * Enforces deterministic request-boundary hygiene without breaking:
 *   - multipart/form-data file uploads
 *   - /api/v1/payments/webhook raw-body 64 KB handling
 *   - empty-body POST endpoints (e.g., /logout, /refresh)
 *   - 21-point MediaPipe hand landmark payloads
 * ============================================================
 */

const { logStructured } = require('../services/logger');

const SESSION_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const HEADER_CONTROL_RE = /[\r\n\x00]/;
const MAX_JSON_DEPTH = 12;
const MAX_JSON_KEYS = 2000;

const ALLOWED_WRITE_CONTENT_TYPES = [
  'application/json',
  'multipart/form-data',
  'application/x-www-form-urlencoded',
  'application/octet-stream',
];

function measureObjectBounds(value, depth = 0, state = { keys: 0 }) {
  if (depth > MAX_JSON_DEPTH) {
    return { ok: false, reason: 'JSON_DEPTH_EXCEEDED' };
  }
  if (value === null || typeof value !== 'object' || Buffer.isBuffer(value)) {
    return { ok: true };
  }
  if (Array.isArray(value)) {
    state.keys += value.length;
    if (state.keys > MAX_JSON_KEYS) {
      return { ok: false, reason: 'JSON_KEY_LIMIT_EXCEEDED' };
    }
    for (let i = 0; i < value.length; i++) {
      const res = measureObjectBounds(value[i], depth + 1, state);
      if (!res.ok) return res;
    }
    return { ok: true };
  }
  const keys = Object.keys(value);
  state.keys += keys.length;
  if (state.keys > MAX_JSON_KEYS) {
    return { ok: false, reason: 'JSON_KEY_LIMIT_EXCEEDED' };
  }
  for (const k of keys) {
    const res = measureObjectBounds(value[k], depth + 1, state);
    if (!res.ok) return res;
  }
  return { ok: true };
}

function isValidSessionId(sessionId) {
  return typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId);
}

function validateSessionIdParam(paramName = 'sessionId') {
  return (req, res, next) => {
    const val = req.params?.[paramName];
    if (!isValidSessionId(val)) {
      logStructured('WARN', 'invalid_session_id_param', {
        requestId: req?.requestId || req?.correlationId || 'unknown',
        method: req?.method,
        path: req?.path,
        paramName,
      });
      return res.status(400).json({
        error: 'Bad Request',
        error_type: 'INVALID_SESSION_ID',
        detail: `Invalid ${paramName} format`,
      });
    }
    return next();
  };
}

function requestValidationMiddleware(req, res, next) {
  // 1. Header sanity check for correlation/request IDs
  const corrHeader = req.headers?.['x-correlation-id'] || req.headers?.['x-request-id'];
  if (typeof corrHeader === 'string' && (corrHeader.length > 256 || HEADER_CONTROL_RE.test(corrHeader))) {
    logStructured('WARN', 'invalid_request_header', {
      method: req.method,
      path: req.path,
    });
    return res.status(400).json({
      error: 'Bad Request',
      error_type: 'INVALID_HEADER',
      detail: 'Invalid correlation/request header',
    });
  }

  // 2. Preserve raw-body webhook and multipart upload handling
  const path = req.originalUrl ? req.originalUrl.split('?')[0] : (req.path || '');
  if (path.startsWith('/api/v1/payments/webhook')) {
    return next();
  }

  // 3. Content-Type check on write methods with declared non-empty Content-Type
  const method = (req.method || 'GET').toUpperCase();
  if (['POST', 'PUT', 'PATCH'].includes(method) && path.startsWith('/api')) {
    const rawCt = req.headers?.['content-type'];
    if (typeof rawCt === 'string' && rawCt.trim() !== '') {
      const baseCt = rawCt.split(';')[0].trim().toLowerCase();
      if (!ALLOWED_WRITE_CONTENT_TYPES.includes(baseCt)) {
        logStructured('WARN', 'unsupported_media_type', {
          requestId: req?.requestId || req?.correlationId || 'unknown',
          method,
          path,
          contentType: baseCt,
        });
        return res.status(415).json({
          error: 'Unsupported Media Type',
          error_type: 'UNSUPPORTED_MEDIA_TYPE',
          detail: `Content-Type ${baseCt} is not supported`,
        });
      }
    }
  }

  // 4. Bounded depth/key check on parsed JSON body (skip Buffers & multipart)
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    const bounds = measureObjectBounds(req.body);
    if (!bounds.ok) {
      logStructured('WARN', 'payload_bounds_exceeded', {
        requestId: req?.requestId || req?.correlationId || 'unknown',
        method,
        path,
        reason: bounds.reason,
      });
      return res.status(400).json({
        error: 'Bad Request',
        error_type: bounds.reason,
        detail: 'Request payload structure exceeds allowed bounds',
      });
    }
  }

  return next();
}

module.exports = {
  SESSION_ID_RE,
  MAX_JSON_DEPTH,
  MAX_JSON_KEYS,
  isValidSessionId,
  validateSessionIdParam,
  measureObjectBounds,
  requestValidationMiddleware,
};
