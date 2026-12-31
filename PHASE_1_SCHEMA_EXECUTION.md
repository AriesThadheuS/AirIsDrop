# Phase 1: Schema Migration & Data Execution

**Duration:** 2 hours  
**Status:** Ready to Execute  
**Risk Level:** 🟢 LOW (read-only copy, no production impact)

---

## 📋 Pre-Execution Checklist

Before starting Phase 1, verify:

- [ ] Supabase project created and accessible
- [ ] Supabase SQL Editor working: https://app.supabase.com/project/[PROJECT_ID]/sql/new
- [ ] Aiven MySQL backup credentials available
- [ ] Network connectivity confirmed (Aiven → Supabase)
- [ ] 2 hours of uninterrupted time scheduled
- [ ] Team notified (Phase 1 is non-breaking, runs in parallel)

---

## ⏱️ Phase 1 Timeline

| Step | Duration | Action | Status |
|------|----------|--------|--------|
| 1 | 5 min | Deploy Supabase schema | ⏳ Ready |
| 2 | 5 min | Verify tables created | ⏳ Ready |
| 3 | 10 min | Back up Aiven MySQL | ⏳ Ready |
| 4 | 20-30 min | Migrate data (mysqldump) | ⏳ Ready |
| 5 | 5 min | Validate row counts | ⏳ Ready |
| 6 | 10 min | Health check & smoke test | ⏳ Ready |

**Total: 55-70 minutes (2 hours with buffer)**

---

## Step 1: Deploy Supabase Schema (5 minutes)

### 1a. Open Supabase SQL Editor

**URL:** `https://app.supabase.com/project/[YOUR_PROJECT_ID]/sql/new`

**Expected:** Blank SQL editor with "Run" button

### 1b. Copy Schema Migration Script

**File:** `supabase/migrations/0001_full_mysql_to_pg_sync.sql`

**Action:**
```bash
# Copy entire file contents (500+ lines)
# Method: Use your editor's "copy all" or Ctrl+A → Ctrl+C
```

### 1c. Paste into Supabase SQL Editor

**Action:**
```bash
# Paste into SQL editor (Ctrl+V)
# Should show 500+ lines of SQL
```

### 1d. Execute Migration

**Action:** Click "Run" button (bottom-right)

**Expected Output:**
```
Execution succeeded (no errors)
Duration: 2-5 seconds
Message: "9 rows affected" or similar
```

**If Error Occurs:**
- Check error message
- Most common: "type already exists" (safe to ignore, idempotent)
- Retry once
- If persists, contact Supabase support

---

## Step 2: Verify Tables Created (5 minutes)

### 2a. Run Verification Query

**Copy and run in same SQL editor:**

```sql
SELECT table_name FROM information_schema.tables 
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY table_name;
```

**Expected Output (9 rows):**
```
encrypted_sessions
gemini_key_pool_slots
hand_biometric_verification_log
hand_landmark_snapshots
hand_registration_sessions
p2p_sessions
transfer_audit_history
transfer_verification_pairs
user_hand_biometrics
```

### 2b. Verify Indexes

```sql
SELECT COUNT(*) as index_count FROM information_schema.statistics 
WHERE table_schema = 'public';
```

**Expected:** 15+ indexes

### 2c. Verify ENUM Types

```sql
SELECT typname FROM pg_type 
WHERE typname LIKE '%enum%' OR typname LIKE '%_type'
ORDER BY typname;
```

**Expected (5+ types):**
```
chirality_enum
gesture_type_enum
p2p_session_status_enum
signal_type_enum
verification_type_enum
```

**All Present?** ✅ Schema migration successful!

---

## Step 3: Back Up Aiven MySQL (10 minutes)

### 3a. Prepare Backup Command

**Using mysqldump (command-line):**

```bash
# Set variables
AIVEN_HOST="[your-aiven-host]"
AIVEN_USER="[your-aiven-user]"
AIVEN_PASSWORD="[your-aiven-password]"
AIVEN_DB="[your-aiven-database]"
BACKUP_FILE="aiven_mysql_backup_$(date +%Y%m%d_%H%M%S).sql"

# Create backup
mysqldump -h $AIVEN_HOST -u $AIVEN_USER -p$AIVEN_PASSWORD $AIVEN_DB > $BACKUP_FILE

# Verify backup created
ls -lh $BACKUP_FILE
```

**Expected:**
```
-rw-r--r--  1 user  group  5.2M Jan 29 14:23 aiven_mysql_backup_20250129_142300.sql
```

