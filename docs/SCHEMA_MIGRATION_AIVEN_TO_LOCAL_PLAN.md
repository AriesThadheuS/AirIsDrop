# Aiven MySQL → Local MySQL80 Schema & Data Migration Plan

**Principal Database Architect & Migration Engineer**  
**Date:** 2026-12-23  
**Scope:** Zero-leak, audited migration of AirIsDrop schema from Aiven (source) to Local MySQL80:3306 (target)

---

## SECTION A: Pre-Flight Checklist (Mandatory)

### A1. Environment Variables (NEVER logged or committed)

Required env vars (passed out-of-band via secure channel):
- `AIVEN_HOST` — Aiven MySQL hostname (e.g., `mysql-*.aivencloud.com`)
- `AIVEN_PORT` — Aiven MySQL port (default 3306)
- `AIVEN_USER` — Aiven MySQL user (e.g., `default`, `avnadmin`)
- `AIVEN_PASSWORD` — Aiven MySQL password (high-entropy string, 20+ chars)
- `AIVEN_DB` — Aiven database name (e.g., `airisdrop`, `default`)

**Local MySQL80 Target:**
- `DB_HOST` — 127.0.0.1 (local only; no external connectivity)
- `DB_PORT` — 3306 (default)
- `DB_USER` — root (or service account with CREATE/INSERT/UPDATE/DELETE grants)
- `DB_PASSWORD` — Local MySQL80 root password (provided out-of-band)
- `DB_NAME` — airisdrop (target database name)

### A2. Prerequisites

- ✅ Local MySQL80 instance running on localhost:3306
- ✅ `airisdrop` database exists on Local MySQL80
- ✅ All .env secrets stored in secure vault (Render dashboard, 1Password, etc.) — **NEVER hardcoded**
- ✅ Backup tool available: `mysqldump` or native MySQL backup utilities
- ✅ Network isolation: Local MySQL80 is NOT publicly accessible (no data exfil risk)

### A3. Backup Strategy

**Step 1: Logical backup of Aiven source (non-destructive read)**
```bash
# Generate full schema + data dump from Aiven
# SYNTAX: mysqldump -h HOST -u USER -p DB > file.sql
# Output: docs/backup_aiven_source_TIMESTAMP.sql (not committed; .gitignore)
```

**Step 2: Backup pre-migration state of Local MySQL80 `airisdrop`**
```bash
# Preserve any existing tables/rows in local instance
# Output: docs/backup_local_premigration_TIMESTAMP.sql (kept for 7 days)
```

---

## SECTION B: Deep Schema Reconciliation

### B1. Aiven Source Schema Inventory

**Discovery Task:** Execute on Aiven connection

```sql
-- B1-1: List all tables
SELECT table_schema, table_name, table_rows, data_length, index_length
FROM information_schema.tables
WHERE table_schema = 'airisdrop'
ORDER BY table_name;

-- B1-2: List all columns
SELECT table_name, column_name, column_type, is_nullable, column_key, extra
FROM information_schema.columns
WHERE table_schema = 'airisdrop'
ORDER BY table_name, ordinal_position;

-- B1-3: Foreign keys
SELECT constraint_name, table_name, column_name, referenced_table_name, referenced_column_name
FROM information_schema.key_column_usage
WHERE table_schema = 'airisdrop' AND referenced_table_name IS NOT NULL;

-- B1-4: Indexes
SELECT table_name, index_name, column_name, seq_in_index
FROM information_schema.statistics
WHERE table_schema = 'airisdrop' AND index_name != 'PRIMARY'
ORDER BY table_name, index_name;
```

