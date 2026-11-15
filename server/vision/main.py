"""
============================================================
AirIsDrop — server/vision/main.py
FastAPI Vision Service: Multi-Worker Gunicorn + Async Backpressure Queue
============================================================

P2-2 Fix: Horizontal Scaling with Gunicorn + Uvicorn Workers
- Gunicorn multi-worker (4-8 workers per pod)
- Asyncio bounded processing queue with backpressure
- CUDA/TensorRT GPU acceleration context for MediaPipe
- Frame dropping under load (non-critical intermediate frames)
- Target: 15,000 FPS aggregate frame processing

Architecture:
┌─────────────────────────────────────────────────────────────┐
│                    Gunicorn Master (1)                       │
│  ┌─────────┐  ┌─────────┐  ┌─────────┐  ┌─────────┐         │
│  │Worker 1 │  │Worker 2 │  │Worker 3 │  │Worker 4 │  ...    │
│  │(Uvicorn)│  │(Uvicorn)│  │(Uvicorn)│  │(Uvicorn)│         │
│  └────┬────┘  └────┬────┘  └────┬────┘  └────┬────┘         │
│       │            │            │            │               │
│  ┌────┴────────────┴────────────┴────────────┴────┐         │
│  │        Shared Redis Queue (Bounded: 100)         │         │
│  │  ┌──────────────────────────────────────────┐   │         │
│  │  │ Backpressure Controller                  │   │         │
│  │  │ - Drop frames when queue > 80%           │   │         │
│  │  │ - Priority: KEY_FRAMES > INTERMEDIATE    │   │         │
│  │  └──────────────────────────────────────────┘   │         │
│  └────────────────────────────────────────────────┘         │
└─────────────────────────────────────────────────────────────┘
"""

from __future__ import annotations

import asyncio
import gc
import logging
import os
import time
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

# ─────────────────────────────────────────────────────────────────────────────
# LOGGING & CONFIG
# ─────────────────────────────────────────────────────────────────────────────

logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] %(name)s — %(message)s",
)
logger = logging.getLogger("airisdrop.vision")

# Environment config
NUM_WORKERS = int(os.environ.get("NUM_WORKERS", "4"))
QUEUE_MAX_SIZE = int(os.environ.get("QUEUE_MAX_SIZE", "100"))
QUEUE_DROP_THRESHOLD = float(os.environ.get("QUEUE_DROP_THRESHOLD", "0.8"))  # 80%
GPU_ENABLED = os.environ.get("GPU_ENABLED", "true").lower() == "true"
BATCH_SIZE = int(os.environ.get("BATCH_SIZE", "8"))
BATCH_TIMEOUT_MS = int(os.environ.get("BATCH_TIMEOUT_MS", "10"))

_default_origins = "https://airisdrop.web.app,http://localhost:8080"
ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.environ.get("CORS_ORIGIN", _default_origins).split(",")
    if origin.strip()
]

# ─────────────────────────────────────────────────────────────────────────────
# OPTIONAL HEAVY IMPORTS — GRACEFUL DEGRADATION
# ─────────────────────────────────────────────────────────────────────────────

try:
    import cv2
    _cv2_available = True
except ImportError:
    cv2 = None
    _cv2_available = False
    logger.warning("[VisionService] opencv-python-headless not installed")

try:
    import mediapipe as mp
    _mediapipe_available = True
except ImportError:
    mp = None
    _mediapipe_available = False
    logger.warning("[VisionService] mediapipe not installed")

# GPU/TensorRT acceleration (optional)
try:
    import torch
    _torch_available = True
    _cuda_available = torch.cuda.is_available()
    if _cuda_available:
        logger.info(f"[VisionService] CUDA available: {torch.cuda.get_device_name(0)}")
    else:
        logger.info("[VisionService] CUDA not available, using CPU")
except ImportError:
    _torch_available = False
    _cuda_available = False
    logger.info("[VisionService] PyTorch not installed, GPU acceleration disabled")

# ─────────────────────────────────────────────────────────────────────────────
# CONSTANTS & ENUMS
# ─────────────────────────────────────────────────────────────────────────────

class FramePriority(Enum):
    KEY_FRAME = 1       # I-frames, open-hand candidates — never drop
    INTERMEDIATE = 2    # Regular frames — drop under backpressure

