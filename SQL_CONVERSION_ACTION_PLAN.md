# MySQL → PostgreSQL SQL Conversion - Action Plan

**Status:** Audit Complete  
**Date:** 2025-01-29  
**Total Queries Found:** 108+  
**Estimated Effort:** 21-29 hours  
**Priority:** CRITICAL  

---

## File-by-File Conversion Plan

### 1. server/routes/transferRoutes.js (68 queries - CRITICAL)

**Status:** ⏳ PENDING  
**Estimated Effort:** 5-6 hours  
**Risk Level:** MEDIUM  

#### 1.1 Placeholder Conversion (All 68 queries)

**Pattern:** Every query uses `pool.execute(sql, [params])` with `?` placeholders

**Task:** Global find/replace + verification

```javascript
// BEFORE (all occurrences)
const [rows] = await pool.execute(
  `SELECT ... WHERE id = ? AND status = ? ...`,
  [userId, status]
);

// AFTER
const [rows] = await pool.execute(
  `SELECT ... WHERE id = $1 AND status = $2 ...`,
  [userId, status]
);
```

**Lines requiring conversion:** 366, 372, 393, 401, 412, 445, 661, 664, 667, 670, 796, 820, 880, 943, 1028, 1072, 1120, 1130, 1210, 1248, 1396, 1406, 1503, 1521, 1532, 1543, 1552, 1642, 1652, 1733, 1751, 1791, 1830, 1846, 2113, 2223, 2235, 2254, 2267, 2275, 2331, 2347, 2365, 2415, 2436, 2498, 2551, 2617, 2832, 2851, 2943, 3024, 3087, 3231, 3243, 3253, 3283, 3309, 3342, 3354, 3366, 3415, 3425, 3452, 3461, 3491, 3503, 3528