**Expected Core Tables (from code audit):**
- `hand_biometrics` — User biometric profiles (landmark vectors, cipher keys)
- `user_hand_biometrics` — Alternative biometric storage (from schema_biometrics.sql)
- `hand_biometric_verification_log` — Audit trail of verification attempts
- `hand_registration_sessions` — Temporary multi-step registration tracking
- `transfer_verification_pairs` — Sender/receiver biometric matching
- `hand_landmark_snapshots` — Debug/training data (MediaPipe raw snapshots)
- `users` — User accounts + auth (Firebase UID, roles, created_at)
- `encrypted_sessions` — P2P transfer session storage (session_id, nonce, auth keys)
- `transfer_audit_history` — Transfer completion logs (sender, receiver, timestamp, status)
- `payment_orders` — Razorpay/Stripe order records (amount, gateway_id, status)
- `webhook_events` — Incoming payment webhook events (timestamp, raw_body, verification_id)
- Possible legacy tables: `ultrasonic_*`, `acoustic_*`, `goertzel_*`, `tof_*` — **CANDIDATES FOR PRUNING**

### B2. Local MySQL80 Target Schema Inventory

```sql
-- Same queries as B1, but on Local MySQL80 `airisdrop` database
-- Purpose: Compare pre-existing state to avoid data loss
```

### B3. Repo Schema Definitions

**Files to audit:**
- `server/db/schema_biometrics.sql` — Canonical hand biometrics schema (5 core tables + views)
- `server/db/migrate_hand_biometrics.sql` — Migration for `hand_biometrics` table
- `server/routes/*.js` — Actual queries used by the application

**Result:** Establish **SOURCE OF TRUTH** for which tables are active.

---

## SECTION C: Reconciliation Decision Matrix

| Table | Aiven Exists? | Local Pre-Exists? | Repo Definition? | Decision | Action |
|-------|---------------|-------------------|------------------|----------|--------|
| `hand_biometrics` | ? | ? | ✅ migrate_hand_biometrics.sql | KEEP | Copy all rows + verify PK integrity |
| `user_hand_biometrics` | ? | ? | ✅ schema_biometrics.sql | KEEP | Copy all rows + verify unique bio_sha256 |
| `hand_biometric_verification_log` | ? | ? | ✅ schema_biometrics.sql | KEEP | Copy all rows + FK integrity |
| `hand_registration_sessions` | ? | ? | ✅ schema_biometrics.sql | KEEP | Copy all rows (TTL-based cleanup OK) |
| `transfer_verification_pairs` | ? | ? | ✅ schema_biometrics.sql | KEEP | Copy all rows + FK to hand_biometrics |
| `hand_landmark_snapshots` | ? | ? | ✅ schema_biometrics.sql | KEEP | Copy all rows (debug/training data) |
| `users` | ? | ? | Inferred from authRoutes.js | KEEP | Migrate all rows + Firebase UID integrity |
| `encrypted_sessions` | ? | ? | Inferred from p2pRoutes.js | KEEP | Migrate all rows + nonce uniqueness |
| `transfer_audit_history` | ? | ? | Inferred from transferRoutes.js | KEEP | Migrate all rows (immutable audit trail) |
| `payment_orders` | ? | ? | Inferred from paymentRoutes.js | KEEP | Migrate all rows + webhook correlation |
| `webhook_events` | ? | ? | Inferred from paymentRoutes.js | KEEP | Migrate all rows + verification status |
| `ultrasonic_*` | ? | ✗ | ✗ PRUNED | PRUNE | Archive to backup file; do NOT copy |
| `acoustic_*` | ? | ✗ | ✗ PRUNED | PRUNE | Archive to backup file; do NOT copy |
| `goertzel_*` | ? | ✗ | ✗ PRUNED | PRUNE | Archive to backup file; do NOT copy |
| `tof_*` | ? | ✗ | ✗ PRUNED | PRUNE | Archive to backup file; do NOT copy |

---

## SECTION D: Safe Data Transfer (Idempotent Upserts)

### D1. Schema Creation on Local MySQL80 (Idempotent)

Execute schema DDL files on target, in order:

```sql
-- Step 1: Create biometric schema (source of truth)
SOURCE server/db/schema_biometrics.sql;

-- Step 2: Create hand_biometrics migration table
SOURCE server/db/migrate_hand_biometrics.sql;

-- Step 3: Verify all tables created
SHOW TABLES IN airisdrop;
```

**Validation:** All expected tables present; no errors during schema creation.

### D2. Data Transfer (INSERT ... ON DUPLICATE KEY UPDATE)

**Strategy:** Deterministic, idempotent upserts keyed on primary/unique columns.

**For each table (in dependency order):**

```sql
-- Example: hand_biometrics (key: user_id, gesture_type)
INSERT INTO airisdrop.hand_biometrics 
  (user_id, landmark_vector, gesture_type, biometric_cipher_key, cipher_salt, updated_at)
SELECT 
  user_id, landmark_vector, gesture_type, biometric_cipher_key, cipher_salt, NOW()
FROM aiven_staging.hand_biometrics
ON DUPLICATE KEY UPDATE
  landmark_vector = VALUES(landmark_vector),
  biometric_cipher_key = VALUES(biometric_cipher_key),
  cipher_salt = VALUES(cipher_salt),
  updated_at = NOW();

-- Verify counts
SELECT COUNT(*) as target_rows FROM airisdrop.hand_biometrics;
```

**Data Flow:**
1. Connect to Aiven; extract table (via temporary staging DB or remote connection)
2. Load into Local MySQL80 target using parameterized batch INSERT
3. After each table: verify row count matches source ± expected deltas
4. If rows missing: halt migration; investigate + archive Delta Report

### D3. Foreign Key & Referential Integrity

**After all data transferred:**

```sql
-- Enable foreign key checks (may be disabled during bulk load)
SET foreign_key_checks = 1;

-- Test referential integrity
SELECT COUNT(*) FROM hand_biometric_verification_log hbvl
LEFT JOIN user_hand_biometrics uhb ON hbvl.user_id = uhb.user_id
WHERE uhb.user_id IS NULL;  -- Should return 0 (no orphans)

-- Repair any FK constraint violations
-- IF orphans found, DELETE from child table or INSERT missing parent
```

### D4. Normalize Biometric Status Columns

**Task:** Ensure no stale `is_active` flags on quarantined rows.

```sql
-- Check for inconsistent is_active flags
SELECT COUNT(*) FROM hand_biometrics
WHERE is_active = TRUE AND quarantine_status IN ('COMPROMISED', 'DELETED');

-- If found, set is_active = FALSE
UPDATE hand_biometrics
SET is_active = FALSE
WHERE quarantine_status IN ('COMPROMISED', 'DELETED');
```

### D5. Prune Legacy Ultrasonic / Acoustic / Goertzel / ToF Tables

**Before deletion, archive to separate file:**

```sql
-- Archive ultrasonic tables to standalone backup
mysqldump -h 127.0.0.1 -u root -p airisdrop \
  ultrasonic_* acoustic_* goertzel_* tof_* \
  > docs/backup_legacy_ultrasonic_tof_TIMESTAMP.sql;

-- Drop from target database
DROP TABLE IF EXISTS ultrasonic_distance_measurements;
DROP TABLE IF EXISTS ultrasonic_calibration_params;
DROP TABLE IF EXISTS acoustic_frequency_analysis;
DROP TABLE IF EXISTS goertzel_coefficients;
DROP TABLE IF EXISTS tof_raw_time_of_flight;
-- ... (all legacy tables)

-- Verify no ultrasonic columns remain
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'airisdrop' AND column_name LIKE '%ultrasonic%'
   OR table_schema = 'airisdrop' AND column_name LIKE '%goertzel%'
   OR table_schema = 'airisdrop' AND column_name LIKE '%tof%';
-- Should return 0 rows
```

---

## SECTION E: Verification & Parity Testing

### E1. Row Count Reconciliation

