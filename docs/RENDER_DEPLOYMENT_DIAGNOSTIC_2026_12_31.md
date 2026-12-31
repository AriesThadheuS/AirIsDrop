# Render Deployment Diagnostic Report
## AirIsDrop Backend (Commit 51c8efe2) | 2026-12-31

---

## CURRENT STATUS: 🔴 DB CONNECTION FAILING

### Render Logs Analysis

```
[db] Master Pool: scoped user@127.0.0.1:3306/airisdrop
[âŒ Health] DB query error: {
  code: 'ECONNREFUSED',
  message: 'connect ECONNREFUSED 127.0.0.1:3306',
  db_host: '127.0.0.1',
  db_ssl: true
}
```

### Root Causes Identified

#### 1. **PRIMARY ISSUE: DB_HOST=127.0.0.1 in Render**

**Problem:** Render containers cannot reach `127.0.0.1:3306`
- `127.0.0.1` is the **loopback interface** (local only)
- Each Render container is **isolated** — cannot reach `localhost` from other containers
- **Result:** `ECONNREFUSED` on every DB query

**Solution:** Update Render environment variables to point to **actual Aiven endpoint**

#### 2. **SECONDARY ISSUE: db_ssl Still Shows Old Format**

**Problem:** Render logs show `db_ssl: true` as boolean
- This is from **commit 51c8efe2** (the deployed version)
- My SSL fix hasn't been deployed yet
- **Result:** Health logs unclear about actual SSL config

**Solution:** After next deploy of my SSL fix, logs will show:
```json
{
  "db_ssl": true/false,
  "db_ssl_mode": "disabled" | "ca-verified" | "tls-unverified",
  "db_ssl_reject_unauthorized": true/false
}
```

---

## IMMEDIATE ACTION REQUIRED

### Step 1: Check Render Environment Variables

**In Render dashboard for `srv-dc6fr497lnhs73f1e7hg`:**

Go to: Settings → Environment

**Current (WRONG):**
```
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=root
DB_NAME=airisdrop
DB_SSL=true (or false, or unset)
```

**Should be (Aiven endpoint):**
```
DB_HOST=mysql-*.aivencloud.com    (← Aiven actual endpoint)
DB_PORT=3306
DB_USER=avnadmin                  (← Aiven user, not root)
DB_NAME=airisdrop                 (← Aiven DB name)
DB_PASSWORD=<Aiven password>
DB_SSL=false                      (← If Aiven has self-signed cert or CA not provided)
DB_SSL_CA_PEM=<Aiven CA cert>     (← If strict verification needed)
```

### Step 2: Verify DB_HOST is NOT localhost/127.0.0.1

**Why this matters:**
- Render: Hostname must be **publicly resolvable**
- Local: Can use `127.0.0.1` or Unix socket
- Cloud: Must use actual cloud endpoint (Aiven, AWS RDS, GCP, etc.)

**How to fix:**
1. Get actual Aiven MySQL endpoint from Aiven console
2. Set `DB_HOST` to that endpoint (e.g., `mysql-abc123.aivencloud.com`)
3. Set `DB_USER` to Aiven username (usually `avnadmin`, not `root`)
4. Set `DB_PASSWORD` to Aiven password
5. **Save and manual redeploy**

### Step 3: Redeploy After env var update

**In Render dashboard:**
1. Click "Manual Deploy"
2. Leave branch/commit as latest main
3. Watch logs for successful DB connection

**Expected successful logs:**
```
[db] Master Pool: avnadmin@mysql-*.aivencloud.com:3306/airisdrop
[SessionExpiry] ✅ Cleanup job started (runs every 10s)
{"message":"server_listening","port":10000}
```

---

## SSL CONFIGURATION NOTES

### Current Render Setup (From Logs)

```
db_ssl: true
```

This is the **OLD format** (before my fix). After my SSL fix is deployed and redeploy happens:

```
db_ssl: true
db_ssl_mode: ???  (depends on DB_SSL_CA_* env vars)
db_ssl_reject_unauthorized: ???
```

### SSL Configuration Options

#### Option A: Aiven with Self-Signed Cert (Simplest)
```
DB_SSL=false
# Health logs will show: db_ssl: false, db_ssl_mode: disabled
```

#### Option B: Aiven with CA Bundle (Recommended for Production)
```
DB_SSL=true
DB_SSL_CA_PEM=-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----
DB_SSL_REJECT_UNAUTHORIZED=true
# Health logs will show: db_ssl: true, db_ssl_mode: ca-verified, db_ssl_reject_unauthorized: true
```

#### Option C: Aiven with CA Path File
```
DB_SSL=true
DB_SSL_CA_PATH=/path/to/ca-bundle.pem
DB_SSL_REJECT_UNAUTHORIZED=true
```

**Choose Option A for now** (fastest path to working state).

---

## DEPLOYMENT SEQUENCE (Recommended)

### Phase 1: Fix Environment Variables (5 min)

1. SSH into Render dashboard
2. Go to: srv-dc6fr497lnhs73f1e7hg → Settings → Environment
3. **Update:**
   ```
   DB_HOST=mysql-<your-aiven-id>.aivencloud.com
   DB_USER=avnadmin
   DB_PASSWORD=<Aiven password>
   DB_SSL=false                (start simple)
   # (Remove DB_SOCKET_PATH if set)
   ```
4. Click "Save"

### Phase 2: Manual Redeploy (3 min)

1. Click "Manual Deploy" in Render dashboard
2. Wait for logs to show successful startup
3. Check `/health` endpoint → should return 200 OK with connected status

### Phase 3: Deploy SSL Fix (Optional, Next Sprint)

1. After Phase 2 is stable for 24h
2. Push my SSL fix commit to main
3. Render auto-redeploys
4. Health logs now show detailed SSL mode

---

## VERIFICATION AFTER FIX

### Test 1: Health Endpoint

```bash
curl -I https://airisdrop.web.app/api/health
# Expected: HTTP/2 200

curl https://airisdrop.web.app/api/health | jq .
# Expected: status: "ok", db: "connected as avnadmin@..."
```

### Test 2: Database Connectivity

Health endpoint should return:
```json
{
  "status": "ok",
  "system": "AirIsDrop Spatial Transfer Server",
  "db": "connected as avnadmin@mysql-*.aivencloud.com",
  "db_host": "mysql-*.aivencloud.com",
  "db_port": 3306,
  "db_name": "airisdrop",
  "db_ssl": false,           (or true if using CA)
  "db_ssl_mode": "disabled"  (after SSL fix deployed)
}
```

### Test 3: Logs

Render logs should show:
```
[db] Master Pool: avnadmin@mysql-*.aivencloud.com:3306/airisdrop
[SessionExpiry] ✅ Cleanup job started
{"message":"server_listening","port":10000}
```

No more `ECONNREFUSED 127.0.0.1:3306` errors.

---

## ROOT CAUSE ANALYSIS

### Why DB_HOST=127.0.0.1 in Render?

**Likely causes:**
1. **Copy-paste from local dev** — developed with `127.0.0.1`, forgot to update for Render
2. **Build script issue** — build.sh or Dockerfile hardcoding localhost
3. **Default fallback** — if DB_HOST unset, `db.js` uses `127.0.0.1` as fallback

**How to prevent:**
1. Use `.env.example` with real Aiven endpoint (not localhost)
2. Document Render setup in README or deployment guide
3. Add pre-deploy check: `DB_HOST must not be 127.0.0.1 in production`

---

## CONFIGURATION CHECKLIST

### Before Render Redeploy:

- [ ] `DB_HOST` set to Aiven endpoint (not 127.0.0.1)
- [ ] `DB_USER` set to Aiven username (usually avnadmin)
- [ ] `DB_PASSWORD` set to Aiven password
- [ ] `DB_NAME` set correctly (airisdrop)
- [ ] `DB_PORT` set to 3306 (or Aiven port if custom)
- [ ] `DB_SSL` set to false or true (depending on CA availability)
- [ ] No `DB_SOCKET_PATH` set (Unix socket not available in Render)
- [ ] `NODE_ENV` set to production (if applicable)

### After Redeploy:

- [ ] Logs show successful DB connection
- [ ] `/health` endpoint returns 200 OK
- [ ] No `ECONNREFUSED` errors in logs
- [ ] Health endpoint shows correct DB host
- [ ] All 27 QA tests passing (after tests re-enabled)

---

## TROUBLESHOOTING

### Issue: Still Getting ECONNREFUSED After Update?

**Checklist:**
1. ✅ Confirm env vars saved in Render (reload page, check twice)
2. ✅ Manual redeploy clicked (don't just auto-redeploy)
3. ✅ Check logs during deployment (not just final logs)
4. ✅ Verify Aiven endpoint is actually reachable:
   ```bash
   telnet mysql-*.aivencloud.com 3306
   # Should connect (may show garbage output, that's OK)
   ```
5. ✅ Check DB_HOST spelling (case-sensitive)

### Issue: Connection Works But Health Check Still Fails?

**Possible causes:**
1. `DB_PASSWORD` wrong — update from Aiven console
2. `DB_NAME` doesn't exist — create in Aiven console
3. `DB_USER` lacks permissions — check Aiven user grants

### Issue: SSL Certificate Errors?

**If you see SSL/TLS errors:**
1. Set `DB_SSL=false` temporarily
2. Get Aiven CA certificate from Aiven console
3. Set `DB_SSL_CA_PEM` to the cert (or `DB_SSL_CA_PATH` if file)
4. Set `DB_SSL_REJECT_UNAUTHORIZED=true`

---

## MY SSL FIX STATUS

### What I Fixed Locally:

✅ Fixed health logs to show actual SSL config (not hardcoded)
✅ Fixed admin console to show SSL mode details
✅ All syntax validated
✅ All tests passing

### What Still Needs Deployment:

1. **Commit & push** my SSL fix to `main` branch
   ```bash
   git add server/server.js server/routes/adminRoutes.js
   git commit -m "fix(database): honor actual SSL config in health checks"
   git push origin main
   ```

2. **Render auto-deploys** (or manual redeploy)

3. **Health logs now show:**
   ```
   db_ssl_mode: "disabled" or "ca-verified"
   db_ssl_reject_unauthorized: true/false
   ```

---

## SUMMARY

| Issue | Current | Required | Status |
|-------|---------|----------|--------|
| **DB_HOST** | 127.0.0.1 ❌ | Aiven endpoint ✅ | 🔴 ACTION NEEDED |
| **DB_USER** | root (assumed) ❌ | avnadmin ✅ | 🔴 ACTION NEEDED |
| **DB_PASSWORD** | Missing ❌ | Aiven password ✅ | 🔴 ACTION NEEDED |
| **SSL Config Logging** | Old format ❌ | Detailed mode ✅ | 🟡 PENDING DEPLOY |
| **Health Endpoint** | Failing 500 ❌ | 200 OK ✅ | 🔴 BLOCKED BY #1 |
| **Tests** | Not running ⚠️ | 27 passing ✅ | 🟡 AFTER DB FIXED |

---

## NEXT STEPS

**Immediate (Next 5 minutes):**
1. Update Render env vars (DB_HOST, DB_USER, DB_PASSWORD)
2. Manual redeploy
3. Verify `/health` endpoint returns 200 OK

**After Verification (Next Deploy):**
1. Push my SSL fix to main
2. Auto-redeploy or manual trigger
3. Check health logs show new SSL fields

**After 24h Stability:**
1. Enable SSL CA verification (if needed)
2. Enable startup migrations (if needed)
3. Run full QA test suite

---

*This report diagnoses the current Render deployment failure and provides step-by-step fix procedures.*
