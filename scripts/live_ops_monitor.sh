#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# AirIsDrop — Live Ops Monitor v1.0
# scripts/live_ops_monitor.sh
#
# PURPOSE:
#   Automated continuous-health check for the AirIsDrop production stack.
#   Runs PM2, V8 heap, WebSocket, Prometheus, and Sentry checks every 60 seconds.
#
# USAGE:
#   chmod +x scripts/live_ops_monitor.sh
#   ./scripts/live_ops_monitor.sh                  # one-shot check
#   ./scripts/live_ops_monitor.sh --loop           # continuous 60s poll loop
#   ./scripts/live_ops_monitor.sh --json           # machine-readable JSON output
#   ALERT_WEBHOOK=https://... ./scripts/live_ops_monitor.sh --loop  # Slack/webhook alerts
#
# EXIT CODES:
#   0  — all checks passed
#   1  — one or more WARNING conditions detected (non-fatal)
#   2  — one or more CRITICAL conditions detected (action required)
#
# ENVIRONMENT VARIABLES (optional — falls back to .env if present):
#   API_BASE_URL     Base URL for the backend API  (default: http://localhost:5000)
#   METRICS_TOKEN    Bearer token for /metrics endpoint
#   SENTRY_DSN       Sentry DSN to validate connectivity
#   ALERT_WEBHOOK    Slack-compatible webhook URL for critical alert forwarding
#   HEAP_WARN_MB     V8 heap warning threshold in MB  (default: 3500)
#   HEAP_CRIT_MB     V8 heap critical threshold in MB (default: 4500)
#   WS_WARN          WebSocket connection count warning (default: 9500)
#   WS_CRIT          WebSocket connection count critical (default: 10000)
#   POOL_WARN        MySQL pool active connection warning (default: 12)
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail

# ── Load .env if present ──────────────────────────────────────────────────────
ENV_FILE="$(dirname "$0")/../.env"
if [[ -f "$ENV_FILE" ]]; then
    while IFS='=' read -r key value || [[ -n "$key" ]]; do
        # Strip CR and leading/trailing whitespace
        key=$(echo "$key" | tr -d '\r' | xargs 2>/dev/null || true)
        value=$(echo "$value" | tr -d '\r' | xargs 2>/dev/null || true)
        if [[ -n "$key" ]] && [[ ! "$key" =~ ^# ]]; then
            export "$key=$value" 2>/dev/null || true
        fi
    done < "$ENV_FILE"
fi

# ── Configuration defaults ────────────────────────────────────────────────────
API_BASE_URL="${API_BASE_URL:-http://localhost:5000}"
METRICS_TOKEN="${METRICS_TOKEN:-}"
SENTRY_DSN="${SENTRY_DSN:-}"
ALERT_WEBHOOK="${ALERT_WEBHOOK:-}"

HEAP_WARN_MB="${HEAP_WARN_MB:-3500}"
HEAP_CRIT_MB="${HEAP_CRIT_MB:-4500}"
WS_WARN="${WS_WARN:-9500}"
WS_CRIT="${WS_CRIT:-10000}"
POOL_WARN="${POOL_WARN:-12}"

LOOP_MODE=false
JSON_MODE=false
LOOP_INTERVAL=60

# Parse flags
for arg in "$@"; do
    case $arg in
        --loop) LOOP_MODE=true ;;
        --json) JSON_MODE=true ;;
        --interval=*) LOOP_INTERVAL="${arg#*=}" ;;
    esac
done

# ── Colour codes (disabled when --json) ──────────────────────────────────────
if [[ "$JSON_MODE" == "false" ]]; then
    RED='\033[0;31m'
    YELLOW='\033[1;33m'
    GREEN='\033[0;32m'
    CYAN='\033[0;36m'
    BOLD='\033[1m'
    RESET='\033[0m'
else
    RED=''; YELLOW=''; GREEN=''; CYAN=''; BOLD=''; RESET=''
fi

# ── Global state ──────────────────────────────────────────────────────────────
WARNINGS=0
CRITICALS=0
REPORT_LINES=()
declare -A METRICS_MAP

