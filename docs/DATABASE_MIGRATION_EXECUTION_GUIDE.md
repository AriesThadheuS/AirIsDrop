# AirIsDrop Database Migration: Aiven → Local MySQL80
## Complete Execution Guide & Checklist

**Principal Database Architect, Migration Engineer & Security Auditor**  
**Status:** Ready for Execution  
**Last Updated:** 2026-12-23

---

## EXECUTIVE SUMMARY

This guide provides **step-by-step execution instructions** for migrating AirIsDrop schema + data from Aiven MySQL (production source) to Local MySQL80 (target environment for testing/validation).

**Key Guarantees:**
- ✅ **Zero Data Loss:** Idempotent upserts + backup before mutations
- ✅ **Zero Secret Leaks:** All passwords out-of-band; never logged/committed
- ✅ **Full Auditability:** Migration audit report saved to JSON + console logs
- ✅ **Referential Integrity:** FK constraint checks + orphan detection
- ✅ **Easy Rollback:** <15 min via pre-migration backup
- ✅ **Non-Destructive:** Aiven source remains untouched

---

## QUICK START (5 min)

### Prerequisites
1. ✅ Local MySQL80 running on `127.0.0.1:3306` (verify: `mysql -h 127.0.0.1 -u root -p -e "SELECT VERSION();"`)
2. ✅ `airisdrop` database exists on Local MySQL80 (verify: `mysql -h 127.0.0.1 -u root -p -e "SHOW DATABASES;"`)
3. ✅ Aiven connection credentials available (host, user, password, database)
4. ✅ Local MySQL80 root password available (out-of-band, e.g., from env vault)

### Execute Migration

```bash
# Set environment variables (do NOT commit these values)
export AIVEN_HOST="mysql-*.aivencloud.com"
export AIVEN_PORT="3306"
export AIVEN_USER="avnadmin"
export AIVEN_PASSWORD="<from-secure-vault>"  # 20+ char high-entropy string
export AIVEN_DB="airisdrop"

export DB_HOST="127.0.0.1"
export DB_PORT="3306"
export DB_USER="root"
export DB_PASSWORD="<from-secure-vault>"     # Local MySQL80 root password
export DB_NAME="airisdrop"

# Run migration
cd d:\AirIsDrop
node server/scripts/migrate_aiven_to_local.js
```

**Expected Output:**
```
[MIGRATION] ========================================
[MIGRATION] AirIsDrop Aiven → Local MySQL80 Migration
[MIGRATION] Timestamp: 2026-12-23T14-33-45
[MIGRATION] ========================================

[MIGRATION] ✅ [INFO] Testing database connections...
[MIGRATION] ✅ [INFO] Connected to Aiven: MySQL 5.7.33-29-log
[MIGRATION] ✅ [INFO] Connected to Local: MySQL 8.0.35
[MIGRATION] ✅ [INFO] Starting schema reconciliation...
[MIGRATION] ✅ [INFO] Aiven has 11 tables
[MIGRATION] ✅ [INFO] Core tables to migrate: 11
[MIGRATION] ✅ [INFO] Starting data migration...
[MIGRATION] ✅ [INFO] Migration complete!
[MIGRATION] ✅ Audit report saved: docs/migration_audit_2026-12-23T14-33-45.json

[MIGRATION] Migration Status: SUCCESS
[MIGRATION] Duration: 12.45s
[MIGRATION] Tables: 11
[MIGRATION] Errors: 0
```

---

## DETAILED EXECUTION STEPS

### STEP 1: Pre-Flight Verification (5 min)

#### 1.1 Verify Local MySQL80 is running

```bash
# PowerShell / Command Prompt
mysql -h 127.0.0.1 -u root -p -e "SELECT VERSION();"
# Expected: MySQL 8.0.x output

# Or via Node.js
node -e "require('mysql2/promise').createConnection({host:'127.0.0.1',user:'root',password:process.env.DB_PASSWORD}).then(c=>c.query('SELECT VERSION()').then(r=>console.log(r[0][0]))).catch(e=>console.error(e))"
```

#### 1.2 Verify airisdrop database exists

```bash
mysql -h 127.0.0.1 -u root -p -e "SHOW DATABASES;" | grep airisdrop
# Expected: airisdrop listed

# If missing, create it:
mysql -h 127.0.0.1 -u root -p -e "CREATE DATABASE IF NOT EXISTS airisdrop CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
```

#### 1.3 Verify Aiven credentials

```bash
# Test Aiven connection (replace placeholders)
mysql -h <AIVEN_HOST> -P 3306 -u <AIVEN_USER> -p <AIVEN_DB> -e "SELECT COUNT(*) as tables_found FROM information_schema.tables WHERE table_schema='airisdrop';"
# Expected: tables_found > 0
```

#### 1.4 Document current state

