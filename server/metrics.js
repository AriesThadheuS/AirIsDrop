/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Prometheus Metrics Exporter v2.0  (prom-client)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * NEW in v2.0 (Post-Launch Hardening):
 *   • airisdrop_process_heap_rss_bytes       — real-time RSS heap gauge
 *   • airisdrop_process_memory_threshold_breaches_total — heap >4.5 GB counter
 *   • airisdrop_mysql_pool_watermark_high    — historical pool high-watermark gauge
 *   • airisdrop_mysql_pool_wait_queue_size   — queued DB requests gauge
 *   • airisdrop_ble_peer_discovery_total     — BLE/Wi-Fi Direct peer events (Sprint 4)
 *   • airisdrop_offline_transfer_total       — offline-mode transfer counter
 *   • _refreshHeapGauge() called every 5s   — proactive RSS monitoring
 *
 * /metrics endpoint: Bearer token protected. Scraped by Prometheus every 15s.
 * All metrics prefixed `airisdrop_`.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const promClient = require('prom-client');
const express = require('express');
const v8 = require('v8');

// ── Default Node.js process metrics (CPU, memory, event-loop lag) ────────────
promClient.collectDefaultMetrics({
    prefix: 'airisdrop_nodejs_',
    gcDurationBuckets: [0.001, 0.01, 0.1, 1, 2, 5],
    eventLoopMonitoringPrecision: 10,
});

// ─────────────────────────────────────────────────────────────────────────────
// CUSTOM METRICS
// ─────────────────────────────────────────────────────────────────────────────

/** Active WebSocket / SSE connections at this moment. */
const activeWsConnections = new promClient.Gauge({
    name: 'airisdrop_active_websocket_connections',
    help: 'Number of currently open WebSocket / SSE connections',
    labelNames: ['type'],   // type: websocket | sse | ble | wifi_direct
});

/** Total ultrasonic FSK handshake attempts, labelled by outcome. */
const ultrasonicHandshakes = new promClient.Counter({
    name: 'airisdrop_ultrasonic_handshake_attempts_total',
    help: 'Total ultrasonic FSK chirp handshake attempts',
    labelNames: ['status'],   // status: success | failed | rate_limited
});

/** Total zero-trace ephemeral payload purge operations. */
const zeroTracePurges = new promClient.Counter({
    name: 'airisdrop_zero_trace_purges_total',
    help: 'Total zero-trace session cleanup operations',
    labelNames: ['status'],   // status: purged | orphaned | db_error
});

/** Running total of payload bytes transferred (pre-encryption size). */
const payloadBytesTotal = new promClient.Counter({
    name: 'airisdrop_payload_bytes_transferred_total',
    help: 'Cumulative payload bytes transferred (plaintext size)',
});

/** Current active connections in the MySQL connection pool. */
const mysqlPoolActive = new promClient.Gauge({
    name: 'airisdrop_mysql_connection_pool_active',
    help: 'Number of active connections in the MySQL pool',
});

/**
 * Historical peak (high-watermark) of MySQL pool utilization.
 * Monotonically increasing — reset only on process restart.
 */
const mysqlPoolWatermark = new promClient.Gauge({
    name: 'airisdrop_mysql_pool_watermark_high',
    help: 'All-time peak of simultaneous MySQL pool connections since last restart',
});

/** DB requests queued waiting for a free pool connection. */
const mysqlWaitQueue = new promClient.Gauge({
    name: 'airisdrop_mysql_pool_wait_queue_size',
    help: 'Number of pending queries waiting for a MySQL pool connection slot',
});

/** Per-route HTTP request latency histogram (p50/p90/p99 usable). */
const httpDuration = new promClient.Histogram({
    name: 'airisdrop_http_request_duration_seconds',
    help: 'HTTP request latency in seconds',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
});

/** Rate-limit hit counter per endpoint. */
const rateLimitHits = new promClient.Counter({
    name: 'airisdrop_rate_limit_hits_total',
    help: 'Total HTTP 429 rate-limit rejections',
    labelNames: ['endpoint'],
});