# ── Helpers ───────────────────────────────────────────────────────────────────
ts()      { date '+%Y-%m-%dT%H:%M:%SZ'; }
log()     { echo -e "$(ts) $*"; }
warn()    { WARNINGS=$((WARNINGS+1));   log "${YELLOW}[WARN ]${RESET}  $*"; REPORT_LINES+=("WARN: $*"); }
crit()    { CRITICALS=$((CRITICALS+1)); log "${RED}[CRIT ]${RESET}  $*"; REPORT_LINES+=("CRIT: $*"); }
ok()      { log "${GREEN}[OK   ]${RESET}  $*"; }
info()    { log "${CYAN}[INFO ]${RESET}  $*"; }
section() { echo -e "\n${BOLD}━━━ $* ━━━${RESET}"; }

send_alert() {
    local message="$1"
    if [[ -n "$ALERT_WEBHOOK" ]]; then
        curl -s -X POST "$ALERT_WEBHOOK" \
            -H 'Content-Type: application/json' \
            -d "{\"text\":\"🚨 *AirIsDrop LiveOps Alert* — $(ts)\\n\`\`\`${message}\`\`\`\"}" \
            --max-time 5 >/dev/null 2>&1 || true
    fi
}

# ─────────────────────────────────────────────────────────────────────────────
# CHECK 1: PM2 Cluster Status
# ─────────────────────────────────────────────────────────────────────────────
check_pm2() {
    section "PM2 Cluster Status"

    if ! command -v pm2 &>/dev/null; then
        warn "PM2 not installed or not in PATH — skipping PM2 checks"
        return
    fi

    # Capture PM2 JSON output
    local pm2_json
    pm2_json=$(pm2 jlist 2>/dev/null || echo "[]")

    if [[ "$pm2_json" == "[]" ]]; then
        warn "PM2 returned empty process list — no apps running?"
        return
    fi

    # Parse each process
    local total stopping errored online
    total=$(echo "$pm2_json"   | python3 -c "import sys,json; p=json.load(sys.stdin); print(len(p))" 2>/dev/null || echo 0)
    online=$(echo "$pm2_json"  | python3 -c "import sys,json; p=json.load(sys.stdin); print(sum(1 for x in p if x.get('pm2_env',{}).get('status')=='online'))" 2>/dev/null || echo 0)
    stopping=$(echo "$pm2_json"| python3 -c "import sys,json; p=json.load(sys.stdin); print(sum(1 for x in p if x.get('pm2_env',{}).get('status') in ('stopping','stopped')))" 2>/dev/null || echo 0)
    errored=$(echo "$pm2_json" | python3 -c "import sys,json; p=json.load(sys.stdin); print(sum(1 for x in p if x.get('pm2_env',{}).get('status')=='errored'))" 2>/dev/null || echo 0)

    info "PM2 Processes: total=$total, online=$online, stopped=$stopping, errored=$errored"

    METRICS_MAP["pm2_online"]="$online"
    METRICS_MAP["pm2_errored"]="$errored"

    if [[ "$errored" -gt 0 ]]; then
        crit "PM2: $errored process(es) in ERRORED state"
        send_alert "PM2: $errored process(es) errored — check 'pm2 logs'"
    fi

    if [[ "$stopping" -gt 0 ]]; then
        warn "PM2: $stopping process(es) in STOPPED/STOPPING state"
    fi

    # Per-process memory + restart count check
    echo "$pm2_json" | python3 - <<'PYEOF' 2>/dev/null || true
import sys, json
data = json.load(sys.stdin)
for p in data:
    name     = p.get("name", "?")
    status   = p.get("pm2_env", {}).get("status", "?")
    mem_mb   = (p.get("monit", {}).get("memory", 0) or 0) / (1024*1024)
    restarts = p.get("pm2_env", {}).get("restart_time", 0) or 0
    cpu      = p.get("monit", {}).get("cpu", 0) or 0
    uptime_s = (p.get("pm2_env", {}).get("pm_uptime") or 0)
    print(f"  [{status:8}] {name:35} | Mem: {mem_mb:7.1f} MB | CPU: {cpu:5.1f}% | Restarts: {restarts:3}")
PYEOF

    # Restart count alert (process that restarted >5x in last hour)
    local high_restart_procs
    high_restart_procs=$(echo "$pm2_json" | python3 -c "
import sys, json
data = json.load(sys.stdin)
bad = [p['name'] for p in data if (p.get('pm2_env', {}).get('restart_time') or 0) > 5]
print(','.join(bad))
" 2>/dev/null || true)

    if [[ -n "$high_restart_procs" ]]; then
        crit "PM2: High restart count (>5) on: $high_restart_procs"
        send_alert "PM2 restart loop detected on: $high_restart_procs"
    else
        ok "PM2: All processes stable (restart counts acceptable)"
    fi
}

# ─────────────────────────────────────────────────────────────────────────────
# CHECK 2: API Health Endpoint
# ─────────────────────────────────────────────────────────────────────────────
check_api_health() {
    section "API Health Endpoint"

    local response http_code body elapsed_ms
    local start_ns
    start_ns=$(date +%s%N 2>/dev/null || echo 0)

    response=$(curl -s -w "\n__HTTP_CODE__%{http_code}__ELAPSED__%{time_total}" \
        --max-time 10 "${API_BASE_URL}/health" 2>/dev/null || echo "CURL_FAILED")

    local end_ns
    end_ns=$(date +%s%N 2>/dev/null || echo 0)

    if [[ "$response" == "CURL_FAILED" ]]; then
        crit "API /health: Connection REFUSED at ${API_BASE_URL}"
        send_alert "AirIsDrop API unreachable at ${API_BASE_URL}/health"
        METRICS_MAP["api_reachable"]="0"
        return
    fi

    http_code=$(echo "$response" | grep -oP '(?<=__HTTP_CODE__)\d+' || echo "0")
    body=$(echo "$response" | sed 's/__HTTP_CODE__.*//')
    elapsed_ms=$(echo "$response" | grep -oP '(?<=__ELAPSED__)[0-9.]+' | awk '{printf "%.0f", $1*1000}' || echo "0")

    METRICS_MAP["api_reachable"]="1"
    METRICS_MAP["api_latency_ms"]="$elapsed_ms"

    if [[ "$http_code" == "200" ]]; then
        ok "/health HTTP 200 — latency: ${elapsed_ms}ms"

        # Check db status in response body
        local db_status
        db_status=$(echo "$body" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('db','unknown'))" 2>/dev/null || echo "unknown")
        METRICS_MAP["api_db_status"]="$db_status"

        if [[ "$db_status" != "ok" ]]; then
            crit "API /health: MySQL status='${db_status}' — DB not healthy!"
            send_alert "AirIsDrop: MySQL DB health check failing — status: ${db_status}"
        else
            ok "API: MySQL connection healthy"
        fi

        if [[ "$elapsed_ms" -gt 2000 ]]; then
            warn "API /health responded in ${elapsed_ms}ms (warn threshold: 2000ms)"
        fi
    else
        crit "API /health returned HTTP ${http_code} (expected 200)"
        send_alert "AirIsDrop API /health returned ${http_code}"
    fi
}

# ─────────────────────────────────────────────────────────────────────────────
# CHECK 3: V8 Heap RSS Usage (via Prometheus metrics)
# ─────────────────────────────────────────────────────────────────────────────
check_heap_rss() {
    section "V8 Heap & RSS Memory"

    local metrics_url="${API_BASE_URL}/metrics"
    local auth_header=""
    [[ -n "$METRICS_TOKEN" ]] && auth_header="Authorization: Bearer ${METRICS_TOKEN}"

    local metrics_body
    metrics_body=$(curl -s --max-time 10 \
        ${auth_header:+-H "$auth_header"} \
        "$metrics_url" 2>/dev/null || echo "CURL_FAILED")

    if [[ "$metrics_body" == "CURL_FAILED" ]] || [[ -z "$metrics_body" ]]; then
        warn "Cannot reach /metrics endpoint — heap check skipped"
        return
    fi

    # Extract RSS bytes
    local rss_bytes heap_used heap_total
    rss_bytes=$(echo "$metrics_body"  | grep '^airisdrop_process_heap_rss_bytes '    | awk '{print $2}' | head -1 || echo "0")
    heap_used=$(echo "$metrics_body"  | grep '^airisdrop_v8_heap_used_bytes '        | awk '{print $2}' | head -1 || echo "0")
    heap_total=$(echo "$metrics_body" | grep '^airisdrop_v8_heap_total_bytes '       | awk '{print $2}' | head -1 || echo "0")
    local breaches
    breaches=$(echo "$metrics_body"   | grep '^airisdrop_process_memory_threshold_breaches_total ' | awk '{print $2}' | head -1 || echo "0")

    # Convert to MB for display
    local rss_mb heap_used_mb heap_total_mb
    rss_mb=$(awk "BEGIN{printf \"%.0f\", ${rss_bytes:-0}/1048576}" 2>/dev/null || echo 0)
    heap_used_mb=$(awk "BEGIN{printf \"%.0f\", ${heap_used:-0}/1048576}" 2>/dev/null || echo 0)
    heap_total_mb=$(awk "BEGIN{printf \"%.0f\", ${heap_total:-0}/1048576}" 2>/dev/null || echo 0)

    METRICS_MAP["rss_mb"]="$rss_mb"
    METRICS_MAP["heap_used_mb"]="$heap_used_mb"
    METRICS_MAP["heap_threshold_breaches"]="${breaches:-0}"

    info "Memory — RSS: ${rss_mb}MB | V8 Used: ${heap_used_mb}MB | V8 Total: ${heap_total_mb}MB | Threshold Breaches: ${breaches:-0}"

    # RSS threshold checks
    if [[ "$rss_mb" -ge "$HEAP_CRIT_MB" ]]; then
        crit "V8 Heap RSS ${rss_mb}MB ≥ CRITICAL threshold ${HEAP_CRIT_MB}MB — PM2 restart imminent!"
        send_alert "CRITICAL: AirIsDrop Node.js RSS exceeded ${HEAP_CRIT_MB}MB (current: ${rss_mb}MB)"
    elif [[ "$rss_mb" -ge "$HEAP_WARN_MB" ]]; then
        warn "V8 Heap RSS ${rss_mb}MB ≥ WARNING threshold ${HEAP_WARN_MB}MB — monitor for leak"
    else
        ok "RSS memory nominal: ${rss_mb}MB / ${HEAP_CRIT_MB}MB threshold"
    fi

    # Threshold breach counter check
    if [[ "${breaches:-0}" != "0" ]] && [[ "${breaches:-0}" != "" ]]; then
        crit "Memory threshold breach counter: ${breaches} (PM2 auto-restarts recorded)"
        send_alert "CRITICAL: AirIsDrop PM2 restarted ${breaches}x due to heap threshold"
    fi
}

# ─────────────────────────────────────────────────────────────────────────────
# CHECK 4: Active WebSocket Connection Count
# ─────────────────────────────────────────────────────────────────────────────
check_websocket_connections() {
    section "WebSocket Connection Tracking"

    local metrics_url="${API_BASE_URL}/metrics"
    local auth_header=""
    [[ -n "$METRICS_TOKEN" ]] && auth_header="Authorization: Bearer ${METRICS_TOKEN}"

    local metrics_body
    metrics_body=$(curl -s --max-time 10 \
        ${auth_header:+-H "$auth_header"} \
        "$metrics_url" 2>/dev/null || echo "CURL_FAILED")

    if [[ "$metrics_body" == "CURL_FAILED" ]]; then
        warn "Cannot reach /metrics — WebSocket check skipped"
        return
    fi

    # Sum all WebSocket connection types
    local ws_total
    ws_total=$(echo "$metrics_body" | grep '^airisdrop_active_websocket_connections{' | \
        awk '{sum += $2} END {printf "%.0f", sum+0}')

    METRICS_MAP["ws_total"]="${ws_total:-0}"
    info "Active WebSocket/SSE connections: ${ws_total:-0} (SLA ceiling: ${WS_CRIT})"

    if [[ "${ws_total:-0}" -ge "$WS_CRIT" ]]; then
        crit "WebSocket connections ${ws_total} ≥ SLA ceiling ${WS_CRIT} — new connections being rejected!"
        send_alert "CRITICAL: AirIsDrop WebSocket count ${ws_total} exceeded 10K SLA ceiling"
    elif [[ "${ws_total:-0}" -ge "$WS_WARN" ]]; then
        warn "WebSocket connections ${ws_total} ≥ ${WS_WARN} (95% of SLA) — scale horizontally"
    else
        ok "WebSocket connections nominal: ${ws_total:-0} / ${WS_CRIT} SLA"
    fi

    # BLE offline connections (Sprint 4)
    local ble_conns
    ble_conns=$(echo "$metrics_body" | grep 'airisdrop_active_websocket_connections{type="ble"}' | \
        awk '{printf "%.0f", $2+0}')
    [[ -n "$ble_conns" ]] && info "  ↳ BLE offline connections: ${ble_conns}"
}

# ─────────────────────────────────────────────────────────────────────────────
# CHECK 5: MySQL Pool Status
# ─────────────────────────────────────────────────────────────────────────────
check_mysql_pool() {
    section "MySQL Connection Pool"

    local metrics_url="${API_BASE_URL}/metrics"
    local auth_header=""
    [[ -n "$METRICS_TOKEN" ]] && auth_header="Authorization: Bearer ${METRICS_TOKEN}"

    local metrics_body
    metrics_body=$(curl -s --max-time 10 \
        ${auth_header:+-H "$auth_header"} \
        "$metrics_url" 2>/dev/null || echo "CURL_FAILED")

    if [[ "$metrics_body" == "CURL_FAILED" ]]; then
        warn "Cannot reach /metrics — MySQL pool check skipped"
        return
    fi

    local pool_active pool_queue pool_watermark
    pool_active=$(echo "$metrics_body"    | grep '^airisdrop_mysql_connection_pool_active '    | awk '{printf "%.0f", $2+0}')
    pool_queue=$(echo "$metrics_body"     | grep '^airisdrop_mysql_pool_wait_queue_size '      | awk '{printf "%.0f", $2+0}')
    pool_watermark=$(echo "$metrics_body" | grep '^airisdrop_mysql_pool_watermark_high '       | awk '{printf "%.0f", $2+0}')

    METRICS_MAP["pool_active"]="${pool_active:-0}"
    METRICS_MAP["pool_queue"]="${pool_queue:-0}"
    METRICS_MAP["pool_watermark"]="${pool_watermark:-0}"

    info "MySQL Pool — Active: ${pool_active:-0}/15 | Queue: ${pool_queue:-0} | Watermark: ${pool_watermark:-0}"

    if [[ "${pool_active:-0}" -ge "$POOL_WARN" ]]; then
        warn "MySQL pool near saturation: ${pool_active}/15 active connections"
    else
        ok "MySQL pool healthy: ${pool_active:-0}/15 active"
    fi

    if [[ "${pool_queue:-0}" -gt 5 ]]; then
        crit "MySQL wait queue backlog: ${pool_queue} queries queued"
        send_alert "CRITICAL: AirIsDrop MySQL pool queue backlog: ${pool_queue} queries waiting"
    fi
}

# ─────────────────────────────────────────────────────────────────────────────
# CHECK 6: Prometheus Scraper Validation
# ─────────────────────────────────────────────────────────────────────────────
check_prometheus() {
    section "Prometheus Scraper Status"

    # Check Prometheus is running
    local prom_url="http://localhost:9090"
    local prom_ready
    prom_ready=$(curl -s --max-time 5 "${prom_url}/-/ready" 2>/dev/null || echo "UNREACHABLE")

    if [[ "$prom_ready" == "UNREACHABLE" ]]; then
        warn "Prometheus not reachable at ${prom_url} — is the observability stack running?"
        info "  Start with: docker compose -f observability/docker-compose.grafana.yml up -d"
        return
    fi

    ok "Prometheus running at ${prom_url}"

    # Verify the airisdrop-api-node scrape target is UP
    local targets_json
    targets_json=$(curl -s --max-time 5 "${prom_url}/api/v1/targets" 2>/dev/null || echo "{}")

    local airisdrop_target_health
    airisdrop_target_health=$(echo "$targets_json" | python3 -c "
import sys, json
try:
    d = json.load(sys.stdin)
    targets = d.get('data', {}).get('activeTargets', [])
    for t in targets:
        if 'airisdrop' in t.get('labels', {}).get('job', ''):
            print(t.get('health', 'unknown'))
            break
    else:
        print('not_found')
except:
    print('parse_error')
" 2>/dev/null || echo "unknown")

    METRICS_MAP["prom_scrape_health"]="$airisdrop_target_health"

    case "$airisdrop_target_health" in
        up)       ok "Prometheus scrape target 'airisdrop-api-node' is UP" ;;
        down)     crit "Prometheus scrape target 'airisdrop-api-node' is DOWN — metrics not reaching Prometheus!" ;;
        not_found) warn "Prometheus: 'airisdrop-api-node' target not found — check prometheus.yml config" ;;
        *)        warn "Prometheus scrape target status: $airisdrop_target_health" ;;
    esac
}

