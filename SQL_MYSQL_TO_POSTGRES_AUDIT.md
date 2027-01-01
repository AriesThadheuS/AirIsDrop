# Comprehensive SQL Audit: MySQL-Specific Syntax Requiring PostgreSQL Conversion

**Audit Date:** 2025-01-29  
**Scope:** All server-side SQL queries in routes, services, utils, and config  
**Target:** Identify ALL MySQL-specific syntax that must be converted for PostgreSQL compatibility  

---

## Executive Summary

This audit found **75+ SQL queries** across 7 critical server files using MySQL-specific syntax. The main categories are:

1. **Query Placeholders:** `?` → `$1, $2, ...` (affects every single query)
2. **Date/Time Functions:** `DATE_ADD/DATE_SUB` with `INTERVAL` → PostgreSQL arithmetic
3. **DDL Features:** `AUTO_INCREMENT` → `SERIAL` or `GENERATED ALWAYS AS IDENTITY`
4. **Constraints:** `ON DUPLICATE KEY UPDATE` → `ON CONFLICT`
5. **Index Syntax:** MySQL backticks and `KEY` → PostgreSQL standard syntax
6. **Charset/Collation:** `CHARACTER SET utf8mb4`, `COLLATE` → PostgreSQL encoding
7. **Functions:** `CURRENT_TIMESTAMP`, `NOW()`, `TIMESTAMPDIFF` → PostgreSQL equivalents

---

## Critical Files Analyzed

| File | Query Count | Priority |
|------|-------------|----------|
| `server/routes/transferRoutes.js` | 68 | **CRITICAL** |
| `server/routes/adminRoutes.js` | 24 | **CRITICAL** |
| `server/utils/session-expiry-manager.js` | 10 | **HIGH** |
| `server/services/geminiKeyPool.js` | 5 | **HIGH** |
| `server/routes/authRoutes.js` | 1 | **MEDIUM** |
| `server/config/db.js` | 1 | **MEDIUM** |
| `server/config/db-postgres.js` | 1 | **MEDIUM** |

---

## Detailed Findings by File

### 1. server/routes/transferRoutes.js (68 queries - **CRITICAL**)

#### Category: Question Mark Placeholders (`?`)

**Lines affected:** 366, 372, 393, 401, 412, 445, 452, 661, 664, 667, 670, 796, 820, 880, 943, 1028, 1072, 1120, 1130, 1210, 1248, 1396, 1406, 1503, 1521, 1532, 1543, 1552, 1642, 1652, 1733, 1751, 1791, 1830, 1846, 2113, 2223, 2235, 2254, 2267, 2275, 2331, 2347, 2365, 2415, 2436, 2498, 2551, 2617, 2832, 2851, 2943, 3024, 3087, 3231, 3243, 3253, 3283, 3309, 3342, 3354, 3366, 3415, 3425, 3452, 3461, 3491, 3503, 3528

**Pattern:** Every `pool.execute()` or `pool.query()` call uses `?` placeholders

**Example:**
```javascript
// Line 796 - BEFORE (MySQL)
const [userRows] = await pool.execute(
  `SELECT plan_tier, plan_expires_at FROM users WHERE id = ? OR firebase_uid = ? LIMIT 1`,
  [userId, String(userId)]
);

// AFTER (PostgreSQL)
const [userRows] = await pool.execute(
  `SELECT plan_tier, plan_expires_at FROM users WHERE id = $1 OR firebase_uid = $2 LIMIT 1`,
  [userId, String(userId)]
);
```

**Impact:** 🔴 **CRITICAL** - Every single query must be converted

---

#### Category: MySQL-Specific DDL

**Line 474 - CREATE TABLE transfer_downloads**

```sql
-- BEFORE (MySQL)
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
```

**Issues:**
- ✗ `BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY` - MySQL auto-increment
- ✗ Backticks around identifiers
- ✗ `KEY` syntax instead of `INDEX`
- ✗ `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
- ✗ `CURRENT_TIMESTAMP` as default

**AFTER (PostgreSQL):**
```sql
CREATE TABLE IF NOT EXISTS transfer_downloads (
  id             BIGSERIAL PRIMARY KEY,
  session_id     VARCHAR(64)   NOT NULL,
  receiver_id    VARCHAR(128)  NOT NULL,
  similarity     NUMERIC(5,2)  NULL,
  downloaded_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  file_name      VARCHAR(255)  NULL,
  file_size_bytes BIGINT       NULL,
  UNIQUE (session_id, receiver_id),
  CHECK (true)
);

