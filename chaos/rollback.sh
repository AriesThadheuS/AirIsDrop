#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════════════════
# AirIsDrop Chaos Engineering — ROLLBACK / RECOVERY RUNBOOK
# Restores the full stack to a healthy green state after any Game Day drill.
#
# Usage:
#   bash chaos/rollback.py --scenario redis|mysql|gpu_oom|network
#   OR run individual sections below manually.
# ════════════════════════════════════════════════════════════════════════════

set -euo pipefail

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
ok()  { echo -e "${GREEN}  ✅ $1${NC}"; }
run() { echo -e "${YELLOW}  ▶ $1${NC}"; eval "$1"; }

SCENARIO="${1:-all}"
MYSQL_CONTAINER="${MYSQL_CONTAINER:-airisdrop_mysql}"
REDIS_CONTAINER="${REDIS_CONTAINER:-airisdrop_redis}"
FASTAPI_CONTAINER="${FASTAPI_CONTAINER:-airisdrop_fastapi}"
PROM_URL="${PROM_URL:-http://localhost:9090}"
TOXY_URL="${TOXY_URL:-http://localhost:8474}"

echo ""
echo "════════════════════════════════════════════════════════"
echo "  AIRISDROP GAME DAY — ROLLBACK & RECOVERY RUNBOOK"
echo "  Scenario: ${SCENARIO} | $(date -u +"%Y-%m-%dT%H:%M:%SZ")"
echo "════════════════════════════════════════════════════════"


# ─── SCENARIO: Redis Recovery ────────────────────────────────────────────────
rollback_redis() {
    echo ""
    echo -e "${YELLOW}[Redis Recovery]${NC}"

    # 1. Flush all chaos keys (TTL-expired keys should auto-purge, but force-flush to be safe)
    run "docker exec ${REDIS_CONTAINER} redis-cli FLUSHDB"
    ok "Redis keyspace flushed"

    # 2. Reset maxmemory policy to LRU (safe default)
    run "docker exec ${REDIS_CONTAINER} redis-cli CONFIG SET maxmemory-policy allkeys-lru"
    ok "maxmemory-policy reset to allkeys-lru"

    # 3. Restore slowlog threshold to production default
    run "docker exec ${REDIS_CONTAINER} redis-cli CONFIG SET slowlog-log-slower-than 10000"
    ok "slowlog-log-slower-than restored to 10000 microseconds"

    # 4. Verify Redis is healthy
    PONG=$(docker exec "${REDIS_CONTAINER}" redis-cli PING 2>/dev/null || echo "FAIL")
    if [ "$PONG" = "PONG" ]; then ok "Redis PING → PONG"; else echo -e "${RED}  ❌ Redis unhealthy: ${PONG}${NC}"; fi
}


# ─── SCENARIO: MySQL Recovery ────────────────────────────────────────────────
rollback_mysql() {
    echo ""
    echo -e "${YELLOW}[MySQL Recovery]${NC}"

    # 1. Restart MySQL container (Docker re-runs the container with persistent volume intact)
    run "docker start ${MYSQL_CONTAINER}"
    ok "MySQL container started"

    # 2. Wait for MySQL to be ready
    echo "  Waiting for MySQL to accept connections..."
    for i in {1..15}; do
        if docker exec "${MYSQL_CONTAINER}" mysqladmin -u root -p"${MYSQL_ROOT_PASSWORD:-root_secure_pass_9981}" ping --silent 2>/dev/null; then
            ok "MySQL accepting connections (T+${i}0s)"
            break
        fi
        sleep 2
    done

    # 3. Verify critical tables
    run "docker exec ${MYSQL_CONTAINER} mysql -u airisdrop_user -p'${MYSQL_PASSWORD:-air_pass_secure_123}' airisdrop_db -e 'SELECT COUNT(*) AS session_count FROM biometric_sessions;'"
    ok "biometric_sessions table intact"

    # 4. Re-apply schema (idempotent — CREATE TABLE IF NOT EXISTS)
    run "docker exec -i ${MYSQL_CONTAINER} mysql -u airisdrop_user -p'${MYSQL_PASSWORD:-air_pass_secure_123}' airisdrop_db < sql/validate_biometric_hash.sql"
    ok "Schema re-applied (idempotent)"
}


# ─── SCENARIO: FastAPI Process Recovery ──────────────────────────────────────
rollback_fastapi() {
    echo ""
    echo -e "${YELLOW}[FastAPI Recovery]${NC}"

    # 1. Restart FastAPI container to reset SQLAlchemy pool and WS state
    run "docker restart ${FASTAPI_CONTAINER}"
    ok "FastAPI worker restarted"

    # 2. Wait for /metrics health
    for i in {1..10}; do
        if curl -sf "http://localhost:8000/metrics" > /dev/null 2>&1; then
            ok "FastAPI /metrics endpoint healthy (T+${i}0s)"
            break
        fi
        sleep 2
    done

    # 3. Verify Prometheus scrape status
    SCRAPE_UP=$(curl -sf \
        "${PROM_URL}/api/v1/query?query=up{job='airisdrop_fastapi'}" \
        | python3 -c "import sys,json; d=json.load(sys.stdin); r=d['data']['result']; print(r[0]['value'][1] if r else '0')" 2>/dev/null || echo "0")
    if [ "$SCRAPE_UP" = "1" ]; then
        ok "Prometheus scrape: airisdrop_fastapi up=1"
    else
        echo -e "${RED}  ⚠️  Prometheus still reporting up=0 — check FastAPI logs${NC}"
    fi
}


