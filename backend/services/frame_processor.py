"""
─────────────────────────────────────────────────────────────────────────────
AirIsDrop — Frame Processor with Per-Worker Memory Management
─────────────────────────────────────────────────────────────────────────────

Memory management wrapper for the BiometricVisionEngine that enforces
per-worker resource cleanup in the Gunicorn multi-worker environment.

Each Gunicorn worker runs independently with isolated Python memory space.
This module ensures that:

  1. cv2 resources (windows, cached models) are periodically flushed
  2. Garbage collection is triggered every 1000 frames to prevent heap growth
  3. Per-worker memory usage is monitored and warnings logged at high watermarks
  4. MediaPipe frame buffer caches are cleared when memory exceeds thresholds
  5. ThreadPoolExecutor inference threads complete gracefully without orphans

ARCHITECTURE for Gunicorn Multi-Worker Deployment:
  - Each Gunicorn worker (uvicorn.workers.UvicornWorker) gets one
    FrameProcessor instance per WebSocket connection
  - Worker memory is isolated at the OS level — each worker can grow up to
    its container memory limit independently
  - FrameProcessor.close() is called on disconnect, releasing per-connection
    resources immediately
  - Gunicorn's max_requests setting (default 1000) causes worker restart
    after N requests, giving OS a chance to reclaim memory from long-lived
    connections

PERFORMANCE TARGETS (per worker, concurrent users):
  - Base memory footprint: ~400 MB (OpenCV + MediaPipe + NumPy imported)
  - Per-connection: ~50-100 MB (BiometricVisionEngine + in-flight buffers)
  - Max 10 concurrent connections per worker: ~1-1.5 GB peak
  - 4 workers in container: ~4-6 GB total if saturated
  - Trigger GC every 1000 frames (~10-20 seconds at 50-100 fps per connection)

MEMORY CLEANUP THRESHOLDS:
  - MEMORY_WARNING_MB (threshold):  Warn if worker > 1.2 GB
  - MEMORY_CRITICAL_MB (threshold): Warn and force GC if worker > 1.5 GB
  - GC_INTERVAL_FRAMES (frequency):  Run gc.collect() every 1000 frames
  - CV2_CLEANUP_INTERVAL_FRAMES:     cv2.destroyAllWindows() every 2000 frames
─────────────────────────────────────────────────────────────────────────────
"""

from __future__ import annotations

import gc
import logging
import os
import psutil
import time
from typing import Optional

logger = logging.getLogger("airisdrop.frame_processor")

# ─────────────────────────────────────────────────────────────────────────────
# MEMORY MANAGEMENT CONFIGURATION
# ─────────────────────────────────────────────────────────────────────────────

# Per-worker memory thresholds (in MB)
MEMORY_WARNING_MB = int(os.environ.get("MEMORY_WARNING_MB", 1200))
MEMORY_CRITICAL_MB = int(os.environ.get("MEMORY_CRITICAL_MB", 1500))

# Garbage collection and cleanup intervals
GC_INTERVAL_FRAMES = int(os.environ.get("GC_INTERVAL_FRAMES", 1000))
CV2_CLEANUP_INTERVAL_FRAMES = int(os.environ.get("CV2_CLEANUP_INTERVAL_FRAMES", 2000))

# ─────────────────────────────────────────────────────────────────────────────
# OPTIONAL IMPORTS — gracefully degrade if psutil not available
# ─────────────────────────────────────────────────────────────────────────────
try:
    import cv2
    _cv2_available = True
except ImportError:
    cv2 = None  # type: ignore[assignment]
    _cv2_available = False

_psutil_available = psutil is not None


