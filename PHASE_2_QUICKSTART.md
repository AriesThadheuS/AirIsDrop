# Phase 2: PostgreSQL Migration — Quick Start

**Start here if you want the 5-minute overview.**

---

## What's Happening

You're migrating AirIsDrop from **MySQL (db.js)** to **Supabase PostgreSQL (db-postgres.js)**.

**Why?** Better stability, cloud-native, easier maintenance, no localhost issues on Render.

---

## What's Been Done For You ✅

| Component | Status | File |
|-----------|--------|------|
| PostgreSQL connection pool | ✅ Ready | `server/config/db-postgres.js` |
| Database schema (DDL) | ✅ Ready | `server/db/schemas-postgres.sql` |
| Query conversion guide | ✅ Ready | `docs/POSTGRES_QUERY_CONVERSION.md` |
| Step-by-step guide | ✅ Ready | `PHASE_2_POSTGRES_MIGRATION_GUIDE.md` |
| Checklist | ✅ Ready | `PHASE_2_MIGRATION_CHECKLIST.md` |
| Analysis tool | ✅ Ready | `server/scripts/analyze-mysql-queries.js` |

---

## What You Need To Do (5 Steps)

### 1. Create Supabase Project (10 min)
```
Go to: https://supabase.com/dashboard
→ New Project
→ Choose region (us-east-1)
→ Set password
→ Wait 2-3 min
→ Copy DATABASE_URL from Settings → Database
```

**Save this:** `postgresql://postgres:PASSWORD@db.PROJECT_ID.supabase.co:5432/postgres`

### 2. Apply PostgreSQL Schema (5 min)
```
In Supabase SQL editor:
1. Copy entire content of server/db/schemas-postgres.sql
2. Paste into editor
3. Click Execute
4. Done! Tables are created.
```

### 3. Find & Convert Queries (2–4 hrs)
```bash
# Find all files with MySQL patterns:
node server/scripts/analyze-mysql-queries.js

# For each file, convert:
#   ? → $1, $2, ... (1-indexed)
#   ON DUPLICATE KEY UPDATE → ON CONFLICT (...) DO UPDATE
#   pool.query → db.query
```

**Reference:** `docs/POSTGRES_QUERY_CONVERSION.md` (all patterns documented)

### 4. Update & Test Locally (1–2 hrs)
```bash
# Update imports in server/server.js:
#   require('./config/mysql') → require('./config/db-postgres')

# Run tests:
npm run test:qa        # Should pass 27
npm run test:redis     # Should pass 4
npm run start          # Should show PostgreSQL connection in logs

# Test health:
curl http://localhost:5000/api/v1/health
# Should show: "postgresql": "UP"
```

### 5. Deploy to Render (15 min)
```
Render Dashboard:
1. Settings → Environment
2. Add: DATABASE_URL=postgresql://...@supabase.co:5432/postgres
3. Remove: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME
4. Save → Manual Redeploy
5. Check logs: should show PostgreSQL connection ✅
```

---

## Query Conversion Examples (Copy-Paste Friendly)

### SELECT
```javascript
// BEFORE (MySQL)
pool.query('SELECT * FROM users WHERE id = ?', [userId]);

// AFTER (PostgreSQL)
db.query('SELECT * FROM users WHERE id = $1', [userId]);
```

### INSERT
```javascript
// BEFORE
pool.query('INSERT INTO users (id, name) VALUES (?, ?)', [id, name]);

// AFTER
db.query('INSERT INTO users (id, name) VALUES ($1, $2)', [id, name]);
```

### UPDATE
```javascript
// BEFORE
pool.query('UPDATE users SET status = ? WHERE id = ?', [status, id]);

// AFTER
db.query('UPDATE users SET status = $1 WHERE id = $2', [status, id]);
```

### UPSERT (Tricky!)
```javascript
// BEFORE (MySQL)
pool.query(`
  INSERT INTO users (id, name) VALUES (?, ?)
  ON DUPLICATE KEY UPDATE name = VALUES(name)
`, [id, name]);

// AFTER (PostgreSQL)
db.query(`
  INSERT INTO users (id, name) VALUES ($1, $2)
  ON CONFLICT (id) DO UPDATE SET name = $2
`, [id, name]);
```

**Key:** In PostgreSQL, refer to new values by their param number: `$2` = second param.

---

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| Using `?` instead of `$1, $2` | Count params: 3 params = `$1, $2, $3` |
| Forgetting 1-indexed | First param is `$1` (not `$0`) |
| `= NULL` instead of `IS NULL` | Always use `IS NULL` for NULL checks |
| Table name `Users` (uppercase) | Use lowercase: `users` |
| Concat user input: `'${id}'` | Use params: `$1` (never string concat) |

---

## Troubleshooting

| Problem | Solution |
|---------|----------|
| "ECONNREFUSED" | Copy DATABASE_URL again from Supabase |
| "Invalid parameter index" | Count `?` in original query, use `$1, $2, ...` |
| "Relation does not exist" | Did you run schemas-postgres.sql? Use lowercase table names |
| "Enum type does not exist" | Enums created in schemas-postgres.sql, run SQL first |
| Tests failing | Run one test at a time, check error message |

---

## Expected Results

✅ All 27 QA tests passing  
✅ All 4 Redis tests passing  
✅ Local health check: `postgresql: UP`  
✅ Deploy to Render successful  
✅ Logs show PostgreSQL connection  
✅ No increase in error rates  

---

## Timeline

| Phase | Time | Status |
|-------|------|--------|
| Supabase setup | 10 min | ⏳ You do this |
| Schema | 5 min | ⏳ You do this |
| Code conversion | 2–4 hrs | ⏳ You do this |
| Testing | 1–2 hrs | ⏳ You do this |
| Deployment | 15 min | ⏳ You do this |
| Monitoring | 24 hrs | ⏳ Ongoing |
| **Total** | **1–2 days** | ✅ Ready to start |

---

## Files You Need

| Need | File |
|------|------|
| "Show me everything" | `PHASE_2_READY.md` |
| "Step by step guide" | `PHASE_2_POSTGRES_MIGRATION_GUIDE.md` |
| "Show me the checklist" | `PHASE_2_MIGRATION_CHECKLIST.md` |
| "How do I convert this query?" | `docs/POSTGRES_QUERY_CONVERSION.md` |
| "What's the full conversion reference?" | `docs/POSTGRES_QUERY_CONVERSION.md` |
| "Find all files with queries" | `node server/scripts/analyze-mysql-queries.js` |

---

## Right Now

**Step 1:** Create Supabase project (https://supabase.com/dashboard)

**Step 2:** Copy DATABASE_URL to .env

**Step 3:** Follow PHASE_2_POSTGRES_MIGRATION_GUIDE.md

---

## Questions?

- **Query syntax:** See `docs/POSTGRES_QUERY_CONVERSION.md`
- **Step-by-step:** See `PHASE_2_POSTGRES_MIGRATION_GUIDE.md`
- **Checklist:** See `PHASE_2_MIGRATION_CHECKLIST.md`
- **Troubleshooting:** See `PHASE_2_POSTGRES_MIGRATION_GUIDE.md` → Troubleshooting

---

## Status

✅ **Phase 2 Infrastructure: COMPLETE**

All code, documentation, and tools ready. Awaiting your execution.

**Start:** Supabase project creation (10 min)  
**End:** Render deployed + 24h monitoring  
**Total:** 1–2 days

---

**Let's go!** Create Supabase project → https://supabase.com/dashboard
