"""
AirIsDrop — Production Observability Instrumentation
Module 1: Prometheus Metrics + Sentry Error Tracking
SRE Principal Architecture: Zero-Blind-Spot Monitoring Layer
"""

import os
import time
import traceback
import sentry_sdk

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Request
from fastapi.responses import Response
from fastapi.middleware.cors import CORSMiddleware

from prometheus_client import (
    Counter,
    Gauge,
    Histogram,
    Summary,
    CollectorRegistry,
    generate_latest,
    CONTENT_TYPE_LATEST,
    multiprocess,
    REGISTRY,
)

from sentry_sdk.integrations.fastapi import FastApiIntegration
from sentry_sdk.integrations.starlette import StarletteIntegration
from sentry_sdk.integrations.logging import LoggingIntegration
import logging

# ─────────────────────────────────────────────────────────────────────────────
# SENTRY INITIALISATION
# ─────────────────────────────────────────────────────────────────────────────
sentry_sdk.init(
    dsn=os.environ.get("SENTRY_DSN", ""),       # Set SENTRY_DSN in GitHub Secrets / .env
    environment=os.environ.get("ENV", "production"),
    release=os.environ.get("GIT_SHA", "1.0.0"),
    traces_sample_rate=0.20,                    # 20% of transactions traced for perf profiling
    profiles_sample_rate=0.10,                  # 10% of profiled traces
    integrations=[
        FastApiIntegration(transaction_style="endpoint"),
        StarletteIntegration(transaction_style="endpoint"),
        LoggingIntegration(
            level=logging.WARNING,              # Capture WARNING+ as breadcrumbs
            event_level=logging.ERROR,          # Capture ERROR+ as Sentry events
        ),
    ],
    # Capture WebSocket disconnect reasons and GPU OOM exceptions
    before_send=lambda event, hint: _filter_sentry_event(event, hint),
)

def _filter_sentry_event(event: dict, hint: dict) -> dict | None:
    """
    Sentry before_send hook:
    - Capture WebSocket drops with disconnect code & reason.
    - Capture OpenCV / MediaPipe GPU OOM errors.
    - Suppress noisy, non-actionable client-side close events (code 1001).
    """
    exc_info = hint.get("exc_info")
    if exc_info:
        exc_type, exc_value, _ = exc_info
        reason = str(exc_value)

        # Suppress expected client-side "going away" closes
        if "1001" in reason and "WebSocketDisconnect" in str(exc_type):
            return None

        # Tag GPU OOM specifically for faster triage
        if "CUDA" in reason or "out of memory" in reason.lower():
            event.setdefault("tags", {})["gpu_oom"] = True

        # Tag WebSocket drop reason
        if "WebSocketDisconnect" in str(exc_type):
            event.setdefault("extra", {})["ws_disconnect_reason"] = reason

    return event


# ─────────────────────────────────────────────────────────────────────────────
# PROMETHEUS CUSTOM METRICS
# ─────────────────────────────────────────────────────────────────────────────

# 1. Active WebSocket Connections (Gauge)
WS_ACTIVE_CONNECTIONS = Gauge(
    "airisdrop_ws_active_connections_total",
    "Number of currently active WebSocket biometric sessions",
    labelnames=["endpoint"],
)

# 2. Biometric Inference Processing Time (Histogram)
#    Buckets: 10ms, 25ms, 50ms, 75ms, 100ms, 150ms, 200ms, 500ms (SLO at 50ms)
INFERENCE_LATENCY_MS = Histogram(
    "airisdrop_biometric_inference_duration_ms",
    "MediaPipe + CLAHE inference duration in milliseconds",
    labelnames=["stage"],
    buckets=[10, 25, 50, 75, 100, 150, 200, 500, float("inf")],
)

# 3. Total Frames Processed (Counter)
FRAMES_PROCESSED_TOTAL = Counter(
    "airisdrop_frames_processed_total",
    "Total biometric JPEG frames processed by the FastAPI WebSocket pipeline",
    labelnames=["status"],   # "ok" | "dropped" | "low_light_clahe"
)

# 4. 3-Factor Handshake Results (Counter)
HANDSHAKE_RESULTS = Counter(
    "airisdrop_3factor_handshake_total",
    "Total 3-Factor Spatial Handshake outcomes (biometric + ultrasonic + radar)",
    labelnames=["result", "failure_factor"],   # result: "success"|"failure"
)

# 5. WebSocket Disconnects (Counter — for Drop Rate panel)
WS_DISCONNECTS = Counter(
    "airisdrop_ws_disconnects_total",
    "Total WebSocket disconnections with reason classification",
    labelnames=["reason"],   # "normal" | "timeout" | "network_drop" | "auth_fail"
)

# 6. HTTP Request Duration (Histogram — Standard SRE RED metric)
HTTP_REQUEST_DURATION_SECONDS = Histogram(
    "airisdrop_http_request_duration_seconds",
    "HTTP request latency in seconds",
    labelnames=["method", "endpoint", "status_code"],
    buckets=[0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, float("inf")],
)


