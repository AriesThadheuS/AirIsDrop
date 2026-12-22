# Render Manual Redeploy & Phase 4 Gate Checklist

**Status:** ✅ Firebase live | ⏳ Render manual redeploy ready  
**Commit:** `2a1126fc` (latest with benchmark audit + Phase 4 backlog)  
**Deadline:** This week (after 24 h production stability window)

---

## SECTION A: Render Manual Redeploy (Immediate)

### Pre-Redeploy Checklist (5 min)

**Local verification (already done):**
- ✅ `node --check` on all server files
- ✅ `npm run test:qa` = 31/31 passing
- ✅ `deadfall` = 76/0 CULPRIT
- ✅ No new secrets in diff
- ✅ Commit `09e81450` is Firebase baseline (what's currently live on `airisdrop.web.app`)

**GitHub verification:**
- [ ] All CI workflows passing on `main`
- [ ] No new errors introduced since `09e81450`
- [ ] Latest commit: `2a1126fc` (benchmark audit) is safe to include

### Render Dashboard Steps (5 min)

1. **Log in:** https://dashboard.render.com
2. **Navigate:** Services → `srv-db9m48om7kps73dtcb8g` (AirIsDrop backend)
3. **Click:** "Manual Deploy" button
4. **Select commit:** Leave blank to auto-deploy latest `main` → `2a1126fc`
5. **Wait:** 3–5 min for build + deployment
6. **Monitor:** Live logs (should see `[db.js] Database connection pool initialized`)

### Immediate Post-Redeploy Checks (1 min)

```bash
# 1. HTTP healthcheck
curl -I https://airisdrop-1.onrender.com/api/health
# Expected: HTTP/2 200

# 2. Database connectivity
curl https://airisdrop-1.onrender.com/api/health | jq .database
# Expected: "connected"

# 3. Check Render logs for errors
# Dashboard → Logs → search "ERROR", "FATAL", "unhandled"
# Expected: none (or expected warnings like "🚀 Server listening")
```

**If any check fails:** See **Rollback Plan** below

---

## SECTION B: 24-Hour Production Monitoring

### Critical Signals (Watch Every Hour)

**Error Rate:**
```
Metric: HTTP 5xx responses per minute
Threshold: > 1% of traffic (should be < 0.1%)
If triggered: 
  - Check Render logs for [Payment], [deleteAccount], [BiometricDelete]
  - Run npm run test:qa on staging
  - Check database pool saturation (Aiven console)
```

**Database Stability:**
```
Metric: MySQL connection pool usage
Threshold: > 180/200 connections (should stay < 100)
If triggered:
  - Query Aiven slow log (>1 s queries)
  - Check for session leaks in authController
  - Scale pool if spike is persistent (Phase 4 optimization)
```

**Payment Webhook Health:**
```
Metric: Webhook 4xx/5xx responses per 100 events
Threshold: > 5% failure (should be ~0%)
If triggered:
  - Check webhook signature validation logs
  - Verify Razorpay/Stripe endpoint reachability
  - Re-test payment flow end-to-end
```

**Latency (Backend Response Time):**
```
Metric: P99 latency (all endpoints)
Threshold: > 5 s (should be < 2 s)
If triggered:
  - Profile biometric matching (usually slowest path)
  - Check Aiven slow query log
  - Monitor until resolved
```

### Log Queries for Monitoring

**Render logs search patterns:**

```
# Errors
ERROR | FAIL | 500 | unhandled | FATAL | SIGTERM | timeout

# Payment flow
[Payment] verified | [Payment] failed | webhook | Razorpay | Stripe

# GDPR / deletions
[deleteAccount] | [BiometricDelete] | Biometric data deleted

# Database
[db.js] | MySQL | pool | connection | exhausted | INTERVAL

# Biometric
[UserBiometric] | [TransferAPI] GRAB | Similarity

# Session
[SessionExpiry] | Cleanup | purge
```

### Automated Health Script (Optional)

```bash
#!/bin/bash
# monitor.sh — Run every 30 min during 24 h window

BACKEND="https://airisdrop-1.onrender.com"
FRONTEND="https://airisdrop.web.app"

# Health check
HEALTH=$(curl -s $BACKEND/api/health)
DB_STATUS=$(echo $HEALTH | jq -r .database)

if [ "$DB_STATUS" != "connected" ]; then
  echo "ALERT: Database disconnected"
  # Notify on-call engineer
  exit 1
fi

# Latency check (should be < 500 ms)
LATENCY=$(curl -s -o /dev/null -w "%{time_total}" $BACKEND/api/health)
if (( $(echo "$LATENCY > 0.5" | bc -l) )); then
  echo "ALERT: High latency: ${LATENCY}s"
fi

echo "✓ Health check passed at $(date)"
```

**Run via:**
```bash
watch -n 300 ./monitor.sh  # Every 5 min
```

---

## SECTION C: Phase 4 Gate — Sign-Off Criteria

### Pre-Phase 4 Kickoff (Day 2 Morning)

**Render backend stability:**
- [ ] 24 h monitoring window complete (zero critical alerts)
- [ ] Error rate < 0.1% (< 1 error per 1000 requests)
- [ ] DB connection pool peak < 150/200 connections
- [ ] P99 latency < 2 s for all endpoints
- [ ] Zero unhandled rejection errors in logs

**Code state:**
- [ ] Latest commit `2a1126fc` stable + no rollback needed
- [ ] `npm run test:qa` still 31/31 passing
- [ ] `deadfall` still 76/0 CULPRIT
- [ ] No new P0 security findings

**Documentation ready:**
- [ ] `docs/BENCHMARK_CROSS_CHECK_AUDIT.md` reviewed
- [ ] `docs/PHASE_4_BACKLOG_P0_HOTFIXES.md` prioritized
- [ ] `docs/PHASE_3_DEPLOYMENT_CHECKLIST.md` archived for reference
- [ ] Team acknowledged Phase 4 P0-A1–A5 blocking fixes

### Phase 4 Kickoff Tasks (Day 2–3)

**Immediately:**
1. **Implement P0-A1–A5 fixes** (1–2 h)
   - Constant-time super-user + webhook checks
   - Unhandled rejection handler
   - Graceful SIGTERM/SIGINT shutdown
   - CSP wasm-unsafe-eval

2. **Test & merge** (30 min)
   ```bash
   # Create PR with all 5 fixes
   # Code review + test locally
   git add server/server.js server/routes/paymentRoutes.js server/config/helmet.js ...
   git commit -m "fix(P0): 5 security/reliability hotfixes — constant-time, shutdown, CSP"
   # Merge to main
   ```

3. **Render redeploy with fixes** (5 min)
   - Dashboard → Manual Deploy (latest `main` with P0-A1–A5)

4. **Verify & extend monitoring** (24 h)
   - Confirm zero unhandled rejections
   - Confirm graceful shutdown works (test via SIGTERM signal)
   - Monitor latency for timeout impact

**Later in Phase 4:**
- P1-A1–A5 fixes (webhook schema, TLS, S3 lifecycle, logging, retry queue)
- P2 items (metrics/alerting, PITR documentation, zero-downtime deploy strategy)

---

## SECTION D: Rollback Plan (If Critical Issue Detected)

### Firebase Hosting Rollback (< 2 min)

**If client-side error spike (console errors, broken pages):**

```bash
# Option 1: Use Firebase Console
# Firebase Console → Hosting → Deployments → restore previous

# Option 2: CLI rollback
firebase hosting:channel:deploy <previous-channel-name>
# (Firebase keeps last ~5 deployments)
```

**Expected impact:** Immediate; cache invalidated within 10 s

### Render Backend Rollback (5–10 min)

**If backend error spike (5xx rate > 5%, DB disconnected):**

1. **Dashboard:** Render → srv-db9m48om7kps73dtcb8g
2. **Manual Deploy:** Select commit `09e81450` (pre-audit baseline)
3. **Wait:** 3–5 min for build + redeploy
4. **Verify:** `curl https://airisdrop-1.onrender.com/api/health` → 200 OK

**Combined rollback time:** < 10 min  
**Data impact:** None (rollback is code only; DB untouched)

### Full Rollback (Both Firebase + Render)

```bash
# Step 1: Firebase (immediate)
firebase hosting:channel:deploy <previous>

# Step 2: Render (5 min)
# Dashboard → Manual Deploy commit 09e81450

# Step 3: Notify team
# Slack: "🚨 Rolled back to 09e81450. Investigating..."

# Step 4: Gather logs
# Render logs → export
# Check for errors, stack traces
# Fix locally + re-test + re-deploy

# Step 5: Root cause analysis
# Document in PR description before re-attempt
```

---

## SECTION E: Render Redeploy Checklist (Print & Post)

**Before Clicking Deploy:**
- [ ] Latest `main` = `2a1126fc`
- [ ] All GitHub Actions passing
- [ ] Local `npm run test:qa` = 31/31
- [ ] No new `.env` secrets in diff
- [ ] Team notified: "Render redeploy in progress"

**During Redeploy:**
- [ ] Watch Render dashboard build logs (should complete in 3–5 min)
- [ ] Check for build errors (npm install, Node syntax, etc.)
- [ ] No hanging or timeout errors

**Immediately Post-Deploy (1 min):**
- [ ] `curl https://airisdrop-1.onrender.com/api/health` → 200 OK
- [ ] `curl https://airisdrop-1.onrender.com/api/health | jq .database` → "connected"
- [ ] Check Render logs: no ERROR, FATAL, or unhandled messages in first 60 s

**First 24 Hours (Continuous):**
- [ ] Monitor error rate (should stay < 0.1%)
- [ ] Monitor latency (should stay < 2 s)
- [ ] Monitor DB pool (should stay < 150 connections)
- [ ] Check for payment webhook failures (< 5%)
- [ ] Check for biometric failures (< 5%)
- [ ] Check for GDPR deletion failures (< 5%)

**Pass Criteria (Day 2):**
- ✅ Error rate < 0.1%
- ✅ P99 latency < 2 s
- ✅ DB pool < 150/200
- ✅ Zero unhandled rejections
- ✅ Zero rollback necessary

**Gate Approval:** ✅ Ready for Phase 4 P0-A1–A5

---

## Final Checklist (Print & Complete)

| Task | Owner | Status | Time |
|------|-------|--------|------|
| Pre-redeploy local verification | DevOps | ☐ | 5 min |
| GitHub CI passing check | DevOps | ☐ | 2 min |
| Render manual deploy trigger | DevOps | ☐ | 1 min |
| Post-deploy HTTP check | QA/On-Call | ☐ | 1 min |
| Render logs review (first 60 s) | On-Call | ☐ | 5 min |
| 24 h monitoring setup | DevOps | ☐ | 10 min |
| 24 h monitoring window (automated) | On-Call | ☐ | 24 h |
| Day 2 stability assessment | Architecture | ☐ | 15 min |
| Phase 4 gate sign-off | Lead | ☐ | 5 min |

---

**Render Redeploy Status:** ✅ **READY** (commit `2a1126fc`, awaiting manual trigger)

**Expected Timeline:**
- Redeploy trigger: This week (Day 1)
- 24 h monitoring: Day 1 → Day 2
- Phase 4 gate decision: Day 2 morning
- Phase 4 P0-A1–A5 fixes: Day 2–3

**Next: Trigger Manual Deploy** ➜ See Render Dashboard above

---

*Render redeploy & phase gate complete | 2026-12-22 | Awaiting manual trigger ⏳*
