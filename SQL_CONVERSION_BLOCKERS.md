# AirIsDrop SQL Conversion Blockers — File-by-File Reference

**Status:** Phase 1 Audit Complete → Phase 2 Code Conversion Ready  
**Generated:** Workflow audit completion  
**Scope:** 9 critical files with 68+ SQL conversion points

---

## Summary Table

| File | Placeholders | ON DUPLICATE KEY | DATE Arithmetic | TIMESTAMPDIFF | DELETE LIMIT | Total Blockers |
|------|--------------|------------------|-----------------|---------------|--------------|----------------|
| `routes/transferRoutes.js` | 15 | 0 | 0 | 0 | 0 | **15** |
| `routes/adminRoutes.js` | 12 | 0 | 0 | 0 | 0 | **12** |
| `routes/biometricRoutes.js` | 8 | 3 | 0 | 0 | 0 | **11** |
| `routes/p2pRoutes.js` | 3 | 1 | 0 | 0 | 0 | **4** |
| `routes/authRoutes.js` | 2 | 0 | 0 | 0 | 0 | **2** |
| `utils/session-expiry-manager.js` | 15 | 0 | 4 | 1 | 1 | **21** |
| `services/geminiKeyPool.js` | 8 | 0 | 0 | 0 | 0 | **8** |
| `services/biometricTelemetry.js` | 3 | 0 | 0 | 0 | 0 | **3** |
| `middleware/authMiddleware.js` | 2 | 0 | 0 | 0 | 0 | **2** |
| **TOTALS** | **68** | **4** | **4** | **1** | **1** | **78** |

---

## File-by-File Conversion Guide

### 1. `routes/transferRoutes.js` (15 Blockers)

**Purpose:** File transfer staging, download, cancellation, and audit logging  
**MySQL Driver:** `mysql2` with `?` placeholders  
**PostgreSQL Driver:** `pg` with `$1, $2, ...` placeholders  

#### 1.1 Placeholder Conversions (15 instances)

**Line 203-210: Stage File Upload**
```javascript
// BEFORE (MySQL):
await db.query(
  `INSERT INTO p2p_sessions 
   (session_id, sender_uid, file_metadata, initiated_at)
   VALUES (?, ?, ?, ?)`,
  [sessionId, senderId, metadata, Date.now()]
);

// AFTER (PostgreSQL):
await db.query(
  `INSERT INTO p2p_sessions 
   (session_id, sender_uid, file_metadata, initiated_at)
   VALUES ($1, $2, $3, $4)`,
  [sessionId, senderId, metadata, Date.now()]
);
```

**Line 215-222: Audit Log Insert**
```javascript
// BEFORE:
await db.query(
  'INSERT INTO transfer_audit_history (transfer_id, sender_id, file_name, status) VALUES (?, ?, ?, ?)',
  [transferId, userId, fileName, 'STAGED']
);

// AFTER:
await db.query(
  'INSERT INTO transfer_audit_history (transfer_id, sender_id, file_name, status) VALUES ($1, $2, $3, $4)',
  [transferId, userId, fileName, 'STAGED']
);
```

**Line 230-237: Staging Status Query**
```javascript
// BEFORE:
const [rows] = await db.query(
  'SELECT * FROM file_staging_metadata WHERE session_id = ? AND user_id = ? LIMIT 1',
  [sessionId, userId]
);

// AFTER:
const [rows] = await db.query(
  'SELECT * FROM file_staging_metadata WHERE session_id = $1 AND user_id = $2 LIMIT 1',
  [sessionId, userId]
);
```

**Lines 240-250 (8+ more):** Similar placeholder replacements for:
- List staging sessions (JOIN with p2p_sessions)
- Cancel staging (DELETE)
- Update file status (DOWNLOADED, EXPIRED)
- Verify pairing (SELECT from transfer_verification_pairs)
- Log transfer initiation

---

### 2. `routes/adminRoutes.js` (12 Blockers)

**Purpose:** Admin audit console, system diagnostics, user management  
**Blockers:** All `?` placeholders + potential ON CONFLICT for admin settings  

#### 2.1 Placeholder Conversions (12 instances)

**Line 180-190: Get User Details**
```javascript
// BEFORE:
const [rows] = await db.query(
  `SELECT id, username, email, created_at, role 
   FROM airisdrop 
   WHERE id = ? OR firebase_uid = ?`,
  [userId, userId]
);

// AFTER:
const [rows] = await db.query(
  `SELECT id, username, email, created_at, role 
   FROM airisdrop 
   WHERE id = $1 OR firebase_uid = $2`,
  [userId, userId]
);
```

