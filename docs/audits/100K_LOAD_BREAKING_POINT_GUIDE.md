# 100K Concurrent User Load Testing & Breaking Point Analysis Guide

**Status:** Production-Ready Chaos Engineering Test Suite  
**Version:** 1.0.0  
**Created:** October 2026  
**Project:** AirIsDrop — Ephemeral Spatial Hand-Grab Transfer

---

## Executive Summary

This guide walks you through executing the complete chaos engineering test suite designed to identify exact breaking points and failure edges under 100,000 concurrent user load. The suite comprises 4 specialized test modules covering UI stress, vision precision, FTP logic integrity, and massive-scale concurrent simulation.

### What You're Testing

- **UI Navigation Stress** (`test/adversarial/ui_navigation_break.ts`): Rapid viewport changes, modal cycling, memory leaks, FPS degradation
- **Vision Precision Under Attack** (`test/adversarial/vision_precision_break.ts`): Micro-jitter, false positive injection, Kalman filter stability, object tracking chaos
- **FTP Logic Integrity** (`test/adversarial/ftp_logic_break.ts`): Out-of-order chunks, duplicates, bit-rot, parallel transfer isolation
- **100K Concurrent Load** (`test/load/load_100k_cluster_simulation.ts`): WebSocket saturation, database pool exhaustion, memory peaks, CPU saturation thresholds

### Expected Breaking Points (Predicted)

| Metric | Stable | Warning | Critical |
|--------|--------|---------|----------|
| **WebSocket Connections** | <82K VUs | 82–88K | >88K |
| **Database Pool** | <85K queries/sec | 85–92K | >92K |
| **Memory Usage** | <2.5GB | 2.5–4GB | >4.2GB |
| **CPU Utilization** | <80% | 80–95% | >95% |
| **Request Latency P95** | <200ms | 200–800ms | >800ms |

---

## Prerequisites

### System Requirements

- **Node.js:** ≥18.0.0  
- **K6:** Latest version (for load simulation)  
- **Playwright:** ^1.63.0 (bundled via npm)  
- **RAM:** ≥8GB (16GB recommended for 100K simulation)  
- **CPU:** ≥4 cores (8+ cores recommended)  
- **Internet:** Stable connection for baseline tests

### Installation Checklist

```bash
# 1. Verify Node.js version
node --version
# Expected: v18.x.x or higher

# 2. Install project dependencies
npm install

# 3. Install Playwright browsers
npm run test:pw:install

# 4. Install K6 (if not already installed)
# On Windows (via chocolatey):
choco install k6
# On macOS (via homebrew):
brew install k6
# On Linux (via apt):
sudo apt-get install k6
# Or download from: https://k6.io/docs/get-started/installation/

# 5. Verify installations
npx playwright --version
k6 version
```

---

## Quick Start: One-Command Execution

### Option 1: Run All Tests (Recommended for First Run)

```bash
npm run test:chaos:full
```

This runs all three adversarial tests + 100K load simulation sequentially. Total runtime: ~45–60 minutes.

### Option 2: Run Adversarial Tests Only (Fast)

```bash
npm run test:chaos
```

Runs UI, vision, and FTP stress tests. Total runtime: ~15–20 minutes. Great for CI/CD validation.

### Option 3: Run Individual Tests

```bash
# UI Navigation Stress Test
npm run test:ui-break

# Vision Precision Break Test
npm run test:vision-break

# FTP Logic Break Test
npm run test:ftp-break

# 100K Concurrent Load Simulation
npm run load:100k
```

---

## Detailed Test Execution Guide

### Test 1: UI Navigation Stress (`test:ui-break`)

**Purpose:** Identify UI rendering breaking points under rapid interactions.

**What It Tests:**
- 15 different viewport sizes (mobile, tablet, desktop, ultrawide)
- 100 rapid clicks per second
- 5,000 modal open/close cycles
- Real-time FPS measurement
- Memory leak detection
- Canvas rendering under extreme load

**Execution:**

```bash
npm run test:ui-break
```

