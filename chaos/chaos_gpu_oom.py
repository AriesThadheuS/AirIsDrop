#!/usr/bin/env python3
"""
AirIsDrop Chaos Engineering — Scenario 3: Bogus GPU OOM (Alert Validation)
════════════════════════════════════════════════════════════════════════════
Artificially injects a simulated CUDA/Memory OOM exception inside the
MediaPipe biometric inference loop to validate:
  ✅ Sentry captures the exception
  ✅ `gpu_oom=True` custom tag is attached (from server_monitoring._filter_sentry_event)
  ✅ Issue is grouped separately from WebSocket disconnect noise
  ✅ Prometheus `airisdrop_3factor_handshake_total{result="failure", failure_factor="inference_error"}` fires

Usage:
    python chaos/chaos_gpu_oom.py --burst 20 --delay 0.1 --sentry-dsn "https://xxx@sentry.io/yyy"
"""

import argparse
import logging
import sys
import time
import os
from datetime import datetime

# ── Sentry initialisation (mirrors server_monitoring.py) ─────────────────────
try:
    import sentry_sdk
    from sentry_sdk.integrations.logging import LoggingIntegration
    SENTRY_AVAILABLE = True
except ImportError:
    SENTRY_AVAILABLE = False
    print("[chaos_gpu_oom] sentry-sdk not installed — pip install sentry-sdk")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)]
)
log = logging.getLogger("chaos.gpu_oom")


def init_sentry(dsn: str) -> None:
    if not SENTRY_AVAILABLE or not dsn:
        log.warning("[Init] Sentry DSN not provided — exception will only be logged locally.")
        return

    def _tag_gpu_oom(event: dict, hint: dict) -> dict:
        """
        Mirrors the filter hook in server_monitoring.py.
        Tags GPU OOM events to validate Sentry grouping/filtering rules.
        """
        exc_info = hint.get("exc_info")
        if exc_info:
            exc_type, exc_value, _ = exc_info
            reason = str(exc_value)
            if "CUDA" in reason or "out of memory" in reason.lower():
                event.setdefault("tags", {})["gpu_oom"] = True
                event.setdefault("tags", {})["chaos_injected"] = True
                event.setdefault("fingerprint", [
                    "gpu-oom-exception",   # Groups separately from WS noise
                    "{{ default }}"
                ])
        return event

    sentry_sdk.init(
        dsn=dsn,
        environment=os.environ.get("ENV", "chaos_gameday"),
        release=os.environ.get("GIT_SHA", "chaos-drill-v1"),
        traces_sample_rate=1.0,
        before_send=_tag_gpu_oom,
        integrations=[LoggingIntegration(event_level=logging.ERROR)],
    )
    log.info(f"[Init] Sentry initialised — DSN: {dsn[:40]}...")


# ─── Simulated GPU OOM Exception Classes ─────────────────────────────────────
class CUDAOutOfMemoryError(RuntimeError):
    """
    Mimics torch.cuda.OutOfMemoryError / tensorflow.python.framework.errors.ResourceExhaustedError.
    In production this would fire when the MediaPipe GPU pipeline exhausts
    VRAM on inference spikes beyond the allocated batch size.
    """
    pass


class MediaPipeInferenceError(RuntimeError):
    """Wraps a CUDA OOM as a MediaPipe pipeline-level error."""
    pass


# ─── Biometric Inference Stub (with fault injection) ─────────────────────────
def _mock_mediapipe_inference(frame_id: int, inject_oom: bool) -> dict:
    """
    Simulates biometric inference with optional CUDA OOM injection.
    In real production: replace with actual cv2 + mp.solutions.hands.Hands().
    """
    time.sleep(0.005)   # Simulate 5ms inference baseline

    if inject_oom:
        # Raise a realistic CUDA OOM message matching NVIDIA driver output
        raise CUDAOutOfMemoryError(
            f"CUDA out of memory. Tried to allocate 1.50 GiB "
            f"(GPU 0; 15.90 GiB total capacity; 14.32 GiB already allocated; "
            f"frame_id={frame_id}; MediaPipe Hands GPU pipeline)"
        )

    return {"frame_id": frame_id, "landmarks": [(0.5, 0.5, 0.0)] * 21}