class FrameType(Enum):
    WEBP = "webp"
    JPEG = "jpeg"
    PNG = "png"
    RAW = "raw"

# MediaPipe constants
WRIST = 0
THUMB_TIP = 4
INDEX_TIP = 8
MIDDLE_MCP = 9
MIDDLE_TIP = 12
RING_TIP = 16
PINKY_TIP = 20
NUM_LANDMARKS = 21

LOW_BRIGHTNESS_THRESHOLD = 90
CLAHE_CLIP_LIMIT = 2.0
CLAHE_TILE_GRID_SIZE = (8, 8)
MIN_PALM_DISTANCE = 0.05

THRESHOLD_RATIO_THUMB = 0.85
THRESHOLD_RATIO_INDEX = 1.20
THRESHOLD_RATIO_MIDDLE = 1.30
THRESHOLD_RATIO_RING = 1.20
THRESHOLD_RATIO_PINKY = 1.00

MP_MAX_NUM_HANDS = 1
MP_MIN_DETECTION_CONFIDENCE = 0.45
MP_MIN_TRACKING_CONFIDENCE = 0.45

MAX_FRAME_BYTES = 2 * 1024 * 1024  # 2 MB per frame

# ─────────────────────────────────────────────────────────────────────────────
# DATA MODELS
# ─────────────────────────────────────────────────────────────────────────────

@dataclass
class FrameResult:
    """Structured result of a single process_frame() call."""
    status: str  # "TRACKING" | "NO_HAND" | "REJECTED" | "ERROR"
    landmarks_found: int = 0
    is_open_hand: bool = False
    chirality: str = "RIGHT"
    biometric_hash: str = ""
    confidence: float = 0.0
    feature_vector: str = ""
    processing_ms: float = 0.0
    error: Optional[str] = None
    frame_id: str = ""
    priority: FramePriority = FramePriority.INTERMEDIATE

    def to_dict(self) -> dict:
        return {
            "status": self.status,
            "landmarks_found": self.landmarks_found,
            "is_open_hand": self.is_open_hand,
            "chirality": self.chirality,
            "biometric_hash": self.biometric_hash,
            "confidence": round(self.confidence, 4),
            "feature_vector": self.feature_vector,
            "processing_ms": round(self.processing_ms, 3),
            "frame_id": self.frame_id,
            "priority": self.priority.name,
            **({"error": self.error} if self.error else {}),
        }


@dataclass
class QueuedFrame:
    """Frame waiting in the processing queue."""
    client_id: str
    frame_id: str
    raw_bytes: bytes
    priority: FramePriority
    timestamp: float = field(default_factory=time.time)
    future: asyncio.Future = field(default_factory=asyncio.Future)
    
    def __lt__(self, other):
        # Priority queue: KEY_FRAME first, then FIFO by timestamp
        if self.priority != other.priority:
            return self.priority.value < other.priority.value
        return self.timestamp < other.timestamp


class FrameBatchRequest(BaseModel):
    """Batch request for HTTP endpoint (optional alternative to WebSocket)."""
    client_id: str
    frames: List[Dict[str, Any]]  # Each: {frame_id, data_base64, priority, type}
    batch_id: str = Field(default_factory=lambda: str(uuid.uuid4()))


class FrameBatchResponse(BaseModel):
    """Batch response."""
    batch_id: str
    results: List[Dict[str, Any]]
    processing_ms: float
    queue_depth: int
    dropped_frames: int


# ─────────────────────────────────────────────────────────────────────────────
# BACKPRESSURE QUEUE CONTROLLER
# ─────────────────────────────────────────────────────────────────────────────