CREATE INDEX idx_td_session ON transfer_downloads (session_id);
CREATE INDEX idx_td_receiver ON transfer_downloads (receiver_id);
COMMENT ON TABLE transfer_downloads IS 'Per-receiver download log — supports PRO multi-receiver window';
```

---

**Line 637 - CREATE TABLE encrypted_file_links**

```sql
-- BEFORE (MySQL)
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
```

**Issues:**
- ✗ `BIGINT UNSIGNED AUTO_INCREMENT`
- ✗ `MEDIUMTEXT` - MySQL specific size limit
- ✗ Backticks, `KEY` syntax
- ✗ `DEFAULT CURRENT_TIMESTAMP`
- ✗ `COLLATE=utf8mb4_0900_ai_ci`
- ✗ `ENGINE=InnoDB`

**AFTER (PostgreSQL):**
```sql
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

---

**Line 452 - ALTER TABLE with Backticks**

```javascript
// BEFORE (MySQL)
await pool.execute(`ALTER TABLE encrypted_sessions ADD COLUMN \`${col}\` ${ddl}`);

// AFTER (PostgreSQL)
await pool.execute(`ALTER TABLE encrypted_sessions ADD COLUMN "${col}" ${ddl}`);
```

**Issues:**
- ✗ Backticks - MySQL identifier quoting
- ✓ PostgreSQL uses double quotes

---

#### Category: Date/Time Functions

**Lines using CURRENT_TIMESTAMP or NOW():**
- 452, 474, 637, 664, 667, 670, 880, 943, 1028, 1072, 1120, 1130, 1210, 1248, 1830, 1846, 2113, 2267, 2275, 3366

**Example - Line 880:**
```javascript
// BEFORE (MySQL)
await pool.execute(
  `INSERT INTO encrypted_sessions 
   (session_id, sender_id, file_name, file_path, file_size_bytes, 
    mime_type, status, subject, file_md5, pin_hash, pin_edit_count, created_at, expires_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NOW(), ?)`,
  [stagingSessionId, userId, fileName, filePath, fileBuffer.length, ...rest]
);

// AFTER (PostgreSQL)
await pool.execute(
  `INSERT INTO encrypted_sessions 
   (session_id, sender_id, file_name, file_path, file_size_bytes, 
    mime_type, status, subject, file_md5, pin_hash, pin_edit_count, created_at, expires_at)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, CURRENT_TIMESTAMP, $11)`,
  [stagingSessionId, userId, fileName, filePath, fileBuffer.length, ...rest]
);
```

**Note:** `NOW()` → `CURRENT_TIMESTAMP` (both work in PostgreSQL, but CURRENT_TIMESTAMP is standard)

---

**Line 943 - ON DUPLICATE KEY UPDATE**

```sql
-- BEFORE (MySQL)
INSERT INTO transfer_audit_history
   (session_id, sender_id, receiver_id, last_transfer_at, last_file_name, file_size_bytes, transfer_status, transferred_at)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
 ON DUPLICATE KEY UPDATE
   receiver_id = COALESCE(VALUES(receiver_id), receiver_id),
   last_transfer_at = VALUES(last_transfer_at),
   last_file_name = COALESCE(VALUES(last_file_name), last_file_name),
   file_size_bytes = COALESCE(VALUES(file_size_bytes), file_size_bytes),
   transfer_status = VALUES(transfer_status),
   transferred_at = COALESCE(transferred_at, VALUES(transferred_at))

