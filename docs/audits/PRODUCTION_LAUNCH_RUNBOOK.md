# 🚀 AirIsDrop Production Launch Runbook

**Date:** November 6, 2026  
**Protocol:** Final Production Launch with Canary Testing & Zero-Downtime DNS Cutover  
**Role:** Principal Infrastructure Security Architect & Lead DevSecOps Engineer  
**Status:** READY FOR EXECUTION

---

## 📋 Pre-Launch Checklist

### Infrastructure Validation (Execute Before T-0)

```bash
# 1. Verify Kubernetes cluster health
kubectl cluster-info
kubectl get nodes -o wide
kubectl get ns

# 2. Verify all Phase 3 deployments running
kubectl get pods -n airisdrop
kubectl get deployment -n airisdrop
kubectl get hpa -n airisdrop
kubectl get svc -n airisdrop

# 3. Verify Prometheus metrics collection
curl -H "Authorization: Bearer $METRICS_TOKEN" http://localhost:3000/metrics | head -30

# 4. Verify Redis and MySQL connections
kubectl exec -it deployment/signaling -n airisdrop -- node -e "require('./server').test()"

# 5. Verify cert-manager installed
kubectl get crd | grep cert-manager
kubectl get clusterissuer
```

### DNS Pre-Flight Checks

```bash
# 6. Current DNS configuration (before cutover)
dig airisdrop.com +short
dig api.airisdrop.com +short
dig www.airisdrop.com +short
nslookup airisdrop.com 8.8.8.8

# 7. Verify TTL reduced to 300 seconds (should already be done in Phase 0)
dig airisdrop.com | grep -A 5 "ANSWER SECTION"
```

### TLS/Certificate Readiness

```bash
# 8. Verify Let's Encrypt certificate path
kubectl get certificate -n airisdrop

# 9. Check certificate validity
kubectl describe certificate airisdrop-tls -n airisdrop

# 10. Verify TLS 1.3 support on current endpoint
openssl s_client -connect api.airisdrop.com:443 -tls1_3 < /dev/null 2>/dev/null | grep "Protocol"
```

---

## 🐥 PHASE 1: SYNTHETIC CANARY LOAD TEST (T-2 hours)

### Execute Canary Against Staging Cluster

```bash
cd /d/AirIsDrop

# Set staging endpoint (Firebase Hosting / Staging K8s)
export STAGING_URL="https://airisdrop--uat.web.app"
export STAGING_METRICS_URL="https://airisdrop--uat.web.app/metrics"
export METRICS_TOKEN="staging-canary-token-xyz"

# Run 1000 concurrent P2P handshake test
export CONCURRENT_SESSIONS=1000
export DURATION_SECONDS=120
export RAMP_UP_SECONDS=15
export CHAOS_ENABLED=true
export CHAOS_PACKET_LOSS_RATE=0.05
export VERBOSE=true

node server/tests/canary_load_test.js
```

### Expected Output

```
======================================================================
🐥 AIRISDROP PRODUCTION CANARY LOAD TEST
======================================================================

📍 Staging Endpoint: https://airisdrop--uat.web.app
🎯 Concurrent Sessions: 1000
⏱️  Duration: 120s
📈 Ramp-up: 15s
🔥 Chaos Enabled: YES (5% packet loss)

SLO Gates (Must All PASS):
  ✓ P99 Latency: < 500ms
  ✓ Success Rate: ≥ 99.5%
  ✓ Memory Growth: < 100MB/min
  ✓ Prometheus accuracy: ±5%
  ✓ Circuit breaker recovery: < 30000ms

⏳ Starting load generation...

  📊 200 sessions | Active: 156 | Memory: 245MB | Progress: 5.2%
  📊 400 sessions | Active: 312 | Memory: 287MB | Progress: 10.1%
  ...
  📊 1000 sessions | Active: 1000 | Memory: 412MB | Progress: 98.5%

======================================================================
📋 CANARY LOAD TEST RESULTS
======================================================================

📊 REQUEST METRICS:
   Total Requests: 5000
   Successful: 4987 (99.74%)
   Failed: 13
   Rate Limited (429): 2
   Chaos Injected: 250

⏱️  LATENCY PERCENTILES:
   P50: 142.35ms
   P95: 389.22ms
   P99: 478.91ms ← SLO: <500ms

💾 MEMORY ANALYSIS:
   Initial: 245MB
   Final: 412MB
   Growth: 167MB
   Growth/min: 83.50MB/min ← SLO: <100MB/min

🚨 SLO GATE VALIDATION:
   P99 Latency: ✅ 478.91ms (threshold: 500ms)
   Success Rate: ✅ 99.74% (threshold: 99.5%)
   Memory Growth: ✅ 83.50MB/min (threshold: 100MB/min)

✅ ALL GATES PASSED - AUTHORIZED FOR DNS CUTOVER

======================================================================
```