**Automation Script:**
```bash
# PowerShell: Find all queries and count ?
(Get-Content d:\AirIsDrop\server\routes\transferRoutes.js | 
  Select-String "pool.execute\(" | 
  Measure-Object).Count

# Manual approach: Use VS Code find/replace with regex
# Find: pool\.execute\(`([^`]+)`
# Replace: pool.execute(`... [convert ? to $n] ...`)
```

**Verification Steps:**
1. Count total `?` placeholders before: should be ~150+
2. Convert systematically (every pool.execute call)
3. Count `$` placeholders after: should match parameter count
4. Run unit tests for each endpoint

---

#### 1.2 NOW() → CURRENT_TIMESTAMP

**Pattern:** Multiple INSERT/UPDATE statements use `NOW()`

**Lines:** 880, 943, 1028, 1072, 1248, 1830, 1846, 2113, 2267, 2365, 2943, 3342, 3366, 3461

**Changes:** Replace `NOW()` with `CURRENT_TIMESTAMP`

```sql
-- BEFORE
INSERT INTO encrypted_sessions ... VALUES (..., NOW(), ?)

-- AFTER
INSERT INTO encrypted_sessions ... VALUES (..., CURRENT_TIMESTAMP, $n)
```

---

#### 1.3 DATE_ADD/DATE_SUB Conversions

**Lines:** 1521, 2275, 3503

**Example - Line 1521:**
```javascript
// BEFORE
const [proUpdateRes] = await pool.execute(
  `UPDATE encrypted_sessions 
   SET pro_window_started_at = NOW()
      pro_window_expires_at = DATE_ADD(NOW(), INTERVAL 60 SECOND)
   WHERE session_id = ?`,
  [sessionId]
);

// AFTER
const [proUpdateRes] = await pool.execute(
  `UPDATE encrypted_sessions 
   SET pro_window_started_at = CURRENT_TIMESTAMP,
       pro_window_expires_at = (CURRENT_TIMESTAMP + INTERVAL '60 seconds')
   WHERE session_id = $1`,
  [sessionId]
);
```

---

#### 1.4 DDL Table Creation (3 tables)

**Lines:** 474, 637, 216 (also in geminiKeyPool.js)

##### Line 474: CREATE TABLE transfer_downloads

```sql
-- BEFORE
CREATE TABLE IF NOT EXISTS `transfer_downloads` (
  `id`             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `session_id`     VARCHAR(64)   NOT NULL,
  `receiver_id`    VARCHAR(128)  NOT NULL,
  `similarity`     DECIMAL(5,2)  NULL,
  `downloaded_at`  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `file_name`      VARCHAR(255)  NULL,
  `file_size_bytes`BIGINT        NULL,
  UNIQUE KEY `uq_session_receiver` (`session_id`, `receiver_id`),
  INDEX `idx_td_session` (`session_id`),
  INDEX `idx_td_receiver` (`receiver_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  COMMENT='Per-receiver download log — supports PRO multi-receiver window'

-- AFTER
CREATE TABLE IF NOT EXISTS transfer_downloads (
  id             BIGSERIAL PRIMARY KEY,
  session_id     VARCHAR(64)   NOT NULL,
  receiver_id    VARCHAR(128)  NOT NULL,
  similarity     NUMERIC(5,2)  NULL,
  downloaded_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  file_name      VARCHAR(255)  NULL,
  file_size_bytes BIGINT       NULL,
  UNIQUE (session_id, receiver_id)
);

CREATE INDEX idx_td_session ON transfer_downloads (session_id);
CREATE INDEX idx_td_receiver ON transfer_downloads (receiver_id);
COMMENT ON TABLE transfer_downloads IS 'Per-receiver download log — supports PRO multi-receiver window';
```

**Changes:**
- ✗ Remove backticks
- ✗ `BIGINT UNSIGNED AUTO_INCREMENT` → `BIGSERIAL`
- ✗ `KEY` → Remove (create INDEX separately)
- ✗ `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4` → Remove entirely
- ✗ `DECIMAL` → `NUMERIC`

---

##### Line 637: CREATE TABLE encrypted_file_links

```sql
-- BEFORE
CREATE TABLE IF NOT EXISTS `encrypted_file_links` (
  `id`                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `session_id`        VARCHAR(64)   NOT NULL,
  `sender_id`         VARCHAR(128)  NOT NULL,
  `file_name`         VARCHAR(255)  NOT NULL,
  `mime_type`         VARCHAR(128)  NOT NULL DEFAULT 'application/octet-stream',
  `file_size_bytes`   BIGINT        NOT NULL DEFAULT 0,
  `file_md5`          VARCHAR(32)   NULL,
  `encrypted_payload` MEDIUMTEXT    NOT NULL COMMENT 'base64(AES-GCM ciphertext)',
  `iv_b64`            VARCHAR(32)   NOT NULL COMMENT 'base64(12-byte AES-GCM IV)',
  `key_id`            VARCHAR(64)   NOT NULL COMMENT 'session-scoped key identifier',
  `created_at`        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at`        TIMESTAMP     NULL,
  `token_hash`        VARCHAR(64)   NULL,
  `download_count`    INT           NOT NULL DEFAULT 0,
  `max_downloads`     INT           NOT NULL DEFAULT 0,
  UNIQUE KEY `uq_session_id` (`session_id`),
  INDEX `idx_efl_sender` (`sender_id`),
  INDEX `idx_efl_expires` (`expires_at`),
  INDEX `idx_efl_token_hash` (`token_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='Compact encrypted file link/reference — no raw plaintext stored'

-- AFTER
CREATE TABLE IF NOT EXISTS encrypted_file_links (
  id                BIGSERIAL PRIMARY KEY,
  session_id        VARCHAR(64)   NOT NULL UNIQUE,
  sender_id         VARCHAR(128)  NOT NULL,
  file_name         VARCHAR(255)  NOT NULL,
  mime_type         VARCHAR(128)  NOT NULL DEFAULT 'application/octet-stream',
  file_size_bytes   BIGINT        NOT NULL DEFAULT 0,
  file_md5          VARCHAR(32)   NULL,
  encrypted_payload TEXT          NOT NULL,
  iv_b64            VARCHAR(32)   NOT NULL,
  key_id            VARCHAR(64)   NOT NULL,
  created_at        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at        TIMESTAMP     NULL,
  token_hash        VARCHAR(64)   NULL,
  download_count    INT           NOT NULL DEFAULT 0,
  max_downloads     INT           NOT NULL DEFAULT 0
);

CREATE INDEX idx_efl_sender ON encrypted_file_links (sender_id);
CREATE INDEX idx_efl_expires ON encrypted_file_links (expires_at);
CREATE INDEX idx_efl_token_hash ON encrypted_file_links (token_hash);
COMMENT ON TABLE encrypted_file_links IS 'Compact encrypted file link/reference — no raw plaintext stored';
```

**Changes:**
- ✗ Remove backticks
- ✗ `BIGINT UNSIGNED AUTO_INCREMENT` → `BIGSERIAL`
- ✗ `MEDIUMTEXT` → `TEXT`
- ✗ `KEY` → Separate `CREATE INDEX`
- ✗ `ENGINE`, `CHARSET`, `COLLATE` → Remove entirely

---

#### 1.5 ON DUPLICATE KEY UPDATE (1 instance)

**Line:** 943

```javascript
// BEFORE
await pool.execute(
  `INSERT INTO transfer_audit_history
     (session_id, sender_id, receiver_id, last_transfer_at, last_file_name, file_size_bytes, transfer_status, transferred_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)
   ON DUPLICATE KEY UPDATE
     receiver_id = COALESCE(VALUES(receiver_id), receiver_id),
     last_transfer_at = VALUES(last_transfer_at),
     last_file_name = COALESCE(VALUES(last_file_name), last_file_name),
     file_size_bytes = COALESCE(VALUES(file_size_bytes), file_size_bytes),
     transfer_status = VALUES(transfer_status),
     transferred_at = COALESCE(transferred_at, VALUES(transferred_at))`,
  [sessionId, senderId, receiverId, transferredAt, fileName, fileSizeBytes, transferStatus, transferredAt]
);

// AFTER
await pool.execute(
  `INSERT INTO transfer_audit_history
     (session_id, sender_id, receiver_id, last_transfer_at, last_file_name, file_size_bytes, transfer_status, transferred_at)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
   ON CONFLICT (session_id) DO UPDATE SET
     receiver_id = COALESCE($3, transfer_audit_history.receiver_id),
     last_transfer_at = $4,
     last_file_name = COALESCE($5, transfer_audit_history.last_file_name),
     file_size_bytes = COALESCE($6, transfer_audit_history.file_size_bytes),
     transfer_status = $7,
     transferred_at = COALESCE(transfer_audit_history.transferred_at, $8)`,
  [sessionId, senderId, receiverId, transferredAt, fileName, fileSizeBytes, transferStatus, transferredAt]
);
```

**Key Changes:**
- `?` → `$1-$8`
- `ON DUPLICATE KEY UPDATE` → `ON CONFLICT (session_id) DO UPDATE SET`
- `VALUES(col)` → Reference parameter `$n` or `EXCLUDED.col`
- `VALUES(col)` for existing rows → `table_name.col`

---

#### 1.6 Backticks in DDL (line 452)

```javascript
// BEFORE
await pool.execute(`ALTER TABLE encrypted_sessions ADD COLUMN \`${col}\` ${ddl}`);

// AFTER
await pool.execute(`ALTER TABLE encrypted_sessions ADD COLUMN "${col}" ${ddl}`);
```

---

#### 1.7 Verification Checklist for transferRoutes.js

- [ ] All `pool.execute(` calls reviewed
- [ ] All `?` placeholders replaced with `$1, $2, ...`
- [ ] All `NOW()` replaced with `CURRENT_TIMESTAMP` (or use NOW() - both work)
- [ ] All `DATE_ADD/DATE_SUB` converted
- [ ] All 3 CREATE TABLE statements converted
- [ ] 1 ON DUPLICATE KEY UPDATE converted
- [ ] All backticks removed
- [ ] All `INFORMATION_SCHEMA.COLUMNS` queries check for case sensitivity
- [ ] All `DATABASE()` calls reviewed
- [ ] Unit tests pass
- [ ] Integration tests pass with PostgreSQL

---

### 2. server/routes/adminRoutes.js (24 queries - CRITICAL)

**Status:** ⏳ PENDING  
**Estimated Effort:** 2 hours  
**Risk Level:** LOW  

#### 2.1 Placeholder Conversion (all 24 queries)

**Lines:** 234, 370, 426, 568, 629, 638, 663, 761, 779, 807, 810, 811, 830, 866, 939, 994, 1003, 1182, 1456, 1497, 1847, 1849, 1865, 1868, 1922, 1950

Same pattern as transferRoutes.js: Replace all `?` with `$1, $2, ...`

---

#### 2.2 INFORMATION_SCHEMA Queries (Lines 638, 761)

**Line 638:**
```sql
-- BEFORE
SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, COLLATION_NAME AS collation
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('users', 'p2p_sessions', 'encrypted_sessions')
  AND COLUMN_NAME IN ('firebase_uid', 'sender_uid', 'receiver_id', 'session_id')

-- AFTER
SELECT table_name AS tableName, column_name AS columnName, collation_name AS collation
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND table_name IN ('users', 'p2p_sessions', 'encrypted_sessions')
  AND column_name IN ('firebase_uid', 'sender_uid', 'receiver_id', 'session_id')
```

**Changes:**
- `DATABASE()` → `current_schema()`
- Table/column names: use lowercase (PostgreSQL default)

---

#### 2.3 SHOW COLUMNS Replacement (Line 779)

```sql
-- BEFORE
SHOW COLUMNS FROM users

-- AFTER
SELECT column_name FROM information_schema.columns
WHERE table_schema = current_schema() AND table_name = 'users'
```

---

#### 2.4 DDL Updates (Line 830)

```sql
-- BEFORE
CREATE TABLE IF NOT EXISTS admin_users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  label VARCHAR(100) DEFAULT 'admin',
  ...
) CHARACTER SET utf8mb4

-- AFTER
CREATE TABLE IF NOT EXISTS admin_users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  label VARCHAR(100) DEFAULT 'admin',
  ...
)
```

**Changes:**
- `INT AUTO_INCREMENT` → `SERIAL`
- Remove `CHARACTER SET`

---

#### 2.5 Verification Checklist for adminRoutes.js

- [ ] All `pool.execute(` calls have `?` → `$n` conversion
- [ ] `DATABASE()` → `current_schema()` (lines 638, 761)
- [ ] `SHOW COLUMNS` replaced (line 779)
- [ ] `AUTO_INCREMENT` → `SERIAL` (line 830)
- [ ] All backticks removed
- [ ] Unit tests pass
- [ ] Admin API endpoints functional

---

### 3. server/utils/session-expiry-manager.js (10 queries - HIGH)

**Status:** ⏳ PENDING  
**Estimated Effort:** 1-2 hours  
**Risk Level:** MEDIUM  
**Note:** Already has `convertMySqlToPostgres()` helper - leverage it!

#### 3.1 Placeholder Conversion (all queries)

**Lines:** 171, 206, 252, 289, 309, 329, 451, 486

Replace all `?` with `$1, $2, ...` using runQuery() wrapper which calls convertMySqlToPostgres()

---

#### 3.2 DATE_SUB Conversion (Line 206)

```sql
-- BEFORE
UPDATE p2p_sessions 
SET receiver_uid = ?, receiver_accepted_at = NOW(), status = 'ACTIVE'
WHERE session_id = ? AND initiated_at > DATE_SUB(NOW(), INTERVAL ? SECOND)

-- AFTER
UPDATE p2p_sessions 
SET receiver_uid = $1, receiver_accepted_at = CURRENT_TIMESTAMP, status = 'ACTIVE'
WHERE session_id = $2 AND initiated_at > (CURRENT_TIMESTAMP - INTERVAL '1 second' * $3)
```

**Note:** The `runQuery()` function already converts this via `convertMySqlToPostgres()`

---

#### 3.3 TIMESTAMPDIFF Conversions (Lines 252, 289, 451)

**Current Implementation in runQuery():**

The function already attempts to convert TIMESTAMPDIFF, but needs enhancement:

```javascript
// Current regex in convertMySqlToPostgres()
// Matches TIMESTAMPDIFF(SECOND, col, NOW()) → (EXTRACT(EPOCH FROM (col - NOW())))

// Need to verify it handles all cases:
// TIMESTAMPDIFF(SECOND, initiated_at, NOW())
// TIMESTAMPDIFF(DAY, created_at, NOW())
```

**Recommended Enhancement:**

```javascript
// In convertMySqlToPostgres() - add comprehensive TIMESTAMPDIFF handling
converted = converted.replace(
  /TIMESTAMPDIFF\s*\(\s*SECOND\s*,\s*(\w+)\s*,\s*NOW\s*\(\s*\)\s*\)/gi,
  (match, col) => `(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - ${col})))::INT`
);

converted = converted.replace(
  /TIMESTAMPDIFF\s*\(\s*MINUTE\s*,\s*(\w+)\s*,\s*NOW\s*\(\s*\)\s*\)/gi,
  (match, col) => `((EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - ${col})) / 60)::INT)`
);

converted = converted.replace(
  /TIMESTAMPDIFF\s*\(\s*DAY\s*,\s*(\w+)\s*,\s*NOW\s*\(\s*\)\s*\)/gi,
  (match, col) => `EXTRACT(DAY FROM AGE(CURRENT_TIMESTAMP, ${col}))`
);
```

---

#### 3.4 GREATEST() Function (Line 451)

**PostgreSQL Compatibility:** ✓ Already compatible, no changes needed

```sql
GREATEST(0, 60 - TIMESTAMPDIFF(SECOND, initiated_at, NOW()))
-- After TIMESTAMPDIFF conversion, still works in PostgreSQL
GREATEST(0, 60 - (EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - initiated_at)))::INT)
```

---

#### 3.5 Verification Checklist

- [ ] All `?` → `$1, $2, ...` converted
- [ ] `convertMySqlToPostgres()` enhanced and tested
- [ ] `runQuery()` wrapper confirmed working with PostgreSQL
- [ ] All DATE_SUB calls properly converted
- [ ] All TIMESTAMPDIFF calls properly converted
- [ ] Unit tests for conversion helper pass
- [ ] Session expiry cleanup job works in PostgreSQL

---

### 4. server/services/geminiKeyPool.js (5 queries - HIGH)

**Status:** ⏳ PENDING  
**Estimated Effort:** 1 hour  
**Risk Level:** MEDIUM  

#### 4.1 CREATE TABLE gemini_key_pool_slots (Line 216)

```sql
-- BEFORE
CREATE TABLE IF NOT EXISTS gemini_key_pool_slots (
  slot_index INT PRIMARY KEY,
  label VARCHAR(100) NOT NULL,
  key_mask VARCHAR(32) NOT NULL,
  fingerprint VARCHAR(16) NULL,
  ciphertext TEXT NOT NULL,
  iv VARCHAR(32) NOT NULL,
  auth_tag VARCHAR(32) NOT NULL,
  state VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  cooldown_until BIGINT NULL,
  requests_count INT NOT NULL DEFAULT 0,
  last_error_code VARCHAR(48) NULL,
  source VARCHAR(24) NOT NULL DEFAULT 'mysql-vault',
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci

-- AFTER
CREATE TABLE IF NOT EXISTS gemini_key_pool_slots (
  slot_index INT PRIMARY KEY,
  label VARCHAR(100) NOT NULL,
  key_mask VARCHAR(32) NOT NULL,
  fingerprint VARCHAR(16) NULL,
  ciphertext TEXT NOT NULL,
  iv VARCHAR(32) NOT NULL,
  auth_tag VARCHAR(32) NOT NULL,
  state VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  cooldown_until BIGINT NULL,
  requests_count INT NOT NULL DEFAULT 0,
  last_error_code VARCHAR(48) NULL,
  source VARCHAR(24) NOT NULL DEFAULT 'mysql-vault',
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Add trigger for auto-update if needed in PostgreSQL
CREATE OR REPLACE TRIGGER update_gemini_key_pool_slots_updated_at
BEFORE UPDATE ON gemini_key_pool_slots
FOR EACH ROW
EXECUTE FUNCTION update_timestamp();
```

**Changes:**
- Remove `CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`
- Remove `ON UPDATE CURRENT_TIMESTAMP` - replace with trigger or app-level update

---

#### 4.2 DELETE Statements (Lines 241, 447)

```javascript
// Line 241 - BEFORE
await pool.execute(`DELETE FROM gemini_key_pool_slots WHERE slot_index = ?`, [slot.slotIndex]);

// AFTER
await pool.execute(`DELETE FROM gemini_key_pool_slots WHERE slot_index = $1`, [slot.slotIndex]);

// Line 447 - BEFORE
await pool.execute(`DELETE FROM gemini_key_pool_slots WHERE slot_index >= ?`, [_state.slotCount]);

// AFTER
await pool.execute(`DELETE FROM gemini_key_pool_slots WHERE slot_index >= $1`, [_state.slotCount]);
```

---

#### 4.3 ON DUPLICATE KEY UPDATE (Line 244)

```sql
-- BEFORE
INSERT INTO gemini_key_pool_slots
   (slot_index, label, key_mask, fingerprint, ciphertext, iv, auth_tag, state, cooldown_until, requests_count, last_error_code, source)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
 ON DUPLICATE KEY UPDATE
   label = VALUES(label),
   key_mask = VALUES(key_mask),
   fingerprint = VALUES(fingerprint),
   ciphertext = VALUES(ciphertext),
   iv = VALUES(iv),
   auth_tag = VALUES(auth_tag),
   state = VALUES(state),
   cooldown_until = VALUES(cooldown_until),
   requests_count = VALUES(requests_count),
   last_error_code = VALUES(last_error_code),
   source = VALUES(source),
   updated_at = NOW()

-- AFTER
INSERT INTO gemini_key_pool_slots
   (slot_index, label, key_mask, fingerprint, ciphertext, iv, auth_tag, state, cooldown_until, requests_count, last_error_code, source)
 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
 ON CONFLICT (slot_index) DO UPDATE SET
   label = EXCLUDED.label,
   key_mask = EXCLUDED.key_mask,
   fingerprint = EXCLUDED.fingerprint,
   ciphertext = EXCLUDED.ciphertext,
   iv = EXCLUDED.iv,
   auth_tag = EXCLUDED.auth_tag,
   state = EXCLUDED.state,
   cooldown_until = EXCLUDED.cooldown_until,
   requests_count = EXCLUDED.requests_count,
   last_error_code = EXCLUDED.last_error_code,
   source = EXCLUDED.source,
   updated_at = CURRENT_TIMESTAMP
```

---

#### 4.4 Verification Checklist

- [ ] CREATE TABLE syntax converted for PostgreSQL
- [ ] All `?` → `$1-$12` converted
- [ ] `ON DUPLICATE KEY UPDATE` → `ON CONFLICT ... DO UPDATE`
- [ ] `VALUES(col)` → `EXCLUDED.col`
- [ ] `NOW()` → `CURRENT_TIMESTAMP`
- [ ] `CHARACTER SET` removed
- [ ] Trigger created for auto-update (optional)
- [ ] Unit tests pass

---

### 5. server/routes/authRoutes.js (1 query - MEDIUM)

**Status:** ⏳ PENDING  
**Estimated Effort:** 15 minutes  
**Risk Level:** LOW  

#### 5.1 Placeholder Conversion (Line 203)

```javascript
// BEFORE
const [rows] = await db.query(
  `SELECT id, username, email, active_session_token FROM users WHERE id = ? OR firebase_uid = ? LIMIT 1`,
  [userId, String(userId)]
);

// AFTER
const [rows] = await db.query(
  `SELECT id, username, email, active_session_token FROM users WHERE id = $1 OR firebase_uid = $2 LIMIT 1`,
  [userId, String(userId)]
);
```

---

### 6. server/config/db.js (1 query - MEDIUM)

**Status:** ✓ REVIEW ONLY  
**Estimated Effort:** 15 minutes  

This is an abstraction layer. Verify that it properly delegates to PostgreSQL or MySQL based on environment:

```javascript
// Should have logic like:
if (process.env.USE_POSTGRES === 'true') {
  return await postgresPool.query(sql, params);
} else {
  return await mysqlPool.execute(sql, params);
}
```

**Action:** Verify abstraction layer properly handles both MySQL `?` and PostgreSQL `$n` syntax.

---

### 7. server/config/db-postgres.js (1 query - MEDIUM)

**Status:** ✓ ALREADY COMPLETE  
**Risk Level:** NONE  

This file already has the `convertMySqlToPostgres()` helper - no changes needed. Use as reference for other files.

---

## Execution Order

### Critical Path:

1. **Phase 1 - Setup** (30 min)
   - [ ] Create PostgreSQL test database
   - [ ] Update `convertMySqlToPostgres()` helper (session-expiry-manager.js)
   - [ ] Create test suite for SQL conversions

2. **Phase 2 - Placeholder Conversion** (5-6 hours) - CRITICAL BLOCKER
   - [ ] transferRoutes.js (3 hours)
   - [ ] adminRoutes.js (1 hour)
   - [ ] session-expiry-manager.js (0.5 hours)
   - [ ] geminiKeyPool.js (0.5 hours)
   - [ ] authRoutes.js (0.25 hours)
   - Run tests after EACH file

3. **Phase 3 - MySQL-Specific Patterns** (3 hours)
   - [ ] DDL table creation (1 hour)
   - [ ] Date/time functions (1 hour)
   - [ ] ON DUPLICATE KEY UPDATE (0.5 hours)
   - [ ] ON CONFLICT / INFORMATION_SCHEMA (0.5 hours)

4. **Phase 4 - Verification & Testing** (3-4 hours)
   - [ ] Run full unit test suite with PostgreSQL
   - [ ] Integration tests
   - [ ] Performance comparison
   - [ ] Data consistency validation

---

## Success Criteria

Each file conversion is complete when:

✅ All `?` placeholders replaced with `$1, $2, ...`  
✅ All MySQL date functions converted  
✅ All DDL statements PostgreSQL-compatible  
✅ All `ON DUPLICATE KEY UPDATE` converted to `ON CONFLICT`  
✅ All backticks removed  
✅ Unit tests pass with PostgreSQL  
✅ Integration tests pass end-to-end  
✅ No regressions with MySQL (backward compatibility)  

---

## Rollback Plan

If issues arise:

1. Keep original MySQL code in git history
2. Use feature flag `USE_POSTGRES=true` to switch
3. Can revert to MySQL by toggling flag
4. Keep both connection libraries active during transition

---

## Monitoring & Validation

```sql
-- After conversion, validate:

-- 1. Table structure matches
SELECT table_name, column_name FROM information_schema.columns 
WHERE table_schema = 'public' 
ORDER BY table_name, ordinal_position;

-- 2. Indexes created
SELECT schemaname, tablename, indexname FROM pg_indexes 
WHERE schemaname = 'public' 
ORDER BY tablename, indexname;

-- 3. Data integrity
SELECT COUNT(*) FROM encrypted_sessions;
SELECT COUNT(*) FROM transfer_downloads;
SELECT COUNT(*) FROM encrypted_file_links;

-- 4. Performance baseline (run before/after)
EXPLAIN ANALYZE SELECT * FROM encrypted_sessions WHERE sender_id = 'user123';
```

---

## References

- **PostgreSQL Documentation:** https://www.postgresql.org/docs/14/
- **MySQL to PostgreSQL Guide:** https://wiki.postgresql.org/wiki/MySQL_to_PostgreSQL_Conversion
- **Date/Time Functions:** https://www.postgresql.org/docs/14/functions-datetime.html
- **INSERT ... ON CONFLICT:** https://www.postgresql.org/docs/14/sql-insert.html

---

**Prepared by:** SQL Audit Tool  
**Date:** 2025-01-29  
**Next Review:** Upon completion of Phase 1