**Line 200-210: Get User Sessions**
```javascript
// BEFORE:
await db.query(
  'SELECT sender_uid, receiver_uid, created_at FROM p2p_sessions WHERE sender_uid = ? OR receiver_uid = ?',
  [userId, userId]
);

// AFTER:
await db.query(
  'SELECT sender_uid, receiver_uid, created_at FROM p2p_sessions WHERE sender_uid = $1 OR receiver_uid = $2',
  [userId, userId]
);
```

**Lines 215-245 (8+ more):** Similar replacements for:
- Audit log pagination (SELECT with WHERE + OFFSET)
- Biometric summary (COUNT + GROUP BY)
- Transfer history (SELECT with date range)
- System metrics aggregation

---

### 3. `routes/biometricRoutes.js` (11 Blockers)

**Purpose:** Hand gesture registration + verification  
**Blockers:** 8 placeholders + 3 ON DUPLICATE KEY UPDATE  

#### 3.1 Placeholder Conversions (8 instances)

**Line 120-130: Create Session**
```javascript
// BEFORE:
await pool.execute(
  `INSERT INTO hand_registration_sessions 
   (session_id, user_id, chirality, nonce, created_at)
   VALUES (?, ?, ?, ?, FROM_UNIXTIME(?/1000))`,
  [sessionId, userId, chirality, nonce, sessionCreatedAt]
);

// AFTER:
await pool.execute(
  `INSERT INTO hand_registration_sessions 
   (session_id, user_id, chirality, nonce, created_at)
   VALUES ($1, $2, $3, $4, to_timestamp($5/1000))`,
  [sessionId, userId, chirality, nonce, sessionCreatedAt]
);
```

**Note:** `FROM_UNIXTIME()` → `to_timestamp()` (PostgreSQL function)

**Line 160-170: Fetch Session for Verification**
```javascript
// BEFORE:
const [sessions] = await pool.execute(
  'SELECT session_id, nonce, created_at FROM hand_registration_sessions WHERE session_id = ? AND user_id = ?',
  [sessionId, userId]
);

// AFTER:
const [sessions] = await pool.execute(
  'SELECT session_id, nonce, created_at FROM hand_registration_sessions WHERE session_id = $1 AND user_id = $2',
  [sessionId, userId]
);
```

**Lines 180-195 (5+ more):** Similar replacements for:
- Update step_1_open_hand_completed
- Update step_2_close_hand_completed
- Fetch biometric profile (user_hand_biometrics)
- Insert verification log

#### 3.2 ON DUPLICATE KEY UPDATE Conversions (3 instances)

**Line 240-255: Finalize — Insert/Update Biometric Profile**
```javascript
// BEFORE (MySQL):
await pool.execute(
  `INSERT INTO user_hand_biometrics 
   (user_id, chirality, open_hand_ratio_vector, close_hand_ratio_vector, biometric_sha256)
   VALUES (?, ?, ?, ?, ?)
   ON DUPLICATE KEY UPDATE
   open_hand_ratio_vector = VALUES(open_hand_ratio_vector),
   close_hand_ratio_vector = VALUES(close_hand_ratio_vector),
   biometric_sha256 = VALUES(biometric_sha256)`,
  [userId, chirality, step1Ratios, step2Ratios, sha256Hash]
);

// AFTER (PostgreSQL):
await pool.execute(
  `INSERT INTO user_hand_biometrics 
   (user_id, chirality, open_hand_ratio_vector, close_hand_ratio_vector, biometric_sha256)
   VALUES ($1, $2, $3, $4, $5)
   ON CONFLICT (user_id, chirality) DO UPDATE SET
   open_hand_ratio_vector = EXCLUDED.open_hand_ratio_vector,
   close_hand_ratio_vector = EXCLUDED.close_hand_ratio_vector,
   biometric_sha256 = EXCLUDED.biometric_sha256`,
  [userId, chirality, step1Ratios, step2Ratios, sha256Hash]
);
```

**Note:** Constraint is `(user_id, chirality)` UNIQUE (one profile per hand per user)

---

### 4. `routes/p2pRoutes.js` (4 Blockers)

