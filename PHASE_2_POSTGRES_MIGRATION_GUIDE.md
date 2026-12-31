# Phase 2: PostgreSQL Migration Guide

## Overview

AirIsDrop is migrating from MySQL (db.js) to Supabase PostgreSQL (db-postgres.js). This guide explains the technical changes required and how to convert existing code.

**Timeline:** ~1–2 days (DDL conversion, query rewrites, full test validation)

**Key Goal:** Zero data loss, 100% query conversion, full test pass-through (27 QA + 4 Redis + CI pipeline)

---

## Step 1: Supabase Project Setup (Manual, ~10 min)

### 1.1 Create Supabase Project

1. Go to https://supabase.com/dashboard
2. Click **New Project**
3. Choose a region close to your Render deployment (e.g., `us-east-1`)
4. Set a strong password for `postgres` user
5. Create the project (wait 2–3 min for provisioning)

### 1.2 Get Connection String

1. In Supabase dashboard, go to **Settings** → **Database**
2. Copy the **URI** (looks like: `postgresql://postgres:PASSWORD@db.PROJECT_ID.supabase.co:5432/postgres`)
3. Keep it safe — this is your `DATABASE_URL`

### 1.3 Enable SSL (Already Enabled by Default)

Supabase enables SSL by default. The `pg` client will auto-detect and use it.

---

## Step 2: Code Changes Summary

### New Files Created

- `server/config/db-postgres.js` — PostgreSQL connection pool + query executor (parity with db.js)
- `server/db/schemas-postgres.sql` — Full PostgreSQL DDL conversion
- `docs/POSTGRES_QUERY_CONVERSION.md` — Detailed query dialect guide (reference)

### Files That Change

1. **server/server.js** — Swap db import: `require('./config/db')` → `require('./config/db-postgres')`
2. **server/config/mysql.js** — Can be deprecated (or removed if not used elsewhere)
3. **server/routes/healthRoutes.js** — Update health check response: `mysql: UP` → `postgresql: UP`
4. **Query files** (all routes) — Convert MySQL parameters `?` → PostgreSQL `$1, $2, ...`
5. **DDL/migrations** — Replace `CREATE TABLE ... ENGINE=InnoDB` with PostgreSQL syntax (already done in schemas-postgres.sql)

---

## Step 3: Query Conversion Patterns

### 3.1 Parameter Syntax

**MySQL (old):**
```javascript
pool.query('SELECT * FROM users WHERE id = ? AND status = ?', [userId, 'active']);
```

**PostgreSQL (new):**
```javascript
db.query('SELECT * FROM users WHERE id = $1 AND status = $2', [userId, 'active']);
```

**Key:** Count placeholders: `?` becomes `$1`, `$2`, `$3`, etc. (positional, 1-indexed)

### 3.2 ON DUPLICATE KEY UPDATE → ON CONFLICT

**MySQL (old):**
```sql
INSERT INTO users (id, name, status) VALUES (?, ?, ?)
ON DUPLICATE KEY UPDATE name = VALUES(name), status = VALUES(status)
```

**PostgreSQL (new):**
```sql
INSERT INTO users (id, name, status) VALUES ($1, $2, $3)
ON CONFLICT (id) DO UPDATE SET name = $2, status = $3
```

### 3.3 AUTO_INCREMENT → SERIAL / BIGSERIAL

**MySQL DDL (old):**
```sql
CREATE TABLE events (
    event_id INT AUTO_INCREMENT PRIMARY KEY,
    ...
)
```

**PostgreSQL DDL (new):**
```sql
CREATE TABLE events (
    event_id SERIAL PRIMARY KEY,
    ...
)
```

For `BIGINT AUTO_INCREMENT`:
```sql
CREATE TABLE logs (
    log_id BIGSERIAL PRIMARY KEY,
    ...
)
```

### 3.4 JSON vs JSONB

**MySQL:**
```sql
CREATE TABLE data (
    metadata JSON NOT NULL
)
```

**PostgreSQL (recommended):**
```sql
CREATE TABLE data (
    metadata JSONB NOT NULL  -- Better for indexing & querying
)
```

**Code usage:** No change. `JSON.stringify()` and `JSON.parse()` work the same.

### 3.5 ENUM Handling

**MySQL (stored as strings):**
```sql
CREATE TABLE hand_bio (
    chirality ENUM('LEFT', 'RIGHT') NOT NULL
)
```

**PostgreSQL (native enum):**
```sql
CREATE TYPE chirality_enum AS ENUM ('LEFT', 'RIGHT');
CREATE TABLE hand_bio (
    chirality chirality_enum NOT NULL
)
```