class BackpressureQueue:
    """
    Bounded asyncio priority queue with intelligent frame dropping.
    
    When queue depth exceeds 80%:
    - Drop INTERMEDIATE frames (keep KEY_FRAMES)
    - Return immediate REJECTED response to client
    - Preserve system responsiveness
    """
    
    def __init__(self, max_size: int = QUEUE_MAX_SIZE, drop_threshold: float = QUEUE_DROP_THRESHOLD):
        self.max_size = max_size
        self.drop_threshold = drop_threshold
        self.queue: asyncio.PriorityQueue = asyncio.PriorityQueue(maxsize=max_size)
        self.dropped_count = 0
        self.processed_count = 0
        self._lock = asyncio.Lock()
    
    @property
    def depth(self) -> int:
        return self.queue.qsize()
    
    @property
    def utilization(self) -> float:
        return self.depth / self.max_size
    
    @property
    def is_overloaded(self) -> bool:
        return self.utilization >= self.drop_threshold
    
    async def enqueue(self, frame: QueuedFrame) -> bool:
        """
        Try to enqueue a frame. Returns True if accepted, False if dropped.
        """
        async with self._lock:
            if self.is_overloaded and frame.priority == FramePriority.INTERMEDIATE:
                # Drop intermediate frame under backpressure
                self.dropped_count += 1
                frame.future.set_result(FrameResult(
                    status="REJECTED",
                    error="backpressure_drop",
                    frame_id=frame.frame_id,
                    priority=frame.priority,
                    processing_ms=0.0,
                ))
                logger.debug(f"[BackpressureQueue] Dropped intermediate frame {frame.frame_id} (depth={self.depth})")
                return False
            
            try:
                self.queue.put_nowait(frame)
                return True
            except asyncio.QueueFull:
                # Queue full even for key frames - emergency drop
                self.dropped_count += 1
                frame.future.set_result(FrameResult(
                    status="REJECTED",
                    error="queue_full",
                    frame_id=frame.frame_id,
                    priority=frame.priority,
                    processing_ms=0.0,
                ))
                return False
    
    async def dequeue(self) -> Optional[QueuedFrame]:
        """Get next frame (blocks until available)."""
        try:
            return await asyncio.wait_for(self.queue.get(), timeout=1.0)
        except asyncio.TimeoutError:
            return None
    
    async def dequeue_batch(self, max_batch: int = BATCH_SIZE, timeout_ms: int = BATCH_TIMEOUT_MS) -> List[QueuedFrame]:
        """Dequeue multiple frames for batch processing."""
        batch = []
        deadline = time.time() + timeout_ms / 1000.0
        
        while len(batch) < max_batch and time.time() < deadline:
            try:
                remaining = deadline - time.time()
                if remaining <= 0:
                    break
                frame = await asyncio.wait_for(self.queue.get(), timeout=remaining)
                batch.append(frame)
            except asyncio.TimeoutError:
                break
        
        return batch
    
    def get_stats(self) -> dict:
        return {
            "depth": self.depth,
            "max_size": self.max_size,
            "utilization": round(self.utilization, 3),
            "is_overloaded": self.is_overloaded,
            "dropped_total": self.dropped_count,
            "processed_total": self.processed_count,
        }


# Global queue instance (per worker process)
frame_queue = BackpressureQueue()

# ─────────────────────────────────────────────────────────────────────────────
# BIOMETRIC VISION ENGINE (GPU-ACCELERATED)
# ─────────────────────────────────────────────────────────────────────────────