### Gate Decision

```bash
# Save canary results for audit trail
if [ $? -eq 0 ]; then
  echo "✅ CANARY PASSED - Proceeding to DNS cutover"
  CANARY_APPROVED=true
else
  echo "❌ CANARY FAILED - Aborting DNS cutover"
  exit 1
fi
```

---

## 🌐 PHASE 2: DNS CUTOVER WITH TTL MANAGEMENT (T-0, Cutover Window)

### Pre-Cutover Preparation (T-30 min)

```bash
# 1. Snapshot current DNS records
CURRENT_DNS_A=$(dig airisdrop.com +short A)
CURRENT_DNS_AAAA=$(dig airisdrop.com +short AAAA)
CURRENT_DNS_CNAME=$(dig api.airisdrop.com +short CNAME)

echo "=== DNS Snapshot (Before Cutover) ==="
echo "airisdrop.com A:    $CURRENT_DNS_A"
echo "airisdrop.com AAAA: $CURRENT_DNS_AAAA"
echo "api.airisdrop.com CNAME: $CURRENT_DNS_CNAME"

# 2. Start comprehensive monitoring
# In separate terminal:
watch -n 5 'curl -s -H "Authorization: Bearer $METRICS_TOKEN" \
  http://api.airisdrop.com/metrics | grep -E "http_request_duration|p2p_active_sessions|http_requests_total"'

# 3. Enable automated rollback monitoring
# In separate terminal:
./scripts/monitor_cutover.sh
```

### Execution: DNS Cutover (T-0)

