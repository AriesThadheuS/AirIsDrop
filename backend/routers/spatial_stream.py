"""
─────────────────────────────────────────────────────────────────────────────
AirIsDrop — FastAPI Real-Time Spatial WebSocket Router
─────────────────────────────────────────────────────────────────────────────

Exposes:
    WS  /ws/spatial-stream/{client_id}

Protocol:
    Client → Server:  binary WebSocket frames (raw WebP/JPEG bytes, one per
                       captured camera frame)
    Server → Client:  JSON text frames describing the biometric result for
                       that frame — never includes pixel data.

Response schema (per frame):
    {
        "status":          "TRACKING" | "NO_HAND" | "REJECTED" | "ERROR",
        "landmarks_found": 21,
        "is_open_hand":    true,
        "chirality":       "LEFT" | "RIGHT",
        "biometric_hash":  "a3f8b...9b12"   (64-char hex, "" if not open-hand),
        "confidence":      0.982,
        "feature_vector":  "LEFT:0.912:1.305:1.412:1.287:1.045",
        "processing_ms":   7.421
    }

Design notes:
  • One BiometricVisionEngine instance per connection (keyed by client_id)
    — preserves MediaPipe's internal temporal smoothing across frames in
    the same session while never sharing state between clients.
  • The engine is closed and evicted from the registry on disconnect,
    releasing MediaPipe's native resources immediately (no connection leak).
  • All processing happens synchronously per message because MediaPipe's
    Python bindings are not natively async; a thread-pool executor is used
    so one slow frame does not block the asyncio event loop or other
    concurrent WebSocket connections.
  • The <10ms target is best-effort — true latency depends on the host's
    CPU and whether CLAHE fires. Processing time is reported in every
    response (processing_ms) so clients/observability can track real SLA.
─────────────────────────────────────────────────────────────────────────────
"""

from __future__ import annotations

import asyncio
import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Dict

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from backend.services.vision_service import BiometricVisionEngine

logger = logging.getLogger("airisdrop.spatial_stream")

router = APIRouter(prefix="/ws", tags=["spatial-stream"])

# ─────────────────────────────────────────────────────────────────────────────
# PER-CLIENT ENGINE REGISTRY
# ─────────────────────────────────────────────────────────────────────────────
# Keyed by client_id (sender/receiver session identifier supplied by the
# Flutter client). Each entry holds a dedicated BiometricVisionEngine so
# MediaPipe's temporal tracking state is preserved across frames within the
# same spatial session, while remaining fully isolated between clients.
_active_engines: Dict[str, BiometricVisionEngine] = {}

# Thread pool for the blocking MediaPipe/OpenCV inference call — keeps the
# asyncio event loop free to service other WebSocket connections concurrently.
_inference_pool = ThreadPoolExecutor(
    max_workers=8,
    thread_name_prefix="airisdrop-vision",
)

# ── Frame size guard — reject abnormally large uploads before decoding ───────
MAX_FRAME_BYTES = 2 * 1024 * 1024  # 2 MB per frame (WebP compressed hand ROI)


def _get_or_create_engine(client_id: str) -> BiometricVisionEngine:
    """Return the engine for this client_id, creating one if absent."""
    engine = _active_engines.get(client_id)
    if engine is None:
        engine = BiometricVisionEngine()
        _active_engines[client_id] = engine
        logger.info("[SpatialStream] Engine created for client_id=%s", client_id)
    return engine


def _release_engine(client_id: str) -> None:
    """Close and evict the engine for this client_id on disconnect."""
    engine = _active_engines.pop(client_id, None)
    if engine is not None:
        engine.close()
        logger.info("[SpatialStream] Engine released for client_id=%s", client_id)


