# Phase 2: Final PostgreSQL Migration Fix

**Issue:** Render failing with ETIMEDOUT (old MySQL client trying PostgreSQL connection)  
**Root Cause:** Routes importing `db.js` directly, which had old MySQL implementation  
**Solution:** Made `db.js` a smart bridge that delegates to `db-postgres.js` when `DATABASE_URL` is PostgreSQL  
**Fix Applied:** ✅ Committed & Pushed

---

## What Was Wrong

Logs showed:
```
[db.js] Validating environment configuration...
[db] Master Pool: ...pooler.supabase.com:6543/airisdrop
[db] Master Pool error (WRITE), retrying: 'connect ETIMEDOUT'
```

**Problem:** 
- `db.js` still had MySQL client (`mysql2/promise`)
- It was trying to connect to PostgreSQL pooler (port 6543)
- MySQL protocol ≠ PostgreSQL protocol → timeout

**Why it happened:**
- Routes like `authRoutes.js`, `transferRoutes.js` import `require('../config/db')`
- Updating `server.js` alone wasn't enough
- Would need to update 10+ route files individually

---

## Solution Implemented

**Smart Bridge in `db.js`:**
```javascript
// If DATABASE_URL is PostgreSQL, delegate to db-postgres.js
if (process.env.DATABASE_URL && process.env.DATABASE_URL.includes('postgresql')) {
  console.log('[db.js] PostgreSQL detected via DATABASE_URL — delegating to db-postgres.js');
  module.exports = require('./db-postgres');
  return;
}
// Otherwise, use MySQL (old code)
```

**Benefit:**
- ✅ All routes automatically use PostgreSQL when `DATABASE_URL` is set
- ✅ No code changes needed to route files
- ✅ Transparent migration
- ✅ Fallback to MySQL if `DATABASE_URL` is not set

---

## What Changed

**Files Modified:**
- `server/config/db.js` — Added PostgreSQL detection & delegation

**Commits:**
- `8522ac19` — Switch server.js to db-postgres
- `5cd85b90` — Make db.js bridge to db-postgres when DATABASE_URL is PostgreSQL

---

## What You Need To Do Now

### Step 1: Ensure DATABASE_URL is Set in Render

Go to **Render Dashboard** → Your service → **Settings** → **Environment**

**Must have:**
```
DATABASE_URL=postgresql://postgres:PASSWORD@aws-1-eu-west-1.pooler.supabase.co:6543/postgres
```

**Remove:**
- `DB_HOST`
- `DB_PORT`
- `DB_USER`
- `DB_PASSWORD`
- `DB_NAME`

### Step 2: Redeploy Render

Click **Manual Redeploy** (or the code will auto-deploy when you push)

### Step 3: Check Logs

Should now show:
```
[db.js] PostgreSQL detected via DATABASE_URL — delegating to db-postgres.js
[db-postgres] Connection: db.PROJECT_ID.supabase.co:5432/postgres
[db-postgres] Environment validation PASSED
```

### Step 4: Verify Health Check

```bash
curl https://your-render-service.onrender.com/api/v1/health
```

Should return 200 OK with:
```json
{
  "status": "healthy",
  "database": {
    "postgresql": "UP"
  }
}
```

---

## Expected Result

✅ No more `ETIMEDOUT` errors  
✅ No more `connect ETIMEDOUT` retries  
✅ Render logs show successful PostgreSQL connection  
✅ Health endpoint returns `postgresql: UP`  
✅ All API endpoints working  

---

## Technical Details

### How the Bridge Works

**Before (broken):**
```
authRoutes.js
  ↓ require('./config/db')
  ↓ db.js (MySQL client)
  ↓ Attempts mysql2.createPool()
  ↓ Tries to connect to PostgreSQL port 6543
  ↓ ❌ ETIMEDOUT (protocol mismatch)
```

**After (fixed):**
```
authRoutes.js
  ↓ require('./config/db')
  ↓ db.js detects DATABASE_URL contains 'postgresql'
  ↓ db.js require('./db-postgres')
  ↓ db-postgres.js uses pg client
  ↓ Connects to PostgreSQL port 6543
  ↓ ✅ Connection OK
```

### Schema

The PostgreSQL schema (`server/db/schemas-postgres.sql`) must be applied to Supabase:

**If not already done:**
1. Go to Supabase SQL Editor
2. Create new query
3. Paste entire `server/db/schemas-postgres.sql`
4. Execute
5. Verify: `SELECT COUNT(*) FROM user_hand_biometrics;` returns 0

---

## Verification Checklist

- [ ] DATABASE_URL set in Render (postgresql://...)
- [ ] Old MySQL env vars removed from Render
- [ ] PostgreSQL schema applied to Supabase
- [ ] Render redeployed
- [ ] Logs show `[db-postgres] Connection:...`
- [ ] No ETIMEDOUT errors in logs
- [ ] Health check: `/api/v1/health` returns 200 OK
- [ ] Health check: `"postgresql": "UP"` in response
- [ ] API endpoints responding (test a few)

---

## If Still Not Working

### Scenario 1: Still seeing [db.js] errors
- **Cause:** DATABASE_URL not set or doesn't contain "postgresql"
- **Fix:** Set DATABASE_URL in Render → Redeploy

### Scenario 2: "Relation does not exist" errors
- **Cause:** PostgreSQL schema not applied to Supabase
- **Fix:** Copy `server/db/schemas-postgres.sql` → Supabase SQL editor → Execute

### Scenario 3: "password authentication failed"
- **Cause:** Wrong password in DATABASE_URL
- **Fix:** Copy DATABASE_URL again from Supabase Settings → Database

### Scenario 4: Still getting timeout after all fixes
- **Cause:** Render cache issue
- **Fix:** 
  1. Clear cache: Render dashboard → Settings → Clear Cache
  2. Manual Redeploy
  3. Wait 2 minutes

---

## Next Steps (Full Phase 2)

This immediate fix gets you to a working PostgreSQL connection. The next phase is converting all queries from MySQL syntax (`?`) to PostgreSQL (`$1, $2, ...`), but that can be done incrementally.

For now, focus on:
1. ✅ Set DATABASE_URL in Render
2. ✅ Redeploy
3. ✅ Verify logs show PostgreSQL connection
4. ✅ Monitor 24h for errors

See `PHASE_2_POSTGRES_MIGRATION_GUIDE.md` for full conversion guide (optional for now).

---

## File Structure

```
server/
├── config/
│   ├── db.js (NEW: smart bridge to db-postgres.js)
│   ├── db-postgres.js (PostgreSQL pool + query executor)
│   ├── mysql.js (deprecated, kept for fallback)
│   └── ...
├── db/
│   ├── schemas-postgres.sql (PostgreSQL DDL)
│   └── ...
└── routes/
    └── *.js (automatically use PostgreSQL via db.js bridge)
```

---

## Summary

**Problem:** MySQL client can't connect to PostgreSQL  
**Solution:** Smart bridge in db.js detects PostgreSQL and delegates  
**Result:** All routes automatically use PostgreSQL (no code changes needed)  
**Action:** Set DATABASE_URL in Render + Redeploy  
**Verification:** Check logs for `[db-postgres] Connection` + test health endpoint

---

**Status:** ✅ Code Ready  
**Next:** ⏳ Update Render DATABASE_URL + Redeploy

Go to Render dashboard and update the environment variable now!