# ─────────────────────────────────────────────────────────────────────────────
# CHECK 7: Sentry DSN Connectivity Validation
# ─────────────────────────────────────────────────────────────────────────────
check_sentry() {
    section "Sentry Alert Routing"

    if [[ -z "$SENTRY_DSN" ]]; then
        warn "SENTRY_DSN not set — Sentry connectivity check skipped"
        info "  Set SENTRY_DSN in .env to enable error tracking"
        return
    fi

    # Parse project DSN host
    local sentry_host
    sentry_host=$(echo "$SENTRY_DSN" | sed -E 's|https?://[^@]+@([^/]+)/.*|\1|')

    if [[ -z "$sentry_host" ]]; then
        warn "Cannot parse Sentry host from DSN — verify SENTRY_DSN format"
        return
    fi

    # Simple connectivity check (DNS + TCP)
    local sentry_reachable
    if curl -s --max-time 5 "https://${sentry_host}/api/0/auth-tokens/" \
        -o /dev/null -w "%{http_code}" 2>/dev/null | grep -qE '^(200|401|403)'; then
        sentry_reachable="yes"
    else
        sentry_reachable="no"
    fi

    METRICS_MAP["sentry_reachable"]="$sentry_reachable"

    if [[ "$sentry_reachable" == "yes" ]]; then
        ok "Sentry host reachable: ${sentry_host} — error routing active"
    else
        warn "Sentry host unreachable: ${sentry_host} — exceptions will not be captured!"
        send_alert "WARNING: Sentry unreachable — production error tracking may be down"
    fi

    # Also verify the app-level /health reflects Sentry initialization
    local health_body
    health_body=$(curl -s --max-time 5 "${API_BASE_URL}/health" 2>/dev/null || echo "{}")
    info "  Sentry DSN host: ${sentry_host}"
}