**Code usage:** No change. Pass strings like `'LEFT'` or `'RIGHT'` — PostgreSQL converts automatically.

### 3.6 CURRENT_TIMESTAMP

Both MySQL and PostgreSQL support `CURRENT_TIMESTAMP`. PostgreSQL also adds timezone info:

```sql
-- PostgreSQL includes timezone
registered_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
```

No code change needed.

### 3.7 NULL Handling

Identical in both. Example:
```javascript
db.query('UPDATE users SET last_login = NULL WHERE id = $1', [userId]);
```

### 3.8 String Escaping

**No change.** Both use parameterized queries. Never concatenate user input:

```javascript
// ✅ SAFE (parameterized)
db.query('SELECT * FROM users WHERE name = $1', [userInput]);

// ❌ UNSAFE (string concatenation)
db.query(`SELECT * FROM users WHERE name = '${userInput}'`);
```

---

## Step 4: MySQL → PostgreSQL Query Conversion Checklist

### Common Query Types

#### SELECT
```javascript
// MySQL
pool.query('SELECT * FROM users WHERE id = ? LIMIT ?', [userId, limit]);

// PostgreSQL
db.query('SELECT * FROM users WHERE id = $1 LIMIT $2', [userId, limit]);
```

#### INSERT
```javascript
// MySQL
pool.query('INSERT INTO users (id, name) VALUES (?, ?)', [id, name]);

// PostgreSQL
db.query('INSERT INTO users (id, name) VALUES ($1, $2)', [id, name]);
```

#### UPDATE
```javascript
// MySQL
pool.query('UPDATE users SET status = ?, updated_at = NOW() WHERE id = ?', [status, id]);

// PostgreSQL
db.query('UPDATE users SET status = $1, updated_at = NOW() WHERE id = $2', [status, id]);
```

#### DELETE
```javascript
// MySQL
pool.query('DELETE FROM users WHERE id = ?', [id]);

// PostgreSQL
db.query('DELETE FROM users WHERE id = $1', [id]);
```

#### UPSERT (MySQL ON DUPLICATE KEY UPDATE)
```javascript
// MySQL
pool.query(`
  INSERT INTO users (id, name) VALUES (?, ?)
  ON DUPLICATE KEY UPDATE name = VALUES(name)
`, [id, name]);

// PostgreSQL
db.query(`
  INSERT INTO users (id, name) VALUES ($1, $2)
  ON CONFLICT (id) DO UPDATE SET name = $2
`, [id, name]);
```

#### TRANSACTION
```javascript
// Both MySQL and PostgreSQL use withTransaction()
const result = await db.withTransaction(async (conn) => {
  await conn.query('INSERT INTO events (id, type) VALUES ($1, $2)', [eventId, 'transfer']);
  await conn.query('UPDATE balances SET amount = amount - $1 WHERE id = $2', [amount, userId]);
  return { success: true };
});
```

---

## Step 5: Health Check Update

### Current (MySQL, old)
In `healthRoutes.js`:
```json
{
  "status": "healthy",
  "database": {
    "mysql": "UP"
  }
}
```

### Updated (PostgreSQL, new)
```json
{
  "status": "healthy",
  "database": {
    "postgresql": "UP"
  }
}
```

**Update file:** `server/routes/adminRoutes.js` (health check endpoint)

---

## Step 6: Environment Variables

### For Local Development

```bash
DATABASE_URL=postgresql://postgres:password@localhost:5432/airisdrop
NODE_ENV=development
```

Or individual env vars:
```bash
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=password
DB_NAME=airisdrop
```

### For Production (Render)

Set in Render dashboard:
```bash
DATABASE_URL=postgresql://postgres:PASSWORD@db.PROJECT_ID.supabase.co:5432/postgres
NODE_ENV=production
```

---

## Step 7: Data Migration (If Existing Data)

### Option A: mysqldump → psql

```bash
# From local MySQL
mysqldump -u root -p airisdrop > airisdrop_mysql.sql

# Convert MySQL syntax to PostgreSQL (manual or via tool like pgloader)
# Then import to Supabase
psql -U postgres -h db.PROJECT_ID.supabase.co -d postgres -f airisdrop_postgres.sql
```

### Option B: Fresh Start (No Existing Data)

If you're starting fresh (dev environment), simply run the PostgreSQL schema:

```bash
# In Supabase SQL editor or via psql
\i server/db/schemas-postgres.sql
```

---

## Step 8: Testing Checklist

After migration, run these tests:

### Unit Tests
```bash
npm run test:qa
# Should pass all 27 tests
```

### Redis Tests
```bash
npm run test:redis
# Should pass all 4 tests
```