### 3b. Verify Backup Integrity

```bash
# Check for expected tables
grep "CREATE TABLE" $BACKUP_FILE

# Expected to see:
# CREATE TABLE `p2p_sessions`
# CREATE TABLE `encrypted_sessions`
# CREATE TABLE `transfer_audit_history`
# CREATE TABLE `gemini_key_pool_slots`
# ... (and others)
```

### 3c. Store Backup Safely

```bash
# Copy to safe location
cp $BACKUP_FILE /path/to/secure/backup/

# Or upload to cloud storage
aws s3 cp $BACKUP_FILE s3://backup-bucket/airisdrop/
```

---

## Step 4: Migrate Data - Aiven MySQL → Supabase (20-30 minutes)

### Method A: Using pgLoader (Recommended - Automatic Type Conversion)

**Installation:**
```bash
# macOS
brew install pgloader

# Ubuntu/Debian
sudo apt-get install pgloader

# Windows: Download from https://pgloader.io/
```

**Migration Command:**

```bash
# Create migration file: mysql-to-pg.load
cat > mysql-to-pg.load << 'EOF'
LOAD DATABASE
    FROM mysql://user:password@aiven-host:5432/airisdrop_mysql
    INTO postgres://postgres:password@supabase-host:5432/postgres
    
    WITH include drop, create tables, create indexes, reset sequences
    
    SET PostgreSQL PARAMETERS TO 'work_mem = "256MB", maintenance_work_mem = "1GB"'
    
    CASTING (
        type bigint when (string-match "AUTO_INCREMENT") to serial using identity,
        type int when (string-match "AUTO_INCREMENT") to serial using identity
    )
    
    AFTER LOAD DO
        $$ SELECT setval('p2p_sessions_id_seq', (SELECT max(id) FROM p2p_sessions)); $$
        
    BEFORE LOAD DO
        $$ DROP TABLE IF EXISTS old_tables CASCADE; $$;
EOF

# Run migration
pgloader mysql-to-pg.load
```

**Expected Output:**
```
21:34:23 LOG   Data loaded from MYSQL database
         table name     | read |   imported |  errors | 
-----------------------+------+------------+---------+
        p2p_sessions    | 1024 |       1024 |       0 |
   encrypted_sessions   |  512 |        512 |       0 |
 transfer_audit_history |  256 |        256 |       0 |
 gemini_key_pool_slots  |   10 |         10 |       0 |
    ... (other tables)
```

### Method B: Using mysqldump + psql (Manual - More Control)

**Step 1: Export schema from Aiven**

```bash
# Export schema (no data)
mysqldump -h $AIVEN_HOST -u $AIVEN_USER -p$AIVEN_PASSWORD \
  --no-data $AIVEN_DB > schema-only.sql

# Review for MySQL-specific syntax that needs fixing
grep -E "AUTO_INCREMENT|ENGINE=|CHARSET|COLLATE" schema-only.sql
```

**Step 2: Convert schema to PostgreSQL syntax**

**Key conversions needed:**
```sql
-- OLD (MySQL):
CREATE TABLE `p2p_sessions` (
  `session_id` VARCHAR(64) NOT NULL AUTO_INCREMENT,
  `status` ENUM('INITIATED', 'COMPLETED') DEFAULT 'INITIATED',
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- NEW (PostgreSQL - already in migration file, but for reference):
CREATE TABLE p2p_sessions (
  session_id SERIAL PRIMARY KEY,
  status p2p_session_status_enum DEFAULT 'INITIATED',
  ...
);
CREATE INDEX idx_status ON p2p_sessions(status);
```

**Step 3: Import data**

```bash
# Export data only from Aiven
mysqldump -h $AIVEN_HOST -u $AIVEN_USER -p$AIVEN_PASSWORD \
  --no-create-info --complete-insert $AIVEN_DB > data-only.sql

# Count rows to migrate
grep "INSERT INTO" data-only.sql | wc -l
# Expected: Hundreds to thousands

# Import to Supabase PostgreSQL
psql -h $SUPABASE_HOST -U postgres -d postgres < data-only.sql
```

**Expected:**
```
INSERT 0 1024  (p2p_sessions rows)
INSERT 0 512   (encrypted_sessions rows)
...
```

### Method C: Manual Row-by-Row (If Small Dataset)

```sql
-- Connect to both databases in separate terminals and manually INSERT

-- MySQL (source):
SELECT * FROM p2p_sessions LIMIT 100;

-- PostgreSQL (destination):
INSERT INTO p2p_sessions (session_id, sender_uid, ...) 
VALUES (...);
```

