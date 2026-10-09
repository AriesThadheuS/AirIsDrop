"""
─────────────────────────────────────────────────────────────────────────────
AirIsDrop — Python Vision Backend Verification & Benchmarking Script
─────────────────────────────────────────────────────────────────────────────

MODULE 4: Verification & Benchmarking

Run from the project root:
    python scripts/verify_vision_backend.py

What this script checks:
  1. All heavy dependencies are importable (cv2, numpy, mediapipe, fastapi, uvicorn)
  2. Full import chain: backend.services.vision_service → backend.routers.spatial_stream → backend.main
  3. Unit tests for core math:
       • FrameResult.to_dict() serialisation matches the expected JSON contract
       • Open-hand threshold gate (closed fist → False, open hand → True)
       • SHA-256 biometric hash is exactly 64 chars AND deterministic
       • NumPy scale-invariant normalisation produces correct d_palm
  4. OpenCV CLAHE benchmark (200 synthetic frames, 640×480)
  5. NumPy ratio extraction benchmark (10,000 synthetic landmark arrays)
─────────────────────────────────────────────────────────────────────────────
"""

import sys
import time

SEP  = "─" * 60
PASS = "  ✅  "
FAIL = "  ❌  "
HEAD = "  ──  "

failures = []

def check(label, cond, extra=""):
    if cond:
        print(f"{PASS}{label}")
        if extra:
            print(f"       {extra}")
    else:
        print(f"{FAIL}{label}  ← FAILED")
        if extra:
            print(f"       {extra}")
        failures.append(label)

print()
print("AirIsDrop — Python Vision Backend Verification")
print(SEP)


# ─────────────────────────────────────────────────────────────────────────────
# 1. DEPENDENCY IMPORTS
# ─────────────────────────────────────────────────────────────────────────────
print()
print("1. Dependency Imports")
print(SEP)

t = time.perf_counter()
try:
    import cv2
    cv2_ok = True
    cv2_v  = cv2.__version__
except ImportError as e:
    cv2_ok = False; cv2_v = str(e)
check(f"cv2 (opencv-python-headless)", cv2_ok, f"version={cv2_v}")

t = time.perf_counter()
try:
    import numpy as np
    np_ok = True; np_v = np.__version__
except ImportError as e:
    np_ok = False; np_v = str(e)
check("numpy", np_ok, f"version={np_v}")

t = time.perf_counter()
try:
    import mediapipe as mp
    mp_ok = True; mp_v = mp.__version__
except ImportError as e:
    mp_ok = False; mp_v = str(e)
check("mediapipe", mp_ok, f"version={mp_v}")

try:
    import fastapi; fa_ok = True; fa_v = fastapi.__version__
except ImportError as e:
    fa_ok = False; fa_v = str(e)
check("fastapi", fa_ok, f"version={fa_v}")

try:
    import uvicorn; uv_ok = True; uv_v = uvicorn.__version__
except ImportError as e:
    uv_ok = False; uv_v = str(e)
check("uvicorn", uv_ok, f"version={uv_v}")

try:
    import websockets; ws_ok = True; ws_v = websockets.__version__
except ImportError as e:
    ws_ok = False; ws_v = str(e)
check("websockets", ws_ok, f"version={ws_v}")


# ─────────────────────────────────────────────────────────────────────────────
# 2. BACKEND MODULE IMPORT CHAIN
# ─────────────────────────────────────────────────────────────────────────────
print()
print("2. Backend Module Import Chain")
print(SEP)

t0 = time.perf_counter()
try:
    from backend.services.vision_service import (
        BiometricVisionEngine, FrameResult,
        _cv2_available, _mediapipe_available,
        MIN_PALM_DISTANCE, THRESHOLD_RATIO_THUMB, THRESHOLD_RATIO_INDEX,
        THRESHOLD_RATIO_MIDDLE, THRESHOLD_RATIO_RING, THRESHOLD_RATIO_PINKY,
    )
    svc_ok = True; svc_ms = (time.perf_counter() - t0) * 1000
except Exception as e:
    svc_ok = False; svc_ms = 0
    print(f"{FAIL}backend.services.vision_service  → {e}")
    failures.append("vision_service import")
check("backend.services.vision_service", svc_ok, f"{svc_ms:.1f} ms  |  cv2={_cv2_available}  mp={_mediapipe_available}" if svc_ok else "")

t0 = time.perf_counter()
try:
    from backend.routers.spatial_stream import router, _active_engines
    rt_ok = True; rt_ms = (time.perf_counter() - t0) * 1000
except Exception as e:
    rt_ok = False; rt_ms = 0
    print(f"{FAIL}backend.routers.spatial_stream  → {e}")
    failures.append("spatial_stream import")