# ─────────────────────────────────────────────────────────────────────────────
# CHECK 8: Zero-Trace Compliance Pulse
# ─────────────────────────────────────────────────────────────────────────────
check_zero_trace() {
    section "Zero-Trace Compliance Pulse"

    local metrics_url="${API_BASE_URL}/metrics"
    local auth_header=""
    [[ -n "$METRICS_TOKEN" ]] && auth_header="Authorization: Bearer ${METRICS_TOKEN}"

    local metrics_body
    metrics_body=$(curl -s --max-time 10 \
        ${auth_header:+-H "$auth_header"} \
        "$metrics_url" 2>/dev/null || echo "CURL_FAILED")

    if [[ "$metrics_body" == "CURL_FAILED" ]]; then
        warn "Cannot reach /metrics — zero-trace check skipped"
        return
    fi

    local orphaned db_errors purged
    orphaned=$(echo "$metrics_body" | grep 'airisdrop_zero_trace_purges_total{status="orphaned"}'  | awk '{printf "%.0f", $2+0}')
    db_errors=$(echo "$metrics_body" | grep 'airisdrop_zero_trace_purges_total{status="db_error"}' | awk '{printf "%.0f", $2+0}')
    purged=$(echo "$metrics_body"    | grep 'airisdrop_zero_trace_purges_total{status="purged"}'   | awk '{printf "%.0f", $2+0}')

    METRICS_MAP["zero_trace_orphaned"]="${orphaned:-0}"
    METRICS_MAP["zero_trace_db_errors"]="${db_errors:-0}"

    info "Zero-trace purges — Purged: ${purged:-0} | Orphaned: ${orphaned:-0} | DB Errors: ${db_errors:-0}"

    if [[ "${orphaned:-0}" -gt 0 ]]; then
        crit "ZERO-TRACE VIOLATION: ${orphaned} orphaned session(s) detected — encrypted payload may persist!"
        send_alert "CRITICAL COMPLIANCE: AirIsDrop zero-trace violation — ${orphaned} orphaned sessions!"
    else
        ok "Zero-trace compliance: nominal (0 orphaned sessions)"
    fi

    if [[ "${db_errors:-0}" -gt 0 ]]; then
        crit "Zero-trace DB cleanup errors: ${db_errors} — MySQL DELETE failing on encrypted_sessions"
    fi
}