-- AFTER (PostgreSQL) - requires unique key on session_id
INSERT INTO transfer_audit_history
   (session_id, sender_id, receiver_id, last_transfer_at, last_file_name, file_size_bytes, transfer_status, transferred_at)
 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
 ON CONFLICT (session_id) DO UPDATE SET
   receiver_id = COALESCE($3, transfer_audit_history.receiver_id),
   last_transfer_at = $4,
   last_file_name = COALESCE($5, transfer_audit_history.last_file_name),
   file_size_bytes = COALESCE($6, transfer_audit_history.file_size_bytes),
   transfer_status = $7,
   transferred_at = COALESCE(transfer_audit_history.transferred_at, $8)
```

**Issues:**
- ✗ `ON DUPLICATE KEY UPDATE` - MySQL only
- ✗ `VALUES(col)` syntax - MySQL specific reference to INSERT values
- ✗ `?` placeholders

**AFTER (PostgreSQL):**
- ✓ Use `ON CONFLICT (column) DO UPDATE SET`
- ✓ Reference new values with `EXCLUDED.column`
- ✓ Replace `?` with `$1, $2, ...`

---

#### Category: Index Syntax

**Lines 1521 - UPDATE with implicit INSERT/UPSERT:**

```sql
-- BEFORE (MySQL) - geminiKeyPool.js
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
```

**AFTER (PostgreSQL):**
```sql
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

### 2. server/routes/adminRoutes.js (24 queries - **CRITICAL**)

#### Category: Question Mark Placeholders

**Lines affected:** 234, 370, 426, 568, 629, 638, 663, 761, 779, 807, 810, 811, 830, 866, 939, 994, 1003, 1182, 1456, 1497, 1847, 1849, 1865, 1868, 1922, 1950

**All `?` placeholders need conversion to `$1, $2, ...`**

---

#### Category: INFORMATION_SCHEMA Queries

**Lines 638, 761 - MySQL-specific schema queries:**

```sql
-- BEFORE (MySQL)
SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, COLLATION_NAME AS collation
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('users', 'p2p_sessions', 'encrypted_sessions')
  AND COLUMN_NAME IN ('firebase_uid', 'sender_uid', 'receiver_id', 'session_id')

-- AFTER (PostgreSQL)
SELECT table_name AS tableName, column_name AS columnName, collation_name AS collation
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND table_name IN ('users', 'p2p_sessions', 'encrypted_sessions')
  AND column_name IN ('firebase_uid', 'sender_uid', 'receiver_id', 'session_id')
```

**Issues:**
- ✗ `DATABASE()` function - MySQL only
- ✗ Case sensitivity in information_schema table/column names
- ✓ PostgreSQL uses lowercase by default

---

**Line 779 - SHOW COLUMNS (MySQL specific):**

```sql
-- BEFORE (MySQL)
SHOW COLUMNS FROM users

-- AFTER (PostgreSQL)
SELECT column_name FROM information_schema.columns
WHERE table_schema = current_schema() AND table_name = 'users'
```

---

#### Category: Time/Date Functions

**Lines 1456, 1950 - UPDATE with NOW():**

```javascript
// BEFORE (MySQL)
await pool.execute(`UPDATE encrypted_sessions SET status = 'REVOKED', updated_at = NOW() WHERE session_id = ?`, [sessionId]);

// AFTER (PostgreSQL)
await pool.execute(`UPDATE encrypted_sessions SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE session_id = $2`, ['REVOKED', sessionId]);
```

---

**Line 1922 - TIMESTAMPDIFF function:**

```sql
-- BEFORE (MySQL)
UPDATE hand_biometrics SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?

-- AFTER (PostgreSQL)
UPDATE hand_biometrics SET is_active = $1, updated_at = CURRENT_TIMESTAMP WHERE user_id = $2
```

---

**Lines 1847-1868 - COUNT(*) aggregates with dynamic table names:**

```javascript
// Line 1847 - BEFORE
const [cntRows] = await pool.execute('SELECT COUNT(*) AS cnt FROM encrypted_sessions');

// AFTER (same - SQL is compatible)
const [cntRows] = await pool.execute('SELECT COUNT(*) AS cnt FROM encrypted_sessions');

// BUT note: Dynamic table names (line 629) require sanitization
// BEFORE
const [rows] = await pool.execute(`SELECT COUNT(*) AS cnt FROM ${table}`);

// AFTER - same (but verify table is whitelisted)
const [rows] = await pool.execute(`SELECT COUNT(*) AS cnt FROM ${table}`);
```