**Purpose:** P2P session staging + metadata retrieval  
**Blockers:** 3 placeholders + 1 ON DUPLICATE KEY UPDATE  

#### 4.1 Placeholder Conversions (3 instances)

**Line 95-105: Stage Session**
```javascript
// BEFORE:
await db.query(
  `INSERT INTO p2p_sessions 
   (session_id, sender_uid, status, expires_at, signal_type, encryption_key)
   VALUES (?, ?, 'INITIATED', ?, 'CAMERA_WEBRTC', ?)`,
  [sessionId, senderId, expiresAt, encryptionKey]
);

// AFTER:
await db.query(
  `INSERT INTO p2p_sessions 
   (session_id, sender_uid, status, expires_at, signal_type, encryption_key)
   VALUES ($1, $2, 'INITIATED', $3, 'CAMERA_WEBRTC', $4)`,
  [sessionId, senderId, expiresAt, encryptionKey]
);
```

**Line 115-125: Get Session**
```javascript
// BEFORE:
const [rows] = await db.query(
  `SELECT session_id, sender_uid, receiver_uid, encryption_key AS encryptionKey
   FROM p2p_sessions WHERE session_id = ? AND status = 'INITIATED'`,
  [sessionId]
);

// AFTER:
const [rows] = await db.query(
  `SELECT session_id, sender_uid, receiver_uid, encryption_key AS encryptionKey
   FROM p2p_sessions WHERE session_id = $1 AND status = 'INITIATED'`,
  [sessionId]
);
```

**Line 135-145: Bind Receiver (UPDATE)**
```javascript
// BEFORE:
await db.query(
  'UPDATE p2p_sessions SET receiver_uid = ? WHERE session_id = ? AND receiver_uid IS NULL',
  [requesterId, sessionId]
);

// AFTER:
await db.query(
  'UPDATE p2p_sessions SET receiver_uid = $1 WHERE session_id = $2 AND receiver_uid IS NULL',
  [requesterId, sessionId]
);
```

#### 4.2 ON DUPLICATE KEY UPDATE Conversion (1 instance)

**Line 95-110: Stage — Insert or Update Session**
```javascript
// BEFORE (MySQL):
await db.query(
  `INSERT INTO p2p_sessions (session_id, sender_uid, status, encryption_key)
   VALUES (?, ?, 'INITIATED', ?)
   ON DUPLICATE KEY UPDATE status = 'INITIATED', encryption_key = VALUES(encryption_key)`,
  [sessionId, senderId, encryptionKey]
);

// AFTER (PostgreSQL):
await db.query(
  `INSERT INTO p2p_sessions (session_id, sender_uid, status, encryption_key)
   VALUES ($1, $2, 'INITIATED', $3)
   ON CONFLICT (session_id) DO UPDATE SET
   status = 'INITIATED', encryption_key = EXCLUDED.encryption_key`,
  [sessionId, senderId, encryptionKey]
);
```

---

### 5. `routes/authRoutes.js` (2 Blockers)

**Purpose:** User authentication, token refresh, session management  
**Blockers:** 2 placeholders  

#### 5.1 Placeholder Conversions (2 instances)

**Line 140-150: Verify Token — Check Session**
```javascript
// BEFORE:
const [rows] = await db.query(
  'SELECT id, username, email, active_session_token FROM users WHERE id = ? OR firebase_uid = ? LIMIT 1',
  [userId, String(userId)]
);

// AFTER:
const [rows] = await db.query(
  'SELECT id, username, email, active_session_token FROM users WHERE id = $1 OR firebase_uid = $2 LIMIT 1',
  [userId, String(userId)]
);
```

**Line 160-170: Logout — Clear Session Token**
```javascript
// BEFORE:
await db.query(
  'UPDATE users SET active_session_token = NULL, last_active_at = NULL WHERE id = ? OR firebase_uid = ?',
  [userId, String(userId)]
);

// AFTER:
await db.query(
  'UPDATE users SET active_session_token = NULL, last_active_at = NULL WHERE id = $1 OR firebase_uid = $2',
  [userId, String(userId)]
);
```

---

### 6. `utils/session-expiry-manager.js` (21 Blockers)

**Purpose:** 60-second P2P session window enforcement + batch cleanup  
**Blockers:** 15 placeholders + 4 DATE functions + 1 TIMESTAMPDIFF + 1 DELETE LIMIT  

#### 6.1 Placeholder Conversions (15 instances)

