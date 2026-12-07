'use strict';
/**
 * ============================================================
 * AirIsDrop — server/services/visionClient.js
 * HTTP client for the Python FastAPI Vision Service (backend/)
 * ============================================================
 *
 * Design goals:
 *   1. Configurable via VISION_SERVICE_URL env var (default: disabled)
 *   2. Circuit-breaker: open after CIRCUIT_OPEN_THRESHOLD failures,
 *      self-heals after CIRCUIT_RESET_MS (30s)
 *   3. Per-request timeout (VISION_TIMEOUT_MS, default 5000ms)
 *   4. Fallback: when circuit is open OR service is unavailable,
 *      returns { source: 'node_fallback' } so callers can use the
 *      existing Node.js landmark-distance comparison path
 *   5. No hard dependency — if VISION_SERVICE_URL is not set the
 *      module initialises in disabled mode and all calls return fallback
 *
 * Python service endpoints used:
 *   GET  /health                    — liveness probe (used for circuit-break)
 *   POST /vision/match              — cosine similarity match (REST adapter
 *                                     wrapping BiometricMatcher.match_gesture)
 *
 * NOTE: The Python service exposes WebSocket /ws/spatial-stream/{id} for
 * real-time frame processing. That path is NOT wired here because the Node
 * server proxies WebSocket connections directly via ws-proxy middleware if
 * VISION_WS_PROXY=true. This module only handles REST calls.
 * ============================================================
 */

const https = require('https');
const http  = require('http');
const { URL } = require('url');

// ─── Configuration ─────────────────────────────────────────────────────────
const VISION_SERVICE_URL   = (process.env.VISION_SERVICE_URL || '').trim().replace(/\/$/, '');
const VISION_TIMEOUT_MS    = parseInt(process.env.VISION_TIMEOUT_MS  || '5000',  10);
const VISION_API_KEY       = process.env.VISION_API_KEY || '';  // optional shared secret

// Circuit-breaker thresholds
const CIRCUIT_OPEN_THRESHOLD = parseInt(process.env.VISION_CB_THRESHOLD || '3', 10);
const CIRCUIT_RESET_MS       = parseInt(process.env.VISION_CB_RESET_MS  || '30000', 10);

const ENABLED = !!VISION_SERVICE_URL;

if (ENABLED) {
  console.info(`[VisionClient] Python vision service configured: ${VISION_SERVICE_URL} timeout=${VISION_TIMEOUT_MS}ms`);
} else {
  console.info('[VisionClient] VISION_SERVICE_URL not set — vision client disabled (Node.js fallback always used)');
}

// ─── Circuit-breaker state ──────────────────────────────────────────────────
const circuit = {
  failures:     0,
  state:        'closed',   // 'closed' | 'open' | 'half-open'
  lastOpenedAt: 0,
};

function circuitIsOpen() {
  if (circuit.state === 'closed') return false;
  if (circuit.state === 'open') {
    if (Date.now() - circuit.lastOpenedAt >= CIRCUIT_RESET_MS) {
      circuit.state = 'half-open';
      console.info('[VisionClient] Circuit breaker: half-open — probing vision service');
      return false;  // allow one probe attempt
    }
    return true;
  }
  return false;  // half-open: allow through
}

function recordSuccess() {
  circuit.failures = 0;
  if (circuit.state !== 'closed') {
    console.info('[VisionClient] Circuit breaker: closed — vision service recovered');
    circuit.state = 'closed';
  }
}

function recordFailure(reason) {
  circuit.failures++;
  if (circuit.state === 'half-open' || circuit.failures >= CIRCUIT_OPEN_THRESHOLD) {
    circuit.state    = 'open';
    circuit.lastOpenedAt = Date.now();
    console.warn(
      `[VisionClient] Circuit breaker: OPEN after ${circuit.failures} failure(s). ` +
      `Will retry in ${CIRCUIT_RESET_MS / 1000}s. Last error: ${reason}`
    );
  }
}

