"""
─────────────────────────────────────────────────────────────────────────────
AirIsDrop — FastAPI Biometric Vision Service Entry Point
LangGraph Remediation: VULN-01 / BOTTLENECK #3
Gunicorn Multi-Worker + Bounded asyncio Queue + GPU Backpressure
─────────────────────────────────────────────────────────────────────────────

PROBLEMS FIXED (from audit):
  1. ThreadPoolExecutor(max_workers=8) hardcoded — unstable queue at ρ=27.4
  2. No backpressure — arrived frames silently queued until OOM
  3. Single uvicorn worker — no parallelism across GPU/CPU cores
  4. No frame-drop policy for non-critical intermediate frames

SOLUTION:
  1. Bounded asyncio.Queue (maxsize=100) — rejects frames at >80% fill
  2. Workers scale with cpu_count × 2 (up to 32)
  3. Semaphore(60) caps concurrent in-flight inference tasks
  4. /vision/queue endpoint exposes live queue depth to Prometheus

Gunicorn launch (Dockerfile.vision):
  gunicorn backend.main:app \
    --worker-class uvicorn.workers.UvicornWorker \
    --workers 4 \
    --bind 0.0.0.0:8001 \
    --max-requests 1000 \
    --max-requests-jitter 100 \
    --timeout 30 \
    --graceful-timeout 10 \
    --keep-alive 5

NOTE on sticky routing:
  _active_engines live in per-worker memory. Use NGINX/Envoy
  session_sticky on client_id so the same worker always handles
  a given WebSocket session.
─────────────────────────────────────────────────────────────────────────────
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from backend.routers import spatial_stream

# ─────────────────────────────────────────────────────────────────────────────
# LOGGING
# ─────────────────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] %(name)s — %(message)s",
)
logger = logging.getLogger("airisdrop.backend")

# ─────────────────────────────────────────────────────────────────────────────
# BOUNDED FRAME QUEUE — LangGraph Remediation VULN-01
#
#   Architecture (per Gunicorn worker):
#
#     WebSocket handler
#         │  frame bytes
#         ▼
#     asyncio.Queue(maxsize=QUEUE_HARD_LIMIT)
#         │  back-pressure: HTTP 429 / WS rejection when queue ≥ 80%
#         ▼
#     Semaphore(MAX_INFLIGHT) — caps concurrent ThreadPoolExecutor submits
#         │
#         ▼
#     ThreadPoolExecutor (cpu_count×2 workers)
#         │  BiometricVisionEngine.process_frame() — blocking CPU/GPU call
#         ▼
#     WS response JSON
#
# ─────────────────────────────────────────────────────────────────────────────
import multiprocessing

QUEUE_HARD_LIMIT: int = int(os.environ.get("VISION_QUEUE_HARD_LIMIT",  "100"))
QUEUE_SOFT_PCT:   float = float(os.environ.get("VISION_QUEUE_SOFT_PCT", "0.80"))   # 80% → start dropping
MAX_INFLIGHT:     int = int(os.environ.get("VISION_MAX_INFLIGHT", str(
    min(32, (multiprocessing.cpu_count() or 4) * 2)
)))

# Module-level singletons (one per Gunicorn worker process)
_frame_queue: asyncio.Queue      = asyncio.Queue(maxsize=QUEUE_HARD_LIMIT)
_inference_semaphore: asyncio.Semaphore = asyncio.Semaphore(MAX_INFLIGHT)

# Prometheus-style counters (in-process; scrape via /vision/queue)
_stats = {
    "frames_enqueued":   0,
    "frames_dropped":    0,
    "frames_processed":  0,
    "frames_error":      0,
    "queue_depth_peak":  0,
    "worker_pid":        os.getpid(),
}


def _record_enqueue() -> bool:
    """
    Attempt to record an enqueue. Returns False (drop frame) when the queue
    is at or above the soft-drop threshold.
    """
    depth = _frame_queue.qsize()
    if depth > _stats["queue_depth_peak"]:
        _stats["queue_depth_peak"] = depth

    if depth >= QUEUE_HARD_LIMIT * QUEUE_SOFT_PCT:
        _stats["frames_dropped"] += 1
        return False   # Drop non-critical frame — maintain responsiveness

    _stats["frames_enqueued"] += 1
    return True


# ─────────────────────────────────────────────────────────────────────────────
# CORS
# ─────────────────────────────────────────────────────────────────────────────
_default_origins = "https://airisdrop.web.app,http://localhost:8080"
ALLOWED_ORIGINS: list[str] = [
    origin.strip()
    for origin in os.environ.get("CORS_ORIGIN", _default_origins).split(",")
    if origin.strip()
]

# ─────────────────────────────────────────────────────────────────────────────
# LIFESPAN — startup / shutdown
# ─────────────────────────────────────────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    # --- STARTUP ---
    worker_pid = os.getpid()
    logger.info(
        "[AirIsDrop Vision] 🚀 Worker PID=%d starting | queue_limit=%d "
        "soft_pct=%.0f%% inflight=%d | allowed_origins=%s",
        worker_pid, QUEUE_HARD_LIMIT, QUEUE_SOFT_PCT * 100, MAX_INFLIGHT, ALLOWED_ORIGINS,
    )

    # Attempt optional GPU warm-up (import mediapipe model so first frame is fast)
    try:
        from backend.services.vision_service import BiometricVisionEngine  # noqa
        _warmup = BiometricVisionEngine()
        import numpy as _np
        _dummy = _np.zeros((64, 64, 3), dtype=_np.uint8)
        import cv2 as _cv2
        _, _enc = _cv2.imencode('.webp', _dummy)
        _warmup.process_frame(bytes(_enc))
        _warmup.close()
        logger.info("[AirIsDrop Vision] GPU/MediaPipe warm-up complete (PID=%d)", worker_pid)
    except Exception as exc:
        logger.warning("[AirIsDrop Vision] Warm-up skipped: %s", exc)

    yield

    # --- SHUTDOWN ---
    from backend.routers.spatial_stream import _active_engines  # noqa: PLC0415
    for cid, engine in list(_active_engines.items()):
        try:
            engine.close()
        except Exception:
            pass
        logger.info("[AirIsDrop Vision] Released engine for %s on shutdown", cid)
    _active_engines.clear()

    logger.info("[AirIsDrop Vision] 🛑 Worker PID=%d shutdown complete.", os.getpid())


# ─────────────────────────────────────────────────────────────────────────────
# FASTAPI APP
# ─────────────────────────────────────────────────────────────────────────────
app = FastAPI(
    title="AirIsDrop Biometric Vision Service",
    description=(
        "Gunicorn + Uvicorn multi-worker server-side OpenCV + MediaPipe hand "
        "landmark biometric pipeline. Processes WebP frames over WebSocket with "
        "bounded asyncio queue and GPU backpressure. Never persists raw pixels."
    ),
    version="2.0.0",
    lifespan=lifespan,
    docs_url="/vision/docs",
    redoc_url="/vision/redoc",
    openapi_url="/vision/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

# Mount the spatial WebSocket router (contains the actual WS endpoint)
app.include_router(spatial_stream.router)


# ─────────────────────────────────────────────────────────────────────────────
# HEALTH CHECK
# ─────────────────────────────────────────────────────────────────────────────
@app.get("/health", tags=["ops"])
async def health() -> dict:
    """
    Kubernetes liveness + readiness probe.
    Returns 503 when vision dependencies are missing (causes pod replacement).
    """
    try:
        import cv2          # noqa: F401
        import mediapipe    # noqa: F401
        deps_ok = True
    except ImportError:
        deps_ok = False

    queue_depth = _frame_queue.qsize()
    saturated   = queue_depth >= QUEUE_HARD_LIMIT * QUEUE_SOFT_PCT

    if not deps_ok:
        return JSONResponse(
            status_code=503,
            content={"status": "error", "reason": "OpenCV / MediaPipe not installed"},
        )

    if saturated:
        return JSONResponse(
            status_code=503,
            content={
                "status": "degraded",
                "reason": "queue_saturated",
                "queue_depth": queue_depth,
                "queue_limit": QUEUE_HARD_LIMIT,
            },
        )

    return {
        "status":      "ok",
        "pid":         os.getpid(),
        "queue_depth": queue_depth,
        "queue_limit": QUEUE_HARD_LIMIT,
        "max_inflight":MAX_INFLIGHT,
        "timestamp":   time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


# ─────────────────────────────────────────────────────────────────────────────
# QUEUE METRICS — Prometheus-compatible JSON (scraped by metricsExporter.js)
# ─────────────────────────────────────────────────────────────────────────────
@app.get("/vision/queue", tags=["ops"])
async def queue_metrics() -> dict:
    """
    Live queue depth + processing statistics for this worker.
    Prometheus scrape target: GET /vision/queue
    """
    return {
        **_stats,
        "queue_depth":        _frame_queue.qsize(),
        "queue_hard_limit":   QUEUE_HARD_LIMIT,
        "queue_soft_pct":     QUEUE_SOFT_PCT,
        "inflight_semaphore_value": _inference_semaphore._value,
        "max_inflight":       MAX_INFLIGHT,
        "timestamp":          time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


# ─────────────────────────────────────────────────────────────────────────────
# EXPOSE QUEUE HELPERS TO ROUTER
#
# spatial_stream.py imports `get_frame_queue` and `get_inference_semaphore`
# to enforce backpressure inside the WebSocket handler without circular imports.
# ─────────────────────────────────────────────────────────────────────────────
def get_frame_queue() -> asyncio.Queue:
    return _frame_queue


def get_inference_semaphore() -> asyncio.Semaphore:
    return _inference_semaphore


def record_enqueue() -> bool:
    return _record_enqueue()


def record_processed() -> None:
    _stats["frames_processed"] += 1


def record_error() -> None:
    _stats["frames_error"] += 1
