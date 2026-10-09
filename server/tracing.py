"""
─────────────────────────────────────────────────────────────────────────────
AirIsDrop — Backend APM Distributed Tracing  (Python / Django views.py layer)
─────────────────────────────────────────────────────────────────────────────

NOTE ON ARCHITECTURE
────────────────────
The live AirIsDrop API runs on Node.js/Express (server/server.js), which is
already instrumented via server/tracing.js (OpenTelemetry Node SDK + ddtrace).
This module instruments the *Python helper layer* in server/views.py — the
standalone Django-style utility functions (sync_user, cleanup_session,
session_status, verify_acoustic) — for use when that layer is invoked directly
(e.g. via Django WSGI, Celery tasks, or a separate Django microservice).

It provides:
  • ddtrace auto-instrumentation for Django, MySQL, Redis, Celery
  • Manual OpenTelemetry spans for the 5 critical operation paths:
      1. HTTP POST /api/session/stage       → airisdrop.stage.upload
      2. WebSocket Broadcast               → airisdrop.ws.broadcast
      3. POST /api/session/cleanup          → airisdrop.cleanup.zero_trace
      4. POST /api/verify-acoustic-session  → airisdrop.acoustic.verify
      5. POST /api/download-direct          → airisdrop.download.stream
  • End-to-end trace context propagation (HTTP → WS → DB atomic cleanup)
  • SQL sanitisation: literal values stripped from DB span attributes
  • PII guard: uid/email/filename never attached as span attributes

USAGE
─────
In Django settings.py — add at the TOP before any other import:
    import tracing  # noqa: F401  — activates ddtrace patcher + OTel SDK

Or run via the ddtrace CLI wrapper:
    ddtrace-run python manage.py runserver
    ddtrace-run gunicorn airisdrop.wsgi:application

Environment variables:
    DD_AGENT_HOST               Datadog Agent host   (default: localhost)
    DD_TRACE_AGENT_PORT         Datadog Agent port   (default: 8126)
    DD_SERVICE                  Service name         (default: airisdrop-api-py)
    DD_ENV                      Deployment env       (default: production)
    DD_VERSION                  Release version      (default: 1.2.0)
    OTEL_EXPORTER_OTLP_ENDPOINT OTLP HTTP endpoint  (default: http://localhost:4318/v1/traces)
    SENTRY_DSN                  Sentry DSN           (for traces_sample_rate override)
─────────────────────────────────────────────────────────────────────────────
"""

from __future__ import annotations

import os
import re
import functools
import logging
from typing import Any, Callable, TypeVar, Optional

logger = logging.getLogger(__name__)

# ── Environment ───────────────────────────────────────────────────────────────
DD_SERVICE   = os.environ.get('DD_SERVICE',  'airisdrop-api-py')
DD_ENV       = os.environ.get('DD_ENV',      'production')
DD_VERSION   = os.environ.get('DD_VERSION',  '1.2.0')
DD_AGENT_HOST = os.environ.get('DD_AGENT_HOST', 'localhost')
DD_TRACE_PORT = int(os.environ.get('DD_TRACE_AGENT_PORT', 8126))
OTLP_ENDPOINT = os.environ.get(
    'OTEL_EXPORTER_OTLP_ENDPOINT', 'http://localhost:4318/v1/traces')

# ── SQL sanitiser — strips literal values to prevent PII in trace spans ───────
_SQL_LITERAL_RE = re.compile(r"'[^']*'|\"[^\"]*\"|\b\d+\b")

def _sanitise_sql(sql: str) -> str:
    """Replace SQL literal values with '?' and cap at 512 chars."""
    return _SQL_LITERAL_RE.sub('?', sql)[:512]

# ─────────────────────────────────────────────────────────────────────────────
# 1. ddtrace — Datadog APM native tracer (preferred when DD Agent is present)
# ─────────────────────────────────────────────────────────────────────────────
_ddtrace_available = False
_dd_tracer: Any = None