# ─────────────────────────────────────────────────────────────────────────────
# FINAL REPORT
# ─────────────────────────────────────────────────────────────────────────────
print_report() {
    echo ""
    echo -e "${BOLD}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"
    echo -e "${BOLD}  AirIsDrop Live Ops Report — $(ts)${RESET}"
    echo -e "${BOLD}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"

    if [[ "$JSON_MODE" == "true" ]]; then
        # Machine-readable JSON output
        local metrics_json="{}"
        for key in "${!METRICS_MAP[@]}"; do
            metrics_json=$(echo "$metrics_json" | python3 -c "
import sys, json
d = json.loads(sys.stdin.read())
d['${key}'] = '${METRICS_MAP[$key]}'
print(json.dumps(d))
" 2>/dev/null || echo "{}")
        done

        python3 -c "
import json
report = {
    'timestamp':  '$(ts)',
    'api_base':   '${API_BASE_URL}',
    'warnings':   ${WARNINGS},
    'criticals':  ${CRITICALS},
    'status':     'critical' if ${CRITICALS} > 0 else ('warning' if ${WARNINGS} > 0 else 'healthy'),
    'metrics':    ${metrics_json:-{}},
    'issues':     [$(printf '"%s",' "${REPORT_LINES[@]:-}" | sed 's/,$//')]
}
print(json.dumps(report, indent=2))
" 2>/dev/null || echo '{"error":"report generation failed"}'
    else
        # Human-readable summary
        if [[ ${#REPORT_LINES[@]} -gt 0 ]]; then
            echo -e "\n${BOLD}Issues Detected:${RESET}"
            for line in "${REPORT_LINES[@]}"; do
                if [[ "$line" == CRIT:* ]]; then
                    echo -e "  ${RED}●${RESET} $line"
                else
                    echo -e "  ${YELLOW}●${RESET} $line"
                fi
            done
        fi

        echo ""
        if [[ "$CRITICALS" -gt 0 ]]; then
            echo -e "${RED}${BOLD}  OVERALL STATUS: ❌ CRITICAL ($CRITICALS critical, $WARNINGS warnings)${RESET}"
        elif [[ "$WARNINGS" -gt 0 ]]; then
            echo -e "${YELLOW}${BOLD}  OVERALL STATUS: ⚠️  WARNING ($WARNINGS warnings)${RESET}"
        else
            echo -e "${GREEN}${BOLD}  OVERALL STATUS: ✅ HEALTHY — all checks passed${RESET}"
        fi
        echo ""
    fi
}

# ─────────────────────────────────────────────────────────────────────────────
# MAIN RUN LOOP
# ─────────────────────────────────────────────────────────────────────────────
run_all_checks() {
    WARNINGS=0
    CRITICALS=0
    REPORT_LINES=()
    METRICS_MAP=()

    echo -e "\n${BOLD}AirIsDrop Live Ops Monitor${RESET} — $(ts)"
    echo "  API: ${API_BASE_URL} | Heap Crit: ${HEAP_CRIT_MB}MB | WS Crit: ${WS_CRIT}"

    check_pm2
    check_api_health
    check_heap_rss
    check_websocket_connections
    check_mysql_pool
    check_prometheus
    check_sentry
    check_zero_trace
    print_report

    # Return appropriate exit code
    if [[ "$CRITICALS" -gt 0 ]]; then
        return 2
    elif [[ "$WARNINGS" -gt 0 ]]; then
        return 1
    else
        return 0
    fi
}

if [[ "$LOOP_MODE" == "true" ]]; then
    info "Starting live-ops monitor loop (interval: ${LOOP_INTERVAL}s). Ctrl+C to stop."
    while true; do
        run_all_checks || true
        sleep "$LOOP_INTERVAL"
    done
else
    run_all_checks
    exit $?
fi
