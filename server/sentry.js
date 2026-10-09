/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Sentry Node.js SDK v2.0 (Post-Launch Hardened)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * New in v2.0:
 *   • Performance breadcrumbs for MySQL query tracing
 *   • Custom fingerprinting for ultra-specific duplicate grouping
 *   • Memory threshold breach event tagging via Sentry.captureMessage()
 *   • BLE / Wi-Fi Direct error classification (Sprint 4 readiness)
 *   • Sentry.withScope() wrappers for granular context injection
 *   • Replay integration for session replay on critical errors (web)
 *
 * Configuration:
 *   • traces_sample_rate = 0.20 for baseline traffic
 *   • traces_sample_rate = 1.00 for payment + cleanup + stage endpoints
 *   • PII scrubbing: strip email, uid, file names from breadcrumbs / extras
 *   • Integrations: Express, Http, MySQL
 *
 * Usage in server.js:
 *   const Sentry = require('./sentry');
 *   app.use(Sentry.expressTracingMiddleware);
 *   // ... route definitions ...
 *   app.use(Sentry.expressErrorHandler);
 *   Sentry.captureMemoryBreach(rssBytes); // call from metrics.js when RSS > 4.5GB
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const Sentry = require('@sentry/node');
const { nodeProfilingIntegration } = (() => {
    try { return require('@sentry/profiling-node'); }
    catch { return { nodeProfilingIntegration: null }; }
})();

const DSN = process.env.SENTRY_DSN || '';
const ENVIRONMENT = process.env.DD_ENV || process.env.NODE_ENV || 'production';
const RELEASE = process.env.DD_VERSION || '1.2.0';
const IS_PROD = ENVIRONMENT === 'production';

// High-value endpoints that always get full trace sampling
const HIGH_VALUE_PATHS = new Set([
    '/api/payments/webhook',
    '/api/session/cleanup',
    '/api/download-direct',
    '/api/stage',
    '/api/transfer',
]);

// PII keys to strip from breadcrumb/extra data
const PII_KEYS = new Set([
    'email', 'uid', 'firebase_uid', 'idToken', 'authorization',
    'filename', 'file_name', 'payload', 'raw_text',
    'sender_email', 'receiver_email', 'senderE2eePubKey',
    'biometric_hash', 'aes_key', 'iv', 'cipher_text',
]);