// ─── HTTP helper ───────────────────────────────────────────────────────────
function _request(method, path, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const target = new URL(path, VISION_SERVICE_URL);
    const isHttps = target.protocol === 'https:';
    const transport = isHttps ? https : http;

    const payload = body ? JSON.stringify(body) : null;

    const options = {
      hostname: target.hostname,
      port:     target.port || (isHttps ? 443 : 80),
      path:     target.pathname + target.search,
      method,
      headers: {
        'Content-Type':  'application/json',
        'Accept':        'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(VISION_API_KEY ? { 'X-Vision-Key': VISION_API_KEY } : {}),
      },
      // Don't reject self-signed certs for internal service-to-service calls
      rejectUnauthorized: process.env.NODE_ENV === 'production',
    };

    const req = transport.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, body: { raw: data } });
        }
      });
    });

    req.on('error', reject);

    const timer = setTimeout(() => {
      req.destroy(new Error(`Vision service request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    req.on('close', () => clearTimeout(timer));

    if (payload) req.write(payload);
    req.end();
  });
}

// ─── Public API ────────────────────────────────────────────────────────────

/**
 * Check if the Python vision service is reachable.
 * Returns true if /health returns HTTP 200 with status 'ok'.
 */
async function ping() {
  if (!ENABLED) return false;
  try {
    const { status, body } = await _request('GET', '/health', null, 3000);
    return status === 200 && body.status === 'ok';
  } catch {
    return false;
  }
}

/**
 * Match a live hand gesture against the registered biometric profile.
 *
 * @param {object} params
 * @param {string} params.userId       — authenticated user ID
 * @param {Array}  params.landmarks    — 21 MediaPipe landmark objects {x,y,z}
 * @param {string} params.gestureType  — 'CLOSED_HAND' | 'OPEN_HAND'
 * @param {string} params.sessionId    — transfer session ID (for audit log)
 *
 * @returns {object}
 *   On success: { source: 'python', isMatch, similarityScore, confidenceLevel, verificationDurationMs, message }
 *   On fallback: { source: 'node_fallback', reason }
 */
async function matchGesture({ userId, landmarks, gestureType = 'CLOSED_HAND', sessionId = '' }) {
  if (!ENABLED) {
    return { source: 'node_fallback', reason: 'vision_service_disabled' };
  }

  if (circuitIsOpen()) {
    return { source: 'node_fallback', reason: 'circuit_open' };
  }

  try {
    const { status, body } = await _request(
      'POST',
      '/vision/match',
      {
        user_id:      userId,
        landmarks,
        gesture_type: gestureType,
        session_id:   sessionId,
        timestamp_ms: Date.now(),
      },
      VISION_TIMEOUT_MS
    );

    if (status === 200) {
      recordSuccess();
      return {
        source:                 'python',
        isMatch:                body.isMatch ?? body.is_match,
        similarityScore:        body.similarityScore ?? body.similarity_score ?? 0,
        confidenceLevel:        body.confidenceLevel ?? body.confidence_level ?? 'LOW',
        verificationDurationMs: body.verificationDurationMs ?? body.verification_duration_ms ?? 0,
        message:                body.message ?? '',
      };
    }

    // Non-200 (service overloaded, model loading, etc.)
    recordFailure(`HTTP ${status}`);
    return { source: 'node_fallback', reason: `vision_http_${status}` };

  } catch (err) {
    recordFailure(err.message);
    console.warn(`[VisionClient] matchGesture error: ${err.message} — falling back to Node.js path`);
    return { source: 'node_fallback', reason: err.message };
  }
}

/**
 * Process a WebP/JPEG frame and return spatial landmark data.
 * Used for real-time hand tracking — POST /vision/process-frame.
 *
 * @param {Buffer} frameBytes — raw image bytes
 * @param {string} clientId   — session identifier
 *
 * @returns {object} Vision result or { source: 'node_fallback', reason }
 */
async function processFrame(frameBytes, clientId) {
  if (!ENABLED) {
    return { source: 'node_fallback', reason: 'vision_service_disabled' };
  }
  if (circuitIsOpen()) {
    return { source: 'node_fallback', reason: 'circuit_open' };
  }

  // For frame processing, we convert the buffer to base64 and call the REST endpoint.
  // The WebSocket path (/ws/spatial-stream) is a direct proxy if VISION_WS_PROXY=true.
  try {
    const { status, body } = await _request(
      'POST',
      '/vision/process-frame',
      { client_id: clientId, frame_b64: frameBytes.toString('base64') },
      VISION_TIMEOUT_MS
    );

    if (status === 200) {
      recordSuccess();
      return { source: 'python', ...body };
    }

    recordFailure(`HTTP ${status}`);
    return { source: 'node_fallback', reason: `vision_http_${status}` };
  } catch (err) {
    recordFailure(err.message);
    return { source: 'node_fallback', reason: err.message };
  }
}

/**
 * Returns current circuit-breaker and configuration state.
 * Used by /api/health/full for observability.
 */
function getStatus() {
  return {
    enabled:             ENABLED,
    serviceUrl:          ENABLED ? VISION_SERVICE_URL : null,
    circuitState:        circuit.state,
    circuitFailures:     circuit.failures,
    circuitOpenThreshold:CIRCUIT_OPEN_THRESHOLD,
    circuitResetMs:      CIRCUIT_RESET_MS,
    timeoutMs:           VISION_TIMEOUT_MS,
  };
}

module.exports = { ping, matchGesture, processFrame, getStatus, ENABLED };