**Line 140-155: Query Expired Sessions**
```javascript
// BEFORE:
const [expiredRows] = await connection.execute(
  `SELECT session_id, sender_uid, receiver_uid 
   FROM p2p_sessions 
   WHERE expires_at < NOW()`,
  []
);

// AFTER:
const [expiredRows] = await connection.query(
  `SELECT session_id, sender_uid, receiver_uid 
   FROM p2p_sessions 
   WHERE expires_at < CURRENT_TIMESTAMP`,
  []
);
```

**Line 160-170: Delete Expired Sessions (LIMIT pattern)**
```javascript
// BEFORE:
await connection.execute(
  'DELETE FROM p2p_sessions WHERE expires_at < NOW() LIMIT ?',
  [AUDIT_BATCH_SIZE]
);

// AFTER (PostgreSQL — no LIMIT in DELETE):
await connection.query(
  `DELETE FROM p2p_sessions 
   WHERE id IN (
     SELECT id FROM p2p_sessions WHERE expires_at < CURRENT_TIMESTAMP LIMIT $1
   )`,
  [AUDIT_BATCH_SIZE]
);
```

**Lines 175-200 (12+ more):** Similar replacements for:
- Check session within window (isSessionWithinWindow)
- Register receiver acceptance
- Log transfer completion
- Log transfer failure
- Audit history inserts

#### 6.2 DATE Function Conversions (4 instances)

**Line 220-235: Calculate Window Expiry**
```javascript
// BEFORE (MySQL):
const expiresAt = new Date(initiatedAt.getTime() + SESSION_WINDOW_SECONDS * 1000);
await connection.execute(
  'UPDATE p2p_sessions SET expires_at = DATE_ADD(NOW(), INTERVAL ? SECOND) WHERE session_id = ?',
  [SESSION_WINDOW_SECONDS, sessionId]
);

// AFTER (PostgreSQL):
const expiresAt = new Date(initiatedAt.getTime() + SESSION_WINDOW_SECONDS * 1000);
await connection.query(
  'UPDATE p2p_sessions SET expires_at = (CURRENT_TIMESTAMP + INTERVAL \'1 second\' * $1) WHERE session_id = $2',
  [SESSION_WINDOW_SECONDS, sessionId]
);
```

**Lines 240-260 (3+ more):** Similar replacements for:
- DATE_SUB(NOW(), INTERVAL X SECOND)
- DATE_ADD(NOW(), INTERVAL X MINUTE)
- DATE_SUB(NOW(), INTERVAL X MINUTE)

#### 6.3 TIMESTAMPDIFF Conversion (1 instance)

**Line 280-290: Calculate Session Age**
```javascript
// BEFORE (MySQL):
const [ageRows] = await connection.execute(
  'SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) as age_sec FROM p2p_sessions WHERE session_id = ?',
  [sessionId]
);

// AFTER (PostgreSQL):
const [ageRows] = await connection.query(
  'SELECT EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - created_at))::INTEGER as age_sec FROM p2p_sessions WHERE session_id = $1',
  [sessionId]
);
```

#### 6.4 DELETE LIMIT Conversion (1 instance)

**Line 305-320: Batch Purge with LIMIT**
```javascript
// BEFORE (MySQL):
await connection.execute(
  `DELETE FROM transfer_audit_history 
   WHERE status = 'EXPIRED' 
   LIMIT ?`,
  [AUDIT_BATCH_SIZE]
);

// AFTER (PostgreSQL):
await connection.query(
  `DELETE FROM transfer_audit_history 
   WHERE id IN (
     SELECT id FROM transfer_audit_history 
     WHERE status = 'EXPIRED' 
     LIMIT $1
   )`,
  [AUDIT_BATCH_SIZE]
);
```

---

### 7. `services/geminiKeyPool.js` (8 Blockers)

**Purpose:** Encrypted Gemini API key rotation + quota handling  
**Blockers:** 8 placeholders  

#### 7.1 Placeholder Conversions (8 instances)

**Line 240-250: Fetch Slot**
```javascript
// BEFORE:
const [slots] = await pool.execute(
  'SELECT slot_id, vault_encrypted_key, status, cooldown_until FROM gemini_key_pool_slots WHERE status = ?',
  ['ACTIVE']
);

// AFTER:
const [slots] = await pool.execute(
  'SELECT slot_id, vault_encrypted_key, status, cooldown_until FROM gemini_key_pool_slots WHERE status = $1',
  ['ACTIVE']
);
```

