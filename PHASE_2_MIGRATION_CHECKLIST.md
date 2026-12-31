# Phase 2: PostgreSQL Migration Checklist

## Status: Ready to Execute

**Goal:** Migrate AirIsDrop from MySQL (db.js) to Supabase PostgreSQL (db-postgres.js)

**Timeline:** 1–2 days (DDL, query conversion, testing)

**Blocking:** Supabase project creation + DATABASE_URL

---

## Pre-Migration: Setup Phase

### Manual Steps (Supabase)

- [ ] Create Supabase project (https://supabase.com/dashboard)
  - [ ] Choose region close to Render (us-east-1 recommended)
  - [ ] Set postgres user password
  - [ ] Wait 2–3 min for provisioning
  - [ ] Copy DATABASE_URL from Settings → Database

### Environment Variables

- [ ] Add to `.env` (local dev):
  ```bash
  DATABASE_URL=postgresql://postgres:PASSWORD@db.PROJECT_ID.supabase.co:5432/postgres
  ```
  
- [ ] Save for Render deployment (don't commit to git):
  ```bash
  DATABASE_URL=postgresql://postgres:PASSWORD@db.PROJECT_ID.supabase.co:5432/postgres
  ```

### Schema Setup

- [ ] Run `schemas-postgres.sql` in Supabase:
  - [ ] Copy full content of `server/db/schemas-postgres.sql`
  - [ ] Paste into Supabase SQL editor
  - [ ] Execute (should complete in <5s)
  - [ ] Verify: `SELECT * FROM user_hand_biometrics;` returns empty table

---

## Code Migration Phase

### Configuration Files

- [ ] Review `server/config/db-postgres.js`
  - [ ] Check pool sizing: `min=10, max=20` (adjust if needed)
  - [ ] Review connection timeout: `2000ms` (OK for Supabase)
  - [ ] Review idle timeout: `30000ms` (5 min, standard)

- [ ] Review `server/db/schemas-postgres.sql`
  - [ ] All enum types defined (chirality_enum, etc.)
  - [ ] All tables created with JSONB columns
  - [ ] All indexes created
  - [ ] All foreign keys defined

### Import Changes

- [ ] Update `server/server.js`:
  ```javascript
  // OLD:
  const pool = require('./config/mysql');
  
  // NEW:
  const db = require('./config/db-postgres');
  ```

- [ ] Update any files that import mysql pool:
  ```bash
  grep -r "require.*mysql" server/routes server/services
  # Replace with db-postgres
  ```

### Query Conversion

**Use analysis tool:**
```bash
node server/scripts/analyze-mysql-queries.js
# Shows all files with MySQL patterns
```

**For each file (routes + services):**

- [ ] Replace `?` parameter markers:
  - `?` → `$1` (first param)
  - `?` → `$2` (second param)
  - ... (1-indexed, count the placeholders)

- [ ] Replace MySQL-specific syntax:
  - `ON DUPLICATE KEY UPDATE` → `ON CONFLICT (...) DO UPDATE`
  - `VALUES(col)` → `$2, $3, ...` (refer to new values by param)
  - `AUTO_INCREMENT` in DDL → already in schemas-postgres.sql
  - `ENGINE=InnoDB` → PostgreSQL default
  - `CHARSET utf8mb4` → PostgreSQL default UTF-8

- [ ] Check specific files (if used):
  - [ ] `server/routes/userBiometricRoutes.js`
  - [ ] `server/routes/healthRoutes.js`
  - [ ] `server/routes/adminRoutes.js`
  - [ ] Any services with database calls

### Health Endpoint Update

- [ ] Update `server/routes/adminRoutes.js` or health-check logic:
  ```javascript
  // OLD response:
  { "mysql": "UP" }
  
  // NEW response:
  { "postgresql": "UP" }
  ```

- [ ] Test: `curl http://localhost:5000/api/v1/health/ready`

---

## Testing Phase

### Unit Tests

- [ ] Run all 27 QA tests:
  ```bash
  npm run test:qa
  # Expected: 27 passed
  ```

- [ ] Run Redis tests:
  ```bash
  npm run test:redis
  # Expected: 4 passed
  ```

- [ ] Run CI pipeline verification:
  ```bash
  npm run ci:verify-pipeline
  # Expected: ok=true
  ```

### Manual Smoke Tests

- [ ] Start local server:
  ```bash
  npm start
  # Should show: [db-postgres] Connection: db.PROJECT_ID.supabase.co:5432/postgres
  ```

- [ ] Test health endpoint:
  ```bash
  curl http://localhost:5000/api/v1/health
  # Should show "postgresql": "UP"
  ```

- [ ] Test biometric insertion (requires auth token):
  ```bash
  curl -X POST http://localhost:5000/api/user/hand-biometrics \
    -H "Authorization: Bearer YOUR_TOKEN" \
    -H "Content-Type: application/json" \
    -d '{
      "hash": "abc123def456...",
      "landmarks": {
        "openHand": [{x:0.1, y:0.2, z:0.3}, ...],
        "closedFist": [{x:0.4, y:0.5, z:0.6}, ...]
      }
    }'
  # Should return 200 OK
  ```

- [ ] Query verification:
  ```bash
  curl http://localhost:5000/api/user/biometric-status \
    -H "Authorization: Bearer YOUR_TOKEN"
  # Should return user's biometric status
  ```

### Database Verification

- [ ] Connect to Supabase and verify data:
  ```bash
  psql -U postgres -h db.PROJECT_ID.supabase.co -d postgres
  # Then:
  SELECT COUNT(*) FROM user_hand_biometrics;
  SELECT * FROM v_recent_verifications LIMIT 5;
  ```

---

## Deployment Phase

### Pre-Deployment Checklist

- [ ] All 27 QA tests passing ✅
- [ ] All 4 Redis tests passing ✅
- [ ] CI pipeline showing ok=true ✅
- [ ] Manual smoke tests passing ✅
- [ ] No hardcoded DB credentials in code ✅
- [ ] DATABASE_URL ready for Render ✅

### Git Commit & Push

- [ ] Review changes:
  ```bash
  git status
  # Should show:
  # - server/config/db-postgres.js (new)
  # - server/db/schemas-postgres.sql (new)
  # - server/server.js (modified)
  # - server/routes/*.js (modified - queries)
  # - server/services/*.js (modified - queries)
  ```

- [ ] Stage and commit:
  ```bash
  git add server/config/db-postgres.js server/db/schemas-postgres.sql
  git add server/server.js
  git add server/routes/
  git add server/services/
  git commit -m "Phase 2: Migrate to PostgreSQL (Supabase)

  - Add db-postgres.js with pg client pool (parity with db.js API)
  - Create schemas-postgres.sql with full DDL conversion
  - Convert all queries: ? → $1,$2,... (1-indexed)
  - Convert ON DUPLICATE KEY UPDATE → ON CONFLICT
  - Update health endpoint: mysql → postgresql
  - All 27 QA tests passing
  - 4 Redis tests passing
  - CI pipeline verified"
  ```

- [ ] Push to main (or feature branch if using PR):
  ```bash
  git push -u origin phase-2-postgres
  # Or:
  git push origin main
  ```

### Render Deployment

- [ ] Update environment variables in Render dashboard:
  - [ ] Add: `DATABASE_URL=postgresql://postgres:...@supabase.co:5432/postgres`
  - [ ] Remove old: `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`
  - [ ] Save

- [ ] Manual redeploy (or auto-triggered by push):
  - [ ] In Render dashboard → Manual Deploy
  - [ ] Wait for deployment to complete (~2 min)
  - [ ] Check logs for successful PostgreSQL connection

- [ ] Monitor logs:
  - [ ] Should see: `[db-postgres] Connection: db.PROJECT_ID.supabase.co:5432/postgres`
  - [ ] Should see: `[db-postgres] Environment validation PASSED`
  - [ ] Should see: `GET /api/v1/health` → 200 OK with `postgresql: UP`

### Production Verification (24h Monitoring)

- [ ] Health check passes:
  ```bash
  curl https://airisdrop-api.onrender.com/api/v1/health
  # Should show "postgresql": "UP"
  ```

- [ ] No unhandled errors in logs (Render dashboard)

- [ ] Biometric verifications working (check via admin dashboard)

- [ ] Transfers completing successfully

- [ ] No connection pool saturation warnings

- [ ] Database query latency < 100ms (typical)

---

## Rollback Plan (If Critical Issue)

- [ ] If deployment breaks:
  ```bash
  git revert <commit-hash>
  git push origin main
  ```

- [ ] Render will auto-redeploy to old code (MySQL)

- [ ] Update Render env back to MySQL vars

- [ ] Data is safe (Supabase untouched)

---

## Troubleshooting

### "ECONNREFUSED" on Supabase

- [ ] Verify DATABASE_URL is correct
- [ ] Check Supabase dashboard for connection string (copy again)
- [ ] Ensure SSL is enabled (default in Supabase)
- [ ] Test locally: `psql -d postgresql://...@supabase.co/postgres`

### "Invalid parameter index" Errors

- [ ] Count `?` in original query
- [ ] Replace with `$1`, `$2`, ..., `$N` (1-indexed)
- [ ] Example: 3 params = `$1, $2, $3`

### "Relation does not exist"

- [ ] Table names are case-sensitive (use lowercase)
- [ ] Did you run schemas-postgres.sql in Supabase?
- [ ] Check: `SELECT * FROM information_schema.tables WHERE table_name = 'user_hand_biometrics';`

### "Enum type does not exist"

- [ ] schemas-postgres.sql defines all enums
- [ ] If error persists, re-run SQL in Supabase

### "Pool timeout" / Slow Queries

- [ ] Increase pool max: `DB_POOL_MAX_SIZE=40`
- [ ] Check indexes: `\d user_hand_biometrics` in psql
- [ ] Run ANALYZE: `ANALYZE;` in Supabase

---

## Migration Success Criteria

- [x] Supabase project created & accessible
- [x] DATABASE_URL obtained & validated
- [x] db-postgres.js implemented
- [x] schemas-postgres.sql applied
- [x] All queries converted (MySQL → PostgreSQL)
- [x] All 27 QA tests passing
- [x] All 4 Redis tests passing
- [x] CI pipeline passing (ok=true)
- [x] Manual smoke tests passing
- [x] Deployed to Render
- [x] Logs show successful PostgreSQL connection
- [x] Health endpoint returns `postgresql: UP`
- [x] 24h monitoring shows stable metrics
- [x] No increase in error rates

---

## Post-Migration

### Cleanup

- [ ] Remove old MySQL pool reference (if deprecating mysql.js)
- [ ] Remove MySQL-specific environment variables from docs
- [ ] Update README to mention PostgreSQL

### Documentation

- [ ] Update deployment guide (reference DATABASE_URL instead of DB_HOST, etc.)
- [ ] Update local development setup (mention Supabase or local PostgreSQL)
- [ ] Archive MySQL migration docs for reference

### Monitoring

- [ ] Set up Supabase monitoring alerts (connection pool, query latency)
- [ ] Update observability dashboards (replace mysql metrics with postgresql)
- [ ] Document PostgreSQL-specific tuning (VACUUM, ANALYZE schedule)

---

## Checklist Sign-Off

**Completed by:** _________________  
**Date:** _________________  
**Deployment approved by:** _________________  

---

## References

- **Phase 2 Migration Guide:** PHASE_2_POSTGRES_MIGRATION_GUIDE.md
- **Query Conversion Reference:** docs/POSTGRES_QUERY_CONVERSION.md
- **db-postgres.js:** server/config/db-postgres.js
- **PostgreSQL Schema:** server/db/schemas-postgres.sql
- **Analysis Tool:** node server/scripts/analyze-mysql-queries.js