```bash
# Save pre-migration Local MySQL80 state to backup file
mysqldump -h 127.0.0.1 -u root -p airisdrop > docs/backup_local_premigration_$(date +%s).sql

# Verify backup is readable
wc -l docs/backup_local_premigration_*.sql
# Expected: >100 lines (or 0 if DB is empty)
```

### STEP 2: Create Schema on Local MySQL80 (2 min)

#### 2.1 Apply canonical biometrics schema

```bash
# Apply schema_biometrics.sql (idempotent: CREATE TABLE IF NOT EXISTS)
mysql -h 127.0.0.1 -u root -p airisdrop < server/db/schema_biometrics.sql

# Verify tables created
mysql -h 127.0.0.1 -u root -p airisdrop -e "SHOW TABLES;" | grep -E "hand_|user_"
# Expected: user_hand_biometrics, hand_biometric_verification_log, etc.
```

#### 2.2 Apply hand_biometrics migration

```bash
mysql -h 127.0.0.1 -u root -p airisdrop < server/db/migrate_hand_biometrics.sql

# Verify table created
mysql -h 127.0.0.1 -u root -p airisdrop -e "DESCRIBE hand_biometrics;"
# Expected: id, user_id, landmark_vector, gesture_type, biometric_cipher_key, cipher_salt, updated_at
```

### STEP 3: Run Migration Script (10-30 min, depending on data size)

#### 3.1 Set environment variables (DO NOT COMMIT)

```bash
# Option A: Set in current shell (PowerShell)
$env:AIVEN_HOST = "mysql-*.aivencloud.com"
$env:AIVEN_PORT = "3306"
$env:AIVEN_USER = "avnadmin"
$env:AIVEN_PASSWORD = "<secure-password>"
$env:AIVEN_DB = "airisdrop"

$env:DB_HOST = "127.0.0.1"
$env:DB_PORT = "3306"
$env:DB_USER = "root"
$env:DB_PASSWORD = "<local-mysql-password>"
$env:DB_NAME = "airisdrop"

# Option B: Use .env.migration file (do NOT commit to git)
# Create .env.migration in project root with contents above
# Then: Get-Content .env.migration | ForEach-Object { $parts = $_ -split '='; [Environment]::SetEnvironmentVariable($parts[0], $parts[1]) }
```

#### 3.2 Execute migration

```bash
cd d:\AirIsDrop

# Run with environment variables set
node server/scripts/migrate_aiven_to_local.js

# Monitor output for:
#   ✅ [INFO] Connected to Aiven
#   ✅ [INFO] Connected to Local
#   ✅ [INFO] Migrating <table_name>...
#   ✅ [INFO] Migration complete!
#   ✅ Audit report saved: docs/migration_audit_*.json
```

#### 3.3 Inspect migration audit report

```bash
# Latest audit report
cat docs/migration_audit_*.json | jq '.status, .tables'

# Expected output:
# {
#   "status": "SUCCESS",
#   "tables": {
#     "hand_biometrics": { "action": "KEEP", "sourceRows": 42, "targetRows": 42, "status": "PASS" },
#     "user_hand_biometrics": { "action": "KEEP", "sourceRows": 15, "targetRows": 15, "status": "PASS" },
#     ...
#   },
#   "errors": []
# }
```

### STEP 4: Post-Migration Verification (5 min)

#### 4.1 Verify row counts

```bash
# Compare Aiven vs. Local row counts
mysql -h 127.0.0.1 -u root -p airisdrop -e "
  SELECT 
    'hand_biometrics' as table_name,
    COUNT(*) as local_rows
  FROM hand_biometrics
  UNION ALL
  SELECT 'user_hand_biometrics', COUNT(*) FROM user_hand_biometrics
  UNION ALL
  SELECT 'hand_biometric_verification_log', COUNT(*) FROM hand_biometric_verification_log
  ORDER BY table_name;
"
```

#### 4.2 Check foreign key integrity

```bash
mysql -h 127.0.0.1 -u root -p airisdrop -e "
  SET foreign_key_checks = 1;
  SELECT COUNT(*) as orphan_count
  FROM hand_biometric_verification_log hbvl
  LEFT JOIN user_hand_biometrics uhb ON hbvl.user_id = uhb.user_id
  WHERE uhb.user_id IS NULL;
"
# Expected: 0 (no orphans)
```

#### 4.3 Verify no legacy ultrasonic tables

```bash
mysql -h 127.0.0.1 -u root -p airisdrop -e "
  SELECT COUNT(*) as legacy_count
  FROM information_schema.tables
  WHERE table_schema = 'airisdrop' AND (
    table_name LIKE '%ultrasonic%'
    OR table_name LIKE '%goertzel%'
    OR table_name LIKE '%tof%'
    OR table_name LIKE '%acoustic%'
  );
"
# Expected: 0 (no legacy tables)
```