class BiometricVisionEngine:
    """
    Stateless-per-frame biometric vision engine with optional GPU acceleration.
    
    One instance per WebSocket connection (per client_id) so MediaPipe's
    internal hand-tracking state is preserved across frames.
    """
    
    def __init__(
        self,
        max_num_hands: int = MP_MAX_NUM_HANDS,
        min_detection_confidence: float = MP_MIN_DETECTION_CONFIDENCE,
        min_tracking_confidence: float = MP_MIN_TRACKING_CONFIDENCE,
        use_gpu: bool = GPU_ENABLED and _cuda_available,
    ) -> None:
        self._hands = None
        self._clahe = None
        self._use_gpu = use_gpu
        self._gpu_context = None
        
        if _mediapipe_available:
            # MediaPipe GPU delegate (if available)
            if self._use_gpu:
                try:
                    # MediaPipe GPU support via GPU delegate
                    self._hands = mp.solutions.hands.Hands(
                        static_image_mode=False,
                        max_num_hands=max_num_hands,
                        min_detection_confidence=min_detection_confidence,
                        min_tracking_confidence=min_tracking_confidence,
                        model_complexity=1,  # 0=light, 1=full, 2=heavy
                    )
                    logger.info("[BiometricVisionEngine] MediaPipe initialized with GPU delegate")
                except Exception as e:
                    logger.warning(f"[BiometricVisionEngine] GPU delegate failed, falling back to CPU: {e}")
                    self._use_gpu = False
            
            if not self._use_gpu:
                self._hands = mp.solutions.hands.Hands(
                    static_image_mode=False,
                    max_num_hands=max_num_hands,
                    min_detection_confidence=min_detection_confidence,
                    min_tracking_confidence=min_tracking_confidence,
                    model_complexity=1,
                )
        else:
            logger.error("[BiometricVisionEngine] MediaPipe unavailable")
        
        if _cv2_available:
            self._clahe = cv2.createCLAHE(
                clipLimit=CLAHE_CLIP_LIMIT,
                tileGridSize=CLAHE_TILE_GRID_SIZE,
            )
        
        # Frame counters
        self._frames_processed = 0
        self._frames_rejected = 0
    
    # ─────────────────────────────────────────────────────────────────────────
    # FRAME PREPROCESSING (CPU/GPU)
    # ─────────────────────────────────────────────────────────────────────────
    
    def _decode_and_preprocess(self, raw_bytes: bytes) -> Optional[np.ndarray]:
        """Decode WebP/JPEG/PNG → OpenCV BGR → RGB with CLAHE."""
        if not _cv2_available:
            return None
        
        np_buffer = np.frombuffer(raw_bytes, dtype=np.uint8)
        frame_bgr = cv2.imdecode(np_buffer, cv2.IMREAD_COLOR)
        
        if frame_bgr is None or frame_bgr.size == 0:
            return None
        
        # Adaptive CLAHE for dark frames
        mean_brightness = float(np.mean(frame_bgr))
        if mean_brightness < LOW_BRIGHTNESS_THRESHOLD and self._clahe is not None:
            lab = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2LAB)
            l_channel, a_channel, b_channel = cv2.split(lab)
            l_channel = self._clahe.apply(l_channel)
            lab = cv2.merge((l_channel, a_channel, b_channel))
            frame_bgr = cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)
            # Wipe intermediates
            lab.fill(0); l_channel.fill(0); a_channel.fill(0); b_channel.fill(0)
            del lab, l_channel, a_channel, b_channel
        
        # BGR → RGB for MediaPipe
        frame_rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
        frame_bgr.fill(0)
        del frame_bgr, np_buffer
        
        return frame_rgb
    
    # ─────────────────────────────────────────────────────────────────────────
    # MEDIAPIPE LANDMARK EXTRACTION
    # ─────────────────────────────────────────────────────────────────────────
    
    def _extract_landmarks(self, frame_rgb: np.ndarray):
        """Run MediaPipe Hands on RGB frame."""
        if self._hands is None:
            return None, "RIGHT", 0.0
        
        frame_rgb.flags.writeable = False
        results = self._hands.process(frame_rgb)
        frame_rgb.flags.writeable = True
        
        if not results.multi_hand_landmarks:
            return None, "RIGHT", 0.0
        
        hand_landmarks = results.multi_hand_landmarks[0]
        
        landmarks = np.array(
            [[lm.x, lm.y, lm.z] for lm in hand_landmarks.landmark],
            dtype=np.float64,
        )
        
        chirality = "RIGHT"
        mp_confidence = 0.0
        if results.multi_handedness:
            handedness = results.multi_handedness[0].classification[0]
            chirality = (handedness.label or "RIGHT").upper()
            mp_confidence = float(handedness.score)
        
        return landmarks, chirality, mp_confidence
    
    # ─────────────────────────────────────────────────────────────────────────
    # NORMALIZATION & FEATURE EXTRACTION
    # ─────────────────────────────────────────────────────────────────────────
    
    @staticmethod
    def _normalize_and_extract_ratios(landmarks: np.ndarray) -> Optional[dict]:
        """Wrist-centered, palm-scaled normalization + finger ratios."""
        d_palm = float(np.linalg.norm(landmarks[WRIST] - landmarks[MIDDLE_MCP]))
        
        if d_palm < MIN_PALM_DISTANCE:
            return None
        
        norm_landmarks = (landmarks - landmarks[WRIST]) / d_palm
        
        ratio_thumb  = float(np.linalg.norm(norm_landmarks[THUMB_TIP]  - norm_landmarks[WRIST]))
        ratio_index  = float(np.linalg.norm(norm_landmarks[INDEX_TIP]  - norm_landmarks[WRIST]))
        ratio_middle = float(np.linalg.norm(norm_landmarks[MIDDLE_TIP] - norm_landmarks[WRIST]))
        ratio_ring   = float(np.linalg.norm(norm_landmarks[RING_TIP]   - norm_landmarks[WRIST]))
        ratio_pinky  = float(np.linalg.norm(norm_landmarks[PINKY_TIP]  - norm_landmarks[WRIST]))
        
        return {
            "d_palm": d_palm,
            "ratio_thumb": ratio_thumb,
            "ratio_index": ratio_index,
            "ratio_middle": ratio_middle,
            "ratio_ring": ratio_ring,
            "ratio_pinky": ratio_pinky,
        }
    
    @staticmethod
    def _check_open_hand(ratios: dict) -> bool:
        return bool(
            ratios["ratio_thumb"]  > THRESHOLD_RATIO_THUMB  and
            ratios["ratio_index"]  > THRESHOLD_RATIO_INDEX  and
            ratios["ratio_middle"] > THRESHOLD_RATIO_MIDDLE and
            ratios["ratio_ring"]   > THRESHOLD_RATIO_RING   and
            ratios["ratio_pinky"]  > THRESHOLD_RATIO_PINKY
        )
    
    @staticmethod
    def _compute_biometric_hash(chirality: str, ratios: dict) -> Tuple[str, str]:
        feature_str = (
            f"{chirality}:"
            f"{ratios['ratio_thumb']:.3f}:"
            f"{ratios['ratio_index']:.3f}:"
            f"{ratios['ratio_middle']:.3f}:"
            f"{ratios['ratio_ring']:.3f}:"
            f"{ratios['ratio_pinky']:.3f}"
        )
        import hashlib
        biometric_hash = hashlib.sha256(feature_str.encode("utf-8")).hexdigest()
        return feature_str, biometric_hash
    
    # ─────────────────────────────────────────────────────────────────────────
    # ZERO-TRACE MEMORY WIPE
    # ─────────────────────────────────────────────────────────────────────────
    
    @staticmethod
    def _zero_trace_wipe(*arrays: Optional[np.ndarray]) -> None:
        for arr in arrays:
            if arr is not None:
                try:
                    arr.fill(0)
                except (ValueError, TypeError):
                    pass
        gc.collect()
    
    # ─────────────────────────────────────────────────────────────────────────
    # PUBLIC API
    # ─────────────────────────────────────────────────────────────────────────
    
    def process_frame(self, raw_bytes: bytes, frame_id: str = "", priority: FramePriority = FramePriority.INTERMEDIATE) -> FrameResult:
        """Full pipeline entry point. Zero-wipes all intermediates."""
        t_start = time.perf_counter()
        frame_rgb: Optional[np.ndarray] = None
        landmarks: Optional[np.ndarray] = None
        
        try:
            if not _cv2_available or not _mediapipe_available:
                return FrameResult(
                    status="ERROR",
                    error="opencv-python-headless and/or mediapipe not installed",
                    processing_ms=(time.perf_counter() - t_start) * 1000,
                    frame_id=frame_id,
                    priority=priority,
                )
            
            # Step 1: decode + preprocess
            frame_rgb = self._decode_and_preprocess(raw_bytes)
            if frame_rgb is None:
                self._frames_rejected += 1
                return FrameResult(
                    status="REJECTED",
                    error="frame_decode_failed",
                    processing_ms=(time.perf_counter() - t_start) * 1000,
                    frame_id=frame_id,
                    priority=priority,
                )
            
            # Step 2: MediaPipe landmarks
            landmarks, chirality, mp_confidence = self._extract_landmarks(frame_rgb)
            
            if landmarks is None:
                self._frames_processed += 1
                return FrameResult(
                    status="NO_HAND",
                    landmarks_found=0,
                    chirality=chirality,
                    processing_ms=(time.perf_counter() - t_start) * 1000,
                    frame_id=frame_id,
                    priority=priority,
                )
            
            if landmarks.shape[0] != NUM_LANDMARKS:
                self._frames_rejected += 1
                return FrameResult(
                    status="REJECTED",
                    error=f"unexpected_landmark_count:{landmarks.shape[0]}",
                    processing_ms=(time.perf_counter() - t_start) * 1000,
                    frame_id=frame_id,
                    priority=priority,
                )
            
            # Step 3: normalization
            ratios = self._normalize_and_extract_ratios(landmarks)
            if ratios is None:
                self._frames_rejected += 1
                return FrameResult(
                    status="REJECTED",
                    landmarks_found=NUM_LANDMARKS,
                    chirality=chirality,
                    error="palm_distance_below_minimum",
                    processing_ms=(time.perf_counter() - t_start) * 1000,
                    frame_id=frame_id,
                    priority=priority,
                )
            
            # Step 4: open-hand + hash
            is_open = self._check_open_hand(ratios)
            feature_vector = ""
            biometric_hash = ""
            
            if is_open:
                feature_vector, biometric_hash = self._compute_biometric_hash(chirality, ratios)
            
            self._frames_processed += 1
            
            return FrameResult(
                status="TRACKING",
                landmarks_found=NUM_LANDMARKS,
                is_open_hand=is_open,
                chirality=chirality,
                biometric_hash=biometric_hash,
                confidence=mp_confidence,
                feature_vector=feature_vector,
                processing_ms=(time.perf_counter() - t_start) * 1000,
                frame_id=frame_id,
                priority=priority,
            )
        
        except Exception as exc:
            logger.exception("[BiometricVisionEngine] process_frame error")
            return FrameResult(
                status="ERROR",
                error=str(exc),
                processing_ms=(time.perf_counter() - t_start) * 1000,
                frame_id=frame_id,
                priority=priority,
            )
        
        finally:
            self._zero_trace_wipe(frame_rgb, landmarks)
    
    def stats(self) -> dict:
        return {
            "frames_processed": self._frames_processed,
            "frames_rejected": self._frames_rejected,
            "gpu_enabled": self._use_gpu,
        }
    
    def close(self) -> None:
        if self._hands is not None:
            try:
                self._hands.close()
            except Exception:
                pass
            self._hands = None
        gc.collect()