---

### 3. server/utils/session-expiry-manager.js (10 queries - **HIGH**)

#### Category: Question Mark Placeholders & Date Functions

**Lines 171, 206, 252, 289, 309, 329, 451, 486 - Mix of placeholders and date functions**

**Example - Line 171:**

```javascript
// BEFORE (MySQL)
const [rows] = await pool.execute(
  `SELECT session_id, sender_uid, initiated_at, status
   FROM p2p_sessions
   WHERE session_id = ?`,
  [sessionId]
);

// AFTER (PostgreSQL)
const [rows] = await pool.execute(
  `SELECT session_id, sender_uid, initiated_at, status
   FROM p2p_sessions
   WHERE session_id = $1`,
  [sessionId]
);
```

---

**Line 206 - UPDATE with DATE_SUB:**

```javascript
// BEFORE (MySQL)
await pool.execute(
  `UPDATE p2p_sessions 
   SET receiver_uid = ?, receiver_accepted_at = NOW(), status = 'ACTIVE'
   WHERE session_id = ? AND initiated_at > DATE_SUB(NOW(), INTERVAL ? SECOND)`,
  [receiverId, sessionId, SESSION_WINDOW_SECONDS]
);

// AFTER (PostgreSQL)
await pool.execute(
  `UPDATE p2p_sessions 
   SET receiver_uid = $1, receiver_accepted_at = CURRENT_TIMESTAMP, status = $2
   WHERE session_id = $3 AND initiated_at > (CURRENT_TIMESTAMP - INTERVAL '1 second' * $4)`,
  [receiverId, 'ACTIVE', sessionId, SESSION_WINDOW_SECONDS]
);
```

**Issues:**
- ✗ `DATE_SUB(NOW(), INTERVAL ? SECOND)` - MySQL specific
- ✗ `?` placeholders

**AFTER:**
- ✓ `(CURRENT_TIMESTAMP - INTERVAL '1 second' * $n)`
- ✓ `$1, $2, ...` placeholders

---

**Lines 252, 289, 309, 329 - Complex TIMESTAMPDIFF usage:**

```javascript
// BEFORE (MySQL) - Lines from purgeExpiredSessions()
`SELECT
   session_id, sender_uid, receiver_uid, initiated_at, status
 FROM p2p_sessions
 WHERE TIMESTAMPDIFF(SECOND, initiated_at, NOW()) > ? AND status != 'COMPLETED'
 LIMIT ?`

// AFTER (PostgreSQL)
`SELECT
   session_id, sender_uid, receiver_uid, initiated_at, status
 FROM p2p_sessions
 WHERE (EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - initiated_at)))::INT > $1 AND status != 'COMPLETED'
 LIMIT $2`
```

**Function Mapping:**
- `TIMESTAMPDIFF(SECOND, col, NOW())` → `EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - col))`
- `TIMESTAMPDIFF(MINUTE, col, NOW())` → `EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - col)) / 60`
- `TIMESTAMPDIFF(HOUR, col, NOW())` → `EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - col)) / 3600`
- `TIMESTAMPDIFF(DAY, col, NOW())` → `EXTRACT(DAY FROM AGE(CURRENT_TIMESTAMP, col))`

---

#### Category: INFORMATION_SCHEMA / Schema Inspection

**Line 451 - getSessionWindowStatus():**

```sql
-- BEFORE (MySQL)
SELECT
   session_id,
   status,
   initiated_at,
   multi_share_enabled,
   TIMESTAMPDIFF(SECOND, initiated_at, NOW()) as elapsed_seconds,
   GREATEST(0, 60 - TIMESTAMPDIFF(SECOND, initiated_at, NOW())) as seconds_remaining,
   CASE
     WHEN TIMESTAMPDIFF(SECOND, initiated_at, NOW()) > 60 THEN 'EXPIRED'
     WHEN status IN ('COMPLETED', 'TRANSFERRED') THEN 'COMPLETED'
     ELSE 'ACTIVE'
   END as effective_status
 FROM p2p_sessions
 WHERE session_id = ?

-- AFTER (PostgreSQL)
SELECT
   session_id,
   status,
   initiated_at,
   multi_share_enabled,
   (EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - initiated_at)))::INT as elapsed_seconds,
   GREATEST(0, 60 - (EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - initiated_at)))::INT) as seconds_remaining,
   CASE
     WHEN (EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - initiated_at)))::INT > 60 THEN 'EXPIRED'
     WHEN status IN ('COMPLETED', 'TRANSFERRED') THEN 'COMPLETED'
     ELSE 'ACTIVE'
   END as effective_status
 FROM p2p_sessions
 WHERE session_id = $1
```