**Use when:** Data is <1000 rows or other methods fail

---

## Step 5: Validate Row Counts (5 minutes)

### 5a. Count rows in Aiven MySQL

```bash
mysql -h $AIVEN_HOST -u $AIVEN_USER -p$AIVEN_PASSWORD $AIVEN_DB << 'EOF'
SELECT 'p2p_sessions' as table_name, COUNT(*) as row_count FROM p2p_sessions
UNION ALL
SELECT 'encrypted_sessions', COUNT(*) FROM encrypted_sessions
UNION ALL
SELECT 'transfer_audit_history', COUNT(*) FROM transfer_audit_history
UNION ALL
SELECT 'gemini_key_pool_slots', COUNT(*) FROM gemini_key_pool_slots
UNION ALL
SELECT 'user_hand_biometrics', COUNT(*) FROM user_hand_biometrics
ORDER BY table_name;
EOF
```

**Save output for comparison**

### 5b. Count rows in Supabase PostgreSQL

```bash
psql -h $SUPABASE_HOST -U postgres -d postgres << 'EOF'
SELECT 'p2p_sessions' as table_name, COUNT(*) as row_count FROM p2p_sessions
UNION ALL
SELECT 'encrypted_sessions', COUNT(*) FROM encrypted_sessions
UNION ALL
SELECT 'transfer_audit_history', COUNT(*) FROM transfer_audit_history
UNION ALL
SELECT 'gemini_key_pool_slots', COUNT(*) FROM gemini_key_pool_slots
UNION ALL
SELECT 'user_hand_biometrics', COUNT(*) FROM user_hand_biometrics
ORDER BY table_name;
EOF
```

### 5c. Compare Counts

**Check:** Every table should have same row count in both databases

**If mismatch:**
```bash
# Identify missing rows
psql -h $SUPABASE_HOST -U postgres -d postgres << 'EOF'
-- Compare specific table
SELECT COUNT(*) as expected_count FROM transfer_audit_history;
-- If less than expected, identify missing session_ids:
SELECT session_id FROM transfer_audit_history LIMIT 10;
EOF
```

**Resolution:**
1. Check data types (may have caused casting errors during migration)
2. Re-run migration for affected table
3. If persists, escalate to DBA

---

## Step 6: Health Check & Smoke Test (10 minutes)

### 6a. Render Deployment Check

**Switch Render environment to PostgreSQL:**

```bash
# 1. Go to: https://dashboard.render.com/services/airisdrop-1
# 2. Click "Environment" tab
# 3. Update DATABASE_URL to Supabase connection string:
#    DATABASE_URL=postgresql://user:password@db.supabase.co:5432/postgres

# 4. Click "Save"
# 5. Service will auto-redeploy (~2-3 minutes)
```

**Monitor deployment:**
```bash
# Watch logs in real-time
curl -s https://api.render.com/v1/services/[SERVICE_ID]/logs | jq '.'

# Or via dashboard:
# https://dashboard.render.com/services/airisdrop-1 → Logs tab
```

**Expected log output:**
```
[db-postgres] PostgreSQL mode detected
[db-postgres] Connection: db.supabase.co:5432
[mysql.js] PostgreSQL mode — delegating to db-postgres
[SessionExpiry] ✅ Cleanup job started (runs every 10s)
[server] Application server listening on port 3000
```

### 6b. Health Endpoint Test

```bash
# Test health endpoint
curl -fsS https://airisdrop-1.onrender.com/health/ready | jq .

# Expected response:
{
  "live": true,
  "ready": true,
  "gitSha": "57abb658",
  "dependencies": {
    "mysql": {"status": "UP"},          # or could be postgresql now
    "redis": {"status": "UP"},
    "signaling": {"status": "UP"},
    "staging": {"status": "UP"},
    "auth": {"status": "UP"}
  }
}
```

**Check:** 
- [ ] `ready: true`
- [ ] All dependencies `status: "UP"`
- [ ] No errors in response

### 6c. Database Connection Test

```bash
# From Render logs, verify PostgreSQL connection successful
curl -s https://api.render.com/v1/services/[SERVICE_ID]/logs | grep -i "connected\|postgresql"

# Expected: 
# [db-postgres.js] Connection: aws-1-eu-west-1.pooler.supabase.co
# [db-postgres.js] Pool initialized
```

### 6d. Session Cleanup Job Verification