#### 4.4 Run application tests

```bash
# QA integration tests
npm run test:qa
# Expected: 31/31 passing ✅

# Redis tests
npm run test:redis
# Expected: all passing ✅

# Deadfall adversarial tests
npm run test:deadfall
# Expected: 76/0 CULPRIT ✅
```

### STEP 5: Archive Legacy Tables (Optional, if present in Aiven)

If Aiven contains legacy ultrasonic/ToF/Goertzel/acoustic tables:

```bash
# Archive legacy tables from Aiven (non-destructive)
# This is for historical record — do NOT copy to Local
mysqldump -h <AIVEN_HOST> -P 3306 -u <AIVEN_USER> -p <AIVEN_DB> \
  --tables ultrasonic_distance_measurements ultrasonic_calibration_params \
           acoustic_frequency_analysis goertzel_coefficients tof_raw_time_of_flight \
  > docs/backup_legacy_ultrasonic_tof_$(date +%s).sql 2>/dev/null || echo "No legacy tables found (expected)"

# Verify archive created (if any legacy tables existed)
ls -la docs/backup_legacy_*.sql 2>/dev/null || echo "No legacy tables to archive"
```

---

## TROUBLESHOOTING

### Issue: "FATAL: Required env var missing: AIVEN_PASSWORD"

**Solution:**
```bash
# Ensure password is set before running script
# Option 1: Set directly in shell
$env:AIVEN_PASSWORD = "your-aiven-password"

# Option 2: Source from secure location
# (e.g., 1Password, AWS Secrets Manager, HashiCorp Vault)
# Then export to environment before running script
```

### Issue: "FATAL: Failed to connect to Aiven"

**Solution:**
1. Verify Aiven host is correct: `nslookup mysql-*.aivencloud.com`
2. Verify port 3306 is open (ask Aiven support if needed)
3. Verify credentials: `mysql -h <AIVEN_HOST> -u <USER> -p <DB> -e "SELECT 1;"`
4. Check network: `ping <AIVEN_HOST>` (if ICMP allowed)

### Issue: "FATAL: Failed to connect to Local MySQL80"

**Solution:**
1. Verify MySQL80 is running: `mysql -h 127.0.0.1 -u root -p -e "SELECT 1;"`
2. Verify database exists: `mysql -h 127.0.0.1 -u root -p -e "SHOW DATABASES;"`
3. Verify password is correct: Try `mysql -h 127.0.0.1 -u root -p<PASSWORD> airisdrop -e "SELECT 1;"`

### Issue: "Migration Status: FAILED_WITH_ERRORS"

**Solution:**
1. Check migration audit report: `cat docs/migration_audit_*.json | jq '.errors'`
2. For each error, review the offending table:
   - FK constraint violations: Check parent table rows
   - Duplicate key errors: Review `ON DUPLICATE KEY UPDATE` logic
   - Type mismatches: Verify schema matches source
3. If unfixable, rollback (see Section 6 below)

### Issue: "No rows migrated (all tables empty post-migration)"

**Solution:**
1. Verify Aiven connection was successful: `cat docs/migration_audit_*.json | jq '.events[] | select(.message | contains("Connected"))'`
2. Check if Aiven DB actually has tables: `mysql -h <AIVEN_HOST> -u <USER> -p <DB> -e "SHOW TABLES;"`
3. If Aiven DB is empty, that's expected (copy an empty schema)

---

## ROLLBACK PLAN

If migration fails or data corruption is detected, rollback in <15 minutes:

### Step 1: Stop application

```bash
# If Node.js server is running locally
Ctrl+C
```

### Step 2: Restore pre-migration backup

```bash
# Find latest pre-migration backup
ls -lt docs/backup_local_premigration_*.sql | head -1

# Restore to Local MySQL80
mysql -h 127.0.0.1 -u root -p airisdrop < docs/backup_local_premigration_*.sql

# Verify restoration
mysql -h 127.0.0.1 -u root -p airisdrop -e "SHOW TABLES; SELECT COUNT(*) as total FROM information_schema.tables WHERE table_schema='airisdrop';"
```

### Step 3: Investigate root cause

```bash
# Review migration audit report
cat docs/migration_audit_*.json | jq '.errors'

# Archive migration attempt for post-mortem
mkdir -p docs/failed_migrations
cp docs/migration_audit_*.json docs/failed_migrations/
cp docs/backup_local_premigration_*.sql docs/failed_migrations/

echo "Migration failure archived for investigation. Ready to retry with corrected logic."
```

### Step 4: Retry migration (optional)

After root cause is fixed, re-run migration script:
```bash
node server/scripts/migrate_aiven_to_local.js
```

---

## SECTION 6: Environment & Deployment Notes

### Local Testing