/** E2EE encrypt + decrypt operation latency. */
const e2eeOperationDuration = new promClient.Histogram({
    name: 'airisdrop_e2ee_operation_duration_ms',
    help: 'E2EE AES-GCM operation latency in milliseconds',
    labelNames: ['operation'],   // operation: encrypt | decrypt
    buckets: [1, 5, 10, 25, 50, 100, 250, 500, 1000],
});

// ── NEW v2.0: Memory / Heap RSS Monitoring ────────────────────────────────────

/**
 * Real-time Node.js process RSS (Resident Set Size) memory in bytes.
 * Refreshed every 5 seconds. Alert fires in Prometheus if > 4.5 GB.
 */
const processHeapRss = new promClient.Gauge({
    name: 'airisdrop_process_heap_rss_bytes',
    help: 'Node.js process RSS memory in bytes (real-time)',
});

/** v8 heap statistics: committed heap size (incluedes free & live objects). */
const v8HeapTotal = new promClient.Gauge({
    name: 'airisdrop_v8_heap_total_bytes',
    help: 'V8 total heap size in bytes',
});

/** v8 live heap objects only — best proxy for "app memory usage". */
const v8HeapUsed = new promClient.Gauge({
    name: 'airisdrop_v8_heap_used_bytes',
    help: 'V8 used heap size in bytes',
});

/** External C++ memory held by Node.js (Buffer pool, native addons). */
const v8External = new promClient.Gauge({
    name: 'airisdrop_v8_external_bytes',
    help: 'V8 external (native/Buffer) memory in bytes',
});

/**
 * Incremented every time RSS exceeds the 4.5 GB PM2 memory threshold.
 * Useful for SLO breach counting (target: 0 per day in production).
 */
const memoryThresholdBreaches = new promClient.Counter({
    name: 'airisdrop_process_memory_threshold_breaches_total',
    help: 'Total number of times process RSS exceeded the 4.5 GB memory threshold',
});

const MEMORY_THRESHOLD_BYTES = 4.5 * 1024 * 1024 * 1024; // 4.5 GB
let _lastRssHigh = false;

// ── NEW v2.0: Sprint 4 — BLE / Wi-Fi Direct Offline Discovery Metrics ─────────

/**
 * Total BLE/Wi-Fi Direct peer discovery events.
 * Labelled by protocol and outcome for offline transfer observability.
 */
const blePeerDiscovery = new promClient.Counter({
    name: 'airisdrop_ble_peer_discovery_total',
    help: 'Total BLE / Wi-Fi Direct peer discovery events',
    labelNames: ['protocol', 'outcome'],
    // protocol: ble | wifi_direct
    // outcome:  found | lost | timeout | rssi_too_weak
});

/** Total file transfers completed via offline (BLE/Wi-Fi Direct) channels. */
const offlineTransferTotal = new promClient.Counter({
    name: 'airisdrop_offline_transfer_total',
    help: 'Total file transfers completed via BLE or Wi-Fi Direct (offline mode)',
    labelNames: ['protocol', 'status'],
    // protocol: ble | wifi_direct
    // status:   success | failed | aborted
});

/** Latency of offline (BLE/Wi-Fi Direct) file transfers in milliseconds. */
const offlineTransferDuration = new promClient.Histogram({
    name: 'airisdrop_offline_transfer_duration_ms',
    help: 'End-to-end offline transfer latency in milliseconds',
    labelNames: ['protocol'],
    buckets: [100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000],
});

// ─────────────────────────────────────────────────────────────────────────────
// HEAP / RSS REFRESH — every 5 seconds
// ─────────────────────────────────────────────────────────────────────────────
function _refreshHeapGauge() {
    const mem = process.memoryUsage();
    const heap = v8.getHeapStatistics();

    processHeapRss.set(mem.rss);
    v8HeapTotal.set(heap.total_heap_size);
    v8HeapUsed.set(heap.used_heap_size);
    v8External.set(mem.external);

    // Threshold breach edge-detection (fires once per crossing, not every tick)
    const isHigh = mem.rss > MEMORY_THRESHOLD_BYTES;
    if (isHigh && !_lastRssHigh) {
        memoryThresholdBreaches.inc();
        console.error(
            `[Metrics] ⚠️  RSS exceeded 4.5 GB threshold: ${(mem.rss / 1e9).toFixed(2)} GB`
        );
    }
    _lastRssHigh = isHigh;
}