```sql
-- Generate report: Source vs Pre-Migration vs Post-Migration
SELECT 
  'hand_biometrics' as table_name,
  (SELECT COUNT(*) FROM aiven_source.hand_biometrics) as aiven_rows,
  (SELECT COUNT(*) FROM airisdrop_premigration.hand_biometrics) as local_pre_rows,
  (SELECT COUNT(*) FROM airisdrop.hand_biometrics) as local_post_rows,
  'KEEP' as action
UNION ALL
SELECT 
  'user_hand_biometrics',
  (SELECT COUNT(*) FROM aiven_source.user_hand_biometrics),
  (SELECT COUNT(*) FROM airisdrop_premigration.user_hand_biometrics),
  (SELECT COUNT(*) FROM airisdrop.user_hand_biometrics),
  'KEEP'
UNION ALL
-- ... (all KEEP tables)
ORDER BY table_name;
```

**Expected Result:**
- Aiven row count ≈ Local post-migration row count (unless deltas are documented)
- Pre-migration local rows preserved OR explicitly merged

### E2. Checksum / Sampling Verification

```sql
-- Sample 10 random rows from each core table
-- Compute MD5(CONCAT(columns)) to detect data corruption

SELECT 
  id,
  MD5(CONCAT(user_id, landmark_vector, gesture_type)) as row_checksum
FROM airisdrop.hand_biometrics
ORDER BY RAND()
LIMIT 10;
```

### E3. Foreign Key Integrity Audit

```sql
-- Check all foreign key constraints
SELECT constraint_name, table_name, column_name, referenced_table_name
FROM information_schema.key_column_usage
WHERE table_schema = 'airisdrop' AND referenced_table_name IS NOT NULL;

-- Verify no orphaned child rows
SELECT COUNT(*) as orphan_count
FROM transfer_verification_pairs tvp
LEFT JOIN user_hand_biometrics uhb_sender ON tvp.sender_user_id = uhb_sender.user_id
LEFT JOIN user_hand_biometrics uhb_receiver ON tvp.receiver_user_id = uhb_receiver.user_id
WHERE uhb_sender.user_id IS NULL OR uhb_receiver.user_id IS NULL;
-- Should be 0
```

### E4. Residual Ultrasonic / Hygiene Check

```sql
-- Verify NO ultrasonic tables remain
SELECT TABLE_NAME FROM information_schema.TABLES
WHERE TABLE_SCHEMA = 'airisdrop'
  AND TABLE_NAME LIKE '%ultrasonic%'
   OR TABLE_NAME LIKE '%goertzel%'
   OR TABLE_NAME LIKE '%tof%'
   OR TABLE_NAME LIKE '%acoustic%';
-- Should return empty result set

-- Verify NO ultrasonic columns remain
SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = 'airisdrop'
  AND (COLUMN_NAME LIKE '%ultrasonic%'
   OR COLUMN_NAME LIKE '%goertzel%'
   OR COLUMN_NAME LIKE '%tof%'
   OR COLUMN_NAME LIKE '%acoustic%');
-- Should return empty result set
```

---

## SECTION F: Environment Mapping & Deployment Notes

### F1. Local Testing Configuration

**`.env.local` (not committed):**
```
NODE_ENV=development
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=root
DB_PASSWORD=<from-env-vault>
DB_NAME=airisdrop
DB_SSL=false
DB_SOCKET_PATH=
```

**Verification:**
```bash
npm run test:qa
npm run test:redis
npm run ci:verify-pipeline
```

### F2. Render Deployment Considerations

**Current:** Render `srv-dc6fr497lnhs73f1e7hg` backend cannot reach `localhost:3306` (no tunnel).

**Post-Migration Options:**
1. **Option A (Recommended):** Migrate Local MySQL80 to Aiven managed database (reverse), then point Render to Aiven connection string.
2. **Option B:** Use AWS RDS or Render MySQL add-on + update Render env vars to point to public MySQL endpoint.
3. **Option C (Dev/Test Only):** Keep Local MySQL80 for local testing; Render continues using existing Aiven instance (dual-write during transition).

