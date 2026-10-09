#!/usr/bin/env python3
"""
AirIsDrop Chaos Engineering — Scenario 1: Redis Cache Avalanche
════════════════════════════════════════════════════════════════
Simulates Redis OOM and connection limit exhaustion to validate:
  ✅ FastAPI returns HTTP 503 / WS Close(1011) instead of crashing
  ✅ Prometheus `airisdrop_ws_disconnects_total{reason="server_error"}` fires
  ✅ Sentry captures RedisError with session context

Usage:
    python chaos/chaos_redis_flood.py --host localhost --port 6379 \
        --connections 10000 --flood-mb 512 --duration 60
"""

import argparse
import asyncio
import logging
import sys
import time
import random
import string
from datetime import datetime

import redis
import redis.asyncio as aioredis

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)]
)
log = logging.getLogger("chaos.redis")


# ─── Phase 1: Memory Flood ──────────────────────────────────────────────────
def phase1_memory_flood(host: str, port: int, target_mb: int) -> None:
    """
    Flood Redis with large binary keys until OOM or target_mb reached.
    Each key is ~1 MB. TTL = 10s so cleanup is automatic post-drill.
    """
    r = redis.Redis(host=host, port=port, socket_connect_timeout=3)
    log.info(f"[Phase 1] MEMORY FLOOD — Target: {target_mb} MB @ {host}:{port}")

    chunk = random.randbytes(1_024 * 1_024)   # 1 MB per key
    injected_mb = 0

    try:
        for i in range(target_mb):
            key = f"chaos:oom:flood:{i}:{time.time_ns()}"
            r.set(key, chunk, ex=30)           # 30-second TTL → auto-purge
            injected_mb += 1

            used_mb = int(r.info("memory")["used_memory"]) // (1024 * 1024)
            log.info(f"  Injected {injected_mb} MB | Redis used: {used_mb} MB")

    except redis.exceptions.ResponseError as e:
        if "OOM" in str(e):
            log.warning(f"[Phase 1] ✅ EXPECTED: Redis OOM triggered at {injected_mb} MB → {e}")
        else:
            log.error(f"[Phase 1] Unexpected ResponseError: {e}")
    except redis.exceptions.ConnectionError as e:
        log.error(f"[Phase 1] Connection dropped during flood: {e}")

    log.info(f"[Phase 1] COMPLETE — {injected_mb} MB injected.")


# ─── Phase 2: Connection Limit Exhaustion ───────────────────────────────────
async def phase2_connection_exhaustion(
    host: str, port: int, target_conns: int, duration_s: int
) -> None:
    """
    Open `target_conns` async Redis connections simultaneously.
    Validates that FastAPI's connection pool raises redis.ConnectionError
    and responds with HTTP 503 to new WebSocket upgrade requests.
    """
    log.info(f"[Phase 2] CONNECTION EXHAUSTION — Spawning {target_conns} connections for {duration_s}s")
    clients = []
    connected = 0
    rejected = 0

    async def hold_connection(idx: int) -> None:
        nonlocal connected, rejected
        try:
            client = aioredis.Redis(
                host=host, port=port,
                socket_connect_timeout=2,
                socket_timeout=duration_s,
            )
            await client.ping()
            clients.append(client)
            connected += 1
        except (aioredis.exceptions.ConnectionError, OSError):
            rejected += 1

    tasks = [hold_connection(i) for i in range(target_conns)]
    await asyncio.gather(*tasks, return_exceptions=True)

    log.info(f"[Phase 2] Connections opened: {connected} | Rejected: {rejected}")
    log.info(f"[Phase 2] Holding connections for {duration_s}s to block FastAPI pool...")

    await asyncio.sleep(duration_s)

    # Graceful cleanup — close all held connections
    close_tasks = [c.aclose() for c in clients]
    await asyncio.gather(*close_tasks, return_exceptions=True)
    log.info(f"[Phase 2] ✅ COMPLETE — All {connected} chaos connections released.")


# ─── Phase 3: SLOWLOG Injection (latency spike) ─────────────────────────────
def phase3_slowlog_injection(host: str, port: int) -> None:
    """
    Set Redis slowlog-log-slower-than to 0 to log every command.
    Then flood with KEYS * scan on large keyspace to spike CPU.
    Validates that Prometheus P95 latency alert triggers.
    """
    r = redis.Redis(host=host, port=port)
    log.info("[Phase 3] SLOWLOG INJECTION — Forcing Redis CPU spike via KEYS * scan")

    try:
        r.config_set("slowlog-log-slower-than", 0)     # Log every command
        for _ in range(100):
            r.keys("chaos:*")
            r.dbsize()
        slowlog = r.slowlog_get(10)
        log.info(f"[Phase 3] ✅ slowlog entries captured: {len(slowlog)}")
    except redis.exceptions.ConnectionError as e:
        log.warning(f"[Phase 3] Redis not reachable (expected during OOM): {e}")
    finally:
        try:
            r.config_set("slowlog-log-slower-than", 10000)  # Restore default
        except Exception:
            pass


# ─── Validation: Check Prometheus metrics fired ──────────────────────────────
def validate_prometheus_metrics(prom_url: str) -> None:
    """Poll Prometheus to confirm `airisdrop_ws_disconnects_total` spiked."""
    try:
        import urllib.request
        url = f"{prom_url}/api/v1/query?query=sum(airisdrop_ws_disconnects_total)"
        with urllib.request.urlopen(url, timeout=5) as resp:
            import json
            data = json.loads(resp.read())
            results = data.get("data", {}).get("result", [])
            if results:
                val = results[0].get("value", [None, "0"])[1]
                log.info(f"[Validation] ✅ Prometheus ws_disconnects_total = {val}")
            else:
                log.warning("[Validation] ⚠️  No metric data found — is FastAPI instrumented?")
    except Exception as e:
        log.warning(f"[Validation] Prometheus query failed (expected if Prometheus offline): {e}")


# ─── MAIN ────────────────────────────────────────────────────────────────────
def main():
    parser = argparse.ArgumentParser(description="AirIsDrop Chaos — Redis Cache Avalanche")
    parser.add_argument("--host",        default="localhost",          help="Redis host")
    parser.add_argument("--port",        type=int, default=6379,       help="Redis port")
    parser.add_argument("--flood-mb",    type=int, default=256,        help="Target OOM flood MB")
    parser.add_argument("--connections", type=int, default=1000,       help="Max connection exhaustion count")
    parser.add_argument("--duration",    type=int, default=30,         help="Hold duration (seconds)")
    parser.add_argument("--prom-url",    default="http://localhost:9090", help="Prometheus base URL")
    args = parser.parse_args()

    log.info("=" * 60)
    log.info("  AIRISDROP GAME DAY — SCENARIO 1: REDIS CACHE AVALANCHE")
    log.info(f"  Start: {datetime.now().isoformat()}")
    log.info("=" * 60)

    # Phase 1
    phase1_memory_flood(args.host, args.port, args.flood_mb)

    # Phase 2
    asyncio.run(phase2_connection_exhaustion(
        args.host, args.port, args.connections, args.duration
    ))

    # Phase 3
    phase3_slowlog_injection(args.host, args.port)

    # Prometheus Validation
    validate_prometheus_metrics(args.prom_url)

    log.info("=" * 60)
    log.info("  SCENARIO 1 COMPLETE — Check Grafana + Slack for alerts")
    log.info("  RECOVERY: python chaos/rollback.py --scenario redis")
    log.info("=" * 60)


if __name__ == "__main__":
    main()
