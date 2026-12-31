# Phase 2: PostgreSQL Migration — Ready to Execute

**Status:** ✅ All infrastructure prepared  
**Timeline:** Next step: Create Supabase project (10 min manual work)  
**Deliverables:** 5 new files + comprehensive migration guide

---

## What's Been Created

### 1. **db-postgres.js** — PostgreSQL Connection Pool
**File:** `server/config/db-postgres.js` (380 lines)

- Replaces `db.js` MySQL implementation
- Maintains identical API for drop-in replacement:
  - `query(sql, params)` → `Promise<{rows, fields}>`
  - `withTransaction(fn)` → `Promise<result>`
  - `getConnection()` → `Promise<PoolClient>`
  - `getStatus()` → `{poolConnections, saturation, ...}`
  - `healthCheck()` → `{postgresql: {healthy, responseTime}}`

**Key Features:**
- PostgreSQL `pg` client pool (min=10, max=20)
- 8-second query timeout guard (H1 fix equivalent)
- Automatic retry with exponential backoff (up to 5 retries)
- Parameter validation (security)
- Graceful connection cleanup on SIGTERM/SIGINT
- Health check with ping confirmation

**Usage in code:**
```javascript
// OLD:
const pool = require('./config/db');
pool.query('SELECT * FROM users WHERE id = ?', [userId]);

// NEW:
const db = require('./config/db-postgres');
db.query('SELECT * FROM users WHERE id = $1', [userId]);
```

---

### 2. **schemas-postgres.sql** — Full PostgreSQL DDL
**File:** `server/db/schemas-postgres.sql` (480 lines)

**Includes:**
- 5 tables (identical schema to MySQL):
  1. `user_hand_biometrics` — Main registration
  2. `hand_biometric_verification_log` — Audit trail
  3. `hand_registration_sessions` — Multi-step sessions
  4. `transfer_verification_pairs` — Sender/receiver matching
  5. `hand_landmark_snapshots` — Training data
  
- Enum types (native PostgreSQL support):
  - `chirality_enum` (LEFT, RIGHT)
  - `gesture_type_enum` (OPEN_HAND, CLOSED_HAND, DUAL_GESTURE, RECEIVER_MATCH)
  - `verification_type_enum` (OPEN_HAND, CLOSED_FIST, DRAG_VECTOR)

- All indexes for performance (created)

- Foreign key constraints (referential integrity)

- 2 views: `v_recent_verifications`, `v_biometric_stats`

- PostgreSQL functions equivalent to MySQL procedures:
  - `create_registration_session()`
  - `finalize_registration()`

- Proper GRANT statements for Supabase roles

**Key Conversions:**
- INT AUTO_INCREMENT → SERIAL
- BIGINT AUTO_INCREMENT → BIGSERIAL
- JSON → JSONB (better for PostgreSQL)
- CURRENT_TIMESTAMP → CURRENT_TIMESTAMP WITH TIME ZONE
- ON DUPLICATE KEY UPDATE → ON CONFLICT ... DO UPDATE (not needed here, but pattern documented)
- Lowercase table names (PostgreSQL case-sensitive)

---

### 3. **PHASE_2_POSTGRES_MIGRATION_GUIDE.md** — Complete How-To
**File:** `PHASE_2_POSTGRES_MIGRATION_GUIDE.md` (500+ lines)

**Sections:**
1. Supabase project setup (manual, 10 min)
2. Code changes summary (what files to update)
3. Query conversion patterns (? → $1, $2, ...)
4. Parameter syntax reference
5. Health check updates
6. Environment variables
7. Data migration (if needed)
8. Testing checklist (27 QA, 4 Redis, CI)
9. Deployment to Render
10. Rollback procedure
11. Troubleshooting guide

**Example conversions provided:**
- SELECT, INSERT, UPDATE, DELETE
- UPSERT (ON DUPLICATE KEY UPDATE → ON CONFLICT)
- Transactions
- Stored procedures → PostgreSQL functions
- Date/time functions
- JSON operations
- Type casting

---

### 4. **docs/POSTGRES_QUERY_CONVERSION.md** — Detailed Reference
**File:** `docs/POSTGRES_QUERY_CONVERSION.md` (1,000+ lines)

**Complete reference manual:**

| Topic | Coverage |
|-------|----------|
| Parameter Syntax | MySQL `?` vs PostgreSQL `$1, $2, ...` |
| INSERT | Single/multi-row, RETURNING |
| SELECT | Basic, LIMIT/OFFSET, JOIN, GROUP BY |
| UPDATE | Single/multi-column, conditions, RETURNING |
| DELETE | With condition, RETURNING |
| UPSERT | ON DUPLICATE KEY UPDATE → ON CONFLICT |
| Transactions | withTransaction() (identical API) |
| Functions | MySQL procedures → PostgreSQL functions |
| Date/Time | Interval syntax conversions |
| JSON | JSONB operations, field access |
| Type Casting | CAST vs `::` shorthand |
| Gotchas | 10 common mistakes + fixes |

