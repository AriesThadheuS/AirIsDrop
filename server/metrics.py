"""
─────────────────────────────────────────────────────────────────────────────
AirIsDrop — Prometheus Metrics Exporter  (Python / Django views.py layer)
─────────────────────────────────────────────────────────────────────────────

Exposes the same operational metrics as server/metrics.js (Node.js) but from
the Python helper layer (server/views.py). When the Django views are mounted,
this module provides:

  1. A Django view at /metrics-py (protected by METRICS_TOKEN Bearer auth)
     that serves the prometheus_client text format for Prometheus scraping.

  2. Prometheus metric objects that views.py decorates its operations with:
       ACTIVE_WS_CONNECTIONS        Gauge
       ULTRASONIC_HANDSHAKES        Counter  {status: success|failed}
       ZERO_TRACE_PURGES            Counter  {status: purged|orphaned|db_error}
       PAYLOAD_BYTES_TOTAL          Counter
       MYSQL_POOL_ACTIVE            Gauge
       HTTP_REQUEST_DURATION        Histogram {method, endpoint, status}
       RATE_LIMIT_HITS              Counter  {endpoint}

  3. A Django middleware class (PrometheusMiddleware) that records HTTP
     request latency for every view passing through the Django stack.

USAGE
─────
In Django settings.py:
    INSTALLED_APPS += ['metrics']   # only if you create an apps.py

In urls.py:
    from metrics import metrics_view
    urlpatterns += [path('metrics-py', metrics_view)]

In views.py — wrap operations:
    from metrics import ULTRASONIC_HANDSHAKES, ZERO_TRACE_PURGES, PAYLOAD_BYTES_TOTAL
    ULTRASONIC_HANDSHAKES.labels(status='success').inc()
    ZERO_TRACE_PURGES.labels(status='purged').inc()
    PAYLOAD_BYTES_TOTAL.inc(file_size_bytes)

In settings.py MIDDLEWARE:
    MIDDLEWARE = [
        'metrics.PrometheusMiddleware',
        ...
    ]
─────────────────────────────────────────────────────────────────────────────
"""

from __future__ import annotations

import os
import time
import re
import logging
from typing import Callable

logger = logging.getLogger(__name__)

# ── prometheus_client ─────────────────────────────────────────────────────────
try:
    from prometheus_client import (
        CollectorRegistry,
        Counter,
        Gauge,
        Histogram,
        generate_latest,
        CONTENT_TYPE_LATEST,
        REGISTRY as _DEFAULT_REGISTRY,
    )
    _prom_available = True
except ImportError:
    _prom_available = False
    logger.warning(
        '[metrics.py] prometheus_client not installed — metrics endpoint disabled. '
        'Install with: pip install prometheus-client'
    )

METRICS_TOKEN = os.environ.get('METRICS_TOKEN', '')

# ─────────────────────────────────────────────────────────────────────────────
# METRIC DEFINITIONS
# All prefixed `airisdrop_` to match the Node.js layer in metrics.js.
# Using the default global REGISTRY so both layers can be scraped on one port
# if running in the same process (edge-case). Otherwise each process has its own.
# ─────────────────────────────────────────────────────────────────────────────

if _prom_available:

    # ── Gauge: active WebSocket/SSE connections ───────────────────────────────
    ACTIVE_WS_CONNECTIONS = Gauge(
        'airisdrop_active_websocket_connections',
        'Number of currently open WebSocket / SSE connections',
        labelnames=['type'],       # type: websocket | sse
    )

    # ── Counter: ultrasonic FSK handshake attempts ────────────────────────────
    ULTRASONIC_HANDSHAKES = Counter(
        'airisdrop_ultrasonic_handshake_attempts_total',
        'Total ultrasonic FSK chirp handshake attempts',
        labelnames=['status'],     # status: success | failed | rate_limited
    )

    # ── Counter: zero-trace ephemeral purge operations ────────────────────────
    ZERO_TRACE_PURGES = Counter(
        'airisdrop_zero_trace_purges_total',
        'Total zero-trace session cleanup operations',
        labelnames=['status'],     # status: purged | orphaned | db_error
    )

    # ── Counter: payload bytes transferred (plaintext pre-encryption size) ────
    PAYLOAD_BYTES_TOTAL = Counter(
        'airisdrop_payload_bytes_transferred_total',
        'Cumulative payload bytes transferred (plaintext size)',
    )

    # ── Gauge: active MySQL connection pool connections ───────────────────────
    MYSQL_POOL_ACTIVE = Gauge(
        'airisdrop_mysql_connection_pool_active',
        'Number of active connections in the MySQL pool',
    )

    # ── Histogram: per-endpoint HTTP request latency (p50/p90/p99) ───────────
    HTTP_REQUEST_DURATION = Histogram(
        'airisdrop_http_request_duration_seconds',
        'HTTP request latency in seconds',
        labelnames=['method', 'endpoint', 'status_code'],
        buckets=[0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.0, 5.0],
    )

    # ── Counter: HTTP 429 rate-limit hits per endpoint ────────────────────────
    RATE_LIMIT_HITS = Counter(
        'airisdrop_rate_limit_hits_total',
        'Total HTTP 429 rate-limit rejections',
        labelnames=['endpoint'],
    )

    # ── Histogram: E2EE AES-GCM encrypt/decrypt latency (if measured server-side)
    E2EE_OPERATION_DURATION = Histogram(
        'airisdrop_e2ee_operation_duration_ms',
        'E2EE AES-GCM operation latency in milliseconds',
        labelnames=['operation'],  # operation: encrypt | decrypt
        buckets=[1, 5, 10, 25, 50, 100, 250, 500, 1000],
    )

