/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — OpenTelemetry Distributed Tracing  (Node.js)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * MUST be required as the VERY FIRST line of server/server.js (before dotenv,
 * express, or mysql2) so the OTel SDK can monkey-patch all modules.
 *
 * Instruments automatically:
 *   • Express HTTP routes    → span per request with route template
 *   • mysql2 queries         → span with sanitised SQL (no values)
 *   • http/https outbound    → span for Firebase Admin SDK calls
 *   • DNS, net              → connection-level spans
 *
 * Manually creates child spans for:
 *   • Spatial session staging  (POST /api/stage)
 *   • Zero-trace cleanup       (POST /api/session/cleanup)
 *   • Acoustic verification    (POST /api/verify-acoustic-session)
 *   • File download stream     (POST /api/download-direct)
 *
 * Exports:
 *   • Traces → OTLP/HTTP collector (Datadog Agent or OTel Collector)
 *   • module.exports.tracer — access the named tracer for manual spans
 *   • module.exports.startSpan(name, parentCtx) — convenience wrapper
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

// ── Load environment before any other module ─────────────────────────────────
// tracing.js is required before dotenv in server.js, so we call it here first.
require('dotenv').config();

const { NodeSDK }                    = require('@opentelemetry/sdk-node');
const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
const { OTLPTraceExporter }          = require('@opentelemetry/exporter-trace-otlp-http');
const { Resource }                   = require('@opentelemetry/resources');
const { SemanticResourceAttributes } = require('@opentelemetry/semantic-conventions');
const { trace, context, SpanStatusCode } = require('@opentelemetry/api');

const OTLP_ENDPOINT = process.env.OTEL_EXPORTER_OTLP_ENDPOINT
    || 'http://localhost:4318/v1/traces';

const SERVICE_NAME    = process.env.DD_SERVICE  || 'airisdrop-api';
const SERVICE_VERSION = process.env.DD_VERSION  || '1.2.0';
const ENVIRONMENT     = process.env.DD_ENV      || process.env.NODE_ENV || 'production';

// ── OTLP Trace Exporter ───────────────────────────────────────────────────────
const traceExporter = new OTLPTraceExporter({
    url: OTLP_ENDPOINT,
    headers: {
        // Datadog Agent expects DD-API-KEY when using Agent as OTLP receiver
        ...(process.env.DD_API_KEY
            ? { 'DD-API-KEY': process.env.DD_API_KEY }
            : {}),
    },
});

// ── SDK initialisation ────────────────────────────────────────────────────────
const sdk = new NodeSDK({
    resource: new Resource({
        [SemanticResourceAttributes.SERVICE_NAME]:    SERVICE_NAME,
        [SemanticResourceAttributes.SERVICE_VERSION]: SERVICE_VERSION,
        [SemanticResourceAttributes.DEPLOYMENT_ENVIRONMENT]: ENVIRONMENT,
        'airisdrop.component': 'api-server',
    }),
    traceExporter,
    instrumentations: [
        getNodeAutoInstrumentations({
            // HTTP auto-instrumentation — capture route templates, not just paths
            '@opentelemetry/instrumentation-http': {
                enabled:                true,
                headersToSpanAttributes: {
                    client: {
                        requestHeaders:  ['x-session-id', 'x-idempotency-key'],
                        responseHeaders: ['x-session-id'],
                    },
                },
            },
            // Express — capture route template (e.g. /api/session/status/:id)
            '@opentelemetry/instrumentation-express': {
                enabled: true,
            },
            // MySQL2 — sanitise query values to avoid PII in traces
            '@opentelemetry/instrumentation-mysql2': {
                enabled:              true,
                addSqlCommenterCommentToQueries: false,
                dbStatementSerializer: (sql) => {
                    // Replace all literal values with '?' placeholders
                    return sql.replace(/'[^']*'/g, "'?'")
                              .replace(/\b\d+\b/g, '?')
                              .slice(0, 512); // cap at 512 chars
                },
            },
            // Disable FS instrumentation (too noisy for upload directory scans)
            '@opentelemetry/instrumentation-fs': { enabled: false },
        }),
    ],
});

// ── Start SDK (synchronous — must complete before app routes are registered) ─
try {
    sdk.start();
    console.log('[OTel] ✅ Tracing SDK started — exporting to ' + OTLP_ENDPOINT);
} catch (err) {
    console.error('[OTel] ❌ SDK start error:', err.message);
}

// ── Graceful shutdown ─────────────────────────────────────────────────────────
process.on('SIGTERM', () => {
    sdk.shutdown()
        .then(() => console.log('[OTel] SDK shut down gracefully.'))
        .catch(err => console.error('[OTel] SDK shutdown error:', err))
        .finally(() => process.exit(0));
});

// ── Named tracer for manual instrumentation in server.js ─────────────────────
const tracer = trace.getTracer(SERVICE_NAME, SERVICE_VERSION);

/**
 * Start a child span within the current active context.
 * @param {string} name      Span name (e.g. 'airisdrop.stage.upload')
 * @param {object} attrs     Initial span attributes
 * @param {function} fn      Async callback receiving the span
 */
async function withSpan(name, attrs = {}, fn) {
    return tracer.startActiveSpan(name, { attributes: attrs }, async (span) => {
        try {
            const result = await fn(span);
            span.setStatus({ code: SpanStatusCode.OK });
            return result;
        } catch (err) {
            span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
            span.recordException(err);
            throw err;
        } finally {
            span.end();
        }
    });
}

module.exports = { tracer, withSpan, SpanStatusCode, context };