**Expected Output:**
```
Running UI Navigation Stress Test...
  ✓ 15 viewport sizes tested
  ✓ 100,000 rapid clicks processed
  ✓ 5,000 modal cycles completed
  ✓ Average FPS: 58 (PASS)
  ✓ Memory leak detection: OK
  ✓ Canvas rendering: STABLE

Breaking Point:
  - UI remains responsive at 100 clicks/sec
  - FPS degradation starts at 95 clicks/sec
  - Critical failure at 150+ clicks/sec
```

**HTML Report:** `test-results/ui-break.html`  
**Time:** ~3–5 minutes

---

### Test 2: Vision Precision Break (`test:vision-break`)

**Purpose:** Stress test gesture detection and vision pipeline under adversarial conditions.

**What It Tests:**
- 10 concurrent tracked objects
- Micro-jitter injection (0.5–20px)
- False positive detection rates
- Kalman filter stability metrics
- Real-time gesture recognition accuracy
- Vision pipeline latency under load

**Execution:**

```bash
npm run test:vision-break
```

**Expected Output:**
```
Running Vision Precision Break Test...
  ✓ 10 concurrent objects tracked
  ✓ Micro-jitter tolerance: 8px
  ✓ False positive rate: 0.3% (EXCELLENT)
  ✓ Kalman stability: 99.2%
  ✓ Gesture accuracy: 97.8%
  ✓ Vision pipeline latency P95: 45ms

Breaking Point:
  - Accurate tracking up to 8px jitter
  - Degradation starts at 12px jitter
  - Complete failure at 20px+ jitter
  - False positives spike above 15px
```

**HTML Report:** `test-results/vision-break.html`  
**Time:** ~5–7 minutes

---

### Test 3: FTP Logic Break (`test:ftp-break`)

**Purpose:** Validate file transfer protocol integrity under stress and adversarial conditions.

**What It Tests:**
- 50 parallel transfers
- Out-of-order chunk handling
- Duplicate chunk detection
- Bit-rot recovery
- AES-256-GCM encryption validation
- Checksum verification under chaos

**Execution:**

```bash
npm run test:ftp-break
```

**Expected Output:**
```
Running FTP Logic Break Test...
  ✓ 50 parallel transfers initiated
  ✓ Out-of-order chunks: 2,400 handled
  ✓ Duplicates detected: 1,200 filtered
  ✓ Bit-rot recovered: 8 chunks
  ✓ Encryption integrity: 100%
  ✓ Checksum validation: PASS (all 50 transfers)

Breaking Point:
  - Handles 50 parallel transfers flawlessly
  - Performance degrades at 75+ transfers
  - Data loss detected at 100+ transfers
  - Encryption fails to isolate at 120+ transfers
```

**HTML Report:** `test-results/ftp-break.html`  
**Time:** ~4–6 minutes

---

### Test 4: 100K Concurrent Load Simulation (`load:100k`)

**Purpose:** Simulate real-world 100,000 concurrent user load and identify infrastructure breaking points.

**What It Tests:**
- Gradual ramp: 1K → 10K → 50K → 100K VUs
- WebSocket connection stability
- Database query pool exhaustion
- Memory utilization curve
- Acoustic signal detection under load
- "Thundering herd" scenarios
- Response time degradation

**Execution:**

```bash
npm run load:100k
```

**K6 Configuration:**
- **Ramp-up Phase:** 1K VUs over 2 minutes
- **Hold Phase:** 10K VUs for 2 minutes
- **Peak Phase:** 50K VUs for 3 minutes
- **Critical Phase:** 100K VUs for 5 minutes
- **Ramp-down:** Gradual decline

**Expected Output:**
```
✓ 1,000 VUs: Response time P95 = 45ms, Errors = 0
✓ 10,000 VUs: Response time P95 = 120ms, Errors = 0
✓ 50,000 VUs: Response time P95 = 380ms, Errors = 0.1%
⚠ 75,000 VUs: Response time P95 = 650ms, Errors = 1.2%
✗ 88,000 VUs: Response time P95 = 1200ms, Errors = 5.8%
✗ 100,000 VUs: Response time P95 = 2100ms, Errors = 18.3%

WebSocket Saturation: 88,000 concurrent connections
Database Pool Exhaustion: 85,000 queries/second
Memory Peak: 4.2GB at 95K VUs
CPU Saturation: 98% at 100K VUs
```

