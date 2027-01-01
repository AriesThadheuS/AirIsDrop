# AirIsDrop → Supabase PostgreSQL: Deployment Quickstart

**Status:** ✅ READY TO DEPLOY  
**Latest Commit:** 4145231d (main)

---

## What's New (This Phase)

✅ **Phase 1 (Completed):** Fixed 7 cross-layer audit blockers (BUG-01 through BUG-07)  
✅ **Phase 2 (Completed):** Added cleanup migration (0003) + verification script  
🚀 **Phase 3 (Next):** Deploy to Supabase PostgreSQL + Render backend

---

## 3-Step Deployment

### Step 1: Apply Schema Migrations to Supabase (5 min)

**In Supabase Dashboard:**

1. Open **SQL Editor** → **New Query**
2. Copy & paste content from each file in order:
   - `supabase/migrations/0001_full_mysql_to_pg_sync.sql` (core schema)
   - `supabase/migrations/0002_workflow_gap_sync.sql` (nonce columns + audit fields)
   - `supabase/migrations/0003_cleanup_unused_and_dupes.sql` (cleanup orphaned tables)
3. Click **Execute** for each
4. Expected: "Query successful" with no errors

**Verify migrations applied:**

```bash
# In Supabase SQL Editor, run:
SELECT version, name FROM "_schema_migrations" ORDER BY version DESC LIMIT 3;
```

Expected output:
```
| version | name |
|---------|------|
| 3       | cleanup_unused_and_dupes |
| 2       | workflow_gap_sync |
| 1       | full_mysql_to_pg_sync |
```

---

### Step 2: Verify Schema Health (3 min)

**Run verification script:**

```bash
# From AirIsDrop repo root
DATABASE_URL="postgresql://[user]:[pass]@db.supabase.co:5432/postgres" \
  node verify-supabase-connection.js
```

**Expected output:**

```
Summary: 6 PASS, 0 FAIL
Final Status: ALL TESTS PASSED
```

If any FAIL, see **Troubleshooting** section below.

---

### Step 3: Deploy Code to Render (2 min)

**Automatic deployment (recommended):**

```bash
# All changes are already committed and pushed
git push origin main  # Pushes 4145231d + all prior commits
```

Render auto-deploys on push (check deployment logs for status).

**Manual deployment:**

1. Open **Render Dashboard** → Select AirIsDrop backend service
2. Click **Manual Deploy** → **Deploy Latest Commit**
3. Monitor logs for:
   - ✅ Build: "npm run build" completes
   - ✅ Start: "Server listening on port 5000"
   - ✅ Health: GET `/api/v1/health/ready` returns `ready: true`

---

## Environment Configuration (Render)

Set these in Render Environment Variables:

| Variable | Value | Example |
|----------|-------|---------|
| `NODE_ENV` | `production` | `production` |
| `DATABASE_URL` | Supabase PostgreSQL connection string | `postgresql://postgres:passx@db.supabase.co:5432/postgres` |
| `REDIS_URL` | Redis connection (keep existing) | `redis://[host]:[port]` or `rediss://[host]:[port]` |
| `GEMINI_API_KEYS` | Comma-separated API keys or empty | (set via admin console) |
| `REDIS_ENABLED` | `true` | `true` |

**How to get Supabase DATABASE_URL:**
1. Open Supabase Dashboard → Project Settings → Database
2. Copy connection string under "Connection string" → "URI"
3. Use the one labeled "Connecting from outside"

---

## Verification Checklist

After deployment:

### ✓ Health Endpoint

```bash
curl https://[render-url]/api/v1/health/ready
```

Expected response:
```json
{
  "ready": true,
  "postgresql": "UP",
  "redis": "UP",
  "gitSha": "4145231d",
  "timestamp": "2026-12-27T..."
}
```

### ✓ No SQL Errors in Logs

Check Render logs for these errors → should be ZERO:
- `42601` — Syntax errors (ON DUPLICATE KEY conversion)
- `42703` — Undefined column (schema mismatch)
- `42P01` — Undefined table (missing migration)
- `23503` — Foreign key violation