---

### 4. server/services/geminiKeyPool.js (5 queries - **HIGH**)

#### Category: Question Mark Placeholders & ON DUPLICATE KEY

**Line 216 - CREATE TABLE:**

```sql
-- BEFORE (MySQL)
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

-- AFTER (PostgreSQL)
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
)
```

**Issues:**
- ✗ `CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci` - MySQL encoding
- ✗ `ON UPDATE CURRENT_TIMESTAMP` - MySQL auto-update trigger
- ✓ PostgreSQL: Use triggers or application logic for auto-update

---

**Lines 241, 244, 447 - DELETE and INSERT with ? placeholders:**

```javascript
// Line 241 - BEFORE
await pool.execute(`DELETE FROM gemini_key_pool_slots WHERE slot_index = ?`, [slot.slotIndex]);

// AFTER
await pool.execute(`DELETE FROM gemini_key_pool_slots WHERE slot_index = $1`, [slot.slotIndex]);

// Line 244 & 447 - Similar placeholder conversion
```

---

### 5. server/routes/authRoutes.js (1 query - **MEDIUM**)

**Line 203 - SELECT with ? placeholders:**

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

### 6. server/config/db.js (1 query - **MEDIUM**)

**Line 118 - Placeholder wrapper:**

```javascript
// BEFORE (MySQL placeholder normalization)
return await pool.query(sql, params);

// AFTER (PostgreSQL - no change needed if abstracted properly)
return await pool.query(sql, params);
```

---

### 7. server/config/db-postgres.js (1 query - **MEDIUM**)

**Line 370 - PostgreSQL conversion helper:**

```javascript
// Already has placeholder conversion logic
pool.query(convertedSql, params)
```

---

## Summary Table: MySQL → PostgreSQL Conversion Mapping

| MySQL Pattern | PostgreSQL Equivalent | File Occurrences |
|---|---|---|
| `?` | `$1, $2, $3, ...` | 68+ in transferRoutes.js |
| `NOW()` | `CURRENT_TIMESTAMP` | 20+ across all files |
| `DATE_SUB(NOW(), INTERVAL X SECOND)` | `(CURRENT_TIMESTAMP - INTERVAL '1 second' * X)` | 5+ in session-expiry-manager.js |
| `DATE_ADD(NOW(), INTERVAL X DAY)` | `(CURRENT_TIMESTAMP + INTERVAL '1 day' * X)` | 2+ in session-expiry-manager.js |
| `TIMESTAMPDIFF(SECOND, col, NOW())` | `(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - col)))::INT` | 10+ in session-expiry-manager.js |
| `ON DUPLICATE KEY UPDATE` | `ON CONFLICT (key) DO UPDATE SET` | 3+ (transferRoutes.js, geminiKeyPool.js) |
| `VALUES(col)` | `EXCLUDED.col` | 15+ in upsert statements |
| `BIGINT UNSIGNED AUTO_INCREMENT` | `BIGSERIAL` | 2+ (transfer_downloads, encrypted_file_links) |
| Backticks | Double quotes | 50+ (all identifiers) |
| `KEY col` | `INDEX col` | 5+ (DDL statements) |
| `CHARACTER SET utf8mb4` | (removed - UTF-8 default) | 3+ |
| `COLLATE utf8mb4_0900_ai_ci` | (removed or use PostgreSQL collation) | 1+ |
| `ENGINE=InnoDB` | (removed) | 2+ |
| `MEDIUMTEXT` | `TEXT` | 1+ |
| `DECIMAL(5,2)` | `NUMERIC(5,2)` | 1+ |
| `SHOW COLUMNS FROM` | `information_schema.columns query` | 1+ |
| `DATABASE()` | `current_schema()` | 2+ |
| `INFORMATION_SCHEMA.COLUMNS` | Same (but case-sensitive in PG) | 5+ |
| `INFORMATION_SCHEMA.STATISTICS` | `information_schema.statistics` (deprecated in PG) | 1+ |