// Start polling immediately and then every 5 seconds
_refreshHeapGauge();
const _heapRefreshTimer = setInterval(_refreshHeapGauge, 5000);
_heapRefreshTimer.unref(); // don't prevent process exit

// ─────────────────────────────────────────────────────────────────────────────
// HTTP MIDDLEWARE — records latency + status per route
// ─────────────────────────────────────────────────────────────────────────────
function metricsMiddleware(req, res, next) {
    const start = process.hrtime.bigint();

    res.on('finish', () => {
        const durationNs = Number(process.hrtime.bigint() - start);
        const durationS = durationNs / 1e9;
        const route = _normaliseRoute(req.path);

        httpDuration.observe(
            { method: req.method, route, status_code: res.statusCode },
            durationS,
        );

        if (res.statusCode === 429) {
            rateLimitHits.inc({ endpoint: route });
        }
    });

    next();
}

// ─────────────────────────────────────────────────────────────────────────────
// /metrics ROUTER — protected by METRICS_TOKEN bearer auth
// ─────────────────────────────────────────────────────────────────────────────
const METRICS_TOKEN = process.env.METRICS_TOKEN || '';
const metricsRouter = express.Router();

metricsRouter.get('/', async (req, res) => {
    if (METRICS_TOKEN) {
        const auth = req.headers['authorization'] || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
        if (token !== METRICS_TOKEN) {
            res.status(401).set('WWW-Authenticate', 'Bearer').end();
            return;
        }
    }

    try {
        await _refreshMysqlGauge();
        _refreshHeapGauge(); // also refresh on each scrape for freshness

        res.set('Content-Type', promClient.register.contentType);
        res.end(await promClient.register.metrics());
    } catch (err) {
        res.status(500).end(`# Metrics collection error: ${err.message}`);
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// MySQL POOL GAUGE REFRESH (with high-watermark tracking)
// ─────────────────────────────────────────────────────────────────────────────
let _pool = null;
let _poolPeak = 0;

function setMysqlPool(pool) {
    _pool = pool;
}

async function _refreshMysqlGauge() {
    if (!_pool) return;
    try {
        const poolStats = _pool.pool || _pool;
        const allConns = poolStats._allConnections?.length ?? 0;
        const freeConns = poolStats._freeConnections?.length ?? 0;
        const queuedConns = poolStats._connectionQueue?.length ?? 0;
        const activeConns = allConns - freeConns;

        mysqlPoolActive.set(Math.max(0, activeConns));
        mysqlWaitQueue.set(queuedConns);

        if (activeConns > _poolPeak) {
            _poolPeak = activeConns;
            mysqlPoolWatermark.set(_poolPeak);
        }
    } catch (_) { }
}

// ─────────────────────────────────────────────────────────────────────────────
// ROUTE NORMALISATION (prevents Prometheus cardinality explosion)
// Maps /api/session/status/AIR-123456789 → /api/session/status/:id
// ─────────────────────────────────────────────────────────────────────────────
function _normaliseRoute(path) {
    return path
        .replace(/\/AIR-\d+/g, '/:sessionId')
        .replace(/\/[A-Za-z0-9]{20,36}/g, '/:uid')
        .replace(/\/\d+/g, '/:id')
        .slice(0, 100);
}

module.exports = {
    metrics: {
        activeWsConnections,
        ultrasonicHandshakes,
        zeroTracePurges,
        payloadBytesTotal,
        mysqlPoolActive,
        mysqlPoolWatermark,
        mysqlWaitQueue,
        httpDuration,
        rateLimitHits,
        e2eeOperationDuration,
        processHeapRss,
        v8HeapTotal,
        v8HeapUsed,
        v8External,
        memoryThresholdBreaches,
        blePeerDiscovery,
        offlineTransferTotal,
        offlineTransferDuration,
    },
    metricsMiddleware,
    metricsRouter,
    setMysqlPool,
    register: promClient.register,
};