try:
    import ddtrace
    from ddtrace import patch_all, tracer as _dd_tracer_raw, Pin
    from ddtrace.contrib.django import patch as _patch_django

    ddtrace.config.service = DD_SERVICE
    ddtrace.config.env     = DD_ENV
    ddtrace.config.version = DD_VERSION

    # Auto-patch: Django, MySQL (mysqlclient / mysql-connector), Redis, Celery,
    # requests (outbound HTTP to Firebase Admin REST API), logging.
    patch_all(
        django    = True,
        mysql     = True,
        redis     = True,
        celery    = True,
        requests  = True,
        logging   = True,
    )

    _dd_tracer = _dd_tracer_raw
    _ddtrace_available = True
    logger.info('[ddtrace] ✅ Auto-patched — service=%s env=%s', DD_SERVICE, DD_ENV)

except ImportError:
    logger.warning(
        '[ddtrace] Not installed — falling back to OpenTelemetry OTLP exporter. '
        'Install with: pip install ddtrace'
    )

# ─────────────────────────────────────────────────────────────────────────────
# 2. OpenTelemetry — OTLP exporter fallback (also used alongside ddtrace)
# ─────────────────────────────────────────────────────────────────────────────
_otel_tracer: Any = None
_otel_available   = False

try:
    from opentelemetry import trace as otel_trace
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk.resources import Resource, SERVICE_NAME, SERVICE_VERSION
    from opentelemetry.semconv.resource import ResourceAttributes
    from opentelemetry.instrumentation.django  import DjangoInstrumentor
    from opentelemetry.instrumentation.mysql   import MySQLInstrumentor
    from opentelemetry.instrumentation.redis   import RedisInstrumentor
    from opentelemetry.instrumentation.celery  import CeleryInstrumentor
    from opentelemetry.instrumentation.requests import RequestsInstrumentor
    from opentelemetry.trace import SpanKind, StatusCode

    _resource = Resource.create({
        SERVICE_NAME:    DD_SERVICE,
        SERVICE_VERSION: DD_VERSION,
        ResourceAttributes.DEPLOYMENT_ENVIRONMENT: DD_ENV,
        'airisdrop.component': 'api-server-py',
    })

    _provider = TracerProvider(resource=_resource)
    _provider.add_span_processor(
        BatchSpanProcessor(
            OTLPSpanExporter(
                endpoint=OTLP_ENDPOINT,
                headers={
                    # Datadog Agent OTLP receiver expects this header
                    **({'DD-API-KEY': os.environ['DD_API_KEY']}
                       if 'DD_API_KEY' in os.environ else {}),
                },
            )
        )
    )
    otel_trace.set_tracer_provider(_provider)

    # Auto-instrument framework integrations
    DjangoInstrumentor().instrument()
    MySQLInstrumentor().instrument(
        # Sanitise SQL: strip literal values from db.statement span attribute
        db_statement_sanitizer=_sanitise_sql,
    )
    RedisInstrumentor().instrument()
    CeleryInstrumentor().instrument()
    RequestsInstrumentor().instrument()

    _otel_tracer   = otel_trace.get_tracer(DD_SERVICE, DD_VERSION)
    _otel_available = True
    logger.info('[OTel] ✅ OTLP tracer started — endpoint=%s', OTLP_ENDPOINT)

except ImportError:
    logger.warning(
        '[OTel] opentelemetry-sdk not installed — manual spans disabled. '
        'Install with: pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http '
        'opentelemetry-instrumentation-django opentelemetry-instrumentation-mysql '
        'opentelemetry-instrumentation-redis opentelemetry-instrumentation-celery '
        'opentelemetry-instrumentation-requests'
    )

# ─────────────────────────────────────────────────────────────────────────────
# MANUAL SPAN HELPERS
# ─────────────────────────────────────────────────────────────────────────────
F = TypeVar('F', bound=Callable[..., Any])