**Decision:** To be made by DevOps team based on infrastructure roadmap.

### F3. Zero-Secret-Leak Verification

**Before committing or deploying:**

```bash
# F3-1: Scan all files for hardcoded secrets
git diff HEAD~1 --name-only | while read f; do
  if grep -qiE 'password|secret|token|key|credential' "$f"; then
    echo "⚠️  $f contains secret-like keywords — review before commit"
  fi
done

# F3-2: Verify .env* files are gitignored
cat .gitignore | grep -E '\.env'

# F3-3: Verify no plaintext DB URIs in source
grep -r 'mysql://.*:.*@' server/ --include='*.js' || echo "✅ No plaintext URIs found"

# F3-4: Verify no console.log() of connection strings
grep -r "console.log.*connection\|console.log.*pool\|console.log.*password" server/ --include='*.js' || echo "✅ No DB logs found"
```

---

## SECTION G: Rollback Plan

**If migration fails or data corruption detected:**

1. **Stop application** (prevent further writes to Local MySQL80)
2. **Restore pre-migration backup** (from Section A, Step 2):
   ```bash
   mysql -h 127.0.0.1 -u root -p airisdrop < docs/backup_local_premigration_TIMESTAMP.sql
   ```
3. **Investigate root cause** (data loss, FK violation, encoding issue, etc.)
4. **Archive migration attempt** (logs, diagnostics) for post-mortem
5. **Re-run migration** with corrected logic

**Timeline:** <15 min for full rollback (assuming backup file is valid).

---

## SECTION H: Post-Migration Checklist

- [ ] All core tables present (`SHOW TABLES IN airisdrop`)
- [ ] Row counts reconciled (Aiven ≈ Local post-migration)
- [ ] Foreign key integrity verified (0 orphans)
- [ ] No ultrasonic/legacy tables/columns remain
- [ ] `npm run test:qa` = 31/31 passing
- [ ] `npm run ci:verify-pipeline` = all checks green
- [ ] Zero hardcoded secrets in repo
- [ ] Zero password/token leaks in git diff
- [ ] Pre-migration backup verified readable
- [ ] Migration logs archived (docs/migration_audit_TIMESTAMP.md)
- [ ] Deployment decision: Local vs. RDS vs. Aiven (for production Render)

---

## APPENDIX: Commands Reference

### Quick Test (Local MySQL80)

```bash
# Test connectivity
mysql -h 127.0.0.1 -u root -p -e "SELECT VERSION();"

# Show databases
mysql -h 127.0.0.1 -u root -p -e "SHOW DATABASES;"

# Show tables in airisdrop
mysql -h 127.0.0.1 -u root -p airisdrop -e "SHOW TABLES;"

# Show schema for a table
mysql -h 127.0.0.1 -u root -p airisdrop -e "DESCRIBE hand_biometrics;"
```

### Backup Commands

```bash
# Full backup (source + data)
mysqldump -h 127.0.0.1 -u root -p airisdrop > backup_airisdrop_TIMESTAMP.sql

# Schema only
mysqldump -h 127.0.0.1 -u root -p --no-data airisdrop > backup_schema_only.sql

# Data only
mysqldump -h 127.0.0.1 -u root -p --no-create-info airisdrop > backup_data_only.sql

# Single table
mysqldump -h 127.0.0.1 -u root -p airisdrop hand_biometrics > backup_hand_biometrics.sql
```

### Restore Commands

```bash
# Full restore
mysql -h 127.0.0.1 -u root -p airisdrop < backup_airisdrop_TIMESTAMP.sql

# Single table from backup
mysql -h 127.0.0.1 -u root -p airisdrop < backup_hand_biometrics.sql
```

---

**End of Migration Plan**

---

*This document is a comprehensive, audited guide for migrating AirIsDrop schema from Aiven to Local MySQL80 with zero data loss and full referential integrity verification. All secrets remain out-of-band; no credentials are logged or committed.*