# ─────────────────────────────────────────────────────────────────────────────
# WEBSOCKET ENDPOINT
# ─────────────────────────────────────────────────────────────────────────────
@router.websocket("/spatial-stream/{client_id}")
async def spatial_stream(websocket: WebSocket, client_id: str) -> None:
    """
    Real-time binary WebP frame ingestion + biometric landmark extraction.

    Each binary message received is treated as exactly one camera frame.
    Text messages are reserved for future control signals (e.g. "reset",
    "ping") and currently just echo an ack — they do not run the vision
    pipeline.
    """
    await websocket.accept()
    engine = _get_or_create_engine(client_id)
    loop = asyncio.get_running_loop()

    logger.info("[SpatialStream] Connection opened: client_id=%s", client_id)

    try:
        while True:
            message = await websocket.receive()

            # ── Client disconnect signal ───────────────────────────────────────
            if message.get("type") == "websocket.disconnect":
                break

            # ── Binary frame: run the biometric vision pipeline ────────────────
            raw_bytes = message.get("bytes")
            if raw_bytes is not None:
                if len(raw_bytes) > MAX_FRAME_BYTES:
                    await _send_json_safe(websocket, {
                        "status": "REJECTED",
                        "error": "frame_too_large",
                        "landmarks_found": 0,
                        "is_open_hand": False,
                        "chirality": "RIGHT",
                        "biometric_hash": "",
                        "confidence": 0.0,
                        "feature_vector": "",
                        "processing_ms": 0.0,
                    })
                    continue

                # Run the blocking CV/MediaPipe pipeline off the event loop
                result = await loop.run_in_executor(
                    _inference_pool,
                    engine.process_frame,
                    raw_bytes,
                )

                await _send_json_safe(websocket, result.to_dict())
                continue

            # ── Text control message ───────────────────────────────────────────
            text = message.get("text")
            if text is not None:
                await _handle_control_message(websocket, client_id, text)
                continue

    except WebSocketDisconnect:
        logger.info("[SpatialStream] Client disconnected: client_id=%s", client_id)

    except Exception:  # noqa: BLE001 — never let one bad frame kill the loop silently
        logger.exception("[SpatialStream] Unhandled error for client_id=%s", client_id)
        await _send_json_safe(websocket, {
            "status": "ERROR",
            "error": "internal_server_error",
            "landmarks_found": 0,
            "is_open_hand": False,
            "chirality": "RIGHT",
            "biometric_hash": "",
            "confidence": 0.0,
            "feature_vector": "",
            "processing_ms": 0.0,
        })

    finally:
        _release_engine(client_id)
        if websocket.client_state != WebSocketState.DISCONNECTED:
            try:
                await websocket.close()
            except Exception:  # noqa: BLE001
                pass
        logger.info("[SpatialStream] Connection closed: client_id=%s", client_id)


async def _handle_control_message(websocket: WebSocket, client_id: str, text: str) -> None:
    """Handle non-binary control messages (reset / ping)."""
    normalized = text.strip().lower()

    if normalized == "ping":
        await _send_json_safe(websocket, {"status": "PONG"})
        return

    if normalized == "reset":
        # Reset the engine's temporal state by recreating it fresh
        _release_engine(client_id)
        _get_or_create_engine(client_id)
        await _send_json_safe(websocket, {"status": "RESET_OK"})
        return

    # Unknown control message — acknowledge without failing the connection
    await _send_json_safe(websocket, {"status": "UNKNOWN_COMMAND", "received": normalized})


async def _send_json_safe(websocket: WebSocket, payload: dict) -> None:
    """Send a JSON frame, swallowing errors if the socket already closed."""
    try:
        if websocket.client_state == WebSocketState.CONNECTED:
            await websocket.send_json(payload)
    except Exception:  # noqa: BLE001
        pass


# ─────────────────────────────────────────────────────────────────────────────
# OBSERVABILITY — lightweight stats endpoint for ops dashboards
# ─────────────────────────────────────────────────────────────────────────────
@router.get("/spatial-stream/stats")
async def spatial_stream_stats() -> dict:
    """
    Returns non-sensitive aggregate counters across all active WebSocket
    sessions. Never exposes biometric hashes or pixel data.
    """
    return {
        "active_connections": len(_active_engines),
        "clients": {
            client_id: engine.stats()
            for client_id, engine in _active_engines.items()
        },
    }