def _with_dd_span(operation_name: str, resource: str, **attrs: str):
    """
    Decorator: wraps a function in a ddtrace manual span.
    Falls back silently if ddtrace is not available.
    """
    def decorator(fn: F) -> F:
        if not _ddtrace_available:
            return fn

        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            with _dd_tracer.trace(
                operation_name,
                service=DD_SERVICE,
                resource=resource,
                span_type='web',
            ) as span:
                for k, v in attrs.items():
                    span.set_tag(k, v)
                span.set_tag('airisdrop.component', 'api-server-py')
                try:
                    result = fn(*args, **kwargs)
                    span.set_tag('http.status_code', '200')
                    return result
                except Exception as exc:
                    span.error = 1
                    span.set_tag('error.type',    type(exc).__name__)
                    span.set_tag('error.message', str(exc)[:256])
                    raise

        return wrapper  # type: ignore[return-value]
    return decorator


def _with_otel_span(operation_name: str, **attrs: str):
    """
    Decorator: wraps a function in an OpenTelemetry manual span.
    Falls back silently if OTel SDK is not available.
    """
    def decorator(fn: F) -> F:
        if not _otel_available:
            return fn

        from opentelemetry.trace import StatusCode, SpanKind  # local import avoids NameError

        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            with _otel_tracer.start_as_current_span(
                operation_name,
                kind=SpanKind.SERVER,
                attributes={
                    **attrs,
                    'service.name':         DD_SERVICE,
                    'airisdrop.component':  'api-server-py',
                },
            ) as span:
                try:
                    result = fn(*args, **kwargs)
                    span.set_status(StatusCode.OK)
                    return result
                except Exception as exc:
                    span.set_status(StatusCode.ERROR, str(exc)[:256])
                    span.record_exception(exc)
                    raise

        return wrapper  # type: ignore[return-value]
    return decorator


# ── Combined decorator: instruments with both ddtrace AND OTel in one shot ───
def instrument(operation: str, resource: str = '', **attrs: str):
    """
    Decorator factory that applies both ddtrace and OTel spans.
    Use on any Django view function or helper that maps to a critical path:

        @instrument('airisdrop.cleanup.zero_trace', resource='/api/session/cleanup',
                    endpoint='/api/session/cleanup', zero_trace='true')
        def cleanup_session(request):
            ...
    """
    def decorator(fn: F) -> F:
        fn = _with_otel_span(operation, **attrs)(fn)
        fn = _with_dd_span(operation, resource or operation, **attrs)(fn)
        return fn
    return decorator


# ─────────────────────────────────────────────────────────────────────────────
# CRITICAL PATH SPAN DEFINITIONS
# Apply @instrument() to views.py functions — imported and applied below.
# These match the 5 traced paths specified in the observability requirements.
# ─────────────────────────────────────────────────────────────────────────────

#
# PATH 1: POST /api/session/stage — file upload + DB insert
#   Trace: HTTP POST /api/session/stage → DB encrypted_sessions INSERT
#   Span:  airisdrop.stage.upload
#
STAGE_SPAN_ATTRS = {
    'endpoint':             '/api/session/stage',
    'http.method':          'POST',
    'airisdrop.operation':  'stage_upload',
    'zero_trace':           'true',
}

#
# PATH 2: WebSocket Broadcast — after stage, server fans out to nearby peers
#   Trace: WebSocket message publish via Redis Pub/Sub
#   Span:  airisdrop.ws.broadcast
#
WS_BROADCAST_ATTRS = {
    'messaging.system':     'redis',
    'messaging.operation':  'publish',
    'airisdrop.operation':  'ws_broadcast',
}

#
# PATH 3: POST /api/session/cleanup — zero-trace purge (disk + MySQL row)
#   Trace: DELETE encrypted_sessions + fs.unlink
#   Span:  airisdrop.cleanup.zero_trace
#   SLA:   Must complete within 3 seconds of download completion.
#
CLEANUP_SPAN_ATTRS = {
    'endpoint':             '/api/session/cleanup',
    'http.method':          'POST',
    'airisdrop.operation':  'zero_trace_purge',
    'zero_trace':           'true',
    'sla.deadline_seconds': '3',
}