check("backend.routers.spatial_stream", rt_ok, f"{rt_ms:.1f} ms")

t0 = time.perf_counter()
try:
    from backend.main import app, ALLOWED_ORIGINS
    app_ok = True; app_ms = (time.perf_counter() - t0) * 1000
except Exception as e:
    app_ok = False; app_ms = 0
    print(f"{FAIL}backend.main  → {e}")
    failures.append("main import")
check("backend.main (FastAPI app)", app_ok,
      f"{app_ms:.1f} ms  |  origins={ALLOWED_ORIGINS}" if app_ok else "")

if not svc_ok:
    print()
    print(f"{FAIL}Core service import failed — skipping unit tests")
    sys.exit(len(failures))


# ─────────────────────────────────────────────────────────────────────────────
# 3. UNIT TESTS
# ─────────────────────────────────────────────────────────────────────────────
print()
print("3. Unit Tests")
print(SEP)

# ── 3a: FrameResult serialisation ────────────────────────────────────────────
fr = FrameResult(
    status="TRACKING",
    landmarks_found=21,
    is_open_hand=True,
    chirality="LEFT",
    biometric_hash="a" * 64,
    confidence=0.982,
    feature_vector="LEFT:0.912:1.305:1.412:1.287:1.045",
    processing_ms=7.4,
)
d = fr.to_dict()
ok = (
    d["status"]          == "TRACKING"
    and d["landmarks_found"] == 21
    and d["is_open_hand"]    == True
    and len(d["biometric_hash"]) == 64
    and d["confidence"]  == 0.9820
    and "error"          not in d
)
check("FrameResult.to_dict() serialisation", ok,
      f"status={d['status']}  hash_len={len(d['biometric_hash'])}  conf={d['confidence']}")

# ── 3b: Open-hand threshold gate ─────────────────────────────────────────────
engine = BiometricVisionEngine()

closed = engine._check_open_hand({
    "ratio_thumb": 0.5, "ratio_index": 0.5,
    "ratio_middle": 0.5, "ratio_ring": 0.5, "ratio_pinky": 0.5,
})
opened = engine._check_open_hand({
    "ratio_thumb": 1.0, "ratio_index": 1.5,
    "ratio_middle": 1.6, "ratio_ring": 1.5, "ratio_pinky": 1.2,
})
check("Open-hand threshold — closed fist → False", closed == False,
      f"got {closed}  (expected False)")
check("Open-hand threshold — open hand  → True",  opened == True,
      f"got {opened}  (expected True)")

# ── 3c: SHA-256 hash determinism & length ─────────────────────────────────────
ratios_test = {
    "ratio_thumb": 0.912, "ratio_index": 1.305, "ratio_middle": 1.412,
    "ratio_ring": 1.287, "ratio_pinky": 1.045,
}
fv1, bh1 = engine._compute_biometric_hash("RIGHT", ratios_test)
fv2, bh2 = engine._compute_biometric_hash("RIGHT", ratios_test)
check("SHA-256 hash length == 64", len(bh1) == 64, f"hash={bh1[:16]}…")
check("SHA-256 hash is deterministic", bh1 == bh2, "same inputs → same output")
check("feature_vector format valid", fv1.startswith("RIGHT:"), f"fv={fv1}")

# ── 3d: Chirality changes produce different hashes ────────────────────────────
_, bh_left  = engine._compute_biometric_hash("LEFT",  ratios_test)
_, bh_right = engine._compute_biometric_hash("RIGHT", ratios_test)
check("LEFT vs RIGHT produce distinct hashes", bh_left != bh_right,
      f"left={bh_left[:8]}…  right={bh_right[:8]}…")

# ── 3e: NumPy normalisation — known geometry ──────────────────────────────────
import numpy as np

lm = np.zeros((21, 3), dtype=np.float64)
lm[0]  = [0.50, 0.80, 0.00]   # wrist
lm[9]  = [0.50, 0.60, 0.00]   # middle MCP  →  d_palm = 0.20
lm[4]  = [0.35, 0.55, 0.00]   # thumb tip
lm[8]  = [0.45, 0.40, 0.00]   # index tip
lm[12] = [0.50, 0.35, 0.00]   # middle tip
lm[16] = [0.55, 0.38, 0.00]   # ring tip
lm[20] = [0.60, 0.45, 0.00]   # pinky tip

ratios = engine._normalize_and_extract_ratios(lm)
check("NumPy normalisation succeeds for valid hand", ratios is not None)
if ratios:
    expected_dpalm = np.linalg.norm(lm[0] - lm[9])
    check("d_palm matches direct NumPy norm",
          abs(ratios["d_palm"] - expected_dpalm) < 1e-9,
          f"d_palm={ratios['d_palm']:.6f}  expected={expected_dpalm:.6f}")
    check("d_palm > MIN_PALM_DISTANCE guard", ratios["d_palm"] > MIN_PALM_DISTANCE,
          f"d_palm={ratios['d_palm']:.3f}  MIN={MIN_PALM_DISTANCE}")

