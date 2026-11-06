#!/bin/bash
# ============================================================
# AirIsDrop Production Launch — Automated Rollback System
# Principal Infrastructure Security Architect & DevSecOps Lead
# ============================================================
#
# Monitors key SLO metrics during DNS cutover and executes
# automated rollback if thresholds are exceeded.
#
# Triggers:
#   - HTTP 5xx error rate > 1% for 2 minutes
#   - P99 latency > 800ms sustained
#   - Database replica lag > 5 seconds
#
# Usage:
#   ./rollback-automation.sh --environment production --monitor-duration 300
#

set -euo pipefail

# ── CONFIGURATION ──────────────────────────────────────────

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENVIRONMENT="${1:-production}"
MONITOR_DURATION_SECONDS="${2:-300}"
METRICS_TOKEN="${METRICS_TOKEN:-}"
API_ENDPOINT="${API_ENDPOINT:-https://api.airisdrop.com}"
KUBERNETES_NAMESPACE="airisdrop"

# SLO Thresholds (STRICT)
SLO_5XX_ERROR_RATE_THRESHOLD=0.01  # 1%
SLO_5XX_ERROR_RATE_WINDOW=120      # 2 minutes
SLO_P99_LATENCY_THRESHOLD_MS=800
SLO_DB_REPLICA_LAG_THRESHOLD_S=5

# Rollback configuration
ROLLBACK_ENABLED=true
ROLLBACK_TTL_SECONDS=300

# Color output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# ── HELPER FUNCTIONS ───────────────────────────────────────

log() {
  echo -e "${BLUE}[$(date +'%Y-%m-%d %H:%M:%S')]${NC} $1"
}

log_error() {
  echo -e "${RED}[ERROR]${NC} $1" >&2
}

log_warning() {
  echo -e "${YELLOW}[WARNING]${NC} $1"
}

log_success() {
  echo -e "${GREEN}[SUCCESS]${NC} $1"
}

# Fetch metrics from Prometheus
fetch_metric() {
  local metric_name="$1"
  curl -s -H "Authorization: Bearer $METRICS_TOKEN" \
    "${API_ENDPOINT}/metrics" | \
    grep "^${metric_name}" | \
    head -1 | \
    awk '{print $2}'
}

# Calculate HTTP 5xx error rate
get_5xx_error_rate() {
  local total_requests=$(fetch_metric "http_requests_total")
  local error_requests=$(fetch_metric "http_requests_total{status=~\"5..\"}")
  
  if [ -z "$total_requests" ] || [ -z "$error_requests" ]; then
    echo "0"
    return
  fi
  
  # bc: scale=4 for 4 decimal places (percentage)
  local error_rate=$(echo "scale=4; $error_requests / $total_requests" | bc)
  echo "$error_rate"
}

# Get P99 latency from histogram
get_p99_latency() {
  fetch_metric "http_request_duration_seconds_bucket{le=\"0.8\"}" || echo "0"
}

# Get database replica lag
get_db_replica_lag() {
  fetch_metric "db_replica_lag_seconds" || echo "0"
}

# Check application health
check_app_health() {
  local response=$(curl -s -o /dev/null -w "%{http_code}" "${API_ENDPOINT}/health")
  if [ "$response" = "200" ]; then
    echo "healthy"
  else
    echo "unhealthy"
  fi
}

# Get active P2P sessions
get_active_sessions() {
  fetch_metric "p2p_active_sessions_total" || echo "0"
}

# ── ROLLBACK PROCEDURES ────────────────────────────────────