```bash
# Check cleanup job is running
curl -s https://api.render.com/v1/services/[SERVICE_ID]/logs | grep "SessionExpiry"

# Expected (every 10 seconds):
# [SessionExpiry] ✅ Cleanup job started (runs every 10s)
# [SessionExpiry] PHASE 1: Found 0 expired sessions (or X if any)
# [SessionExpiry] PHASE 2: Purged 0 old audit records (or X if any)

# NOT expected:
# [SessionExpiry] Purge error:
# SQL conversion failed:
# 42P01 (relation does not exist):
```

### 6e. Smoke Test - Basic P2P Transfer

**Manual test:**

1. Open: https://airisdrop.web.app
2. Click "Start Transfer"
3. Verify:
   - [ ] Session created (should see countdown timer)
   - [ ] 60-second window displayed
   - [ ] Logs show no SQL errors
   - [ ] After transfer, verify audit log entry created

```bash
# Verify audit entry in PostgreSQL
psql -h $SUPABASE_HOST -U postgres -d postgres << 'EOF'
SELECT * FROM transfer_audit_history 
ORDER BY transferred_at DESC LIMIT 1;
EOF
```

---

## Troubleshooting Phase 1

### Issue: "Type already exists" error

**Cause:** Schema idempotent SQL, tables already in database  
**Solution:** Safe to ignore, re-run migration  
**Action:** Click "Run" again

### Issue: Row counts don't match

**Cause:** Data type conversion failures during migration  
**Solution:** 
```sql
-- Check for failed inserts
SELECT * FROM transfer_audit_history WHERE session_id IS NULL;
-- May indicate casting error

-- Try manual import of affected rows
-- Or re-run migration for that table only
```

### Issue: Health endpoint returns 503

**Cause:** Render still deploying or PostgreSQL connection failing  
**Solution:**
1. Wait 2-3 minutes
2. Check DATABASE_URL is correct
3. Verify Supabase tables exist
4. Check Render logs for connection errors

### Issue: Session cleanup job shows "Purge error"

**Cause:** SQL conversion failed or tables missing  
**Solution:**
```bash
# Check Render logs for specific error:
curl -s https://api.render.com/v1/services/[SERVICE_ID]/logs | grep "Purge error"

# Common fixes:
# 1. Verify p2p_sessions table exists
# 2. Check convertMySqlToPostgres() is handling all patterns
# 3. See Phase 2 for code conversion
```

---

## Phase 1 Completion Checklist

After completing all 6 steps, verify:

- [ ] Supabase schema deployed (9 tables + 15+ indexes)
- [ ] All ENUM types created (5 total)
- [ ] Stored functions created (2 PL/pgSQL functions)
- [ ] Data migrated from Aiven MySQL → Supabase PostgreSQL
- [ ] Row counts match between both databases
- [ ] Render health endpoint returns `ready: true`
- [ ] All dependencies show `status: "UP"`
- [ ] No SQL conversion errors in logs
- [ ] Session cleanup job running every 10 seconds
- [ ] Manual P2P transfer smoke test passed
- [ ] Audit log entry created after transfer

**All items checked?** ✅ **Phase 1 Complete!**

---

## Phase 1 Sign-Off

**Completed by:** ___________________  
**Date:** ___________________  
**Time taken:** ___________________  
**Issues encountered:** ___________________  

**Next Phase:** Begin Phase 2 (Code Conversion) using `MYSQL_TO_POSTGRESQL_MIGRATION_COMPLETE.md`

---

## Quick Reference: Commands Cheat Sheet

```bash
# Backup Aiven MySQL
mysqldump -h $AIVEN_HOST -u $AIVEN_USER -p$AIVEN_PASSWORD $AIVEN_DB > backup.sql

# Migrate with pgloader
pgloader mysql-to-pg.load

# Check row counts (MySQL)
mysql -h $AIVEN_HOST -u $AIVEN_USER -p$AIVEN_PASSWORD -e \
  "SELECT COUNT(*) FROM p2p_sessions;"

# Check row counts (PostgreSQL)
psql -h $SUPABASE_HOST -U postgres -c \
  "SELECT COUNT(*) FROM p2p_sessions;"

# Health check
curl -fsS https://airisdrop-1.onrender.com/health/ready | jq .

# Verify table exists
psql -h $SUPABASE_HOST -U postgres -c \
  "SELECT table_name FROM information_schema.tables WHERE table_schema='public';"
```

**Total Phase 1 Duration:** 55-70 minutes (1-2 hour time block)