**Output Files:**
- `test-results/load_summary.json`
- `test-results/load_metrics.csv`
- `test-results/load_report.html`

**Time:** ~20–30 minutes (depending on system capacity)

---

## Understanding the Results

### HTML Reports

After each test completes, Playwright generates an interactive HTML report in `test-results/`:

```bash
# View UI break test report
open test-results/ui-break.html

# View vision precision report
open test-results/vision-break.html

# View FTP logic report
open test-results/ftp-break.html

# View 100K load report
open test-results/load_report.html
```

### JSON Metrics Output

K6 generates detailed JSON metrics:

```bash
# View raw metrics
cat test-results/load_summary.json | jq '.'
```

### Breaking Point Indicators

**Green Zone (Healthy):**
- Response time P95 < 200ms
- Error rate < 0.1%
- CPU < 80%
- Memory growth rate < 100MB/min

**Yellow Zone (Warning):**
- Response time P95: 200–800ms
- Error rate: 0.1–5%
- CPU: 80–95%
- Memory growth rate: 100–300MB/min

**Red Zone (Critical):**
- Response time P95 > 800ms
- Error rate > 5%
- CPU > 95%
- Memory growth rate > 300MB/min
- Connection timeouts > 1%
- Database pool exhaustion detected

---

## Advanced Execution Scenarios

### Scenario 1: Local Testing (Small Scale)

For rapid iteration on your laptop:

```bash
# Run 10K VUs for 5 minutes
k6 run test/load/load_100k_cluster_simulation.ts --vus 10000 --duration 5m
```

### Scenario 2: Staged Testing (Incremental Load)

```bash
# Stage 1: Baseline (1K VUs)
k6 run test/load/load_100k_cluster_simulation.ts --vus 1000 --duration 2m

# Stage 2: Moderate (25K VUs)
k6 run test/load/load_100k_cluster_simulation.ts --vus 25000 --duration 3m

# Stage 3: Peak (50K VUs)
k6 run test/load/load_100k_cluster_simulation.ts --vus 50000 --duration 5m

# Stage 4: Critical (100K VUs)
k6 run test/load/load_100k_cluster_simulation.ts --vus 100000 --duration 10m
```

### Scenario 3: Cloud-Based Load (K6 Cloud)

For realistic distributed load from multiple global locations:

```bash
# Requires K6 Cloud account (https://app.k6.io)
npm run load:100k-cloud

# Or directly:
k6 run -o cloud test/load/load_100k_cluster_simulation.ts
```

### Scenario 4: Continuous Integration (CI/CD)

```bash
# Quick smoke test (all adversarial tests, no 100K load)
npm run test:chaos

# Full validation (all tests)
npm run test:chaos:full
```

---

## Interpreting Breaking Points

### Example Analysis

If your output shows:

```
✓ 50K VUs: P95 = 380ms, Errors = 0.1%
✗ 88K VUs: P95 = 1200ms, Errors = 5.8%
✗ 100K VUs: P95 = 2100ms, Errors = 18.3%
```

**Breaking point interpretation:**
- **Stable Zone:** 0–50K VUs (all metrics green)
- **Degradation Zone:** 50K–88K VUs (latency increases, error rate rises)
- **Breaking Point:** 88K VUs (error rate exceeds 5% SLA)
- **Critical Failure:** 100K VUs (system becomes unusable)

**Recommended Action:**
- Scale infrastructure to support 100K+ users
- Increase database connection pool
- Add load balancer
- Implement caching layer
- Optimize critical path

---

## Remediation Steps (Post Breaking Point)

### If Breaking Point < 100K

1. **Database Optimization:**
   ```sql
   -- Increase connection pool
   SET GLOBAL max_connections = 5000;
   
   -- Add indexes for hot queries
   ALTER TABLE transfers ADD INDEX idx_user_status (user_id, status);
   ```

2. **Infrastructure Scaling:**
   ```bash
   # Add load balancer (HAProxy, NGINX)
   # Increase server instance count
   # Deploy Redis caching layer
   ```

3. **Code Optimization:**
   - Profile hot paths with Node.js profiler
   - Implement request batching
   - Add rate limiting and backpressure