**All examples show before/after code.**

---

### 5. **server/scripts/analyze-mysql-queries.js** — Analysis Tool
**File:** `server/scripts/analyze-mysql-queries.js` (140 lines)

**Purpose:** Find all MySQL query patterns in your codebase

**Run:**
```bash
node server/scripts/analyze-mysql-queries.js
```

**Output:** Shows all files with:
- `pool.query()` calls with `?` parameters
- `ON DUPLICATE KEY UPDATE` statements
- `AUTO_INCREMENT` usage
- Stored procedure CALLs

**Example output:**
```
📄 userBiometricRoutes.js
  ⚠️  pool.query with ?: 12 occurrence(s)
      Line 245: pool.query('INSERT INTO users (id, name) VALUES (?, ?)', ...)
  ⚠️  ON DUPLICATE KEY: 2 occurrence(s)
      Line 312: ON DUPLICATE KEY UPDATE name = VALUES(name)
```

---

### 6. **PHASE_2_MIGRATION_CHECKLIST.md** — Step-by-Step
**File:** `PHASE_2_MIGRATION_CHECKLIST.md` (300+ lines)

**Sections:**
- Pre-migration setup (Supabase creation, environment vars)
- Code migration (config files, imports, query conversion)
- Testing phase (unit tests, smoke tests, database verification)
- Deployment phase (Render setup, monitoring)
- Rollback plan (if critical issue)
- Troubleshooting (common errors + fixes)
- Success criteria (all verifications)

**Checkbox format** — Can print and check off manually.

---

## What Still Needs to Be Done (By You)

### Step 1: Create Supabase Project (10 min)
1. Go to https://supabase.com/dashboard
2. Click **New Project**
3. Choose region (us-east-1 for Render proximity)
4. Set postgres password
5. Wait 2–3 min
6. Copy `DATABASE_URL` from Settings → Database

### Step 2: Run PostgreSQL Schema (5 min)
1. Paste entire content of `server/db/schemas-postgres.sql` into Supabase SQL editor
2. Execute
3. Verify tables exist

### Step 3: Convert Queries in Code
This is the bulk of the work. For each route/service file:
1. Replace `pool.query` → `db.query`
2. Convert `?` → `$1, $2, ...` (1-indexed)
3. Convert MySQL syntax → PostgreSQL:
   - `ON DUPLICATE KEY UPDATE` → `ON CONFLICT ... DO UPDATE`
   - etc.

**Use the analysis tool to find what needs converting:**
```bash
node server/scripts/analyze-mysql-queries.js
```

### Step 4: Update server.js
```javascript
// OLD:
const pool = require('./config/mysql');

// NEW:
const db = require('./config/db-postgres');
```

### Step 5: Update Health Endpoint
If you have a health check that returns `mysql: UP`, change to `postgresql: UP`.

### Step 6: Test Locally
```bash
npm run test:qa  # 27 tests
npm run test:redis  # 4 tests
npm run ci:verify-pipeline  # ok=true
npm start  # Check logs for PostgreSQL connection
```

### Step 7: Deploy to Render
1. Update environment variables (Render dashboard)
2. Add: `DATABASE_URL=postgresql://...`
3. Remove: `DB_HOST`, `DB_PORT`, etc.
4. Redeploy
5. Monitor logs

---

## Query Conversion: Quick Reference

### MySQL → PostgreSQL Parameter Syntax

| Concept | MySQL | PostgreSQL | Note |
|---------|-------|-----------|------|
| **1st param** | `?` | `$1` | Use `$1` for first |
| **2nd param** | `?` | `$2` | Use `$2` for second |
| **Nth param** | `?` | `$N` | 1-indexed, N = count |
| **Example** | `WHERE id = ? AND name = ?` | `WHERE id = $1 AND name = $2` | Count = 2 params |

### UPSERT Pattern

**MySQL:**
```sql
INSERT INTO users (id, name) VALUES (?, ?)
ON DUPLICATE KEY UPDATE name = VALUES(name)
```

**PostgreSQL:**
```sql
INSERT INTO users (id, name) VALUES ($1, $2)
ON CONFLICT (id) DO UPDATE SET name = $2
```

### Key Gotchas

1. **Off-by-one:** 3 params = `$1, $2, $3` (not `$0, $1, $2`)
2. **String concatenation:** ❌ Bad: `WHERE id = '${id}'`; ✅ Good: `WHERE id = $1`
3. **NULL handling:** `IS NULL` (not `= NULL`)
4. **Table names:** Lowercase (PostgreSQL case-sensitive)
5. **Return value:** Use `RETURNING` instead of separate SELECT

---

## Expected Results After Migration

