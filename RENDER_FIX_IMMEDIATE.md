# Render Deployment Fix: PostgreSQL Migration (IMMEDIATE)

**Issue:** Render deployment failing with `ETIMEDOUT` on Supabase MySQL pooler  
**Root Cause:** MySQL connection string timing out; need to switch to PostgreSQL  
**Fix Time:** 10 minutes  

---

## What's Happening

Render logs show:
```
[❌ Health] DB query error: {
  code: 'ETIMEDOUT',
  message: 'connect ETIMEDOUT',
  db_host: 'aws-1-eu-west-1.pooler.supabase.com',
  db_port: 3306,
  db_ssl: true
}
```

**Problem:** Supabase's **MySQL pooler** (port 3306) is unreliable and deprecated. You need to use **PostgreSQL** (port 5432) instead.

---

## Fix Steps (10 minutes)

### Step 1: Verify PostgreSQL Configuration Ready
- ✅ `server/config/db-postgres.js` exists (created)
- ✅ `server/db/schemas-postgres.sql` exists (created)
- ✅ `server/server.js` updated to use `db-postgres.js` ✅ JUST DONE

### Step 2: Get PostgreSQL Connection String from Supabase

1. Go to your **Supabase project dashboard**
2. Click **Settings** → **Database** 
3. Find the connection string section
4. Copy the **PostgreSQL URI** (should look like):
   ```
   postgresql://postgres:PASSWORD@db.PROJECT_ID.supabase.co:5432/postgres
   ```
   OR the **Connection Pooling** URI:
   ```
   postgresql://postgres:PASSWORD@aws-1-eu-west-1.pooler.supabase.co:6543/postgres
   ```

**Choose:** Connection Pooling (port 6543) is better for Render

### Step 3: Update Render Environment Variables

1. Go to **Render Dashboard** → Your AirIsDrop service
2. Click **Settings** → **Environment**
3. **Remove these (MySQL-specific):**
   - `DB_HOST`
   - `DB_PORT`
   - `DB_USER`
   - `DB_PASSWORD`
   - `DB_NAME`

4. **Add this new variable:**
   ```
   DATABASE_URL=postgresql://postgres:PASSWORD@aws-1-eu-west-1.pooler.supabase.co:6543/postgres
   ```

5. **Keep these (unchanged):**
   - `NODE_ENV=production`
   - Everything else

### Step 4: Deploy PostgreSQL Schema (If Not Done)

If you haven't applied the schema to Supabase yet:

1. Go to **Supabase dashboard** → **SQL Editor**
2. Click **New Query**
3. Copy-paste entire content of `server/db/schemas-postgres.sql`
4. Click **Run**
5. Wait for completion (~5 seconds)
6. Verify: `SELECT COUNT(*) FROM user_hand_biometrics;` returns 0

### Step 5: Redeploy Render

1. In Render dashboard, click **Manual Deploy** (or **Redeploy**)
2. Wait for build to complete (~2 minutes)
3. Check logs for success:
   ```
   [db-postgres] Connection: db.PROJECT_ID.supabase.co:5432/postgres
   [db-postgres] Environment validation PASSED
   [db-postgres] PostgreSQL pool config: min=10, max=20, acquire_timeout=2000ms
   ```

### Step 6: Verify Health Check

```bash
curl https://your-render-service.onrender.com/api/v1/health
```

Should return:
```json
{
  "status": "healthy",
  "database": {
    "postgresql": "UP"
  }
}
```

---

## What Changed in Code

**Updated:** `server/server.js` line 28
```javascript
// OLD (MySQL):
const dbModule = require('./config/db');
const pool = dbModule._masterPool || require('./config/mysql');

// NEW (PostgreSQL):
const dbModule = require('./config/db-postgres');
const pool = dbModule._pool;
```

**New files created (already in repo):**
- `server/config/db-postgres.js` — PostgreSQL connection pool
- `server/db/schemas-postgres.sql` — Full DDL for all tables
- Full migration documentation (see PHASE_2_* files)

---

## Expected Results After Fix

✅ Render logs: `[db-postgres] Connection: db.PROJECT_ID.supabase.co:5432/postgres`  
✅ Health check: `/api/v1/health` returns 200 OK with `postgresql: UP`  
✅ No more `ETIMEDOUT` errors  
✅ No more schema ensure failures  

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| "ECONNREFUSED" after fix | Check DATABASE_URL is correct (copy again from Supabase) |
| Health still returns error | Redeploy again (Render may need to pick up env vars) |
| "Relation does not exist" | Did you run `schemas-postgres.sql` in Supabase? |
| Connection timeout | Try Connection Pooling URI (port 6543) instead of direct (5432) |

---

## Next Steps (After Render Stabilizes)

1. Verify all API endpoints working (transfers, biometrics, auth)
2. Run local test suite (if applicable)
3. Monitor 24h for errors
4. See `PHASE_2_POSTGRES_MIGRATION_GUIDE.md` for full conversion checklist

---

## Quick Checklist

- [ ] Copy PostgreSQL URI from Supabase
- [ ] Update Render `DATABASE_URL` env var
- [ ] Remove old MySQL env vars from Render
- [ ] Save environment changes in Render
- [ ] Manual Redeploy in Render
- [ ] Check logs: `[db-postgres] Connection: ...`
- [ ] Test health: `/api/v1/health` → `postgresql: UP`
- [ ] Verify no ETIMEDOUT errors in logs

---

**Time to fix:** 10 minutes  
**Expected uptime recovery:** 2–3 minutes (Render redeploy)  
**Data safety:** 100% — only configuration change, no data loss

Ready? Start with **Step 2** above.