# ── 3f: Degenerate frame (d_palm < 0.05) rejected ────────────────────────────
lm_far = np.zeros((21, 3), dtype=np.float64)  # all zeros → d_palm = 0
rejected = engine._normalize_and_extract_ratios(lm_far)
check("d_palm < 0.05 → None (frame rejected)", rejected is None,
      f"got {rejected}  (expected None)")

engine.close()


# ─────────────────────────────────────────────────────────────────────────────
# 4. OPENCV CLAHE BENCHMARK
# ─────────────────────────────────────────────────────────────────────────────
print()
print("4. OpenCV CLAHE Benchmark  (200 × 640×480 synthetic frames)")
print(SEP)

import cv2

clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
rng   = np.random.default_rng(seed=42)

# Generate 200 synthetic dark frames (mean < 90 so CLAHE always fires)
frames_bgr = [
    np.clip(rng.integers(0, 70, (480, 640, 3), dtype=np.uint8) + 10, 0, 255)
    for _ in range(200)
]

t0 = time.perf_counter()
for frame in frames_bgr:
    lab                      = cv2.cvtColor(frame, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch         = cv2.split(lab)
    l_enhanced               = clahe.apply(l_ch)
    enhanced_lab             = cv2.merge((l_enhanced, a_ch, b_ch))
    result_bgr               = cv2.cvtColor(enhanced_lab, cv2.COLOR_LAB2BGR)
    _                        = cv2.cvtColor(result_bgr, cv2.COLOR_BGR2RGB)
    # Zero-trace wipe
    frame.fill(0)

clahe_total_ms = (time.perf_counter() - t0) * 1000
clahe_per_ms   = clahe_total_ms / 200

print(f"  200 frames processed: {clahe_total_ms:.1f} ms total")
print(f"  Per-frame average:    {clahe_per_ms:.2f} ms")
check(
    "CLAHE per-frame < 5ms (headroom for 15 FPS budget)",
    clahe_per_ms < 5.0,
    f"{clahe_per_ms:.2f} ms  (budget at 15 fps ≈ 66ms per frame)"
)


# ─────────────────────────────────────────────────────────────────────────────
# 5. NUMPY RATIO EXTRACTION BENCHMARK
# ─────────────────────────────────────────────────────────────────────────────
print()
print("5. NumPy Ratio Extraction Benchmark  (10,000 synthetic landmark arrays)")
print(SEP)

# Build 10k random landmark arrays with valid d_palm > 0.05
engine_bench = BiometricVisionEngine()
lm_batch = []
for _ in range(10_000):
    lm_r = rng.random((21, 3)).astype(np.float64) * 0.5 + 0.1
    lm_r[9] = lm_r[0] + np.array([0.0, -0.20, 0.0])  # force d_palm = 0.20
    lm_batch.append(lm_r)

t0 = time.perf_counter()
success = 0
for lm_r in lm_batch:
    r = engine_bench._normalize_and_extract_ratios(lm_r)
    if r is not None:
        success += 1
numpy_total_ms = (time.perf_counter() - t0) * 1000
numpy_per_us   = (numpy_total_ms / 10_000) * 1000  # microseconds

engine_bench.close()

print(f"  10,000 normalisation calls: {numpy_total_ms:.1f} ms total")
print(f"  Per-call average:           {numpy_per_us:.1f} µs")
print(f"  Successful ratio extractions: {success}/10000")
check(
    "NumPy ratio extraction < 100µs per frame",
    numpy_per_us < 100.0,
    f"{numpy_per_us:.1f} µs  (well inside 10ms processing target)"
)
check(
    "All 10,000 normalisation calls succeeded",
    success == 10_000,
    f"{success}/10000"
)


# ─────────────────────────────────────────────────────────────────────────────
# SUMMARY
# ─────────────────────────────────────────────────────────────────────────────
print()
print(SEP)
if failures:
    print(f"  ❌  {len(failures)} check(s) FAILED:")
    for f in failures:
        print(f"       • {f}")
    sys.exit(len(failures))
else:
    print("  ✅  ALL CHECKS PASSED")
    print()
    print("  To start the server:")
    print("    uvicorn backend.main:app --host 0.0.0.0 --port 8001 --reload")
    print()
    print("  To override the default WebSocket URL in the Flutter build:")
    print("    flutter build web --dart-define=VISION_WS_URL=wss://vision.airisdrop.app")
print(SEP)
print()