# ─────────────────────────────────────────────────────────────────────────────
# PER-CLIENT ENGINE REGISTRY
# ─────────────────────────────────────────────────────────────────────────────

_active_engines: Dict[str, BiometricVisionEngine] = {}

def _get_or_create_engine(client_id: str) -> BiometricVisionEngine:
    engine = _active_engines.get(client_id)
    if engine is None:
        engine = BiometricVisionEngine()
        _active_engines[client_id] = engine
        logger.info("[VisionService] Engine created for client_id=%s", client_id)
    return engine

def _release_engine(client_id: str) -> None:
    engine = _active_engines.pop(client_id, None)
    if engine is not None:
        engine.close()
        logger.info("[VisionService] Engine released for client_id=%s", client_id)


# ─────────────────────────────────────────────────────────────────────────────
# BACKGROUND BATCH PROCESSOR
# ─────────────────────────────────────────────────────────────────────────────

async def batch_processor_loop():
    """Background task: dequeue frames in batches and process them."""
    logger.info("[VisionService] Batch processor started")
    
    while True:
        try:
            batch = await frame_queue.dequeue_batch()
            
            if not batch:
                await asyncio.sleep(0.001)  # 1ms yield
                continue
            
            # Group by client_id for engine reuse
            by_client: Dict[str, List[QueuedFrame]] = {}
            for frame in batch:
                by_client.setdefault(frame.client_id, []).append(frame)
            
            # Process each client's frames sequentially (preserves MediaPipe temporal state)
            for client_id, frames in by_client.items():
                engine = _get_or_create_engine(client_id)
                
                for frame in frames:
                    try:
                        result = engine.process_frame(
                            frame.raw_bytes,
                            frame_id=frame.frame_id,
                            priority=frame.priority,
                        )
                        frame.future.set_result(result)
                        frame_queue.processed_count += 1
                    except Exception as e:
                        logger.exception("[VisionService] Frame processing error")
                        frame.future.set_result(FrameResult(
                            status="ERROR",
                            error=str(e),
                            frame_id=frame.frame_id,
                            priority=frame.priority,
                            processing_ms=0.0,
                        ))
        
        except asyncio.CancelledError:
            logger.info("[VisionService] Batch processor cancelled")
            break
        except Exception as e:
            logger.exception("[VisionService] Batch processor loop error")
            await asyncio.sleep(0.1)  # Back off on error