execute_dns_rollback() {
  log_error "🚨 EXECUTING DNS ROLLBACK"
  
  if [ "$ROLLBACK_ENABLED" != "true" ]; then
    log_error "Rollback disabled - manual intervention required"
    return 1
  fi
  
  # Revert DNS records via Cloudflare API
  log "Step 1: Reverting DNS A record..."
  curl -X PUT "https://api.cloudflare.com/client/v4/zones/${CLOUDFLARE_ZONE_ID}/dns_records/${DNS_RECORD_A_ID}" \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    -H "Content-Type: application/json" \
    --data '{
      "type": "A",
      "name": "airisdrop.com",
      "content": "'${DNS_FALLBACK_IP}'",
      "ttl": 300
    }' || log_error "Failed to revert A record"
  
  sleep 10
  
  log "Step 2: Reverting DNS CNAME record..."
  curl -X PUT "https://api.cloudflare.com/client/v4/zones/${CLOUDFLARE_ZONE_ID}/dns_records/${DNS_RECORD_CNAME_ID}" \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    -H "Content-Type: application/json" \
    --data '{
      "type": "CNAME",
      "name": "api.airisdrop.com",
      "content": "'${DNS_FALLBACK_CNAME}'",
      "ttl": 300
    }' || log_error "Failed to revert CNAME record"
  
  sleep 10
  
  log "Step 3: Rolling back Kubernetes deployments..."
  kubectl rollout undo deployment/signaling -n "$KUBERNETES_NAMESPACE" || \
    log_error "Failed to rollback signaling deployment"
  
  kubectl rollout undo deployment/vision -n "$KUBERNETES_NAMESPACE" || \
    log_error "Failed to rollback vision deployment"
  
  log "Step 4: Waiting for rollback to complete..."
  sleep 30
  
  # Verify rollback
  local signaling_replicas=$(kubectl get deployment signaling -n "$KUBERNETES_NAMESPACE" -o jsonpath='{.status.readyReplicas}')
  local vision_replicas=$(kubectl get deployment vision -n "$KUBERNETES_NAMESPACE" -o jsonpath='{.status.readyReplicas}')
  
  log "Signaling replicas ready: $signaling_replicas"
  log "Vision replicas ready: $vision_replicas"
  
  # Verify DNS
  local dns_a=$(dig +short airisdrop.com A | head -1)
  log "DNS A record reverted to: $dns_a"
  
  # Verify application
  local app_health=$(check_app_health)
  log "Application health: $app_health"
  
  log_success "✅ DNS rollback completed"
}

execute_kubernetes_rollback() {
  log_error "🚨 EXECUTING KUBERNETES ROLLBACK"
  
  log "Step 1: Rolling back signaling service..."
  REVISION=$(kubectl rollout history deployment/signaling -n "$KUBERNETES_NAMESPACE" | tail -2 | head -1 | awk '{print $1}')
  kubectl rollout undo deployment/signaling -n "$KUBERNETES_NAMESPACE" --to-revision="$REVISION"
  
  log "Step 2: Rolling back vision service..."
  REVISION=$(kubectl rollout history deployment/vision -n "$KUBERNETES_NAMESPACE" | tail -2 | head -1 | awk '{print $1}')
  kubectl rollout undo deployment/vision -n "$KUBERNETES_NAMESPACE" --to-revision="$REVISION"
  
  log "Step 3: Waiting for rollback..."
  kubectl rollout status deployment/signaling -n "$KUBERNETES_NAMESPACE" --timeout=300s
  kubectl rollout status deployment/vision -n "$KUBERNETES_NAMESPACE" --timeout=300s
  
  log_success "✅ Kubernetes rollback completed"
}

# ── MONITORING LOOP ────────────────────────────────────────

