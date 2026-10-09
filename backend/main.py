"""
─────────────────────────────────────────────────────────────────────────────
AirIsDrop — FastAPI Biometric Vision Service Entry Point
─────────────────────────────────────────────────────────────────────────────

Standalone FastAPI application hosting the real-time Python OpenCV + NumPy +
MediaPipe spatial WebSocket pipeline. Runs alongside the existing Node.js
Express server (server/server.js) as a dedicated vision-processing service —
the Flutter Web client opens a WebSocket connection here for live hand
landmark biometrics, while REST/session/storage operations continue to flow
through the Express API.

Run locally:
    uvicorn backend.main:app --host 0.0.0.0 --port 8001 --reload

Run in production (behind nginx / process manager):
    uvicorn backend.main:app --host 0.0.0.0 --port 8001 --workers 1 \
        --loop uvloop --ws websockets

NOTE on --workers: keep this service at 1 worker process per container/pod.
BiometricVisionEngine instances live in an in-process dict keyed by
client_id (see routers/spatial_stream.py) — horizontal scaling must happen
at the infrastructure level (multiple containers behind a load balancer with
sticky WebSocket routing), not via multiple uvicorn worker processes sharing
one port, since worker processes do not share Python memory.
─────────────────────────────────────────────────────────────────────────────
"""

from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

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
# CORS CONFIGURATION
# Mirrors server/.env CORS_ORIGIN — same allowed origins as the Express API
# so the Flutter Web client's fetch() + WebSocket calls share one trust list.
# ─────────────────────────────────────────────────────────────────────────────
_default_origins = "https://airisdrop.web.app,http://localhost:8080"
ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.environ.get("CORS_ORIGIN", _default_origins).split(",")
    if origin.strip()
]


# ─────────────────────────────────────────────────────────────────────────────
# LIFESPAN — startup / shutdown hooks
# ─────────────────────────────────────────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info(
        "[AirIsDrop Backend] 🚀 Starting biometric vision service — "
        "allowed origins: %s",
        ALLOWED_ORIGINS,
    )
    yield
    # ── Shutdown: release any lingering vision engines ──────────────────────
    from backend.routers.spatial_stream import _active_engines  # noqa: PLC0415

    for client_id, engine in list(_active_engines.items()):
        engine.close()
        logger.info("[AirIsDrop Backend] Released engine for client_id=%s on shutdown", client_id)
    _active_engines.clear()
    logger.info("[AirIsDrop Backend] 🛑 Shutdown complete.")


# ─────────────────────────────────────────────────────────────────────────────
# FASTAPI APP
# ─────────────────────────────────────────────────────────────────────────────
app = FastAPI(
    title="AirIsDrop Biometric Vision Service",
    description=(
        "Server-side OpenCV + NumPy + MediaPipe hand-landmark biometric "
        "pipeline for AirIsDrop's spatial transfer protocol. Processes "
        "WebP video frames over WebSocket and returns scale-invariant "
        "biometric hashes without ever persisting raw pixel data."
    ),
    version="1.0.0",
    lifespan=lifespan,
    docs_url="/vision/docs",
    redoc_url="/vision/redoc",
    openapi_url="/vision/openapi.json",
)

# ── CORS middleware ───────────────────────────────────────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

# ── Mount the spatial WebSocket router ────────────────────────────────────────
app.include_router(spatial_stream.router)


# ─────────────────────────────────────────────────────────────────────────────
# HEALTH CHECK
# ─────────────────────────────────────────────────────────────────────────────
@app.get("/health")
async def health() -> dict:
    """
    Lightweight health probe for load balancers / container orchestrators.
    Verifies that OpenCV and MediaPipe imports succeeded at module load time.
    """
    from backend.services.vision_service import _cv2_available, _mediapipe_available

    status = "ok" if (_cv2_available and _mediapipe_available) else "degraded"
    return {
        "status": status,
        "service": "airisdrop-vision-backend",
        "opencv_available": _cv2_available,
        "mediapipe_available": _mediapipe_available,
    }


@app.get("/")
async def root() -> dict:
    return {
        "service": "AirIsDrop Biometric Vision Service",
        "websocket_endpoint": "/ws/spatial-stream/{client_id}",
        "docs": "/vision/docs",
        "health": "/health",
    }