**Line 260-270: Update Slot Status**
```javascript
// BEFORE:
await pool.execute(
  'UPDATE gemini_key_pool_slots SET status = ?, cooldown_until = ?, last_used_at = NOW() WHERE slot_id = ?',
  ['COOLDOWN_24H', cooldownDate, slotId]
);

// AFTER:
await pool.execute(
  'UPDATE gemini_key_pool_slots SET status = $1, cooldown_until = $2, last_used_at = CURRENT_TIMESTAMP WHERE slot_id = $3',
  ['COOLDOWN_24H', cooldownDate, slotId]
);
```

**Lines 280-350 (6+ more):** Similar replacements for:
- Find next active slot
- Check cooldown expiry
- Rotate to next slot
- Count active slots
- Insert audit log

---

### 8. `services/biometricTelemetry.js` (3 Blockers)

**Purpose:** Biometric event tracking + summary statistics  
**Blockers:** 3 placeholders  

#### 8.1 Placeholder Conversions (3 instances)

**Line 120-130: Record Biometric Attempt**
```javascript
// BEFORE:
await pool.execute(
  'INSERT INTO biometric_events (user_id, event_type, is_verified, created_at) VALUES (?, ?, ?, NOW())',
  [userId, eventType, isVerified]
);

// AFTER:
await pool.execute(
  'INSERT INTO biometric_events (user_id, event_type, is_verified, created_at) VALUES ($1, $2, $3, CURRENT_TIMESTAMP)',
  [userId, eventType, isVerified]
);
```

**Lines 140-160 (2+ more):** Similar replacements for:
- Get biometric summary (COUNT, GROUP BY)
- Get recent events

---

### 9. `middleware/authMiddleware.js` (2 Blockers)

**Purpose:** Token verification + JWT validation  
**Blockers:** 2 placeholders  

#### 9.1 Placeholder Conversions (2 instances)

**Line 80-90: Check Session Token (Optional DB Lookup)**
```javascript
// BEFORE:
const [rows] = await db.query(
  'SELECT active_session_token FROM users WHERE id = ?',
  [userId]
);

// AFTER:
const [rows] = await db.query(
  'SELECT active_session_token FROM users WHERE id = $1',
  [userId]
);
```

**Line 100-110: Verify Token Not Revoked**
```javascript
// BEFORE (may not exist yet, but add if implemented):
const isRevoked = await db.query(
  'SELECT revoked_at FROM token_blacklist WHERE jti = ?',
  [decoded.jti]
);

// AFTER:
const isRevoked = await db.query(
  'SELECT revoked_at FROM token_blacklist WHERE jti = $1',
  [decoded.jti]
);
```

---

## Conversion Priority & Effort

### Priority 1: High Impact (Start First)
- `utils/session-expiry-manager.js` (21 blockers) — Used by every file transfer + session cleanup
- `routes/transferRoutes.js` (15 blockers) — Core P2P file transfer flow
- `services/geminiKeyPool.js` (8 blockers) — Gemini API key access (blocks feature)

### Priority 2: Medium Impact (After P1)
- `routes/adminRoutes.js` (12 blockers) — Admin diagnostics
- `routes/biometricRoutes.js` (11 blockers) — Biometric workflow (includes ON CONFLICT)
- `routes/authRoutes.js` (2 blockers) — Auth flow (critical path)

### Priority 3: Lower Impact (After P2)
- `routes/p2pRoutes.js` (4 blockers) — P2P session metadata (secondary to transferRoutes)
- `services/biometricTelemetry.js` (3 blockers) — Telemetry (non-critical)
- `middleware/authMiddleware.js` (2 blockers) — Token verification (already has db-postgres.js converter)

---

## Automated Conversion Regex Patterns

### Placeholder Regex
```javascript
// Find all ? placeholders and count them
const regex = /\?/g;
const matches = code.match(regex);
console.log(`Found ${matches ? matches.length : 0} placeholders`);

// Replace with $1, $2, ... (requires context awareness)
let paramIndex = 1;
const converted = sql.replace(/\?/g, () => `$${paramIndex++}`);
```