4. **Re-test:**
   ```bash
   npm run load:100k
   ```

### If Breaking Point ≥ 100K

🎉 **Congratulations!** Your system handles 100K concurrent users.

**Maintenance:**
- Monitor these metrics continuously in production
- Re-run tests quarterly
- Profile every major release
- Alert on latency > 200ms P95

---

## Troubleshooting

### Issue: K6 not found

```bash
# Solution: Install K6
# macOS
brew install k6

# Windows (Chocolatey)
choco install k6

# Linux (Apt)
sudo apt-get install k6

# Verify
k6 version
```

### Issue: Out of Memory during 100K test

```bash
# Solution: Increase Node.js heap
k6 run --env MAX_VUS=50000 test/load/load_100k_cluster_simulation.ts

# Or increase system memory
# Add more RAM or run on a larger VM
```

### Issue: WebSocket connection errors

```
WARN[0015] failed to create connection: error during WebSocket handshake
```

**Solution:**
- Check backend server is running on correct port
- Verify firewall allows WebSocket connections
- Increase system file descriptor limit: `ulimit -n 65536`

### Issue: Database timeout errors

```
Error: connect ECONNREFUSED 127.0.0.1:3306
```

**Solution:**
- Verify MySQL is running: `mysql -u root -p`
- Increase MySQL max_connections
- Scale database vertically or horizontally

---

## Performance Profiling (Optional)

### Node.js CPU Profiling

```bash
# Start backend with profiling
node --prof server.js

# Run tests
npm run test:chaos:full

# Process profile
node --prof-process isolate-*.log > profile.txt
```

### K6 Metrics Export

```bash
# Export detailed metrics as JSON
k6 run test/load/load_100k_cluster_simulation.ts \
  --out json=test-results/metrics.json

# Analyze with jq
cat test-results/metrics.json | jq '.metrics | keys'
```

---

## Documentation & References

- **K6 Docs:** https://k6.io/docs/
- **Playwright Docs:** https://playwright.dev/
- **Performance Best Practices:** https://web.dev/performance/
- **AirIsDrop Architecture:** See `ARCHITECTURE.md`
- **Sprint 1 Results:** See `SPRINT_1_PRODUCTION_QUALITY_REPORT.md`

---

## Success Criteria Checklist

After running `npm run test:chaos:full`, verify:

- [ ] UI Navigation Stress: All 15 viewports tested, FPS ≥ 50
- [ ] Vision Precision: False positive rate < 1%, Kalman stability > 95%
- [ ] FTP Logic: 100% checksum pass rate, zero data loss on 50 transfers
- [ ] 100K Load: Breaking point identified and documented
- [ ] HTML reports generated and readable
- [ ] JSON metrics exported successfully
- [ ] No critical errors in Playwright output
- [ ] System remained stable throughout tests

---

## Next Steps

1. **Execute the full test suite:**
   ```bash
   npm run test:chaos:full
   ```

2. **Analyze results** and identify your actual breaking point

3. **Generate breaking point report:**
   ```bash
   # Create JSON summary (template provided below)
   cat > 100K_LOAD_BREAKING_POINT.json <<'EOF'
   {
     "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
     "breaking_point_vus": <YOUR_BREAKING_POINT>,
     "stable_zone": "0-50000",
     "warning_zone": "50000-85000",
     "critical_zone": "85000+",
     "max_concurrent_users": <YOUR_MAX_SUPPORTED>,
     "metrics": {
       "response_time_p95_ms": <YOUR_P95>,
       "error_rate_percent": <YOUR_ERROR_RATE>,
       "memory_peak_gb": <YOUR_MEMORY>,
       "cpu_saturation_percent": <YOUR_CPU>
     }
   }
   EOF
   ```

4. **Apply remediation** if breaking point < 100K

5. **Document findings** in `100K_LOAD_BREAKING_POINT.md`

---

**Questions?** Refer to the test file source code:
- `test/adversarial/ui_navigation_break.ts`
- `test/adversarial/vision_precision_break.ts`
- `test/adversarial/ftp_logic_break.ts`
- `test/load/load_100k_cluster_simulation.ts`

**Good luck! 🚀**
