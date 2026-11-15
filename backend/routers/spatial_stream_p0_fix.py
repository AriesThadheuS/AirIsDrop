"""
─────────────────────────────────────────────────────────────────────────────
AirIsDrop — FastAPI WebSocket Router (P0: Memory Cleanup)
─────────────────────────────────────────────────────────────────────────────

P0 FIX: Explicit connection cleanup + frame rate limiting + memory management

Fixes:
  1. Automatic engine cleanup on client disconnect (no memory leak)
  2. Per-client frame rate limiting (max 30fps)
  3. Connection timeout for idle connections (60s)
  4. Explicit garbage collection after frame processing
  5. Per-connection resource tracking

Features:
    WS  /ws/spatial-stream/{client_id}

Protocol:
    Client → Server: binary WebSocket frames (WebP/JPEG)
    Server → Client: JSON text frames (biometric result)

Response schema (per frame):
    {
        "status": "TRACKING" | "NO_HAND" | "REJECTED" | "ERROR",
        "landmarks_found": 21,
        "is_open_hand": true,
        "chirality": "LEFT" | "RIGHT",
        "biometric_hash": "a3f8b...9b12",
        "confidence": 0.982,
        "feature_vector": "LEFT:0.912:1.305:1.412:1.287:1.045",
        "processing_ms": 7.421
    }

Design:
  • One BiometricVisionEngine per client_id (temporal smoothing preserved)
  • P0 FIX: Engine explicitly closed and removed on disconnect
  • P0 FIX: Per-client frame rate limiter (30fps max)
  • P0 FIX: Connection timeout (60s idle disconnect)
  • Thread pool for blocking MediaPipe inference (keeps event loop free)
  • Max 500 concurrent clients (scalability guard)
─────────────────────────────────────────────────────────────────────────────
"""

from __future__ import annotations

import asyncio
import gc
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Dict

from fastapi import APIRouter, WebSocket, WebSocketDisconnect, WebSocketState
from starlette.websockets import WebSocketState

from backend.services.vision_service import BiometricVisionEngine

logger = logging.getLogger("airisdrop.spatial_stream")

router = APIRouter(prefix="/ws", tags=["spatial-stream"])

# ─────────────────────────────────────────────────────────────────────────────
# P0 FIX: Connection Management & Resource Tracking
# ─────────────────────────────────────────────────────────────────────────────
_active_engines: Dict[str, BiometricVisionEngine] = {}
_connection_metadata: Dict[str, dict] = {}  # client_id -> { created_at, last_frame_at, frame_count }

MAX_CONCURRENT_CLIENTS = 500
MAX_FRAME_BYTES = 2 * 1024 * 1024  # 2 MB
CONNECTION_TIMEOUT_SECONDS = 60  # Disconnect idle after 60s
MIN_FRAME_INTERVAL_MS = 33  # Max ~30fps

_inference_pool = ThreadPoolExecutor(
    max_workers=8,
    thread_name_prefix="airisdrop-vision",
)


def _get_or_create_engine(client_id: str) -> BiometricVisionEngine:
    """Get or create engine for client_id with max connection guard."""
    if client_id in _active_engines:
        return _active_engines[client_id]

    # P0 FIX: Guard against unbounded connection growth
    if len(_active_engines) >= MAX_CONCURRENT_CLIENTS:
        raise RuntimeError(
            f"Max concurrent connections ({MAX_CONCURRENT_CLIENTS}) exceeded. "
            "Server at capacity; please try again later."
        )

    engine = BiometricVisionEngine()
    _active_engines[client_id] = engine

    # P0 FIX: Track connection metadata
    _connection_metadata[client_id] = {
        "created_at": time.time(),
        "last_frame_at": time.time(),
        "frame_count": 0,
    }

    logger.info(f"[spatial_stream] Engine created for {client_id} (total: {len(_active_engines)})")
    return engine


def _cleanup_engine(client_id: str) -> None:
    """P0 FIX: Explicitly close engine and release resources on disconnect."""
    if client_id not in _active_engines:
        return

    engine = _active_engines.pop(client_id)
    metadata = _connection_metadata.pop(client_id, {})

    try:
        # Close MediaPipe engine (releases native resources)
        if hasattr(engine, 'close'):
            engine.close()

        # Log connection statistics for monitoring
        duration = time.time() - metadata.get("created_at", time.time())
        frame_count = metadata.get("frame_count", 0)
        fps = frame_count / duration if duration > 0 else 0

        logger.info(
            f"[spatial_stream] Engine cleaned up for {client_id} "
            f"(duration: {duration:.1f}s, frames: {frame_count}, avg_fps: {fps:.1f})"
        )

        # Force garbage collection to free memory immediately
        gc.collect()

    except Exception as err:
        logger.error(f"[spatial_stream] Error cleaning up engine {client_id}: {err}")