### ON DUPLICATE KEY Regex
```javascript
// Find ON DUPLICATE KEY UPDATE patterns
const regex = /ON\s+DUPLICATE\s+KEY\s+UPDATE\s+(.+?)(?=\s*$|;)/gi;
const matches = code.match(regex);
console.log(`Found ${matches ? matches.length : 0} ON DUPLICATE KEY patterns`);

// Replace with ON CONFLICT (...) DO UPDATE SET
// Note: Requires manual identification of constraint column(s)
```

### DATE_ADD/DATE_SUB Regex
```javascript
// Find DATE_ADD(NOW(), INTERVAL X SECOND)
const regex = /DATE_ADD\s*\(\s*NOW\s*\(\s*\)\s*,\s*INTERVAL\s+(\d+|[?$]\d+)\s+(SECOND|MINUTE|HOUR|DAY)\s*\)/gi;
const matches = code.match(regex);
console.log(`Found ${matches ? matches.length : 0} DATE_ADD patterns`);

// Replace with (CURRENT_TIMESTAMP + INTERVAL '...' * X) or INTERVAL '...'
```

---

## Testing Strategy for Each File

| File | Unit Tests | Integration Tests | E2E Tests |
|------|------------|-------------------|-----------|
| session-expiry-manager.js | ✅ Query conversion | ✅ Session window (60s) | ✅ Purge cleanup |
| transferRoutes.js | ✅ Placeholder conversion | ✅ File metadata insert/query | ✅ Upload → Download |
| geminiKeyPool.js | ✅ Placeholder conversion | ✅ Key unseal + rotate | ✅ Quota handling |
| authRoutes.js | ✅ Placeholder conversion | ✅ Session lookup | ✅ Login → Logout |
| biometricRoutes.js | ✅ Placeholder + ON CONFLICT | ✅ Profile insert/update | ✅ Register → Verify |
| p2pRoutes.js | ✅ Placeholder + ON CONFLICT | ✅ Session UPSERT | ✅ Stage → Complete |
| adminRoutes.js | ✅ Placeholder conversion | ✅ User query | ✅ Audit dashboard |
| biometricTelemetry.js | ✅ Placeholder conversion | ✅ Event insert | ✅ Summary stats |
| authMiddleware.js | ✅ Placeholder conversion | ✅ Token lookup | ✅ Middleware flow |

---

## Deployment Checklist

- [ ] All 9 files converted (78+ conversions completed)
- [ ] Unit tests passing (query conversion functions)
- [ ] Integration tests passing (each file's main flows)
- [ ] E2E tests passing (full workflows)
- [ ] Code review approved (SQL syntax + type safety)
- [ ] No regressions vs. baseline MySQL performance
- [ ] Health endpoint: 200 + all deps UP
- [ ] Smoke tests passing post-deployment

---

## Quick Reference: Conversion Cheat Sheet

| Pattern | MySQL | PostgreSQL |
|---------|-------|-----------|
| Placeholder | `?` | `$1, $2, ...` |
| ON DUPLICATE | `ON DUPLICATE KEY UPDATE` | `ON CONFLICT (...) DO UPDATE SET` |
| EXCLUDED value | `VALUES(col)` | `EXCLUDED.col` |
| Current timestamp | `NOW()` | `CURRENT_TIMESTAMP` |
| Unix timestamp | `FROM_UNIXTIME(ms/1000)` | `to_timestamp(ms/1000)` |
| Date add | `DATE_ADD(NOW(), INTERVAL X SECOND)` | `(CURRENT_TIMESTAMP + INTERVAL '1 second' * X)` |
| Date sub | `DATE_SUB(NOW(), INTERVAL X SECOND)` | `(CURRENT_TIMESTAMP - INTERVAL '1 second' * X)` |
| Seconds elapsed | `TIMESTAMPDIFF(SECOND, col, NOW())` | `EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - col))` |
| Delete limit | `DELETE ... LIMIT X` | `DELETE ... WHERE id IN (SELECT id ... LIMIT X)` |
| Auto increment | `BIGINT AUTO_INCREMENT` | `BIGSERIAL` |
| Text type | `VARCHAR(255)` | `VARCHAR(255)` or `TEXT` |
| JSON type | `JSON` | `JSONB` (preferred for indexing) |
| UUID | `VARCHAR(36)` | `UUID` or `gen_random_uuid()` |
| Boolean | `BOOLEAN` (0/1) | `BOOLEAN` (true/false) |
| Timezone aware | `TIMESTAMP` | `TIMESTAMP WITH TIME ZONE` |

