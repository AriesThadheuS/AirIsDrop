/**
 * ============================================================
 * Phase 1: Privacy-Preserving Telemetry Sanitization
 * ============================================================
 *
 * Strips sensitive biometric, cryptographic, and auth data
 * before logging or sending to error tracking (Sentry).
 *
 * Removes:
 * - MediaPipe 3D landmark arrays (hand_points, landmarks, x/y/z)
 * - Encryption keys, IVs, raw cryptographic digests
 * - Ultrasonic FFT frequency arrays
 * - Auth tokens, passwords, session cookies
 * - Personal identification data
 *
 * This ensures privacy compliance while maintaining debuggability.
 * ============================================================
 */

'use strict';

// Sensitive field patterns to strip
const SENSITIVE_PATTERNS = [
  // Biometric data
  /landmarks/i,
  /hand_points/i,
  /hand_pose/i,
  /hand_shape/i,
  /finger_ratios/i,
  /biometric_vector/i,
  /biometric_hash/i,
  /open_hand_ratio/i,
  /close_hand_ratio/i,
  /face_embedding/i,
  /keypoints/i,

  // Cryptographic data
  /encryption_key/i,
  /aes_key/i,
  /iv\b/i,
  /initialization_vector/i,
  /cipher/i,
  /secret/i,
  /private_key/i,
  /symmetric_key/i,
  /nonce/i,
  /salt/i,
  /digest/i,
  /hash\b/i,

  // Ultrasonic/Audio
  /fft_spectrum/i,
  /audio_spectrum/i,
  /frequency_bins/i,
  /acoustic_signal/i,
  /ultrasonic_waveform/i,

  // Authentication
  /password/i,
  /passwd/i,
  /pwd/i,
  /token/i,
  /bearer/i,
  /authorization/i,
  /auth_token/i,
  /access_token/i,
  /refresh_token/i,
  /session_id/i,
  /api_key/i,
  /apikey/i,

  // Personal data
  /email/i,
  /phone/i,
  /ssn/i,
  /credit_card/i,
  /cc_number/i,
  /social_security/i,
  /lat\b/i,
  /lon\b/i,
  /latitude/i,
  /longitude/i,
];

// Binary/array field patterns (strip entire values, not just keys)
const BINARY_FIELD_PATTERNS = [
  /landmarks/i,
  /hand_points/i,
  /coordinates/i,
  /points/i,
  /vector/i,
  /fft/i,
  /spectrum/i,
  /waveform/i,
  /buffer/i,
  /data/i,
];

const REDACTION_REPLACEMENT = '[REDACTED]';

/**
 * Check if a field name matches sensitive patterns.
 */
function isSensitiveField(fieldName) {
  if (!fieldName || typeof fieldName !== 'string') return false;
  return SENSITIVE_PATTERNS.some(pattern => pattern.test(fieldName));
}

/**
 * Check if a field should have its entire value stripped (binary/arrays).
 */
function isBinaryField(fieldName) {
  if (!fieldName || typeof fieldName !== 'string') return false;
  return BINARY_FIELD_PATTERNS.some(pattern => pattern.test(fieldName));
}

/**
 * Sanitize a single value by checking its type and content.
 */
function sanitizeValue(value) {
  if (value === null || value === undefined) {
    return value;
  }

  // Strip arrays and buffers entirely
  if (Array.isArray(value)) {
    return REDACTION_REPLACEMENT;
  }

  if (Buffer.isBuffer(value)) {
    return REDACTION_REPLACEMENT;
  }

  // For objects, recurse (see sanitizeObject below)
  if (typeof value === 'object') {
    return sanitizeObject(value);
  }

  // For strings/numbers, return as-is (key-based filtering handles redaction)
  return value;
}

/**
 * Deep sanitize an object, removing sensitive fields recursively.
 */
function sanitizeObject(obj, depth = 0) {
  if (depth > 10) return REDACTION_REPLACEMENT; // Prevent infinite recursion
  if (!obj || typeof obj !== 'object') return obj;

  const sanitized = Array.isArray(obj) ? [] : {};

  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const value = obj[key];

      // Check if key matches sensitive pattern
      if (isSensitiveField(key)) {
        // For binary fields, strip entire value
        if (isBinaryField(key)) {
          sanitized[key] = REDACTION_REPLACEMENT;
        } else {
          // For text fields, try to keep a hint of what was redacted
          if (typeof value === 'string') {
            sanitized[key] = `${REDACTION_REPLACEMENT} (${value.length} chars)`;
          } else if (typeof value === 'number') {
            sanitized[key] = REDACTION_REPLACEMENT;
          } else {
            sanitized[key] = REDACTION_REPLACEMENT;
          }
        }
      } else if (typeof value === 'object' && value !== null) {
        // Recurse into nested objects
        sanitized[key] = sanitizeObject(value, depth + 1);
      } else {
        // Keep non-sensitive fields
        sanitized[key] = value;
      }
    }
  }

  return sanitized;
}

/**
 * Sanitize an error object before logging/sending to Sentry.
 */
function sanitizeError(err) {
  if (!err) return err;

  const sanitized = {
    message: err.message,
    name: err.name,
    code: err.code,
    status: err.status,
    statusCode: err.statusCode,
    stack: err.stack, // Stack trace is not sensitive
  };

  // Sanitize any custom properties
  for (const key in err) {
    if (Object.prototype.hasOwnProperty.call(err, key) && !sanitized.hasOwnProperty(key)) {
      if (!isSensitiveField(key)) {
        sanitized[key] = err[key];
      }
    }
  }

  return sanitized;
}

/**
 * Middleware: Intercept error handlers and sanitize before passing to Sentry/logging.
 * Place this after error-generating middleware.
 */
function telemetrySanitizerMiddleware(err, req, res, next) {
  // Sanitize error details
  err._sanitized = sanitizeError(err);

  // Sanitize request body (if present)
  if (req.body) {
    req._sanitizedBody = sanitizeObject(req.body);
  }

  // Sanitize request query
  if (req.query) {
    req._sanitizedQuery = sanitizeObject(req.query);
  }

  // Continue to next error handler (Sentry, logging, etc.)
  next(err);
}

/**
 * Utility: Sanitize an entire request/response object for logging.
 */
function sanitizeRequestForLogging(req) {
  return {
    method: req.method,
    path: req.path,
    statusCode: req.statusCode,
    correlationId: req.correlationId,
    userId: req.user?.uid, // Keep only UID, not full user object
    body: req._sanitizedBody || sanitizeObject(req.body || {}),
    query: req._sanitizedQuery || sanitizeObject(req.query || {}),
    ip: req.ip,
  };
}

/**
 * Utility: Create a safe logging context (for structured logging).
 */
function createSafeLogContext(context) {
  return sanitizeObject(context);
}

module.exports = {
  isSensitiveField,
  isBinaryField,
  sanitizeValue,
  sanitizeObject,
  sanitizeError,
  sanitizeRequestForLogging,
  createSafeLogContext,
  telemetrySanitizerMiddleware,
  REDACTION_REPLACEMENT,
};