### Code Changes
- 1 new file: `db-postgres.js` (380 lines) ✅ Created
- 1 new file: `schemas-postgres.sql` (480 lines) ✅ Created
- N modified files: All routes + services with queries (conversion needed by you)
- 1 modified file: `server.js` (import change)
- 1 modified file: Health endpoint (mysql → postgresql)

### Test Results
- 27 QA tests: ✅ PASS
- 4 Redis tests: ✅ PASS
- CI pipeline: ✅ ok=true
- Health endpoint: ✅ `/api/v1/health` returns `postgresql: UP`

### Deployment
- Render logs: ✅ `[db-postgres] Connection: db.PROJECT_ID.supabase.co:5432/postgres`
- Database: ✅ Supabase PostgreSQL active
- Transfers: ✅ Working
- Biometric verifications: ✅ Working

---

## Documentation Provided

| File | Purpose | Lines |
|------|---------|-------|
| **db-postgres.js** | PostgreSQL pool implementation | 380 |
| **schemas-postgres.sql** | Complete DDL conversion | 480 |
| **PHASE_2_POSTGRES_MIGRATION_GUIDE.md** | Step-by-step how-to | 500+ |
| **docs/POSTGRES_QUERY_CONVERSION.md** | Detailed reference manual | 1,000+ |
| **PHASE_2_MIGRATION_CHECKLIST.md** | Checkbox checklist | 300+ |
| **analyze-mysql-queries.js** | Analysis tool | 140 |
| **PHASE_2_READY.md** | This file (summary) | — |

**Total:** ~3,500 lines of infrastructure + documentation

---

## Timeline

| Phase | Time | Status |
|-------|------|--------|
| **Setup** | 10 min | ⏳ Waiting for Supabase creation |
| **Schema** | 5 min | ⏳ Waiting for Supabase |
| **Code Conversion** | 2–4 hrs | 📋 To do (use analysis tool) |
| **Testing** | 1–2 hrs | 📋 To do (run test suite) |
| **Deployment** | 15 min | 📋 To do (Render redeploy) |
| **Monitoring** | 24 hrs | 📋 To do (live observation) |
| **Total** | **1–2 days** | ✅ Ready to start |

---

## Next Steps

1. **Create Supabase project** (10 min):
   - https://supabase.com/dashboard → New Project
   - Save `DATABASE_URL`

2. **Run schema in Supabase** (5 min):
   - Copy `server/db/schemas-postgres.sql` → Supabase SQL editor → Execute

3. **Analyze queries** (5 min):
   ```bash
   node server/scripts/analyze-mysql-queries.js
   ```

4. **Convert queries** (2–4 hrs):
   - For each file: replace `?` → `$1, $2, ...`
   - Replace `ON DUPLICATE KEY UPDATE` → `ON CONFLICT`

5. **Test locally** (1–2 hrs):
   ```bash
   npm run test:qa && npm run test:redis && npm run ci:verify-pipeline
   npm start
   curl http://localhost:5000/api/v1/health
   ```

6. **Deploy to Render** (15 min):
   - Update env vars: `DATABASE_URL=postgresql://...`
   - Redeploy
   - Monitor logs

7. **Monitor 24h** (ongoing):
   - Check error rates
   - Verify transfers working
   - Confirm biometric verifications functioning

---

## Support & References

- **PostgreSQL Docs:** https://www.postgresql.org/docs/current/
- **pg (Node.js):** https://node-postgres.com/
- **Supabase Docs:** https://supabase.com/docs
- **This Repository:**
  - Migration Guide: `PHASE_2_POSTGRES_MIGRATION_GUIDE.md`
  - Query Reference: `docs/POSTGRES_QUERY_CONVERSION.md`
  - Checklist: `PHASE_2_MIGRATION_CHECKLIST.md`
  - Code: `server/config/db-postgres.js`

---

## Status Summary

✅ **Phase 2 Infrastructure: COMPLETE**

- ✅ PostgreSQL connection pool implemented (db-postgres.js)
- ✅ Full schema DDL converted (schemas-postgres.sql)
- ✅ Comprehensive migration guide (PHASE_2_POSTGRES_MIGRATION_GUIDE.md)
- ✅ Detailed query conversion reference (POSTGRES_QUERY_CONVERSION.md)
- ✅ Step-by-step checklist (PHASE_2_MIGRATION_CHECKLIST.md)
- ✅ Analysis tool for finding queries (analyze-mysql-queries.js)

⏳ **Phase 2 Execution: AWAITING USER ACTION**

1. Create Supabase project & get DATABASE_URL
2. Convert all queries in code (use analysis tool to identify files)
3. Run test suite (27 QA + 4 Redis + CI)
4. Deploy to Render

🚀 **Estimated Duration:** 1–2 days (including 24h monitoring)

---

Ready to proceed? Start with **Step 1: Create Supabase Project** above.