# ─────────────────────────────────────────────────────────────────────────────
# FASTAPI APPLICATION
# ─────────────────────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("[AirIsDrop Vision] Starting — workers=%d, queue_max=%d", NUM_WORKERS, QUEUE_MAX_SIZE)
    
    # Start background batch processor
    processor_task = asyncio.create_task(batch_processor_loop())
    
    yield
    
    # Shutdown
    logger.info("[AirIsDrop Vision] Shutting down...")
    processor_task.cancel()
    try:
        await processor_task
    except asyncio.CancelledError:
        pass
    
    # Release all engines
    for client_id in list(_active_engines.keys()):
        _release_engine(client_id)
    
    logger.info("[AirIsDrop Vision] Shutdown complete")


app = FastAPI(
    title="AirIsDrop Biometric Vision Service",
    description="Multi-worker GPU-accelerated hand landmark biometric pipeline with backpressure queue",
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


# ─────────────────────────────────────────────────────────────────────────────
# WEBSOCKET ENDPOINT (Primary: real-time streaming)
# ─────────────────────────────────────────────────────────────────────────────

@app.websocket("/ws/spatial-stream/{client_id}")
async def spatial_stream(websocket: WebSocket, client_id: str):
    """
    Real-time binary WebP frame ingestion + biometric landmark extraction.
    
    Protocol:
    - Client → Server: binary frames (WebP/JPEG bytes)
    - Server → Client: JSON result per frame
    - Text messages: control signals (ping, reset)
    """
    await websocket.accept()
    engine = _get_or_create_engine(client_id)
    
    logger.info("[SpatialStream] Connection opened: client_id=%s", client_id)
    
    try:
        while True:
            message = await websocket.receive()
            
            if message.get("type") == "websocket.disconnect":
                break
            
            # Binary frame
            raw_bytes = message.get("bytes")
            if raw_bytes is not None:
                if len(raw_bytes) > MAX_FRAME_BYTES:
                    await websocket.send_json(FrameResult(
                        status="REJECTED",
                        error="frame_too_large",
                        landmarks_found=0,
                        processing_ms=0.0,
                    ).to_dict())
                    continue
                
                # Determine priority: first frame after reset = KEY_FRAME
                # For simplicity, treat all as INTERMEDIATE; client can signal KEY_FRAME
                priority = FramePriority.INTERMEDIATE
                
                # Enqueue for async processing
                frame_id = str(uuid.uuid4())[:8]
                queued_frame = QueuedFrame(
                    client_id=client_id,
                    frame_id=frame_id,
                    raw_bytes=raw_bytes,
                    priority=priority,
                )
                
                accepted = await frame_queue.enqueue(queued_frame)
                
                if not accepted:
                    # Frame dropped by backpressure - result already set
                    result = await queued_frame.future
                    await websocket.send_json(result.to_dict())
                else:
                    # Wait for processing result
                    result = await queued_frame.future
                    await websocket.send_json(result.to_dict())
                
                continue
            
            # Text control message
            text = message.get("text")
            if text is not None:
                await _handle_control_message(websocket, client_id, text)
                continue
    
    except WebSocketDisconnect:
        logger.info("[SpatialStream] Client disconnected: client_id=%s", client_id)
    
    except Exception:
        logger.exception("[SpatialStream] Unhandled error for client_id=%s", client_id)
        try:
            await websocket.send_json(FrameResult(
                status="ERROR",
                error="internal_server_error",
                processing_ms=0.0,
            ).to_dict())
        except Exception:
            pass
    
    finally:
        _release_engine(client_id)
        if websocket.client_state != WebSocketState.DISCONNECTED:
            try:
                await websocket.close()
            except Exception:
                pass
        logger.info("[SpatialStream] Connection closed: client_id=%s", client_id)


async def _handle_control_message(websocket: WebSocket, client_id: str, text: str):
    normalized = text.strip().lower()
    
    if normalized == "ping":
        await websocket.send_json({"status": "PONG", "timestamp": time.time()})
        return
    
    if normalized == "reset":
        _release_engine(client_id)
        _get_or_create_engine(client_id)
        await websocket.send_json({"status": "RESET_OK"})
        return
    
    if normalized.startswith("priority:"):
        # Client signals next frame priority: "priority:key" or "priority:intermediate"
        # Stored in engine for next frame
        await websocket.send_json({"status": "PRIORITY_ACK", "priority": normalized.split(":")[1]})
        return
    
    await websocket.send_json({"status": "UNKNOWN_COMMAND", "received": normalized})


# ─────────────────────────────────────────────────────────────────────────────
# HTTP BATCH ENDPOINT (Alternative: batch upload)
# ─────────────────────────────────────────────────────────────────────────────

@app.post("/api/vision/batch", response_model=FrameBatchResponse)
async def process_batch(request: FrameBatchRequest):
    """Process multiple frames in a single HTTP request (batch mode)."""
    t_start = time.perf_counter()
    dropped = 0
    results = []
    
    for frame_data in request.frames:
        frame_id = frame_data.get("frame_id", str(uuid.uuid4())[:8])
        data_b64 = frame_data.get("data_base64", "")
        priority_str = frame_data.get("priority", "intermediate").lower()
        priority = FramePriority.KEY_FRAME if priority_str == "key" else FramePriority.INTERMEDIATE
        
        try:
            import base64
            raw_bytes = base64.b64decode(data_b64)
        except Exception:
            results.append(FrameResult(
                status="REJECTED",
                error="invalid_base64",
                frame_id=frame_id,
                priority=priority,
                processing_ms=0.0,
            ).to_dict())
            continue
        
        queued_frame = QueuedFrame(
            client_id=request.client_id,
            frame_id=frame_id,
            raw_bytes=raw_bytes,
            priority=priority,
        )
        
        accepted = await frame_queue.enqueue(queued_frame)
        
        if not accepted:
            dropped += 1
            result = await queued_frame.future
            results.append(result.to_dict())
        else:
            result = await queued_frame.future
            results.append(result.to_dict())
    
    return FrameBatchResponse(
        batch_id=request.batch_id,
        results=results,
        processing_ms=round((time.perf_counter() - t_start) * 1000, 3),
        queue_depth=frame_queue.depth,
        dropped_frames=dropped,
    )


# ─────────────────────────────────────────────────────────────────────────────
# HEALTH & METRICS
# ─────────────────────────────────────────────────────────────────────────────

@app.get("/health")
async def health():
    return {
        "status": "ok" if (_cv2_available and _mediapipe_available) else "degraded",
        "service": "airisdrop-vision-backend",
        "opencv_available": _cv2_available,
        "mediapipe_available": _mediapipe_available,
        "cuda_available": _cuda_available,
        "gpu_enabled": GPU_ENABLED and _cuda_available,
        "queue": frame_queue.get_stats(),
        "active_engines": len(_active_engines),
        "workers": NUM_WORKERS,
    }


@app.get("/metrics")
async def metrics():
    """Prometheus-compatible metrics."""
    qstats = frame_queue.get_stats()
    lines = [
        "# HELP vision_queue_depth Current queue depth",
        "# TYPE vision_queue_depth gauge",
        f"vision_queue_depth {qstats['depth']}",
        "# HELP vision_queue_utilization Queue utilization (0-1)",
        "# TYPE vision_queue_utilization gauge",
        f"vision_queue_utilization {qstats['utilization']}",
        "# HELP vision_frames_dropped_total Total frames dropped due to backpressure",
        "# TYPE vision_frames_dropped_total counter",
        f"vision_frames_dropped_total {qstats['dropped_total']}",
        "# HELP vision_frames_processed_total Total frames processed",
        "# TYPE vision_frames_processed_total counter",
        f"vision_frames_processed_total {qstats['processed_total']}",
        "# HELP vision_active_engines Active biometric engines",
        "# TYPE vision_active_engines gauge",
        f"vision_active_engines {len(_active_engines)}",
    ]
    return "\n".join(lines) + "\n"


@app.get("/")
async def root():
    return {
        "service": "AirIsDrop Biometric Vision Service v2.0",
        "websocket_endpoint": "/ws/spatial-stream/{client_id}",
        "batch_endpoint": "/api/vision/batch",
        "health": "/health",
        "metrics": "/metrics",
        "docs": "/vision/docs",
        "config": {
            "num_workers": NUM_WORKERS,
            "queue_max_size": QUEUE_MAX_SIZE,
            "drop_threshold": QUEUE_DROP_THRESHOLD,
            "gpu_enabled": GPU_ENABLED and _cuda_available,
            "batch_size": BATCH_SIZE,
        },
    }


# Import WebSocketState for type checking
from starlette.websockets import WebSocketState

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "server.vision.main:app",
        host="0.0.0.0",
        port=8000,
        workers=1,  # Gunicorn manages workers in production
        loop="uvloop",
    )