### ✓ File Transfer Works

Test uploading a file >5 MB via UI:
- Should complete without "max_allowed_packet exceeded" error
- File stored in S3/GCS, metadata in DB

### ✓ Biometric Registration Works

Test registering a new hand biometric:
- Step 1: No FK violations
- Step 2: Nonce validates correctly
- Finalize: Nonce cleanup succeeds (query completes, no errors)

### ✓ Session Expiry Runs

Check logs every ~10 seconds for:
```
[SessionExpiry] ✓ Purged N sessions
```

This indicates DELETE LIMIT conversion is working correctly.

---

## Troubleshooting

### `DATABASE_URL` Not Recognized

**Symptom:** Health endpoint returns `postgresql: "DOWN"`

**Fix:**
1. Verify DATABASE_URL is set in Render → Environment Variables
2. Verify format: `postgresql://user:pass@host:port/database`
3. Test locally:
   ```bash
   DATABASE_URL="..." psql -d postgres -c "SELECT 1"
   ```

### `42601` Error: Syntax Error at ON DUPLICATE KEY

**Root Cause:** MySQL query syntax not converted to PostgreSQL

**Fix:**
- Verify commit ad4d6aa4 is deployed (has ON CONFLICT converter in db-postgres.js)
- Restart Render backend

### `23503` Error: Foreign Key Violation on Biometric Registration

**Root Cause:** `fk_reg_session_user` constraint still exists

**Fix:**
- Verify 0003 cleanup migration was applied to Supabase
- Run verification script to confirm

### `/health/ready` Reports `geminiPool.vaultStatus: "DB_UNAVAILABLE"`

**Root Cause:** No Gemini API keys configured

**Fix 1: Check if keys exist**
```bash
# In Supabase SQL Editor:
SELECT COUNT(*) FROM gemini_key_pool_slots;
```

If 0, proceed to Fix 2.

**Fix 2: Configure API keys**
- Set `GEMINI_API_KEYS` environment variable in Render
- Or access admin console at `/api/v1/admin/console`
- Trigger re-hydration or create new slots

---

## Files Changed in This Phase

| File | Purpose | Status |
|------|---------|--------|
| `supabase/migrations/0003_cleanup_unused_and_dupes.sql` | Cleanup orphaned tables + constraints | ✅ Ready |
| `verify-supabase-connection.js` | Connection verification script | ✅ Ready |
| `SUPABASE_MIGRATION_VERIFICATION.md` | Comprehensive verification guide | ✅ Ready |
| `DEPLOYMENT_QUICKSTART.md` | This file (quick reference) | ✅ Ready |

---

## Rollback (If Needed)

**Never needed** — all changes are forward-compatible:
- Schema migrations can't be un-run (PostgreSQL best practice)
- Code changes are safe to revert via git
- Query converter doesn't break MySQL (only used with PostgreSQL driver)

If critical issue occurs:
1. Roll back code: `git revert 4145231d`
2. Redeploy to Render
3. Keep PostgreSQL schema as-is (safe to migrate back to MySQL with same schema)

---

## What Happens Next (Post-Deployment)

1. **Monitor:** Keep health endpoint and logs visible for 1 hour post-deployment
2. **Test:** Run E2E tests (file transfer, biometric registration, P2P session)
3. **Optional:** Schedule Redis cleanup cron job:
   ```javascript
   // Add to background jobs
   cleanupRedisKeysByPattern(redis, 'prowin:*');
   cleanupRedisKeysByPattern(redis, 'bio:*');
   ```
4. **Observe:** Check gemini_key_pool_slots usage over 24 hours

---

## Support & Questions

- **Schema issues:** See SUPABASE_MIGRATION_VERIFICATION.md
- **Code/feature issues:** See BUG_FIXES_SUMMARY.md
- **Deployment issues:** Check Render deployment logs
- **Connection issues:** Use verify-supabase-connection.js to diagnose

---

**All systems ready. Ready to deploy to production! 🚀**