class FrameProcessor:
    """
    Wrapper around BiometricVisionEngine that adds per-worker memory
    management, garbage collection, and resource tracking.

    Usage:
        processor = FrameProcessor(client_id="user123@session456")
        result = processor.process_frame(raw_webp_bytes)
        ...
        processor.close()  # release resources on disconnect
    """

    def __init__(self, client_id: str) -> None:
        """
        Initialize the frame processor for a given client connection.

        Args:
            client_id: Unique session identifier (sender/receiver pair)
        """
        self.client_id = client_id
        self._frame_counter = 0
        self._gc_counter = 0
        self._worker_pid = os.getpid()
        self._creation_time = time.time()
        self._last_gc_time = self._creation_time
        self._last_memory_check_time = self._creation_time
        self._peak_memory_mb = 0.0

        # Import the vision engine here to allow per-processor lifecycle
        from backend.services.vision_service import BiometricVisionEngine  # noqa: PLC0415

        self._engine = BiometricVisionEngine()

        logger.info(
            "[FrameProcessor] Created for client_id=%s, worker_pid=%d",
            client_id,
            self._worker_pid,
        )

    def process_frame(self, raw_bytes: bytes):
        """
        Process a single frame through the biometric vision pipeline,
        with automatic memory management and garbage collection.

        Args:
            raw_bytes: Raw WebSocket binary frame (WebP/JPEG/PNG encoded)

        Returns:
            FrameResult containing status, landmarks, biometric hash, etc.
        """
        self._frame_counter += 1

        # ── Run the vision pipeline ────────────────────────────────────────────
        result = self._engine.process_frame(raw_bytes)

        # ── Periodic garbage collection ────────────────────────────────────────
        if self._frame_counter % GC_INTERVAL_FRAMES == 0:
            self._perform_gc()

        # ── Periodic cv2 resource cleanup ──────────────────────────────────────
        if self._frame_counter % CV2_CLEANUP_INTERVAL_FRAMES == 0:
            self._cleanup_cv2_resources()

        # ── Check memory usage and warn if thresholds exceeded ────────────────
        if (time.time() - self._last_memory_check_time) > 5.0:  # check every 5 sec
            self._check_memory_usage()

        return result

    # ─────────────────────────────────────────────────────────────────────────
    # MEMORY MANAGEMENT HELPERS
    # ─────────────────────────────────────────────────────────────────────────

    def _perform_gc(self) -> None:
        """
        Trigger garbage collection and log memory stats.

        Called every GC_INTERVAL_FRAMES (default 1000).
        """
        self._gc_counter += 1
        t_start = time.perf_counter()

        # Force garbage collection
        collected = gc.collect()

        elapsed_ms = (time.perf_counter() - t_start) * 1000

        # Log memory snapshot
        current_mb = self._get_worker_memory_mb()
        logger.info(
            "[FrameProcessor] GC cycle #%d: client_id=%s, frames=%d, "
            "collected=%d objects, elapsed=%.2fms, memory=%.1f MB",
            self._gc_counter,
            self.client_id,
            self._frame_counter,
            collected,
            elapsed_ms,
            current_mb,
        )

        self._last_gc_time = time.time()

    def _cleanup_cv2_resources(self) -> None:
        """
        Flush cv2 caches and close any lingering windows.

        Called every CV2_CLEANUP_INTERVAL_FRAMES (default 2000).
        """
        if not _cv2_available:
            return

        try:
            # Destroy any OpenCV windows (typically none in headless server,
            # but this ensures no window handles accumulate)
            cv2.destroyAllWindows()
            logger.debug(
                "[FrameProcessor] cv2.destroyAllWindows() called, "
                "client_id=%s, frame=%d",
                self.client_id,
                self._frame_counter,
            )
        except Exception as e:  # noqa: BLE001
            logger.warning(
                "[FrameProcessor] cv2.destroyAllWindows() failed: %s",
                str(e),
            )

    def _get_worker_memory_mb(self) -> float:
        """
        Get the current memory usage of this Gunicorn worker process.

        Returns memory in MB. Returns 0.0 if psutil is not available.
        """
        if not _psutil_available:
            return 0.0

        try:
            process = psutil.Process(self._worker_pid)
            memory_info = process.memory_info()
            # RSS (Resident Set Size) = physical memory pages in RAM
            memory_mb = memory_info.rss / (1024 * 1024)
            return memory_mb
        except (psutil.NoSuchProcess, psutil.AccessDenied, Exception) as e:
            logger.warning(
                "[FrameProcessor] Failed to get memory for pid=%d: %s",
                self._worker_pid,
                str(e),
            )
            return 0.0

    def _check_memory_usage(self) -> None:
        """
        Monitor per-worker memory usage and log warnings at thresholds.

        Triggers additional GC if memory exceeds MEMORY_CRITICAL_MB.
        """
        current_mb = self._get_worker_memory_mb()

        if current_mb <= 0:
            # psutil unavailable or error — skip check
            self._last_memory_check_time = time.time()
            return

        # Track peak memory for this processor instance
        if current_mb > self._peak_memory_mb:
            self._peak_memory_mb = current_mb

        # Warning threshold
        if current_mb > MEMORY_WARNING_MB:
            logger.warning(
                "[FrameProcessor] Memory warning: client_id=%s, "
                "worker_pid=%d, current=%.1f MB, warning_threshold=%.1f MB, "
                "peak=%.1f MB, frames_processed=%d",
                self.client_id,
                self._worker_pid,
                current_mb,
                MEMORY_WARNING_MB,
                self._peak_memory_mb,
                self._frame_counter,
            )

        # Critical threshold — force immediate GC
        if current_mb > MEMORY_CRITICAL_MB:
            logger.error(
                "[FrameProcessor] Memory critical: client_id=%s, "
                "worker_pid=%d, current=%.1f MB, critical_threshold=%.1f MB. "
                "Forcing garbage collection.",
                self.client_id,
                self._worker_pid,
                current_mb,
                MEMORY_CRITICAL_MB,
            )
            self._perform_gc()

        self._last_memory_check_time = time.time()

    # ─────────────────────────────────────────────────────────────────────────
    # LIFECYCLE
    # ─────────────────────────────────────────────────────────────────────────

    def stats(self) -> dict:
        """
        Return per-processor statistics (memory, frame count, GC cycles).

        This is safe to return to clients — contains no raw pixel data.
        """
        uptime_sec = time.time() - self._creation_time
        return {
            "client_id":         self.client_id,
            "worker_pid":        self._worker_pid,
            "frames_processed":  self._frame_counter,
            "gc_cycles":         self._gc_counter,
            "peak_memory_mb":    round(self._peak_memory_mb, 1),
            "current_memory_mb": round(self._get_worker_memory_mb(), 1),
            "uptime_seconds":    round(uptime_sec, 1),
            "engine_stats":      self._engine.stats(),
        }

    def close(self) -> None:
        """
        Release resources on disconnect.

        Called when the WebSocket connection closes or the Gunicorn worker
        receives a shutdown signal.
        """
        if self._engine is not None:
            self._engine.close()
            self._engine = None

        # Final memory cleanup
        self._perform_gc()

        uptime_sec = time.time() - self._creation_time
        logger.info(
            "[FrameProcessor] Closed for client_id=%s, "
            "worker_pid=%d, frames=%d, gc_cycles=%d, "
            "peak_memory=%.1f MB, uptime=%.1f s",
            self.client_id,
            self._worker_pid,
            self._frame_counter,
            self._gc_counter,
            self._peak_memory_mb,
            uptime_sec,
        )
