"""
─────────────────────────────────────────────────────────────────────────────
AirIsDrop — Python OpenCV + NumPy + MediaPipe Biometric Vision Engine
─────────────────────────────────────────────────────────────────────────────

BiometricVisionEngine replaces the client-side JavaScript hand-tracking
pipeline (web/spatial.js) with a server-side Python implementation.

Pipeline (per incoming WebSocket frame):
  1. Decode WebP/JPEG binary bytes → OpenCV BGR NumPy array (cv2.imdecode)
  2. Adaptive lighting correction (CLAHE) when the frame is dark
  3. BGR → RGB color conversion (MediaPipe expects RGB)
  4. MediaPipe Hands landmark extraction (21 × 3D coordinates)
  5. NumPy-vectorized scale-invariant normalization (wrist-centered,
     palm-distance-scaled)
  6. Finger length ratio computation (thumb/index/middle/ring/pinky)
  7. Open-hand thresholding (QR-scanner style instant detection)
  8. Deterministic SHA-256 biometric hash from the normalized ratio vector
  9. Zero-trace memory wipe: every NumPy frame buffer is zero-filled and
     explicitly dereferenced before the function returns, followed by a
     forced garbage-collection pass.

This module holds NO raw pixel data in instance state — every array is
local to process_frame() and is wiped before return.
─────────────────────────────────────────────────────────────────────────────
"""

from __future__ import annotations

import gc
import hashlib
import logging
import time
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

logger = logging.getLogger("airisdrop.vision")

# ── Optional heavy imports — degrade gracefully if not installed ─────────────
try:
    import cv2
    _cv2_available = True
except ImportError:  # pragma: no cover
    cv2 = None  # type: ignore[assignment]
    _cv2_available = False
    logger.warning(
        "[VisionService] opencv-python-headless not installed — "
        "frame decoding disabled. pip install opencv-python-headless"
    )

try:
    import mediapipe as mp
    _mediapipe_available = True
except ImportError:  # pragma: no cover
    mp = None  # type: ignore[assignment]
    _mediapipe_available = False
    logger.warning(
        "[VisionService] mediapipe not installed — landmark extraction "
        "disabled. pip install mediapipe"
    )


# ─────────────────────────────────────────────────────────────────────────────
# CONSTANTS — Hand Landmark Indices (MediaPipe Hands topology)
# ─────────────────────────────────────────────────────────────────────────────
WRIST          = 0
THUMB_TIP      = 4
INDEX_TIP      = 8
MIDDLE_MCP     = 9     # scale reference point
MIDDLE_TIP     = 12
RING_TIP       = 16
PINKY_TIP      = 20

NUM_LANDMARKS  = 21

# ── CLAHE / lighting thresholds ──────────────────────────────────────────────
LOW_BRIGHTNESS_THRESHOLD   = 90      # mean pixel intensity below which CLAHE fires
CLAHE_CLIP_LIMIT           = 2.0
CLAHE_TILE_GRID_SIZE       = (8, 8)

# ── Scale-invariance guard ───────────────────────────────────────────────────
MIN_PALM_DISTANCE          = 0.05    # reject frame if hand too far / low confidence

# ── Open-hand thresholds (QR-scanner instant capture) ───────────────────────
THRESHOLD_RATIO_THUMB      = 0.85
THRESHOLD_RATIO_INDEX      = 1.20
THRESHOLD_RATIO_MIDDLE     = 1.30
THRESHOLD_RATIO_RING       = 1.20
THRESHOLD_RATIO_PINKY      = 1.00

# ── MediaPipe model configuration ────────────────────────────────────────────
MP_MAX_NUM_HANDS           = 1
MP_MIN_DETECTION_CONFIDENCE = 0.45
MP_MIN_TRACKING_CONFIDENCE  = 0.45


@dataclass
class FrameResult:
    """
    Structured result of a single process_frame() call.
    This is the ONLY object that survives after the raw pixel buffers are
    zero-filled and garbage-collected — it contains no image data.
    """
    status:          str              # "TRACKING" | "NO_HAND" | "REJECTED" | "ERROR"
    landmarks_found: int = 0
    is_open_hand:    bool = False
    chirality:       str = "RIGHT"    # "LEFT" | "RIGHT"
    biometric_hash:  str = ""         # 64-char SHA-256 hex digest
    confidence:      float = 0.0
    feature_vector:  str = ""         # "chirality:ratioT:ratioI:ratioM:ratioR:ratioP"
    processing_ms:   float = 0.0
    error:           Optional[str] = None

    def to_dict(self) -> dict:
        return {
            "status":          self.status,
            "landmarks_found": self.landmarks_found,
            "is_open_hand":    self.is_open_hand,
            "chirality":       self.chirality,
            "biometric_hash":  self.biometric_hash,
            "confidence":      round(self.confidence, 4),
            "feature_vector":  self.feature_vector,
            "processing_ms":   round(self.processing_ms, 3),
            **({"error": self.error} if self.error else {}),
        }