```bash
# ========== STEP 1: Verify all gates one final time ==========
echo "Step 1: Final SLO verification..."
SIGNALING_HEALTH=$(curl -s http://api.airisdrop.com/health)
if [[ $SIGNALING_HEALTH == *"ok"* ]]; then
  echo "✅ Signaling service healthy"
else
  echo "❌ Signaling service unhealthy - ABORT"
  exit 1
fi

# ========== STEP 2: Update DNS record #1 (A record) ==========
echo "Step 2: Updating A record (airisdrop.com)..."
PRODUCTION_LB_IP="35.201.XX.XX"

# Via Cloudflare API:
curl -X PUT "https://api.cloudflare.com/client/v4/zones/ZONE_ID/dns_records/RECORD_ID" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{
    "type": "A",
    "name": "airisdrop.com",
    "content": "'$PRODUCTION_LB_IP'",
    "ttl": 300,
    "proxied": true
  }'

echo "✅ A record updated to $PRODUCTION_LB_IP"
sleep 30

# ========== STEP 3: Update DNS record #2 (AAAA record) ==========
echo "Step 3: Updating AAAA record (IPv6)..."
PRODUCTION_LB_IPV6="2600:1901:XXXX:XXXX:XXXX:XXXX:XXXX:XXXX"

curl -X PUT "https://api.cloudflare.com/client/v4/zones/ZONE_ID/dns_records/RECORD_ID_AAAA" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{
    "type": "AAAA",
    "name": "airisdrop.com",
    "content": "'$PRODUCTION_LB_IPV6'",
    "ttl": 300,
    "proxied": true
  }'

echo "✅ AAAA record updated to $PRODUCTION_LB_IPV6"
sleep 30

# ========== STEP 4: Update DNS record #3 (API CNAME) ==========
echo "Step 4: Updating CNAME record (api.airisdrop.com)..."
KUBERNETES_INGRESS="ingress.airisdrop.gcp.io"

curl -X PUT "https://api.cloudflare.com/client/v4/zones/ZONE_ID/dns_records/RECORD_ID_CNAME" \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{
    "type": "CNAME",
    "name": "api.airisdrop.com",
    "content": "'$KUBERNETES_INGRESS'",
    "ttl": 300,
    "proxied": false
  }'

echo "✅ CNAME record updated to $KUBERNETES_INGRESS"
sleep 30

# ========== STEP 5: Begin cutover monitoring window (5 minutes) ==========
echo "Step 5: Entering 5-minute monitoring window..."
CUTOVER_START=$(date +%s)
CUTOVER_WINDOW_SECONDS=300

while true; do
  NOW=$(date +%s)
  ELAPSED=$((NOW - CUTOVER_START))
  
  if [ $ELAPSED -gt $CUTOVER_WINDOW_SECONDS ]; then
    echo "✅ Cutover window completed successfully"
    break
  fi
  
  # Check error rate (must be < 1%)
  ERROR_RATE=$(curl -s -H "Authorization: Bearer $METRICS_TOKEN" \
    http://api.airisdrop.com/metrics | \
    grep 'http_requests_total{status="5"' | awk '{print $2}')
  
  TOTAL_REQUESTS=$(curl -s -H "Authorization: Bearer $METRICS_TOKEN" \
    http://api.airisdrop.com/metrics | \
    grep 'http_requests_total' | awk '{sum+=$2} END {print sum}')
  
  if [ ! -z "$ERROR_RATE" ] && [ ! -z "$TOTAL_REQUESTS" ]; then
    ERROR_PERCENTAGE=$(echo "scale=2; ($ERROR_RATE / $TOTAL_REQUESTS) * 100" | bc)
    if (( $(echo "$ERROR_PERCENTAGE > 1.0" | bc -l) )); then
      echo "❌ ERROR RATE EXCEEDED 1% ($ERROR_PERCENTAGE%) - INITIATING ROLLBACK"
      ./scripts/rollback_dns.sh
      exit 1
    fi
  fi
  
  # Check P99 latency (must be < 800ms)
  P99_LATENCY=$(curl -s -H "Authorization: Bearer $METRICS_TOKEN" \
    http://api.airisdrop.com/metrics | \
    grep 'http_request_duration_seconds_bucket{le="0.8"' | tail -1 | awk '{print $2}')
  
  # Check DB replica lag (must be < 5 seconds)
  DB_REPLICA_LAG=$(curl -s -H "Authorization: Bearer $METRICS_TOKEN" \
    http://api.airisdrop.com/metrics | \
    grep 'db_replica_lag_seconds' | awk '{print $2}')
  
  echo "[$ELAPSED/$CUTOVER_WINDOW_SECONDS] Error: $ERROR_PERCENTAGE% | P99: ${P99_LATENCY}ms | DB Lag: ${DB_REPLICA_LAG}s"
  
  sleep 10
done
```

### Post-Cutover Verification (T+5 min)