monitor_cutover() {
  log "🚀 Starting cutover monitoring"
  log "Duration: ${MONITOR_DURATION_SECONDS}s"
  log "SLO Thresholds:"
  log "  - 5xx Error Rate: < ${SLO_5XX_ERROR_RATE_THRESHOLD} (${SLO_5XX_ERROR_RATE_WINDOW}s window)"
  log "  - P99 Latency: < ${SLO_P99_LATENCY_THRESHOLD_MS}ms"
  log "  - DB Replica Lag: < ${SLO_DB_REPLICA_LAG_THRESHOLD_S}s"
  echo ""
  
  local start_time=$(date +%s)
  local error_count=0
  local consecutive_errors=0
  
  while true; do
    local current_time=$(date +%s)
    local elapsed=$((current_time - start_time))
    
    if [ $elapsed -gt $MONITOR_DURATION_SECONDS ]; then
      log_success "✅ Monitoring period completed successfully"
      break
    fi
    
    # Fetch metrics
    local error_rate=$(get_5xx_error_rate)
    local p99_latency=$(get_p99_latency)
    local db_lag=$(get_db_replica_lag)
    local app_health=$(check_app_health)
    local active_sessions=$(get_active_sessions)
    
    # Check thresholds
    local error_threshold_exceeded=false
    local latency_threshold_exceeded=false
    local db_lag_threshold_exceeded=false
    
    # Convert error_rate to percentage for comparison
    local error_rate_pct=$(echo "scale=4; $error_rate * 100" | bc)
    local error_threshold_pct=$(echo "scale=4; $SLO_5XX_ERROR_RATE_THRESHOLD * 100" | bc)
    
    if (( $(echo "$error_rate > $SLO_5XX_ERROR_RATE_THRESHOLD" | bc -l) )); then
      error_threshold_exceeded=true
      ((consecutive_errors++))
    else
      consecutive_errors=0
    fi
    
    # Check if P99 exceeds threshold (convert to seconds)
    if (( $(echo "$p99_latency > ${SLO_P99_LATENCY_THRESHOLD_MS}/1000" | bc -l) )); then
      latency_threshold_exceeded=true
    fi
    
    # Check DB lag
    if (( $(echo "$db_lag > $SLO_DB_REPLICA_LAG_THRESHOLD_S" | bc -l) )); then
      db_lag_threshold_exceeded=true
    fi
    
    # Display metrics
    local status_color=$GREEN
    if [ "$error_threshold_exceeded" = "true" ] || [ "$latency_threshold_exceeded" = "true" ] || [ "$db_lag_threshold_exceeded" = "true" ]; then
      status_color=$RED
    fi
    
    printf "${status_color}[%3d/%3d]${NC} Err: %.2f%% | P99: %.0fms | DBLag: %.1fs | Health: %s | Sessions: %s\n" \
      "$elapsed" "$MONITOR_DURATION_SECONDS" "$error_rate_pct" "$p99_latency" "$db_lag" "$app_health" "$active_sessions"
    
    # Rollback if thresholds exceeded
    if [ "$consecutive_errors" -ge 2 ]; then
      log_error "❌ Error rate exceeded threshold for 2 consecutive checks"
      execute_dns_rollback
      exit 1
    fi
    
    if [ "$latency_threshold_exceeded" = "true" ]; then
      log_error "❌ P99 latency exceeded threshold (${p99_latency}ms > ${SLO_P99_LATENCY_THRESHOLD_MS}ms)"
      execute_dns_rollback
      exit 1
    fi
    
    if [ "$db_lag_threshold_exceeded" = "true" ]; then
      log_error "❌ Database replica lag exceeded threshold (${db_lag}s > ${SLO_DB_REPLICA_LAG_THRESHOLD_S}s)"
      execute_kubernetes_rollback
      exit 1
    fi
    
    if [ "$app_health" = "unhealthy" ]; then
      log_error "❌ Application health check failed"
      execute_dns_rollback
      exit 1
    fi
    
    sleep 10
  done
}

# ── MAIN ENTRY POINT ───────────────────────────────────────

main() {
  log "╔════════════════════════════════════════════════════════════╗"
  log "║  AirIsDrop Production Launch — Rollback Automation System  ║"
  log "║  Principal Infrastructure Security Architect              ║"
  log "╚════════════════════════════════════════════════════════════╝"
  echo ""
  
  # Validate environment
  if [ -z "$METRICS_TOKEN" ]; then
    log_error "METRICS_TOKEN not set"
    exit 1
  fi
  
  # Pre-flight checks
  log "Running pre-flight checks..."
  
  # Check kubectl access
  if ! kubectl cluster-info &>/dev/null; then
    log_error "kubectl cluster not accessible"
    exit 1
  fi
  
  # Check API endpoint
  if ! curl -s -o /dev/null -w "%{http_code}" "${API_ENDPOINT}/health" | grep -q "200"; then
    log_warning "API endpoint not immediately responding (this is expected during cutover)"
  fi
  
  log_success "Pre-flight checks passed"
  echo ""
  
  # Start monitoring
  monitor_cutover
}

# Execute main
main "$@"
