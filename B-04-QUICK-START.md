# B-04 Quick Start — Execute Now (5 Minutes)

**Status:** 🟢 PRODUCTION LIVE (commit 47981eb3)

---

## Immediate Actions (Do These Now)

### 1️⃣ Supabase: Create Table (2 min)

```bash
# Step 1: Open Supabase SQL Editor
# URL: https://app.supabase.com/project/[YOUR_PROJECT_ID]/sql/new

# Step 2: Copy this SQL (or use server/db/supabase-b04-migration.sql)
CREATE TABLE IF NOT EXISTS gemini_key_pool_slots (
  slot_index INT PRIMARY KEY,
  label VARCHAR(100) NOT NULL,
  key_mask VARCHAR(32) NOT NULL,
  fingerprint VARCHAR(16) NULL,
  ciphertext TEXT NOT NULL,
  iv VARCHAR(32) NOT NULL,
  auth_tag VARCHAR(32) NOT NULL,
  state VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  cooldown_until BIGINT NULL,
  requests_count INT NOT NULL DEFAULT 0,
  last_error_code VARCHAR(48) NULL,
  source VARCHAR(24) NOT NULL DEFAULT 'postgres-vault',
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_gemini_state_cooldown 
  ON gemini_key_pool_slots(state, cooldown_until);

CREATE INDEX IF NOT EXISTS idx_gemini_updated_at 
  ON gemini_key_pool_slots(updated_at);

# Step 3: Click "Run" button
# Expected: Success ✅
```

---

### 2️⃣ Render: Redeploy (1 min)

```bash
# Go to: https://dashboard.render.com
# Service: airisdrop-1
# Click: "Manual Redeploy"
# Wait: ~2-3 min for deployment

# Monitor logs for:
# [db-postgres] Connection: aws-1-eu-west-1.pooler.supabase.com
# [mysql.js] PostgreSQL mode detected
# (NO 42P01 errors after table creation)
```

---

### 3️⃣ Verify: Health Endpoint (30 sec)

```bash
# Test endpoint
curl -fsS https://airisdrop-1.onrender.com/health/ready | jq .

# Expected output:
{
  "live": true,
  "ready": true,
  "gitSha": "47981eb3",
  "dependencies": {
    "mysql": {"status": "UP"},
    "redis": {"status": "UP"}
  }
}

# ✅ If ready=true and both dependencies=UP → B-04-1 COMPLETE
```

---

### 4️⃣ Firebase: Deploy Frontend (1-2 min)

```bash
# From airisdrop-web directory
firebase deploy --only hosting --project airisdrop-prod

# Expected: 
# ✅ Hosting deploy complete
# gitSha on frontend should match backend (47981eb3)
```

---

## Verification Checklist ✅

```
[ ] Supabase: gemini_key_pool_slots table exists
[ ] Render: Redeploy complete, no 42P01 errors
[ ] /health/ready returns: ready=true, mysql=UP, redis=UP
[ ] gitSha matches: 47981eb3 (or current main)
[ ] Firebase: Hosting deployed successfully
[ ] Zero secrets/PII in Render logs
```

---

## If Something Fails

| Issue | Fix |
|-------|-----|
| **Supabase: "table already exists"** | Normal — it's idempotent. Continue. |
| **Render: Still shows 42P01 errors** | Check Supabase table was actually created. Redeploy again. |
| **/health/ready returns 503** | Wait 30s. Render may still be deploying. Retry. |
| **Firebase deploy fails** | Run: `firebase login` then retry deploy. |

---

## Success Signals 🎉

✅ **Backend (Render)**
- `/health/ready` → 200 OK
- `ready: true`, all dependencies UP
- Logs: No SELF_SIGNED_CERT_IN_CHAIN, no pool.execute errors
- gitSha: 47981eb3

✅ **Database (Supabase)**
- Table `gemini_key_pool_slots` exists
- Indexes created
- No 42P01 errors after redeploy

✅ **Frontend (Firebase)**
- Deploy succeeds
- Build timestamp updated
- gitSha matches backend

---

## Full Documentation

For complete B-04 steps, audit procedures, rollback plan, see:
👉 **`B-04-COMPLETION-CHECKLIST.md`**

---

**Commit:** 47981eb3  
**Branch:** main  
**Live:** https://airisdrop-1.onrender.com  
**Estimated Time:** 5-10 minutes total