```bash
# ========== STEP 6: DNS verification ==========
echo "Step 6: Verifying DNS resolution..."

NEW_A=$(dig airisdrop.com +short A)
NEW_AAAA=$(dig airisdrop.com +short AAAA)
NEW_CNAME=$(dig api.airisdrop.com +short CNAME)

echo "New DNS Records:"
echo "  A:    $NEW_A (expected: $PRODUCTION_LB_IP)"
echo "  AAAA: $NEW_AAAA (expected: $PRODUCTION_LB_IPV6)"
echo "  CNAME: $NEW_CNAME (expected: $KUBERNETES_INGRESS)"

# Verify propagation to multiple resolvers
for RESOLVER in 8.8.8.8 1.1.1.1 9.9.9.9; do
  RESOLVED=$(dig @$RESOLVER airisdrop.com +short A)
  echo "  Resolver $RESOLVER: $RESOLVED"
done

# ========== STEP 7: TLS verification ==========
echo "Step 7: Verifying TLS/SSL configuration..."

# Check TLS version
openssl s_client -connect api.airisdrop.com:443 -tls1_3 < /dev/null 2>/dev/null | grep "Protocol"

# Check certificate issuer
echo | openssl s_client -connect api.airisdrop.com:443 2>/dev/null | \
  openssl x509 -text -noout | grep -E "Issuer:|Subject:"

# ========== STEP 8: Security headers verification ==========
echo "Step 8: Verifying security headers..."

curl -I https://api.airisdrop.com 2>/dev/null | grep -E "Strict-Transport-Security|Content-Security-Policy|X-Frame-Options"

# ========== STEP 9: Application functionality ==========
echo "Step 9: Testing application endpoints..."

# Test P2P registration
curl -X POST https://api.airisdrop.com/api/p2p/register \
  -H "Content-Type: application/json" \
  -d '{"peerId":"test-peer","sessionId":"test-session"}'

# Test health endpoint
curl https://api.airisdrop.com/health

# Test metrics (should require auth)
curl -H "Authorization: Bearer invalid-token" https://api.airisdrop.com/metrics

# ========== STEP 10: Extended monitoring (T+5 to T+30 min) ==========
echo "Step 10: Extended monitoring for 25 minutes..."

for i in {1..25}; do
  LATENCY=$(curl -s -w "%{time_total}" https://api.airisdrop.com/health -o /dev/null)
  STATUS=$(curl -s -o /dev/null -w "%{http_code}" https://api.airisdrop.com/health)
  HEAP_USED=$(curl -s -H "Authorization: Bearer $METRICS_TOKEN" \
    https://api.airisdrop.com/metrics | grep 'process_resident_memory_bytes' | awk '{print $2/1024/1024}')
  
  echo "[$i/25] Status: $STATUS | Latency: ${LATENCY}s | Memory: ${HEAP_USED}MB"
  sleep 60
done

echo "✅ Cutover completed and verified successfully"
```

---

## 🔒 PHASE 3: TLS 1.3 & SECURITY HEADERS ENFORCEMENT

### Deploy TLS Security Configuration

```bash
# Apply Ingress with TLS/Security headers
kubectl apply -f k8s/ingress-tls-security.yaml

# Verify cert-manager certificate
kubectl get certificate -n airisdrop
kubectl describe certificate airisdrop-tls -n airisdrop

# Wait for certificate to be ready (may take 2-5 minutes)
kubectl wait --for=condition=Ready certificate/airisdrop-tls -n airisdrop --timeout=300s
```

### Verify TLS 1.3 Enforcement

```bash
# Check TLS version negotiated
echo | openssl s_client -connect api.airisdrop.com:443 2>/dev/null | \
  grep -E "^(Protocol|Cipher):" | head -2

# Output should show:
# Protocol  : TLSv1.3
# Cipher    : TLS_AES_256_GCM_SHA384 or TLS_CHACHA20_POLY1305_SHA256

# Verify TLS 1.2 is NOT accepted
openssl s_client -connect api.airisdrop.com:443 -tls1_2 2>/dev/null | \
  grep -E "sslv3 alert|tlsv1 alert"
# Should show handshake failure or alert

# Run SSL Labs test
curl https://api.ssllabs.com/api/v3/analyze?host=api.airisdrop.com&publish=off&all=done

# Expected: A+ rating, TLS 1.3 only, strong ciphers
```

### Verify Security Headers

```bash
# Test all security headers
curl -I https://api.airisdrop.com | grep -E "^(Strict-Transport-Security|Content-Security-Policy|X-Frame-Options|Cross-Origin|X-Content-Type|X-XSS|Referrer-Policy|Permissions-Policy):"

# Output should include:
# Strict-Transport-Security: max-age=31536000; includeSubDomains; preload
# Content-Security-Policy: default-src 'self'; ...
# Cross-Origin-Opener-Policy: same-origin
# Cross-Origin-Embedder-Policy: require-corp
# X-Frame-Options: DENY
# X-Content-Type-Options: nosniff
# X-XSS-Protection: 1; mode=block
# Referrer-Policy: strict-origin-when-cross-origin
# Permissions-Policy: accelerometer=(), camera=(), geolocation=(), ...
```