# ─────────────────────────────────────────────────────────────────────────────
# FASTAPI APPLICATION WITH OBSERVABILITY MIDDLEWARE
# ─────────────────────────────────────────────────────────────────────────────
app = FastAPI(
    title="AirIsDrop Biometric Spatial Engine",
    version="3.5.0",
    description="FastAPI + OpenCV CLAHE + MediaPipe WebSocket Inference Microservice",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["https://airisdrop.web.app", "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def prometheus_http_middleware(request: Request, call_next):
    """Instrument every HTTP request with RED metrics (Rate, Errors, Duration)."""
    start = time.perf_counter()
    response = await call_next(request)
    duration = time.perf_counter() - start

    HTTP_REQUEST_DURATION_SECONDS.labels(
        method=request.method,
        endpoint=request.url.path,
        status_code=str(response.status_code),
    ).observe(duration)

    return response


# ─────────────────────────────────────────────────────────────────────────────
# MODULE 1 — /metrics ENDPOINT (Prometheus scrape target)
# ─────────────────────────────────────────────────────────────────────────────
@app.get("/metrics", include_in_schema=False)
async def metrics():
    """
    Prometheus scrape endpoint.
    In multi-process mode (Gunicorn/Uvicorn workers), set PROMETHEUS_MULTIPROC_DIR.
    """
    if "PROMETHEUS_MULTIPROC_DIR" in os.environ:
        registry = CollectorRegistry()
        multiprocess.MultiProcessCollector(registry)
        data = generate_latest(registry)
    else:
        data = generate_latest(REGISTRY)

    return Response(content=data, media_type=CONTENT_TYPE_LATEST)


# ─────────────────────────────────────────────────────────────────────────────
# MODULE 2 — WEBSOCKET BIOMETRIC SPATIAL ENGINE (Instrumented)
# ─────────────────────────────────────────────────────────────────────────────
@app.websocket("/ws/biometrics")
async def biometric_ws_endpoint(websocket: WebSocket):
    await websocket.accept()
    WS_ACTIVE_CONNECTIONS.labels(endpoint="/ws/biometrics").inc()

    frame_buffer = []
    calibration_vector = None
    TARGET_FRAMES = 15

    try:
        while True:
            raw = await websocket.receive_json()
            image_b64 = raw.get("image", "")

            frame_start = time.perf_counter()

            # ── Stage 1: CLAHE Pre-Processing ─────────────────────────────
            with INFERENCE_LATENCY_MS.labels(stage="clahe").time():
                processed_frame = _apply_clahe(image_b64)

            # ── Stage 2: MediaPipe Landmark Extraction ─────────────────────
            with INFERENCE_LATENCY_MS.labels(stage="mediapipe").time():
                landmarks = _extract_landmarks(processed_frame)

            if landmarks:
                frame_buffer.append(landmarks)
                FRAMES_PROCESSED_TOTAL.labels(status="ok").inc()
            else:
                FRAMES_PROCESSED_TOTAL.labels(status="dropped").inc()

            # ── Stage 3: Calibration Complete → Issue Session Token ─────────
            if len(frame_buffer) >= TARGET_FRAMES and calibration_vector is None:
                with INFERENCE_LATENCY_MS.labels(stage="calibration").time():
                    calibration_vector = _compute_mean_vector(frame_buffer)

                session_token = _generate_session_token(calibration_vector)
                total_duration_ms = (time.perf_counter() - frame_start) * 1000

                HANDSHAKE_RESULTS.labels(
                    result="success",
                    failure_factor="none",
                ).inc()

                await websocket.send_json({
                    "is_calibrated": True,
                    "session_token": session_token,
                    "target_frames": TARGET_FRAMES,
                    "inference_ms": round(total_duration_ms, 2),
                })

    except WebSocketDisconnect as e:
        reason = "normal" if e.code in (1000, 1001) else "network_drop"
        WS_DISCONNECTS.labels(reason=reason).inc()
        HANDSHAKE_RESULTS.labels(result="failure", failure_factor="ws_disconnect").inc()

    except Exception as e:
        WS_DISCONNECTS.labels(reason="server_error").inc()
        HANDSHAKE_RESULTS.labels(result="failure", failure_factor="inference_error").inc()
        sentry_sdk.capture_exception(e)
        logging.error(f"[AirIsDrop WS] Unhandled exception: {traceback.format_exc()}")

    finally:
        WS_ACTIVE_CONNECTIONS.labels(endpoint="/ws/biometrics").dec()


# ─────────────────────────────────────────────────────────────────────────────
# STUB IMPLEMENTATIONS (Replace with real MediaPipe / OpenCV pipeline)
# ─────────────────────────────────────────────────────────────────────────────
def _apply_clahe(image_b64: str) -> bytes:
    """Apply OpenCV CLAHE contrast enhancement to incoming JPEG frame."""
    import base64, cv2, numpy as np
    header, encoded = image_b64.split(",", 1) if "," in image_b64 else ("", image_b64)
    img_bytes = base64.b64decode(encoded)
    np_arr = np.frombuffer(img_bytes, np.uint8)
    img = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB)
    l, a, b = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    l_clahe = clahe.apply(l)
    merged = cv2.merge([l_clahe, a, b])
    return cv2.cvtColor(merged, cv2.COLOR_LAB2BGR)

def _extract_landmarks(frame) -> list | None:
    """Extract 21 MediaPipe hand landmark (x, y, z) tuples from frame."""
    import mediapipe as mp
    hands = mp.solutions.hands.Hands(
        static_image_mode=True, max_num_hands=1, min_detection_confidence=0.7
    )
    results = hands.process(frame)
    if results.multi_hand_landmarks:
        lm = results.multi_hand_landmarks[0]
        return [(p.x, p.y, p.z) for p in lm.landmark]
    return None

def _compute_mean_vector(buffer: list) -> list:
    """Compute mean feature vector across 15 calibration frames."""
    import numpy as np
    arr = np.array(buffer)  # shape: (15, 21, 3)
    return arr.mean(axis=0).flatten().tolist()

def _generate_session_token(vector: list) -> str:
    """Derive ephemeral biometric session token from calibration vector."""
    import hashlib, json
    raw = json.dumps(vector, sort_keys=True)
    return "air_bio_sec_" + hashlib.sha256(raw.encode()).hexdigest()[:12]