#
# PATH 4: POST /api/verify-acoustic-session — HMAC ±10s window verify
#   Trace: HMAC computation + SELECT encrypted_sessions
#   Span:  airisdrop.acoustic.verify
#
ACOUSTIC_SPAN_ATTRS = {
    'endpoint':             '/api/verify-acoustic-session',
    'http.method':          'POST',
    'airisdrop.operation':  'acoustic_verify',
}

#
# PATH 5: POST /api/download-direct — stream encrypted file bytes
#   Trace: SELECT encrypted_sessions + fs.createReadStream → UPDATE status=DOWNLOADED
#   Span:  airisdrop.download.stream
#
DOWNLOAD_SPAN_ATTRS = {
    'endpoint':             '/api/download-direct',
    'http.method':          'POST',
    'airisdrop.operation':  'download_stream',
}


def trace_stage_upload(fn: F) -> F:
    """Decorator for the /api/session/stage handler."""
    return instrument(
        'airisdrop.stage.upload',
        resource='/api/session/stage',
        **STAGE_SPAN_ATTRS,
    )(fn)


def trace_ws_broadcast(fn: F) -> F:
    """Decorator for Redis Pub/Sub broadcast after a stage completes."""
    return instrument(
        'airisdrop.ws.broadcast',
        resource='redis.publish',
        **WS_BROADCAST_ATTRS,
    )(fn)


def trace_zero_trace_cleanup(fn: F) -> F:
    """Decorator for the zero-trace /api/session/cleanup handler."""
    return instrument(
        'airisdrop.cleanup.zero_trace',
        resource='/api/session/cleanup',
        **CLEANUP_SPAN_ATTRS,
    )(fn)


def trace_acoustic_verify(fn: F) -> F:
    """Decorator for the HMAC acoustic verification handler."""
    return instrument(
        'airisdrop.acoustic.verify',
        resource='/api/verify-acoustic-session',
        **ACOUSTIC_SPAN_ATTRS,
    )(fn)


def trace_download_stream(fn: F) -> F:
    """Decorator for the encrypted file download streaming handler."""
    return instrument(
        'airisdrop.download.stream',
        resource='/api/download-direct',
        **DOWNLOAD_SPAN_ATTRS,
    )(fn)


# ─────────────────────────────────────────────────────────────────────────────
# CONTEXT PROPAGATION HELPER
# ─────────────────────────────────────────────────────────────────────────────

def extract_trace_context(headers: dict[str, str]) -> Optional[Any]:
    """
    Extract W3C TraceContext (traceparent/tracestate) or Datadog trace headers
    from an inbound request header dict.

    Returns an OTel Context object that can be used as a parent for manual spans:

        ctx = extract_trace_context(request.META)
        with _otel_tracer.start_as_current_span('child', context=ctx) as span:
            ...
    """
    if not _otel_available:
        return None

    from opentelemetry.propagate import extract  # type: ignore[import]

    # Django request.META uses HTTP_<HEADER> naming convention
    normalised = {}
    for k, v in headers.items():
        if k.startswith('HTTP_'):
            normalised[k[5:].replace('_', '-').lower()] = v
        else:
            normalised[k.lower()] = v

    return extract(normalised)


# ─────────────────────────────────────────────────────────────────────────────
# VIEWS.PY INTEGRATION
# Apply critical-path decorators to the view functions in server/views.py.
# Import this module in views.py and wrap functions with the decorators:
#
#   from tracing import trace_stage_upload, trace_zero_trace_cleanup, \
#                       trace_acoustic_verify, trace_download_stream
#
#   @trace_zero_trace_cleanup
#   def cleanup_session(request):
#       ...
#
#   @trace_acoustic_verify
#   def verify_acoustic(request):
#       ...
# ─────────────────────────────────────────────────────────────────────────────

logger.debug(
    '[tracing] Module loaded — ddtrace=%s otel=%s service=%s env=%s',
    _ddtrace_available, _otel_available, DD_SERVICE, DD_ENV,
)