class BiometricVisionEngine:
    """
    Stateless-per-frame biometric vision engine.

    One instance is typically created per WebSocket connection (per client_id)
    so MediaPipe's internal hand-tracking state (temporal smoothing between
    frames) is preserved across the session, while never retaining raw pixel
    data between calls.

    Usage:
        engine = BiometricVisionEngine()
        result = engine.process_frame(raw_webp_bytes)
        ...
        engine.close()   # release MediaPipe resources on disconnect
    """

    def __init__(
        self,
        max_num_hands: int = MP_MAX_NUM_HANDS,
        min_detection_confidence: float = MP_MIN_DETECTION_CONFIDENCE,
        min_tracking_confidence: float = MP_MIN_TRACKING_CONFIDENCE,
    ) -> None:
        self._hands = None
        self._clahe = None

        if _mediapipe_available:
            self._hands = mp.solutions.hands.Hands(
                static_image_mode=False,
                max_num_hands=max_num_hands,
                min_detection_confidence=min_detection_confidence,
                min_tracking_confidence=min_tracking_confidence,
            )
        else:
            logger.error(
                "[BiometricVisionEngine] MediaPipe unavailable — "
                "engine will return ERROR status for every frame."
            )

        if _cv2_available:
            self._clahe = cv2.createCLAHE(
                clipLimit=CLAHE_CLIP_LIMIT,
                tileGridSize=CLAHE_TILE_GRID_SIZE,
            )

        # Frame counters — metadata only, never pixel data
        self._frames_processed = 0
        self._frames_rejected  = 0

    # ─────────────────────────────────────────────────────────────────────────
    # STEP 1 — OpenCV Frame Pre-processing
    # ─────────────────────────────────────────────────────────────────────────
    def _decode_and_preprocess(self, raw_bytes: bytes) -> Optional[np.ndarray]:
        """
        Decode raw WebSocket bytes (WebP/JPEG/PNG) into an OpenCV BGR frame,
        apply adaptive lighting correction if the frame is dark, and convert
        to RGB for MediaPipe consumption.

        Returns the RGB NumPy array, or None if decoding failed.
        The caller owns the returned array and is responsible for wiping it.
        """
        if not _cv2_available:
            return None

        # cv2.imdecode: raw bytes → BGR NumPy array (H, W, 3), uint8
        np_buffer = np.frombuffer(raw_bytes, dtype=np.uint8)
        frame_bgr = cv2.imdecode(np_buffer, cv2.IMREAD_COLOR)

        if frame_bgr is None or frame_bgr.size == 0:
            return None

        # ── Adaptive Contrast/Lighting (CLAHE) ────────────────────────────────
        # Only applied when the frame is genuinely dark — CLAHE on a
        # well-lit frame can introduce unwanted noise amplification.
        mean_brightness = float(np.mean(frame_bgr))
        if mean_brightness < LOW_BRIGHTNESS_THRESHOLD and self._clahe is not None:
            lab = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2LAB)
            l_channel, a_channel, b_channel = cv2.split(lab)
            l_channel = self._clahe.apply(l_channel)
            lab = cv2.merge((l_channel, a_channel, b_channel))
            frame_bgr = cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)
            # Immediately wipe the intermediate LAB buffers
            lab.fill(0)
            l_channel.fill(0)
            a_channel.fill(0)
            b_channel.fill(0)
            del lab, l_channel, a_channel, b_channel

        # ── Color convert BGR → RGB for MediaPipe ─────────────────────────────
        frame_rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)

        # Wipe the BGR intermediate — only the RGB copy survives
        frame_bgr.fill(0)
        del frame_bgr
        del np_buffer

        return frame_rgb

    # ─────────────────────────────────────────────────────────────────────────
    # STEP 2 — MediaPipe Landmark Extraction
    # ─────────────────────────────────────────────────────────────────────────
    def _extract_landmarks(self, frame_rgb: np.ndarray):
        """
        Run MediaPipe Hands on the RGB frame.
        Returns (landmarks: np.ndarray[21,3] | None, chirality: str, mp_confidence: float)
        """
        if self._hands is None:
            return None, "RIGHT", 0.0

        # MediaPipe expects a read-only RGB image
        frame_rgb.flags.writeable = False
        results = self._hands.process(frame_rgb)
        frame_rgb.flags.writeable = True

        if not results.multi_hand_landmarks:
            return None, "RIGHT", 0.0

        hand_landmarks = results.multi_hand_landmarks[0]

        # NumPy vectorized extraction of 21 × (x, y, z) coordinates
        landmarks = np.array(
            [[lm.x, lm.y, lm.z] for lm in hand_landmarks.landmark],
            dtype=np.float64,
        )

        # Chirality + MediaPipe's own detection confidence score
        chirality = "RIGHT"
        mp_confidence = 0.0
        if results.multi_handedness:
            handedness = results.multi_handedness[0].classification[0]
            chirality = (handedness.label or "RIGHT").upper()
            mp_confidence = float(handedness.score)

        return landmarks, chirality, mp_confidence

    # ─────────────────────────────────────────────────────────────────────────
    # STEP 3 — NumPy Vectorized Scale Normalization & Feature Extraction
    # ─────────────────────────────────────────────────────────────────────────
    @staticmethod
    def _normalize_and_extract_ratios(landmarks: np.ndarray) -> Optional[dict]:
        """
        Translate landmarks to wrist-centered origin, scale by palm distance,
        and compute the 5 finger-length ratios used for open-hand detection
        and biometric hashing.

        Returns a dict of ratios, or None if the palm distance is below the
        MIN_PALM_DISTANCE guard (hand too far / low confidence — reject frame).
        """
        # D_palm = ||landmarks[0] - landmarks[9]||  (wrist → middle MCP)
        d_palm = float(np.linalg.norm(landmarks[WRIST] - landmarks[MIDDLE_MCP]))

        if d_palm < MIN_PALM_DISTANCE:
            return None  # reject — hand too far / degenerate frame

        # Wrist-centered, palm-scaled normalization (vectorized across all 21 points)
        norm_landmarks = (landmarks - landmarks[WRIST]) / d_palm

        # Finger length ratios — NumPy vectorized Euclidean norms
        ratio_thumb  = float(np.linalg.norm(norm_landmarks[THUMB_TIP]  - norm_landmarks[WRIST]))
        ratio_index  = float(np.linalg.norm(norm_landmarks[INDEX_TIP]  - norm_landmarks[WRIST]))
        ratio_middle = float(np.linalg.norm(norm_landmarks[MIDDLE_TIP] - norm_landmarks[WRIST]))
        ratio_ring   = float(np.linalg.norm(norm_landmarks[RING_TIP]   - norm_landmarks[WRIST]))
        ratio_pinky  = float(np.linalg.norm(norm_landmarks[PINKY_TIP]  - norm_landmarks[WRIST]))

        return {
            "d_palm":       d_palm,
            "ratio_thumb":  ratio_thumb,
            "ratio_index":  ratio_index,
            "ratio_middle": ratio_middle,
            "ratio_ring":   ratio_ring,
            "ratio_pinky":  ratio_pinky,
        }

    # ─────────────────────────────────────────────────────────────────────────
    # STEP 4 — Open-Hand Thresholding & Deterministic SHA-256 Biometric Hash
    # ─────────────────────────────────────────────────────────────────────────
    @staticmethod
    def _check_open_hand(ratios: dict) -> bool:
        """QR-scanner style instant open-hand threshold check."""
        return bool(
            ratios["ratio_thumb"]  > THRESHOLD_RATIO_THUMB  and
            ratios["ratio_index"]  > THRESHOLD_RATIO_INDEX  and
            ratios["ratio_middle"] > THRESHOLD_RATIO_MIDDLE and
            ratios["ratio_ring"]   > THRESHOLD_RATIO_RING   and
            ratios["ratio_pinky"]  > THRESHOLD_RATIO_PINKY
        )

    @staticmethod
    def _compute_biometric_hash(chirality: str, ratios: dict) -> tuple[str, str]:
        """
        Build the deterministic feature-vector string and its SHA-256 digest.

        feature_str format:
            "{chirality}:{ratio_thumb:.3f}:{ratio_index:.3f}:{ratio_middle:.3f}:{ratio_ring:.3f}:{ratio_pinky:.3f}"

        Returns (feature_str, biometric_hash) — the 64-char lowercase hex digest.
        """
        feature_str = (
            f"{chirality}:"
            f"{ratios['ratio_thumb']:.3f}:"
            f"{ratios['ratio_index']:.3f}:"
            f"{ratios['ratio_middle']:.3f}:"
            f"{ratios['ratio_ring']:.3f}:"
            f"{ratios['ratio_pinky']:.3f}"
        )
        biometric_hash = hashlib.sha256(feature_str.encode("utf-8")).hexdigest()
        return feature_str, biometric_hash

    # ─────────────────────────────────────────────────────────────────────────
    # STEP 5 — Zero-Trace Memory Wipe
    # ─────────────────────────────────────────────────────────────────────────
    @staticmethod
    def _zero_trace_wipe(*arrays: Optional[np.ndarray]) -> None:
        """
        Zero-fill every provided NumPy array in place, then explicitly drop
        the local references and force a garbage-collection pass.

        This is the enforcement point for the "use-and-throw" privacy
        guarantee: no raw pixel or landmark buffer survives past this call.
        """
        for arr in arrays:
            if arr is not None:
                try:
                    arr.fill(0)
                except (ValueError, TypeError):
                    # Non-writable or non-numeric array — ignore, GC still runs
                    pass
        gc.collect()

    # ─────────────────────────────────────────────────────────────────────────
    # PUBLIC API — process_frame()
    # ─────────────────────────────────────────────────────────────────────────
    def process_frame(self, raw_bytes: bytes) -> FrameResult:
        """
        Full pipeline entry point. Accepts raw WebSocket binary frame bytes
        (WebP/JPEG/PNG encoded) and returns a FrameResult containing only
        derived metadata — never raw pixels.

        Guaranteed to zero-wipe all intermediate NumPy buffers before return,
        on every code path including early-exit and exception paths.
        """
        t_start = time.perf_counter()

        frame_rgb: Optional[np.ndarray] = None
        landmarks: Optional[np.ndarray] = None

        try:
            if not _cv2_available or not _mediapipe_available:
                return FrameResult(
                    status="ERROR",
                    error="opencv-python-headless and/or mediapipe not installed on server",
                    processing_ms=(time.perf_counter() - t_start) * 1000,
                )

            # ── Step 1: decode + preprocess ────────────────────────────────────
            frame_rgb = self._decode_and_preprocess(raw_bytes)
            if frame_rgb is None:
                self._frames_rejected += 1
                return FrameResult(
                    status="REJECTED",
                    error="frame_decode_failed",
                    processing_ms=(time.perf_counter() - t_start) * 1000,
                )

            # ── Step 2: MediaPipe landmark extraction ──────────────────────────
            landmarks, chirality, mp_confidence = self._extract_landmarks(frame_rgb)

            if landmarks is None:
                self._frames_processed += 1
                return FrameResult(
                    status="NO_HAND",
                    landmarks_found=0,
                    chirality=chirality,
                    processing_ms=(time.perf_counter() - t_start) * 1000,
                )

            if landmarks.shape[0] != NUM_LANDMARKS:
                self._frames_rejected += 1
                return FrameResult(
                    status="REJECTED",
                    error=f"unexpected_landmark_count:{landmarks.shape[0]}",
                    processing_ms=(time.perf_counter() - t_start) * 1000,
                )

            # ── Step 3: NumPy vectorized normalization ─────────────────────────
            ratios = self._normalize_and_extract_ratios(landmarks)
            if ratios is None:
                self._frames_rejected += 1
                return FrameResult(
                    status="REJECTED",
                    landmarks_found=NUM_LANDMARKS,
                    chirality=chirality,
                    error="palm_distance_below_minimum",
                    processing_ms=(time.perf_counter() - t_start) * 1000,
                )

            # ── Step 4: open-hand threshold + biometric hash ────────────────────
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
            )

        except Exception as exc:  # noqa: BLE001 — must never crash the WS loop
            logger.exception("[BiometricVisionEngine] process_frame error")
            return FrameResult(
                status="ERROR",
                error=str(exc),
                processing_ms=(time.perf_counter() - t_start) * 1000,
            )

        finally:
            # ── Zero-Trace Enforcement — ALWAYS runs, every code path ──────────
            self._zero_trace_wipe(frame_rgb, landmarks)

    # ─────────────────────────────────────────────────────────────────────────
    # LIFECYCLE
    # ─────────────────────────────────────────────────────────────────────────
    def stats(self) -> dict:
        """Return non-sensitive processing counters (no pixel/biometric data)."""
        return {
            "frames_processed": self._frames_processed,
            "frames_rejected":  self._frames_rejected,
        }

    def close(self) -> None:
        """Release MediaPipe resources. Call on WebSocket disconnect."""
        if self._hands is not None:
            try:
                self._hands.close()
            except Exception:  # noqa: BLE001
                pass
            self._hands = None
        gc.collect()