### CI Pipeline
```bash
npm run ci:verify-pipeline
# Should show ok=true
```

### Manual Smoke Tests

1. **Health check:**
   ```bash
   curl http://localhost:5000/api/v1/health
   # Should show "postgresql": "UP"
   ```

2. **Insert biometric:**
   ```bash
   curl -X POST http://localhost:5000/api/user/hand-biometrics \
     -H "Authorization: Bearer TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"hash":"abc123...", "landmarks": {...}}'
   ```

3. **Query verification:**
   ```bash
   curl http://localhost:5000/api/user/biometric-status \
     -H "Authorization: Bearer TOKEN"
   ```

---

## Step 9: Deployment to Render

### Pre-Deployment Checklist

- [ ] All 27 QA tests passing
- [ ] All 4 Redis tests passing
- [ ] CI pipeline shows ok=true
- [ ] Local smoke tests pass
- [ ] Supabase project created and DATABASE_URL copied

### Deploy Steps

1. **Update Render environment variables:**
   - Remove old: `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`
   - Add new: `DATABASE_URL=postgresql://...@supabase.co:5432/postgres`

2. **Push code with db-postgres changes:**
   ```bash
   git add server/config/db-postgres.js server/db/schemas-postgres.sql server/server.js
   git commit -m "Phase 2: Migrate to PostgreSQL (Supabase)"
   git push
   ```

3. **Trigger Render redeploy:**
   - Manually redeploy in Render dashboard, or
   - Push to main branch (if auto-deploy enabled)

4. **Monitor logs:**
   - Check Render logs for `[db-postgres] Connection: db.PROJECT_ID.supabase.co:5432/postgres`
   - Verify health endpoint: `/api/v1/health` → `postgresql: UP`

5. **24h monitoring:**
   - Watch error rates in Sentry / observability engine
   - Check biometric verifications are completing
   - Verify transfers are functioning

---

## Step 10: Rollback (If Needed)

If PostgreSQL migration fails critically:

1. **Revert code:**
   ```bash
   git revert <commit-hash>
   ```

2. **Switch Render back to MySQL:**
   - Restore old env vars: `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`
   - Redeploy

3. **Data is safe:** MySQL database remains unchanged (you didn't delete it)

---

## Troubleshooting

### "ECONNREFUSED" on Supabase

- Verify DATABASE_URL is correct (copy from Supabase dashboard again)
- Check SSL is enabled (Supabase defaults to SSL)
- Ping Supabase: `psql postgresql://...@supabase.co:5432/postgres`

### "Invalid parameter index" Errors

- Each `?` in MySQL becomes `$1`, `$2`, etc.
- Count: 3 parameters = `$1, $2, $3`
- Off-by-one: Most common mistake

### "Relation does not exist"

- Table names are case-sensitive in PostgreSQL (use lowercase)
- MySQL: `users` or `Users` (both work)
- PostgreSQL: `users` only (must match DDL)

### "Enum type does not exist"

- Did you run `schemas-postgres.sql`? It creates enum types.
- If not: `CREATE TYPE chirality_enum AS ENUM ('LEFT', 'RIGHT');`

### Slow Queries

- PostgreSQL needs ANALYZE: `ANALYZE;`
- Check indexes are created: `\d table_name` in psql
- Adjust pool size if needed

---

## Migration Complete Checklist

- [ ] Supabase project created
- [ ] DATABASE_URL copied to .env (local) & Render (prod)
- [ ] `db-postgres.js` created & imported in server.js
- [ ] `schemas-postgres.sql` applied to Supabase
- [ ] All MySQL query parameters converted (`?` → `$1, $2, ...`)
- [ ] All ON DUPLICATE KEY UPDATE converted to ON CONFLICT
- [ ] Health endpoint updated (`mysql: UP` → `postgresql: UP`)
- [ ] 27 QA tests passing
- [ ] 4 Redis tests passing
- [ ] CI pipeline passing
- [ ] Manual smoke tests passing
- [ ] Deployed to Render
- [ ] Logs show successful PostgreSQL connections
- [ ] 24h monitoring shows stable metrics

---

## References

- **PostgreSQL vs MySQL:** https://www.postgresql.org/docs/current/features.html
- **Supabase Docs:** https://supabase.com/docs
- **pg client (Node.js):** https://node-postgres.com/
- **Parameter Syntax:** https://node-postgres.com/features/queries#parameterized-query

---

## Support

For issues:
1. Check logs in Render dashboard or locally: `npm start`
2. Test connection: `psql -d postgresql://...@supabase.co/postgres`
3. Verify DDL: `\d` in Supabase SQL editor
4. Run tests locally: `npm run test:qa`