After successful migration + test pass, Local MySQL80 contains full AirIsDrop schema.

**Database is ready for:**
- ✅ Local development (npm start)
- ✅ Integration testing (npm run test:qa)
- ✅ Adversarial testing (npm run test:deadfall)
- ✅ Performance profiling (npm run profile)
- ✅ Schema validation experiments (safe to mutate; backup available)

**Database is NOT ready for:**
- ❌ Production API serving (Render backend still connects to Aiven or new RDS)
- ❌ Public internet traffic (Local MySQL80 only on 127.0.0.1)

### Production Deployment Options (Future)

After migration validates schema correctness, DevOps team chooses:

#### Option A: Migrate Aiven→RDS (Recommended)
- Create new AWS RDS instance (MySQL 8.0.35+)
- Migrate Local→RDS using `mysqldump` + restore
- Update Render env vars to point to RDS endpoint
- Decommission Aiven instance

#### Option B: Migrate Aiven→Render MySQL Add-on
- Enable Render MySQL add-on (managed PostgreSQL or MySQL)
- Migrate Local→Render-MySQL
- Update env vars automatically by Render

#### Option C: Keep Aiven as Production Source
- Local MySQL80 remains for testing only
- Render backend continues using Aiven connection string
- Dual-write feature flag for gradual cutover (if needed)

**Decision Required:** Recommend Option A (RDS) for cost + control. Raise decision to DevOps + Infrastructure leads.

---

## POST-MIGRATION CHECKLIST

Before declaring migration complete:

- [ ] ✅ Migration script executed without errors
- [ ] ✅ Row count reconciliation report shows PASS for all tables
- [ ] ✅ Foreign key integrity check: 0 orphans
- [ ] ✅ No legacy ultrasonic/ToF/Goertzel/acoustic tables remain
- [ ] ✅ `npm run test:qa` = 31/31 passing
- [ ] ✅ `npm run test:redis` = all passing
- [ ] ✅ `npm run test:deadfall` = 76/0 CULPRIT
- [ ] ✅ `npm run ci:verify-pipeline` = all checks green
- [ ] ✅ Zero hardcoded secrets in git diff
- [ ] ✅ Zero password/token leaks in repo
- [ ] ✅ Pre-migration backup verified readable + stored safely (not committed)
- [ ] ✅ Migration audit report archived (docs/migration_audit_TIMESTAMP.json)
- [ ] ✅ This document signed off by Database Architect + DevOps lead
- [ ] ✅ Deployment decision documented (Local-only, RDS, or Render MySQL add-on)

---

## SIGN-OFF

**Migration Date:** ________________  
**Executed By:** ________________  
**Database Architect Review:** ________________ Date: ________  
**DevOps Lead Review:** ________________ Date: ________  

---

## APPENDIX: Command Reference

### Quick Local MySQL80 Tests

```bash
# Version
mysql -h 127.0.0.1 -u root -p -e "SELECT VERSION();"

# List databases
mysql -h 127.0.0.1 -u root -p -e "SHOW DATABASES;"

# List tables in airisdrop
mysql -h 127.0.0.1 -u root -p airisdrop -e "SHOW TABLES;"

# Count rows in a table
mysql -h 127.0.0.1 -u root -p airisdrop -e "SELECT COUNT(*) FROM hand_biometrics;"

# Show table schema
mysql -h 127.0.0.1 -u root -p airisdrop -e "DESCRIBE hand_biometrics;"

# Check indexes
mysql -h 127.0.0.1 -u root -p airisdrop -e "SHOW INDEXES FROM hand_biometrics;"
```

### Backup & Restore

```bash
# Full backup
mysqldump -h 127.0.0.1 -u root -p airisdrop > backup_full_$(date +%s).sql

# Schema only
mysqldump -h 127.0.0.1 -u root -p --no-data airisdrop > backup_schema_only.sql

# Data only
mysqldump -h 127.0.0.1 -u root -p --no-create-info airisdrop > backup_data_only.sql

# Single table
mysqldump -h 127.0.0.1 -u root -p airisdrop hand_biometrics > backup_hand_biometrics.sql

# Restore from backup
mysql -h 127.0.0.1 -u root -p airisdrop < backup_full_*.sql
```

### Monitor Migration in Progress

```bash
# In separate terminal, watch row counts update
watch -n 5 "mysql -h 127.0.0.1 -u root -p airisdrop -e 'SELECT SUM(TABLE_ROWS) as total_rows FROM information_schema.TABLES WHERE TABLE_SCHEMA=\"airisdrop\";'"
```

---

*End of Database Migration Execution Guide*

*All environment variables treated as SENSITIVE DATA. Never log, commit, or share passwords. Use secure vault (1Password, AWS Secrets Manager, HashiCorp Vault, Render dashboard) for credential rotation.*