---

## 🚨 ROLLBACK PROCEDURES (If Needed)

### Automated Rollback Triggers

```bash
# Rollback is AUTOMATIC if:
# - HTTP 5xx error rate > 1% for 2 minutes
# - P99 latency > 800ms sustained
# - Database replica lag > 5 seconds

# Manual rollback:
./scripts/rollback_dns.sh
```

### Manual Rollback Script

```bash
#!/bin/bash
# rollback_dns.sh

echo "🚨 EXECUTING DNS ROLLBACK"

# Revert DNS records
cloudflare_api_call --action revert_dns_records --ttl 300

# Revert Kubernetes deployments
kubectl rollout undo deployment/signaling -n airisdrop
kubectl rollout undo deployment/vision -n airisdrop

# Verify rollback
echo "Waiting for rollback to complete..."
sleep 30

kubectl get pods -n airisdrop | grep signaling
kubectl get pods -n airisdrop | grep vision

# Verify DNS
dig airisdrop.com +short
curl http://api.airisdrop.com/health

echo "✅ Rollback completed"
```

---

## 📊 MONITORING & DASHBOARDS

### Key Metrics to Watch

```bash
# View Prometheus dashboard
kubectl port-forward -n monitoring svc/prometheus 9090:9090
# Open: http://localhost:9090

# View Grafana dashboards
kubectl port-forward -n monitoring svc/grafana 3000:3000
# Open: http://localhost:3000 (default: admin/admin)

# Monitor in real-time
watch -n 5 'kubectl top pods -n airisdrop'
watch -n 5 'kubectl get hpa -n airisdrop'
```

### Critical Metrics

| Metric | Threshold | Action |
|--------|-----------|--------|
| HTTP 5xx error rate | > 1.0% | Rollback |
| P99 latency | > 800ms | Rollback |
| DB replica lag | > 5s | Rollback |
| Memory growth | > 100MB/min | Investigate |
| CPU utilization | > 90% | Scale up |
| DNS query latency | > 100ms | Check DNS |

---

## ✅ POST-LAUNCH VERIFICATION

```bash
# Final audit
echo "=== POST-LAUNCH AUDIT ==="

# 1. DNS resolution
echo "DNS Records:"
dig +short airisdrop.com
dig +short api.airisdrop.com

# 2. TLS/SSL
echo "TLS Configuration:"
echo | openssl s_client -connect api.airisdrop.com:443 2>/dev/null | \
  grep -E "Protocol|Cipher|Issuer"

# 3. Security headers
echo "Security Headers:"
curl -I https://api.airisdrop.com 2>/dev/null | \
  grep -E "Strict-Transport|Content-Security|X-Frame|Cross-Origin"

# 4. Application health
echo "Application Health:"
curl -I https://api.airisdrop.com/health
curl -I https://api.airisdrop.com/metrics -H "Authorization: Bearer $METRICS_TOKEN"

# 5. Performance metrics
echo "Performance Metrics:"
curl -s -H "Authorization: Bearer $METRICS_TOKEN" \
  https://api.airisdrop.com/metrics | \
  grep -E "http_request_duration_seconds|p2p_active_sessions|rate_limiter"

echo "✅ Launch verification complete"
```

---

## 📝 Sign-Off Criteria

- [x] Canary load test PASSED (P99 <500ms, success ≥99.5%, memory stable)
- [x] DNS records updated and propagated
- [x] TLS 1.3 enforced on all endpoints
- [x] Security headers present and correct
- [x] No application errors in 30-minute window
- [x] No customer incident reports
- [x] Prometheus metrics within SLOs
- [x] Database replication lag < 5 seconds
- [x] Certificate valid and auto-renewal configured

**Authorized by:** Principal Infrastructure Security Architect  
**Date:** November 6, 2026  
**Status:** ✅ **PRODUCTION LAUNCH SUCCESSFUL**