def run_oom_burst(burst_count: int, delay_s: float, dsn: str) -> None:
    """
    Fire `burst_count` OOM exceptions in rapid succession.
    Validates that:
      1. Each exception is captured by Sentry with gpu_oom=True
      2. All exceptions are grouped into ONE Sentry Issue (same fingerprint)
      3. Prometheus handshake failure counter increments each time
    """
    captured = 0
    passed   = 0

    log.info(f"[Burst] Injecting {burst_count} CUDA OOM exceptions with {delay_s}s delay each")
    log.info("[Burst] Expected Sentry fingerprint: 'gpu-oom-exception'")

    for i in range(burst_count):
        try:
            result = _mock_mediapipe_inference(frame_id=i, inject_oom=(i % 3 != 0))
            passed += 1
            log.debug(f"  Frame {i:03d}: ✅ OK")

        except CUDAOutOfMemoryError as e:
            captured += 1
            log.error(f"  Frame {i:03d}: 💥 CUDA OOM — {e}")

            # This mirrors the exact `except Exception` block in server_monitoring.py
            if SENTRY_AVAILABLE and dsn:
                with sentry_sdk.push_scope() as scope:
                    scope.set_tag("gpu_oom", True)
                    scope.set_tag("chaos_injected", True)
                    scope.set_tag("frame_id", i)
                    scope.set_context("inference", {
                        "frame_id": i,
                        "pipeline": "MediaPipe Hands GPU",
                        "burst_index": i,
                        "total_burst": burst_count,
                    })
                    scope.fingerprint = ["gpu-oom-exception", "{{ default }}"]
                    sentry_sdk.capture_exception(e)

        except Exception as e:
            log.error(f"  Frame {i:03d}: ❌ Unexpected: {e}")
            if SENTRY_AVAILABLE and dsn:
                sentry_sdk.capture_exception(e)

        time.sleep(delay_s)

    log.info("-" * 50)
    log.info(f"[Burst] Frames OK:      {passed}")
    log.info(f"[Burst] OOM Captured:   {captured} (→ Sentry Issues: 1 grouped issue expected)")
    log.info(f"[Burst] Sentry Tag:     gpu_oom=True | chaos_injected=True")
    log.info(f"[Burst] Fingerprint:    'gpu-oom-exception'")


# ─── Validation checks ────────────────────────────────────────────────────────
def validate_sentry_grouping() -> None:
    """
    Instructs SRE to manually verify in the Sentry UI:
    1. Navigate to Sentry → Issues
    2. Filter by tag: gpu_oom:True
    3. Confirm all burst exceptions are grouped INTO ONE issue
    4. Confirm chaos_injected:True tag is attached
    5. Confirm the issue is NOT grouped with 'WebSocketDisconnect' issues
    """
    log.info("")
    log.info("═" * 56)
    log.info("  SENTRY VALIDATION CHECKLIST (Manual Steps)")
    log.info("═" * 56)
    log.info("  1. Open Sentry → Issues → Filter: gpu_oom:True")
    log.info("  2. Confirm: ALL burst OOMs in ONE issue group")
    log.info("  3. Confirm: fingerprint = 'gpu-oom-exception'")
    log.info("  4. Confirm: chaos_injected:True tag present")
    log.info("  5. Confirm: Issue is NOT merged with WS noise")
    log.info("═" * 56)


def main():
    parser = argparse.ArgumentParser(
        description="AirIsDrop Chaos — Scenario 3: Bogus GPU OOM Injection"
    )
    parser.add_argument("--burst",      type=int,   default=20,        help="Number of OOM exceptions to inject")
    parser.add_argument("--delay",      type=float, default=0.1,       help="Delay between each injected exception (seconds)")
    parser.add_argument("--sentry-dsn", type=str,   default="",        help="Sentry DSN (overrides SENTRY_DSN env var)")
    args = parser.parse_args()

    dsn = args.sentry_dsn or os.environ.get("SENTRY_DSN", "")

    log.info("=" * 60)
    log.info("  AIRISDROP GAME DAY — SCENARIO 3: GPU OOM ALERT VALIDATION")
    log.info(f"  Start: {datetime.now().isoformat()}")
    log.info(f"  Burst: {args.burst} exceptions | Delay: {args.delay}s")
    log.info("=" * 60)

    init_sentry(dsn)
    run_oom_burst(args.burst, args.delay, dsn)
    validate_sentry_grouping()

    log.info("")
    log.info("  SCENARIO 3 COMPLETE — Check Sentry Issues for gpu_oom:True")
    log.info("  RECOVERY: No rollback needed (purely synthetic exceptions)")


if __name__ == "__main__":
    main()