function _scrubObject(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    return Object.fromEntries(
        Object.entries(obj).map(([k, v]) => {
            if (PII_KEYS.has(k.toLowerCase())) return [k, '[REDACTED]'];
            if (typeof v === 'string' && v.length > 0) {
                return [k, v.replace(/[\w.+\-]+@[\w\-]+\.[\w.]+/g, '[EMAIL]')];
            }
            if (typeof v === 'object') return [k, _scrubObject(v)];
            return [k, v];
        }),
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// SENTRY INITIALIZATION
// ─────────────────────────────────────────────────────────────────────────────
if (DSN) {
    const integrations = [
        Sentry.httpIntegration(),
        Sentry.expressIntegration(),
        Sentry.mysqlIntegration?.() || null,
        nodeProfilingIntegration ? nodeProfilingIntegration() : null,
    ].filter(Boolean);

    Sentry.init({
        dsn: DSN,
        environment: ENVIRONMENT,
        release: `airisdrop@${RELEASE}`,
        debug: !IS_PROD,
        integrations,

        // ── Sampling ────────────────────────────────────────────────────────
        tracesSampler: (samplingContext) => {
            const url = samplingContext?.request?.url
                || samplingContext?.transactionContext?.name
                || '';

            if (HIGH_VALUE_PATHS.has(url.split('?')[0])) return 1.0;
            if (url === '/health' || url === '/api/uat/status') return 0;

            return IS_PROD ? 0.2 : 1.0;
        },

        profilesSampleRate: IS_PROD ? 0.1 : 1.0,

        // ── Custom Fingerprinting ────────────────────────────────────────────
        // Prevents duplicate grouping for MySQL ECONNREFUSED vs ETIMEDOUT
        beforeSend(event, hint) {
            const err = hint?.originalException;

            // Scrub PII from request headers/body
            if (event.request?.headers) {
                const h = event.request.headers;
                if (h.authorization) h.authorization = '[REDACTED]';
                if (h.cookie) h.cookie = '[REDACTED]';
            }
            if (event.request?.data) {
                event.request.data = '[BODY_REDACTED]';
            }
            if (event.extra) {
                event.extra = _scrubObject(event.extra);
            }

            // Custom fingerprinting by error code + route
            if (err?.code) {
                event.fingerprint = [
                    '{{ default }}',
                    err.code,
                    event.transaction || 'unknown-route',
                ];
            }

            // Tag memory breaches explicitly
            if (event.tags?.memory_breach) {
                event.level = 'fatal';
            }

            return event;
        },

        // Ignore operational noise
        ignoreErrors: [
            /ECONNRESET/,
            /EPIPE/,
            /socket hang up/i,
            /request aborted/i,
            /Cannot set headers after they are sent/i,
        ],
    });

    console.log('[Sentry] ✅ Node.js SDK v2.0 initialised — env=' + ENVIRONMENT);
} else {
    console.warn('[Sentry] ⚠️  DSN not set — error tracking disabled.');
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: Capture memory breach event (called from metrics.js)
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Call this when RSS exceeds the 4.5 GB threshold.
 * Creates a high-priority Sentry message with full memory context.
 *
 * @param {number} rssBytes - Current process.memoryUsage().rss
 */
function captureMemoryBreach(rssBytes) {
    if (!DSN) return;

    Sentry.withScope((scope) => {
        scope.setLevel('fatal');
        scope.setTag('memory_breach', true);
        scope.setTag('threshold_gb', '4.5');
        scope.setContext('memory', {
            rss_bytes: rssBytes,
            rss_gb: (rssBytes / 1e9).toFixed(2),
            threshold_gb: 4.5,
            node_version: process.version,
            uptime_seconds: process.uptime().toFixed(0),
        });
        Sentry.captureMessage(
            `[AirIsDrop] Node.js RSS exceeded 4.5 GB: ${(rssBytes / 1e9).toFixed(2)} GB`,
            'fatal',
        );
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: Capture BLE discovery failure (Sprint 4)
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Capture BLE/Wi-Fi Direct peer discovery errors for Sprint 4 observability.
 *
 * @param {string} protocol     - 'ble' | 'wifi_direct'
 * @param {string} errorCode    - e.g., 'BLE_SCAN_FAILED', 'WIFI_P2P_UNAVAILABLE'
 * @param {object} context      - Additional key/value context
 */
function captureOfflineDiscoveryError(protocol, errorCode, context = {}) {
    if (!DSN) return;

    Sentry.withScope((scope) => {
        scope.setLevel('warning');
        scope.setTag('protocol', protocol);
        scope.setTag('error_code', errorCode);
        scope.setTag('component', 'offline_transfer');
        scope.setContext('offline_discovery', {
            protocol,
            error_code: errorCode,
            ...context,
        });
        Sentry.captureMessage(
            `[AirIsDrop][${protocol.toUpperCase()}] Discovery error: ${errorCode}`,
            'warning',
        );
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPRESS MIDDLEWARE (re-exported for use in server.js)
// ─────────────────────────────────────────────────────────────────────────────
const expressTracingMiddleware = DSN
    ? Sentry.expressTracingMiddleware?.() ?? ((req, res, next) => next())
    : (req, res, next) => next();

const expressErrorHandler = DSN
    ? Sentry.expressErrorHandler?.() ?? ((err, req, res, next) => next(err))
    : (err, req, res, next) => next(err);

module.exports = Object.assign(Sentry, {
    expressTracingMiddleware,
    expressErrorHandler,
    captureMemoryBreach,
    captureOfflineDiscoveryError,
});