def _check_frame_rate(client_id: str) -> bool:
    """P0 FIX: Rate limit frames to prevent DoS (max 30fps)."""
    metadata = _connection_metadata.get(client_id)
    if not metadata:
        return True

    now = time.time() * 1000  # Convert to milliseconds
    last_frame_ms = metadata["last_frame_at"] * 1000

    if now - last_frame_ms < MIN_FRAME_INTERVAL_MS:
        # Too fast; skip this frame
        return False

    metadata["last_frame_at"] = time.time()
    metadata["frame_count"] += 1
    return True


async def _check_connection_timeout(client_id: str) -> bool:
    """P0 FIX: Disconnect idle connections after 60s."""
    metadata = _connection_metadata.get(client_id)
    if not metadata:
        return False

    idle_time = time.time() - metadata["last_frame_at"]
    if idle_time > CONNECTION_TIMEOUT_SECONDS:
        logger.warning(
            f"[spatial_stream] Connection timeout for {client_id} (idle: {idle_time:.1f}s)"
        )
        return True

    return False


@router.websocket("/spatial-stream/{client_id}")
async def spatial_stream_endpoint(websocket: WebSocket, client_id: str):
    """
    WebSocket endpoint for real-time hand biometric streaming.

    P0 FIX:
      - Automatic engine cleanup on disconnect (no memory leak)
      - Per-client frame rate limiting (max 30fps)
      - Connection timeout (60s idle)
      - Explicit garbage collection after processing
      - Resource tracking for monitoring
    """
    await websocket.accept()
    logger.info(f"[spatial_stream] Client connected: {client_id}")

    engine = None
    try:
        # Get or create engine (may raise if max clients exceeded)
        engine = _get_or_create_engine(client_id)

        while True:
            # P0 FIX: Check connection timeout
            if await _check_connection_timeout(client_id):
                await websocket.close(code=1000, reason="Connection idle timeout")
                break

            # Receive binary frame from client
            try:
                data = await asyncio.wait_for(websocket.receive_bytes(), timeout=65.0)
            except asyncio.TimeoutError:
                logger.warning(f"[spatial_stream] Receive timeout for {client_id}")
                await websocket.close(code=1002, reason="Receive timeout")
                break

            # P0 FIX: Guard against abnormally large frames
            if len(data) > MAX_FRAME_BYTES:
                logger.warning(
                    f"[spatial_stream] Frame too large for {client_id}: {len(data)} bytes"
                )
                await websocket.send_json({
                    "status": "REJECTED",
                    "error": f"Frame size {len(data)} exceeds max {MAX_FRAME_BYTES}",
                })
                continue

            # P0 FIX: Rate limit frames (max 30fps)
            if not _check_frame_rate(client_id):
                logger.debug(f"[spatial_stream] Frame rate limited for {client_id}")
                continue

            # Process frame asynchronously (blocking MediaPipe call in thread pool)
            try:
                result = await asyncio.get_event_loop().run_in_executor(
                    _inference_pool,
                    engine.process_frame,
                    data,
                )

                # Send result back to client
                await websocket.send_json(result.to_dict())

                # P0 FIX: Explicit garbage collection after frame processing
                # (helps reduce memory pressure with concurrent clients)
                gc.collect()

            except Exception as err:
                logger.error(f"[spatial_stream] Frame processing error for {client_id}: {err}")
                await websocket.send_json({
                    "status": "ERROR",
                    "error": str(err),
                })

    except Exception as err:
        logger.error(f"[spatial_stream] WebSocket error for {client_id}: {err}")

    finally:
        # P0 FIX: Always clean up engine on disconnect (critical for preventing leaks)
        if engine:
            _cleanup_engine(client_id)

        logger.info(f"[spatial_stream] Client disconnected: {client_id}")


@router.get("/spatial-stream/stats")
async def get_connection_stats():
    """P0 FIX: Monitoring endpoint for connection tracking."""
    return {
        "active_connections": len(_active_engines),
        "max_connections": MAX_CONCURRENT_CLIENTS,
        "utilization": (len(_active_engines) / MAX_CONCURRENT_CLIENTS * 100).__round__(2),
        "tracked_metadata": len(_connection_metadata),
    }