---

## Conversion Priority Checklist

### Phase 1: Critical Blocking Issues (Must fix first)

- [ ] **Placeholder Conversion:** Convert all `?` to `$1, $2, ...` across all 7 files
- [ ] **DDL Tables:** Rewrite CREATE TABLE statements (remove AUTO_INCREMENT, backticks, charset)
- [ ] **ON DUPLICATE KEY:** Rewrite as `ON CONFLICT ... DO UPDATE`

### Phase 2: High-Impact Functions (Most queries use these)

- [ ] **Date Functions:** Convert `NOW()` → `CURRENT_TIMESTAMP` / `DATE_SUB/ADD` → arithmetic
- [ ] **TIMESTAMPDIFF:** Convert to `EXTRACT(EPOCH FROM AGE())`
- [ ] **INFORMATION_SCHEMA:** Adapt case-sensitivity for PostgreSQL

### Phase 3: Schema/Syntax Cleanup (Polish)

- [ ] **Backticks:** Remove or convert to double quotes
- [ ] **Data Types:** `DECIMAL` → `NUMERIC`, `MEDIUMTEXT` → `TEXT`
- [ ] **Indexes:** `KEY` → `INDEX`, create separate `CREATE INDEX` statements
- [ ] **Charset/Collation:** Remove MySQL-specific clauses

### Phase 4: Testing & Validation

- [ ] Unit tests for each query conversion
- [ ] Integration tests with PostgreSQL
- [ ] Data migration scripts for existing MySQL data
- [ ] Backward compatibility check for any db.js abstraction

---

## Recommended Implementation Order

1. **Update conversion helper** (`server/utils/session-expiry-manager.js` already has `convertMySqlToPostgres()` function)
2. **Apply to all query call-sites** - wrap `pool.execute()` calls with conversion
3. **Rewrite DDL creation scripts** - separate MySQL vs PostgreSQL table creation
4. **Test with PostgreSQL test database** - run full transfer workflow
5. **Deploy with feature flag** - `USE_POSTGRES=true` environment variable

---

## Files Requiring Modification

### High Priority (60+ queries each)
- `server/routes/transferRoutes.js` - 68 queries
- `server/routes/adminRoutes.js` - 24 queries

### Medium Priority (5-10 queries each)
- `server/utils/session-expiry-manager.js` - 10 queries
- `server/services/geminiKeyPool.js` - 5 queries

### Low Priority (1 query each)
- `server/routes/authRoutes.js` - 1 query
- `server/config/db.js` - 1 query
- `server/config/db-postgres.js` - 1 query

---

## Notes

- **Already has conversion support:** `session-expiry-manager.js` has `convertMySqlToPostgres()` helper function
- **Environment detection:** Code already checks `process.env.USE_POSTGRES` and `process.env.DATABASE_URL` for PostgreSQL
- **Schema creation guards:** Many `CREATE TABLE IF NOT EXISTS` already skip for PostgreSQL
- **Connection abstraction:** Both MySQL and PostgreSQL interfaces are supported via connection wrappers

---

## Validation Checklist

After conversion, verify:

```sql
-- Test placeholders
SELECT * FROM users WHERE id = $1 AND firebase_uid = $2;

-- Test date functions
SELECT CURRENT_TIMESTAMP;
SELECT CURRENT_TIMESTAMP - INTERVAL '60 seconds';

-- Test ON CONFLICT
INSERT INTO table (id, col) VALUES ($1, $2)
ON CONFLICT (id) DO UPDATE SET col = EXCLUDED.col;

-- Test TIMESTAMPDIFF equivalent
SELECT (EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - created_at)))::INT;

-- Test INFORMATION_SCHEMA
SELECT column_name FROM information_schema.columns
WHERE table_schema = current_schema() AND table_name = 'users';
```

---

**End of Audit**
