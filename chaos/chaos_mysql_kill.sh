#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════════════════
# AirIsDrop Chaos Engineering — Scenario 2: MySQL Primary Node SIGKILL
# ════════════════════════════════════════════════════════════════════════════
# Abruptly kills the MySQL container during an active 1,000-VU k6 load test.
#
# Expected Outcomes:
#   ✅ FastAPI catches SQLAlchemyError / OperationalError (<500ms)
#   ✅ Sentry event captured with db_crash=True context
#   ✅ Grafana: HTTP 500 error rate spikes on "AirIsDrop SRE Command Center"
#   ✅ Active WebSocket threads return WS Close(1011) — no hanging
#   ✅ Slack alert fires via Grafana Alertmanager within 2 minutes
#
# Usage:
#   chmod +x chaos/chaos_mysql_kill.sh
#   bash chaos/chaos_mysql_kill.sh
# ════════════════════════════════════════════════════════════════════════════

set -euo pipefail

MYSQL_CONTAINER="${MYSQL_CONTAINER:-airisdrop_mysql}"
K6_VUS="${K6_VUS:-1000}"
K6_DURATION="${K6_DURATION:-60s}"
K6_SCRIPT="${K6_SCRIPT:-scripts/stress_100k.js}"
PROM_URL="${PROM_URL:-http://localhost:9090}"
RECOVERY_WAIT="${RECOVERY_WAIT:-10}"

RED='\033[0;31m'; YELLOW='\033[1;33m'; GREEN='\033[0;32m'; NC='\033[0m'

banner() { echo -e "\n${YELLOW}══════════════════════════════════════════${NC}"; echo -e "${YELLOW}  $1${NC}"; echo -e "${YELLOW}══════════════════════════════════════════${NC}"; }

# ── Pre-flight checks ────────────────────────────────────────────────────────
banner "SCENARIO 2: MySQL Primary Node SIGKILL"

if ! docker ps --format '{{.Names}}' | grep -q "^${MYSQL_CONTAINER}$"; then
    echo -e "${RED}[ERROR] MySQL container '${MYSQL_CONTAINER}' not found. Start it first.${NC}"
    echo "  Hint: docker compose up -d mysql"
    exit 1
fi

echo "[Step 0] Pre-flight: MySQL container confirmed running."
docker inspect --format "Status: {{.State.Status}}" "${MYSQL_CONTAINER}"

# ── Step 1: Baseline health check ────────────────────────────────────────────
banner "Step 1: Capture Baseline Prometheus Metrics"
BASELINE_HTTP_ERRORS=$(curl -sf \
    "${PROM_URL}/api/v1/query?query=sum(rate(airisdrop_http_request_duration_seconds_count{status_code%3D~\"5..\"}[1m]))" \
    | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['data']['result'][0]['value'][1] if d['data']['result'] else '0')" 2>/dev/null || echo "0")

echo "  Baseline HTTP 5xx rate: ${BASELINE_HTTP_ERRORS} req/s"

# ── Step 2: Launch k6 Load Test in Background ─────────────────────────────
banner "Step 2: Launch k6 — ${K6_VUS} VUs for ${K6_DURATION}"
echo "[Step 2] Starting k6 load test in background..."

k6 run \
    --vus "${K6_VUS}" \
    --duration "${K6_DURATION}" \
    --env WS_URL="ws://localhost:8000/ws/biometrics" \
    "${K6_SCRIPT}" > /tmp/k6_chaos_output.log 2>&1 &

K6_PID=$!
echo "[Step 2] ✅ k6 PID: ${K6_PID}"
echo "[Step 2] Waiting 10s for load to ramp up..."
sleep 10

# ── Step 3: SIGKILL MySQL (The Chaos Strike) ──────────────────────────────
banner "Step 3: 💥 SIGKILL MySQL Container — NOW"
echo -e "${RED}[CHAOS] Sending SIGKILL to ${MYSQL_CONTAINER}...${NC}"
docker kill --signal=SIGKILL "${MYSQL_CONTAINER}"
KILL_TIMESTAMP=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
echo -e "${RED}[CHAOS] ✅ MySQL SIGKILLED at ${KILL_TIMESTAMP}${NC}"

# ── Step 4: Observation Window ────────────────────────────────────────────
banner "Step 4: Observation Window (30s)"
echo "[Observe] Watching k6 output and FastAPI error rate for 30 seconds..."
sleep 5

for i in {1..5}; do
    CURRENT_ERRORS=$(curl -sf \
        "${PROM_URL}/api/v1/query?query=sum(rate(airisdrop_http_request_duration_seconds_count{status_code%3D~\"5..\"}[30s]))" \
        | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['data']['result'][0]['value'][1] if d['data']['result'] else 'N/A')" 2>/dev/null || echo "N/A")
    echo "  [T+${i}0s] HTTP 5xx rate: ${CURRENT_ERRORS} req/s"
    sleep 10
done

# ── Step 5: Capture k6 Summary ────────────────────────────────────────────
banner "Step 5: k6 Load Test Summary"
wait "${K6_PID}" 2>/dev/null || true
echo "[Step 5] k6 output:"
tail -30 /tmp/k6_chaos_output.log

# ── Step 6: Validate fast fail (no hung threads) ─────────────────────────
banner "Step 6: Validate FastAPI Thread Health"
ACTIVE_WS=$(curl -sf \
    "${PROM_URL}/api/v1/query?query=sum(airisdrop_ws_active_connections_total)" \
    | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['data']['result'][0]['value'][1] if d['data']['result'] else '0')" 2>/dev/null || echo "0")

echo "  Active WS connections post-kill: ${ACTIVE_WS}"
if (( $(echo "${ACTIVE_WS} < 100" | bc -l 2>/dev/null || echo 0) )); then
    echo -e "${GREEN}  ✅ PASS: WS connections drained gracefully (< 100 active)${NC}"
else
    echo -e "${RED}  ❌ WARN: ${ACTIVE_WS} WS connections still active — possible thread leak${NC}"
fi

# ── Step 7: Print Recovery guide  ─────────────────────────────────────────
banner "Step 7: Recovery Commands"
cat <<'RECOVERY'
  Run these commands to restore to green state:

  # 1. Restart MySQL with data integrity check
  docker start airisdrop_mysql
  docker exec airisdrop_mysql mysqladmin -u root -p$MYSQL_ROOT_PASSWORD ping --wait=30

  # 2. Verify schema intact
  docker exec airisdrop_mysql mysql -u airisdrop_user -p$MYSQL_PASSWORD \
      airisdrop_db -e "SHOW TABLES; SELECT COUNT(*) FROM biometric_sessions;"

  # 3. Reload FastAPI (SQLAlchemy connection pool reset)
  docker restart airisdrop_fastapi

  # 4. Verify Prometheus scrape restored
  curl -s http://localhost:9090/api/v1/query?query=up{job="airisdrop_fastapi"} | jq .

  # 5. Confirm green in Grafana SRE Command Center (HTTP 5xx → 0)
  open http://localhost:3000/d/airisdrop-sre-command-center
RECOVERY

echo ""
echo -e "${GREEN}════════════════════════════════════════════════════${NC}"
echo -e "${GREEN}  SCENARIO 2 COMPLETE — Review Sentry + Grafana now${NC}"
echo -e "${GREEN}════════════════════════════════════════════════════${NC}"