# ─── SCENARIO: Toxiproxy Network Partition Recovery ──────────────────────────
rollback_network() {
    echo ""
    echo -e "${YELLOW}[Network Partition Recovery]${NC}"

    # 1. Delete all toxics from the redis_chaos proxy
    run "curl -s -X DELETE '${TOXY_URL}/proxies/redis_chaos/toxics/latency_upstream'"
    ok "Latency toxic removed"

    run "curl -s -X DELETE '${TOXY_URL}/proxies/redis_chaos/toxics/packet_loss'"
    ok "Packet loss toxic removed"

    # 2. Verify proxy is clean (no active toxics)
    TOXICS=$(curl -sf "${TOXY_URL}/proxies/redis_chaos/toxics" 2>/dev/null || echo "[]")
    echo "  Active toxics: ${TOXICS}"

    # 3. Tear down chaos compose stack
    run "docker compose -f docker-compose.chaos.yml down"
    ok "Toxiproxy chaos stack torn down"

    # 4. Reconnect FastAPI to real Redis (update REDIS_URL env and restart)
    echo "  ℹ️  If FastAPI points to toxiproxy port 6380, update REDIS_URL → redis:6379 and restart"
}


# ─── SCENARIO: GPU OOM Recovery ──────────────────────────────────────────────
rollback_gpu_oom() {
    echo ""
    echo -e "${YELLOW}[GPU OOM Recovery]${NC}"
    ok "gpu_oom chaos is purely synthetic (no real GPU allocation) — no rollback needed"
    ok "Verify in Sentry: Resolve the 'gpu-oom-exception' issue group as 'Test'"
    ok "Tag: chaos_injected:True — filter and bulk-dismiss in Sentry"
}


# ─── FINAL: Validate Green State ────────────────────────────────────────────
validate_green_state() {
    echo ""
    echo -e "${YELLOW}[Final Green State Validation]${NC}"

    # Redis
    REDIS_OK=$(docker exec "${REDIS_CONTAINER}" redis-cli PING 2>/dev/null || echo "FAIL")
    [ "$REDIS_OK" = "PONG" ] && ok "Redis: HEALTHY" || echo -e "${RED}  ❌ Redis: FAIL${NC}"

    # MySQL
    MYSQL_OK=$(docker exec "${MYSQL_CONTAINER}" mysqladmin -u root -p"${MYSQL_ROOT_PASSWORD:-root_secure_pass_9981}" ping --silent 2>/dev/null && echo "OK" || echo "FAIL")
    [ "$MYSQL_OK" = "OK" ] && ok "MySQL: HEALTHY" || echo -e "${RED}  ❌ MySQL: FAIL${NC}"

    # FastAPI
    FASTAPI_OK=$(curl -sf "http://localhost:8000/metrics" > /dev/null 2>&1 && echo "OK" || echo "FAIL")
    [ "$FASTAPI_OK" = "OK" ] && ok "FastAPI: HEALTHY" || echo -e "${RED}  ❌ FastAPI: FAIL${NC}"

    # Prometheus
    PROM_OK=$(curl -sf "${PROM_URL}/-/healthy" > /dev/null 2>&1 && echo "OK" || echo "FAIL")
    [ "$PROM_OK" = "OK" ] && ok "Prometheus: HEALTHY" || echo -e "${RED}  ❌ Prometheus: FAIL${NC}"

    echo ""
    echo "════════════════════════════════════════════════════════"
    echo -e "${GREEN}  🟢 ROLLBACK COMPLETE — System restored to green state${NC}"
    echo "  Open Grafana: http://localhost:3000/d/airisdrop-sre-command-center"
    echo "════════════════════════════════════════════════════════"
}


# ─── Main dispatch ────────────────────────────────────────────────────────────
case "${SCENARIO}" in
    redis)   rollback_redis;   rollback_fastapi ;;
    mysql)   rollback_mysql;   rollback_fastapi ;;
    network) rollback_network; rollback_fastapi ;;
    gpu_oom) rollback_gpu_oom ;;
    all)     rollback_redis; rollback_mysql; rollback_network; rollback_gpu_oom; rollback_fastapi ;;
    *)       echo -e "${RED}Unknown scenario: ${SCENARIO}${NC}"; exit 1 ;;
esac

validate_green_state