else:
    # ── No-op stubs when prometheus_client is not installed ───────────────────
    class _Noop:
        def labels(self, **_): return self
        def inc(self, _=1):    return None
        def set(self, _=0):    return None
        def observe(self, _):  return None
        def time(self):
            import contextlib
            return contextlib.nullcontext()

    _noop = _Noop()
    ACTIVE_WS_CONNECTIONS    = _noop  # type: ignore[assignment]
    ULTRASONIC_HANDSHAKES    = _noop  # type: ignore[assignment]
    ZERO_TRACE_PURGES        = _noop  # type: ignore[assignment]
    PAYLOAD_BYTES_TOTAL      = _noop  # type: ignore[assignment]
    MYSQL_POOL_ACTIVE        = _noop  # type: ignore[assignment]
    HTTP_REQUEST_DURATION    = _noop  # type: ignore[assignment]
    RATE_LIMIT_HITS          = _noop  # type: ignore[assignment]
    E2EE_OPERATION_DURATION  = _noop  # type: ignore[assignment]


# ─────────────────────────────────────────────────────────────────────────────
# ROUTE NORMALISATION
# Collapses dynamic path segments so Prometheus doesn't get a new label per
# session ID (which would cause label-cardinality explosion).
#
#   /api/session/status/AIR-1234567890  →  /api/session/status/:sessionId
#   /api/users/xKj2mNpQ8aVvYt3eRwLzA1  →  /api/users/:uid
# ─────────────────────────────────────────────────────────────────────────────
_SESSION_ID_RE = re.compile(r'/AIR-\d+')
_UID_RE        = re.compile(r'/[A-Za-z0-9]{20,36}')
_NUMERIC_RE    = re.compile(r'/\d+')


def _normalise_endpoint(path: str) -> str:
    path = _SESSION_ID_RE.sub('/:sessionId', path)
    path = _UID_RE.sub('/:uid', path)
    path = _NUMERIC_RE.sub('/:id', path)
    return path[:100]   # cap to avoid insane label lengths


# ─────────────────────────────────────────────────────────────────────────────
# DJANGO MIDDLEWARE
# Records HTTP request latency + rate-limit hits for every Django request.
# Add to settings.MIDDLEWARE before other middleware.
# ─────────────────────────────────────────────────────────────────────────────

class PrometheusMiddleware:
    """Django middleware that records per-endpoint HTTP latency into Prometheus."""

    def __init__(self, get_response: Callable):
        self.get_response = get_response

    def __call__(self, request):
        start = time.monotonic()
        response = self.get_response(request)
        duration = time.monotonic() - start

        endpoint = _normalise_endpoint(request.path)
        status   = str(response.status_code)
        method   = request.method or 'UNKNOWN'

        HTTP_REQUEST_DURATION.labels(
            method=method,
            endpoint=endpoint,
            status_code=status,
        ).observe(duration)

        if response.status_code == 429:
            RATE_LIMIT_HITS.labels(endpoint=endpoint).inc()

        return response


# ─────────────────────────────────────────────────────────────────────────────
# DJANGO VIEW — /metrics-py
# Protected by METRICS_TOKEN Bearer auth (same token as Node.js /metrics).
# ─────────────────────────────────────────────────────────────────────────────

def metrics_view(request):
    """
    Django view: GET /metrics-py
    Returns Prometheus text-format metrics, protected by Bearer token.

    Mount in urls.py:
        from metrics import metrics_view
        path('metrics-py', metrics_view, name='metrics')
    """
    from django.http import HttpResponse

    # ── Auth: require Bearer token if METRICS_TOKEN is set ───────────────────
    if METRICS_TOKEN:
        auth  = request.META.get('HTTP_AUTHORIZATION', '')
        token = auth[7:] if auth.startswith('Bearer ') else ''
        if token != METRICS_TOKEN:
            return HttpResponse(
                status=401,
                headers={'WWW-Authenticate': 'Bearer'},
            )

    if not _prom_available:
        return HttpResponse(
            '# prometheus_client not installed\n',
            content_type='text/plain; charset=utf-8',
            status=503,
        )

    try:
        output = generate_latest(_DEFAULT_REGISTRY)
        return HttpResponse(
            output,
            content_type=CONTENT_TYPE_LATEST,
            status=200,
        )
    except Exception as exc:
        logger.error('[metrics.py] generate_latest error: %s', exc)
        return HttpResponse(
            f'# Metrics collection error: {exc}\n',
            content_type='text/plain; charset=utf-8',
            status=500,
        )
