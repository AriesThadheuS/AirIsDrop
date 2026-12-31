# ⚠️ IMMEDIATE ACTION: Render Deployment Fix
## AirIsDrop Backend | 2026-12-31

---

## CRITICAL ISSUE

Render backend failing to connect to database with:
```
ECONNREFUSED 127.0.0.1:3306
```

**ROOT CAUSE:** `DB_HOST=127.0.0.1` in Render environment (Render containers cannot reach localhost)

**FIX TIME:** 5 minutes

---

## IMMEDIATE ACTION (DO THIS NOW)

### Step 1: Access Render Dashboard

Go to: https://dashboard.render.com  
Navigate to: Services → `srv-dc6fr497lnhs73f1e7hg` → Settings → Environment

### Step 2: Update These Variables

**Find and Replace:**

| Variable | Current | New |
|----------|---------|-----|
| `DB_HOST` | `127.0.0.1` | `mysql-<your-aiven-id>.aivencloud.com` |
| `DB_USER` | `root` | `avnadmin` |
| `DB_PASSWORD` | (check if set) | (Aiven password from Aiven console) |
| `DB_SSL` | `true` (or unset) | `false` |

**Get Aiven Details From:**
- https://console.aiven.io → PostgreSQL/MySQL service → Connection details

**Example (DO NOT COPY LITERALLY):**
```
DB_HOST=mysql-6a1b2c3d.aivencloud.com
DB_USER=avnadmin
DB_PASSWORD=SomeReallyLongAivenPassword123
DB_PORT=3306
DB_NAME=airisdrop
DB_SSL=false
```

### Step 3: Save & Redeploy

1. Click "Save" in Render dashboard
2. Click "Manual Deploy" button
3. Wait for logs to show:
   ```
   [db] Master Pool: avnadmin@mysql-6a1b2c3d.aivencloud.com:3306/airisdrop
   [SessionExpiry] ✅ Cleanup job started
   ```

### Step 4: Verify

```bash
# Test health endpoint
curl -I https://airisdrop.web.app/api/health
# Expected: HTTP/2 200 (not 500)

# Check logs
curl https://airisdrop.web.app/api/health | jq '.db'
# Expected: "connected as avnadmin@..."
```

---

## IF YOU GET STUCK

### "I don't have Aiven credentials"

1. Find Aiven console (sent in onboarding email or Render dashboard)
2. Click on the MySQL service
3. Go to "Connection details" or "Settings"
4. Copy the endpoint, username, password

### "DB still can't connect"

1. Verify endpoint is reachable: `telnet mysql-*.aivencloud.com 3306`
2. Check password is correct (copy-paste, don't retype)
3. Ensure no typos in `DB_HOST` (must include full `.aivencloud.com` domain)

### "Health check still failing after update"

1. Wait 2-3 minutes (Render takes time to pick up env vars)
2. Check you clicked "Manual Deploy" (not just "Save")
3. Reload Render logs (refresh page, don't cache)

---

## MY SSL FIX STATUS

I've also fixed health logs to show actual SSL config (instead of hardcoded `db_ssl: true`).

**After this Render fix works:**
1. Push my SSL fix to main: `git push origin main`
2. Render auto-redeploys
3. Health logs now show detailed SSL info:
   ```
   db_ssl_mode: "disabled"
   db_ssl_reject_unauthorized: false
   ```

---

## DOCUMENTATION

For full details, see:
- `docs/RENDER_DEPLOYMENT_DIAGNOSTIC_2026_12_31.md` ← Complete troubleshooting guide

---

## SUCCESS INDICATOR

After fix, you should see:
```
[db] Master Pool: avnadmin@mysql-6a1b2c3d.aivencloud.com:3306/airisdrop
[RateLimiter] Redis/Valkey-backed distributed rate limiters initialized
[AirIsDrop Config] mysql.js — unified pool from db.js (connectionLimit:200)
{"message":"server_listening","port":10000}
✅ Server running successfully
```

**NOT:**
```
[❌ Health] DB query error: ECONNREFUSED 127.0.0.1:3306
```

---

**Time to fix: 5 minutes**  
**Difficulty: Easy**  
**Status: Actionable NOW**

Go to Render dashboard and update DB_HOST immediately → 🚀
