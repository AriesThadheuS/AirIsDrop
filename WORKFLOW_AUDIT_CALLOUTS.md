# AirIsDrop Workflow Audit — Callouts & External-Only Data

**Generated:** Phase 1 Audit Complete  
**Scope:** 11 API routes, 13 services, 7 utilities across all pipelines  
**Status:** Ready for Phase 2 Code Conversion + Data Migration

---

## 1. EXTERNAL-ONLY DATA (Not in Supabase PostgreSQL)

### 1.1 Firebase Authentication

**Data:** User identity + email  
**Storage:** Firebase Admin SDK (Google Cloud)  
**Lifecycle:** User creation → credential verification → deletion with account purge  
**Supabase Role:** Reference only — `airisdrop.firebase_uid` VARCHAR(128) column stores UID  

**Code Paths:**
```javascript
// authRoutes.js::tryVerifyFirebase()
const decoded = await admin.auth().verifyIdToken(idToken);
req.user = { uid: decoded.uid, email: decoded.email };

// authController::signup()
await admin.auth().createUser({ email, password: hashedPassword });
```

**Migration Notes:**
- Do NOT migrate Firebase Auth data to Supabase Auth
- Keep `firebase_uid` as reference for legacy compatibility
- Phase 2 may add optional Supabase Auth integration (separate project)
- Current code supports dual-mode: Firebase OR email+bcrypt

---

### 1.2 JWT Tokens & Token Lifecycle

**Data:** Access tokens, refresh tokens, JWT claims  
**Storage:** HTTP-Only Cookie (refresh) + Authorization header (access)  
**Lifecycle:** 15 minutes (access) / 7 days (refresh) per token lifetime  
**Supabase Role:** None — stateless JWT verification via jsonwebtoken lib  

**Code Paths:**
```javascript
// refreshToken.js::issueAccessToken()
const token = jwt.sign(
  { id: user.id, type: 'access', jti: uuid() },
  JWT_SECRET,
  { expiresIn: '15m' }
);

// refreshToken.js::setRefreshCookie()
res.cookie('refresh_token', refreshToken, {
  httpOnly: true,
  secure: true,
  sameSite: 'strict'
});

// authRoutes::logout()
await tokenBlacklist.revokeToken(decoded.jti, 'logout-access-token', expiresIn);
```

**Security Notes:**
- Tokens are **never** stored in Supabase — issued per-request
- Token rotation happens on every `/refresh` call
- Fingerprint binding prevents token theft from compromised cookies
- Revocation via Redis blacklist (see section 1.4)

**Migration Risk:** ⚠️ CRITICAL
- Changing JWT_SECRET during migration **invalidates all active tokens**
- Mitigation: Perform cutover during low-traffic window or issue new tokens post-migration
- Fingerprint binding tied to User-Agent + IP — ensure stability during cutover

---

### 1.3 Encrypted File Blobs

**Data:** Actual file contents (encrypted or plaintext per transfer type)  
**Storage:** 
- **Primary:** S3 / GCS (configured via STAGING_S3_BUCKET or STAGING_GCS_BUCKET env vars)
- **Fallback:** Process memory (Map()) for local dev / single-pod deployments  

**Lifecycle:** STAGING_TTL_MS (default 10 minutes) from upload  
**Supabase Role:** Metadata index only — `file_staging_metadata` table tracks location  

**Code Paths:**
```javascript
// stagingAdapter.js (server/storage/stagingAdapter.js)
// Selects driver in order: S3 > GCS > Memory
if (STAGING_S3_BUCKET) {
  driver = new S3Driver(STAGING_S3_BUCKET);
} else if (STAGING_GCS_BUCKET) {
  driver = new GCSDriver(STAGING_GCS_BUCKET);
} else {
  driver = new MemoryDriver();
}

// transferRoutes.js::uploadStaged()
await _stagingPut(sessionId, buffer, userId);
await insertFileMetadata(sessionId, fileName, fileSize);  // <- DB only
```

**Migration Notes:**
- Do NOT copy S3/GCS blobs to Supabase
- `workflow_gap_sync.sql` adds `file_staging_metadata.storage_key` to track blob location
- Staging cleanup job (`cleanup_expired_staged_files()`) removes metadata but **blobs may persist** in S3/GCS
- Consider S3/GCS lifecycle rules to auto-delete objects after TTL

**Data Migration Steps:**
1. Leave existing staging blobs in S3/GCS
2. Copy `file_staging_metadata` entries (new table) — only metadata, not blobs
3. After cutover, old blobs auto-expire per lifecycle rules
4. New transfers use Supabase-tracked metadata + existing blob storage

---

### 1.4 Token Blacklist (Redis-backed)

**Data:** Revoked JWT jti claims  
**Storage:** Redis (REDIS_URL or REDIS_HOST env var)  
**Lifecycle:** Remaining token lifetime (max 7 days for refresh tokens)  
**Supabase Role:** None — Redis-backed revocation check  

**Code Paths:**
```javascript
// tokenBlacklist.js
await redis.hset(`token:blacklist:${jti}`, 'revoked_at', Date.now());
redis.expire(`token:blacklist:${jti}`, expiresIn);  // TTL = remaining lifetime

// verifyToken middleware (on every protected route)
const isBlacklisted = await tokenBlacklist.isRevoked(decoded.jti);
if (isBlacklisted) throw new Error('Token revoked');
```

**Redis Configuration:**
```bash
# Single-Pod (intentional)
REDIS_ENABLED=false
# or
SINGLE_POD_INTENTIONAL=true

# Multi-Pod
REDIS_ENABLED=true
REDIS_URL=rediss://user:pass@redis-host:6380  # TLS
```

**Migration Notes:**
- Token blacklist is **transient** — not persisted to PostgreSQL
- Do NOT copy Redis data to Supabase
- After cutover:
  - Issue new tokens post-migration
  - Old tokens expire naturally (max 7 days)
  - No action needed — Redis handles expiration
- If running single-pod: Revocation uses process-local Map() (non-durable)

**Health Check Callout:** ⚠️
- `healthRoutes.js` checks Redis connectivity
- If REDIS_ENABLED=true but REDIS_URL unset → health returns WARN
- Admin dashboard shows "REDIS_SINGLE_POD" fault

---

### 1.5 Gemini API Keys (In-Memory Encrypted)

**Data:** Google Gemini API keys (up to 10 keys)  
**Storage:** 
- **Primary:** Environment variables (GEMINI_API_KEYS or GEMINI_API_KEY_1..10)
- **Encrypted At Rest:** AES-256-GCM in `gemini_key_pool_slots` table
- **Decrypted At Runtime:** In-memory with short lifetime per key access  

**Lifecycle:** 24-hour cooldown on quota (429) + auto-recovery  
**Supabase Role:** Vault storage only — encrypted keys in `gemini_key_pool_slots`  

**Code Paths:**
```javascript
// geminiKeyPool.js::_sealSecret()
const cipher = crypto.createCipheriv('aes-256-gcm', _getSealKey(), iv);
const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
// Store in DB: { vault_encrypted_key, iv, tag }

// geminiKeyPool.js::_unsealSecret()
const decipher = crypto.createDecipheriv('aes-256-gcm', _getSealKey(), iv);
const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]);

// On 429 quota error:
await db.query('UPDATE gemini_key_pool_slots SET status = ?, cooldown_until = ? WHERE slot_id = ?',
  ['COOLDOWN_24H', new Date(Date.now() + 24*60*60*1000), slotId]
);
```

**Vault Secret Sources (Priority):**
1. `GEMINI_KEY_VAULT_SECRET` (preferred)
2. `ADMIN_VAULT_KEY`
3. `GEMINI_VAULT_KEY`
4. `JWT_SECRET` (fallback, dev only)
5. Ephemeral random 32-byte (if no env secret configured)

**Migration Notes:**
- Do NOT export plain Gemini keys during migration
- `geminiKeyPool.js::getVaultDiagnostics()` shows vault status in admin panel
- Vault status indicators:
  - ✅ READY — vault configured + DB available
  - ⚠️ MISSING_SECRET — no env secret (ephemeral fallback)
  - ❌ DB_UNAVAILABLE — cannot unseal keys
  - ⚠️ DEGRADED — unseal failures increasing

**Cutover Steps:**
1. Ensure `GEMINI_KEY_VAULT_SECRET` set before migration
2. After DB switch: Keys continue to unseal with same secret
3. Monitor vault status in admin diagnostics
4. If unseal fails: Re-run `seedGeminiSlots()` with new env secret

---

### 1.6 Hand Biometric Landmarks (Python Backend)

**Data:** Hand landmark coordinates (21 points × 3D), feature vectors, SHA-256 hashes  
**Storage:**
- **Landmarks (transient):** Python backend (MLService) — not persisted
- **Feature Vectors:** Supabase `user_hand_biometrics` + `hand_registration_sessions`
- **Hashes:** Supabase `user_hand_biometrics.biometric_sha256` (immutable fingerprint)

**Lifecycle:** 
- Landmarks: ~1 second (during ML inference)
- Vectors: Permanent (until user deletion or re-registration)
- Hashes: Permanent (audit trail)

**Supabase Role:** Feature vector storage + audit logging  

**Code Paths:**
```javascript
// biometricRoutes.js::register-step-1
const normalizedLandmarks = normalizeHandLandmarks(landmarks);  // Local JS normalization
const response = await _callPython('/api/v1/biometrics/extract-open-hand', 
  { landmarks: normalizedLandmarks }
);
const { ratios, average, std_dev } = response.data;

// Save to DB
await pool.execute(
  `UPDATE hand_registration_sessions 
   SET step_1_open_hand_ratio_vector = ?
   WHERE session_id = ?`,
  [JSON.stringify(ratios), sessionId]
);
```

**Migration Notes:**
- Do NOT migrate Python ML service or model weights
- Feature vectors are pre-computed (JSON arrays of ratios)
- Continue pointing to same Python backend URL (PYTHON_BACKEND_URL env var)
- `normalizeHandLandmarks()` is local JS — no external dependency

**Circuit Breaker (V10 Launch Fix):**
- If Python backend unavailable (429, timeout, CIRCUIT_OPEN):
  - Fallback to local feature extraction: `_localFeatures(landmarks)`
  - Confidence score set to 0.75 (lower than Python ML model)
  - Continues biometric flow with degraded accuracy

---

### 1.7 Observability Metrics (In-Memory Sliding Window)

**Data:** HTTP status codes, latency, error counts, 5xx errors, 503 fail-closed events  
**Storage:**
- **Primary:** Process memory (observabilityEngine.js)
- **Optional Persistence:** Redis or log files (logger.js)
- **Optional Audit:** New `system_events_audit` table (added in `workflow_gap_sync.sql`)

**Lifecycle:** Real-time sliding window (configurable window size)  
**Supabase Role:** Optional persistence only — `system_events_audit` tracks snapshots  

**Code Paths:**
```javascript
// observabilityEngine.js
recordMetric('http_status_code', statusCode, { path, method });
recordMetric('request_latency_ms', latency);

// adminRoutes.js::diagnostics
const metrics = getObservabilityMetrics();
return {
  status5xxUnhandled: metrics.status5xxUnhandled,
  status503FailClosed: metrics.status503FailClosed,
  expiredBlocks: metrics.expiredStatusBlocks
};
```

**Migration Notes:**
- Metrics are **not** migrated (real-time only)
- After cutover, metrics counter resets (process restart)
- No impact on functionality — metrics are monitoring-only
- Optional: Enable `system_events_audit` table to persist critical events

---

### 1.8 Admin Credentials & Secrets

**Data:** Admin portal email + password, debug token, vault secrets, JWT secret  
**Storage:** Environment variables only  
**Lifecycle:** Server lifetime (set at deployment, not rotated per-request)  
**Supabase Role:** None — env-only, never in database  

**Code Paths:**
```javascript
// adminAuth.js (utilities)
const ADMIN_PORTAL_EMAIL = process.env.ADMIN_PORTAL_EMAIL;
const ADMIN_PORTAL_PASSWORD_HASH = process.env.ADMIN_PORTAL_PASSWORD_HASH 
  || require('bcryptjs').hashSync(process.env.ADMIN_PORTAL_PASSWORD, 10);

// adminRoutes.js::login
const isValidPassword = await bcrypt.compare(password, ADMIN_PORTAL_PASSWORD_HASH);

// Vault secret for Gemini key encryption
const vaultSecret = process.env.GEMINI_KEY_VAULT_SECRET || process.env.JWT_SECRET;
```

**Environment Variables Required:**
```bash
# Admin credentials (required for admin console)
ADMIN_PORTAL_EMAIL=admin@airisdrop.local
ADMIN_PORTAL_PASSWORD_HASH=<bcrypt hash of password>
# OR
ADMIN_PORTAL_PASSWORD=<plaintext password (hashed at startup)>

# Admin debug token (alternative auth method)
ADMIN_DEBUG_TOKEN=<HMAC-256 hash>

# Vault secrets (for Gemini key encryption)
GEMINI_KEY_VAULT_SECRET=<32-byte base64>

# JWT secret (for token signing)
JWT_SECRET=<32-byte base64>
```

**Migration Notes:**
- Do NOT store credentials in Supabase
- Ensure all env vars set on Supabase/Render before cutover
- Admin login via POST /api/admin/login issues admin JWT (role: 'admin_auditor')
- Admin JWT is **separate** from user JWTs — different verification path

**Security Callout:** ⚠️ CRITICAL
- Never commit ADMIN_PORTAL_PASSWORD or JWT_SECRET to version control
- Use Render's secure environment variable UI (not .env files)
- Rotate secrets quarterly or after security incidents

---

## 2. SQL CONVERSION BLOCKERS & SYNTAX CHANGES

### 2.1 Placeholders: `?` → `$1, $2, ...`

**MySQL Syntax:**
```javascript
await db.query('INSERT INTO users (email, password) VALUES (?, ?)', [email, hashedPassword]);
```

**PostgreSQL Syntax:**
```javascript
await db.query('INSERT INTO users (email, password) VALUES ($1, $2)', [email, hashedPassword]);
```

**Files Affected:**
- `routes/transferRoutes.js` — 15+ placeholders
- `routes/adminRoutes.js` — 12+ placeholders
- `routes/biometricRoutes.js` — 8+ placeholders
- `routes/p2pRoutes.js` — 3+ placeholders
- `routes/authRoutes.js` — 2+ placeholders
- `utils/session-expiry-manager.js` — 15+ placeholders
- `services/geminiKeyPool.js` — 8+ placeholders

**Automation Level:** ✅ High — Regex-based replacement + manual verification

**Example Conversion (transferRoutes.js):**
```javascript
// BEFORE (MySQL):
await db.query(
  'UPDATE p2p_sessions SET receiver_uid = ? WHERE session_id = ? AND receiver_uid IS NULL',
  [requesterId, sessionId]
);

// AFTER (PostgreSQL):
await db.query(
  'UPDATE p2p_sessions SET receiver_uid = $1 WHERE session_id = $2 AND receiver_uid IS NULL',
  [requesterId, sessionId]
);
```

---

### 2.2 ON DUPLICATE KEY UPDATE → ON CONFLICT DO UPDATE

**MySQL Syntax:**
```javascript
await db.query(
  `INSERT INTO p2p_sessions (session_id, sender_uid, encryption_key)
   VALUES (?, ?, ?)
   ON DUPLICATE KEY UPDATE status = 'INITIATED', encryption_key = VALUES(encryption_key)`,
  [sessionId, senderId, encryptionKey]
);
```

**PostgreSQL Syntax:**
```javascript
await db.query(
  `INSERT INTO p2p_sessions (session_id, sender_uid, encryption_key)
   VALUES ($1, $2, $3)
   ON CONFLICT (session_id) DO UPDATE
   SET status = 'INITIATED', encryption_key = EXCLUDED.encryption_key`,
  [sessionId, senderId, encryptionKey]
);
```

**Files Affected:**
- `routes/p2pRoutes.js` — 1 instance
- `routes/biometricRoutes.js` — 3 instances (user_hand_biometrics)

**Automation Level:** ⚠️ Medium — Requires identifying PRIMARY KEY / UNIQUE columns

**Constraints (from schema):**
- `p2p_sessions.session_id` — PRIMARY KEY
- `user_hand_biometrics` — `(user_id, chirality)` UNIQUE

---

### 2.3 Date Functions: DATE_ADD/DATE_SUB → Interval Arithmetic

**MySQL Syntax:**
```javascript
await db.query(
  'SELECT * FROM p2p_sessions WHERE expires_at > DATE_ADD(NOW(), INTERVAL -60 SECOND)',
  []
);
```

**PostgreSQL Syntax:**
```javascript
await db.query(
  'SELECT * FROM p2p_sessions WHERE expires_at > (CURRENT_TIMESTAMP - INTERVAL \'60 seconds\')',
  []
);
```

**Files Affected:**
- `utils/session-expiry-manager.js` — 4 instances
- `services/sessionStore.js` — 2+ instances

**Automation Level:** ⚠️ Medium — Requires parsing INTERVAL values

**Example Conversions:**
```javascript
// MySQL DATE_ADD with parameter
DATE_ADD(NOW(), INTERVAL ? SECOND)
// → PostgreSQL
(CURRENT_TIMESTAMP + INTERVAL '1 second' * $1)

// MySQL DATE_SUB with constant
DATE_SUB(NOW(), INTERVAL 60 SECOND)
// → PostgreSQL
(CURRENT_TIMESTAMP - INTERVAL '60 seconds')

// MySQL DATE_ADD with days
DATE_ADD(NOW(), INTERVAL 7 DAY)
// → PostgreSQL
(CURRENT_TIMESTAMP + INTERVAL '7 days')
```

---

### 2.4 TIMESTAMPDIFF → EXTRACT(EPOCH FROM ...)

**MySQL Syntax:**
```javascript
await db.query(
  'SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) as age_seconds FROM transfers WHERE ...',
  []
);
```

**PostgreSQL Syntax:**
```javascript
await db.query(
  'SELECT EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - created_at)) as age_seconds FROM transfers WHERE ...',
  []
);
```

**Files Affected:**
- `utils/session-expiry-manager.js` — 1+ instance
- `services/tokenBlacklist.js` — 1+ instance (planned)

**Automation Level:** ✅ High — Straightforward pattern replacement

---

### 2.5 DELETE ... LIMIT → DELETE ... USING (Subquery)

**MySQL Syntax:**
```javascript
await db.query(
  'DELETE FROM transfer_logs WHERE session_id = ? LIMIT 100',
  [sessionId]
);
```

**PostgreSQL Syntax:**
```javascript
await db.query(
  `DELETE FROM transfer_logs 
   WHERE id IN (
     SELECT id FROM transfer_logs WHERE session_id = $1 LIMIT 100
   )`,
  [sessionId]
);
```

**Files Affected:**
- `utils/session-expiry-manager.js` — 1+ instance (batch cleanup)

**Automation Level:** ⚠️ Medium — Requires subquery restructuring

---

### 2.6 AUTO_INCREMENT → SERIAL / GENERATED ALWAYS AS IDENTITY

**MySQL Schema:**
```sql
CREATE TABLE transfer_audit_history (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  ...
);
```

**PostgreSQL Schema (Already Deployed):**
```sql
CREATE TABLE transfer_audit_history (
  id BIGSERIAL PRIMARY KEY,
  ...
);
```

**Files Affected:** None (schema-only change, already in `0001_full_mysql_to_pg_sync.sql`)

**Automation Level:** ✅ None — Already handled in schema migration

---

### 2.7 CAST / Type Coercion Differences

**MySQL Permissive:**
```javascript
await db.query(
  'UPDATE users SET firebase_uid = ? WHERE id = ?',
  [123, "user_123"]  // Number and string mix
);
```

**PostgreSQL Strict:**
```javascript
await db.query(
  'UPDATE users SET firebase_uid = $1 WHERE id = $2',
  ["123", "user_123"]  // Must match schema types
);
```

**Impact:** 
- `airisdrop.id` is VARCHAR(128) — ensure params are strings
- `firebase_uid` is VARCHAR(128) — ensure params are strings
- `p2p_sessions.sender_uid` is VARCHAR(128) — ensure params are strings

**Automation Level:** ⚠️ Low — Manual review of type consistency (already done in code audit)

---

## 3. DATA MIGRATION STRATEGY

### 3.1 Mysqldump Export → PostgreSQL Import

**Step 1: Export MySQL Data**
```bash
mysqldump --single-transaction --default-character-set=utf8mb4 \
  -h aiven-mysql-host -u admin -p airisdrop \
  > airisdrop_mysql_data.sql
```

**Step 2: Convert SQL Syntax (Manual Post-Processing)**
- Replace `CREATE TABLE` statements (schema already in Supabase)
- Replace `INSERT INTO` statements to use PostgreSQL syntax
- Replace any MySQL-specific functions

**Step 3: Import to Supabase**
```bash
psql -h supabase-host -U postgres -d postgres \
  -c "CREATE SCHEMA IF NOT EXISTS airisdrop_import;"

psql -h supabase-host -U postgres -d postgres \
  -f airisdrop_mysql_data_converted.sql
```

**Verification:**
```sql
SELECT COUNT(*) FROM airisdrop;  -- Users
SELECT COUNT(*) FROM p2p_sessions;  -- P2P sessions
SELECT COUNT(*) FROM user_hand_biometrics;  -- Biometric profiles
```

### 3.2 User Data Considerations

**Do NOT migrate:**
- JWT tokens (ephemeral)
- Redis token blacklist (transient)
- Firebase Auth UIDs (reference only)

**DO migrate:**
- User profiles (airisdrop table)
- Biometric profiles (user_hand_biometrics table)
- P2P sessions + metadata
- Transfer audit history
- Gemini key pool slots (encrypted)

### 3.3 Cutover Steps

**Preparation Phase (1h before cutover):**
1. ✅ Deploy schema: Run `0001_full_mysql_to_pg_sync.sql` + `0002_workflow_gap_sync.sql`
2. ✅ Verify schema: Check all tables, indexes, RLS policies
3. ✅ Prepare data export: Run mysqldump on Aiven (off-peak time)
4. ✅ Convert data: Run syntax conversion script
5. ✅ Test import: Dry-run import into test Supabase environment

**Cutover Phase (30 min window):**
1. ⏸️ Pause application (stop Render dyno or return 503 maintenance mode)
2. ✅ Export latest MySQL data (capture in-flight transactions)
3. ✅ Import to Supabase PostgreSQL
4. ✅ Run verification queries (row counts, checksum sampling)
5. ✅ Update `DATABASE_URL` in Render environment variables
6. ✅ Restart application (start Render dyno)

**Post-Cutover (1h after restart):**
1. ✅ Health check endpoint: Verify 200 and all deps UP
2. ✅ Run smoke tests: Auth flow, P2P flow, file transfer
3. ✅ Monitor logs: Check for connection errors, SQL errors, 5xx errors
4. ✅ Admin diagnostics: Check vault status, Gemini key access, metrics
5. ✅ Telegram alert: Notify team of successful migration

---

## 4. REMAINING CODE CONVERSION TASKS (Phase 2)

**Files Requiring Code Changes:**
1. `routes/transferRoutes.js` — 15+ placeholder conversions, ON CONFLICT support
2. `routes/adminRoutes.js` — 12+ placeholder conversions
3. `routes/biometricRoutes.js` — 8+ placeholder conversions, ON CONFLICT updates
4. `routes/p2pRoutes.js` — 3+ placeholder conversions, ON CONFLICT for session stage
5. `routes/authRoutes.js` — 2+ placeholder conversions
6. `utils/session-expiry-manager.js` — 15+ placeholders, DATE function conversions, DELETE LIMIT pattern
7. `services/geminiKeyPool.js` — 8+ placeholder conversions
8. `services/biometricTelemetry.js` — placeholder conversions (TBD)
9. `middleware/authMiddleware.js` — placeholder conversions (TBD)

**Converter Utilities (Already Deployed):**
- ✅ `db-postgres.js::convertMySqlSyntax()` — Ready for use
- ✅ `session-expiry-manager.js::convertMySqlToPostgres()` — Ready for use
- ✅ `session-expiry-manager.js::runQuery()` — Connection-agnostic execution

**Testing Plan:**
- [ ] Unit tests: Query conversion functions (regex patterns)
- [ ] Integration tests: Auth flow → DB write/read → PostgreSQL validation
- [ ] E2E tests: Full workflow (signup → transfer → biometric → logout)
- [ ] Regression tests: All 11 routes return expected status codes
- [ ] Performance tests: Query latency before/after (target: <50ms for OLTP queries)

---

## 5. VERIFICATION CHECKLIST

### Pre-Migration

- [ ] Schema deployed: `0001_full_mysql_to_pg_sync.sql` applied
- [ ] Gap tables deployed: `0002_workflow_gap_sync.sql` applied
- [ ] Supabase RLS policies verified
- [ ] Test environment has full data export
- [ ] Code changes reviewed (Phase 2 PR)
- [ ] Smoke tests passing on test environment

### Migration Execution

- [ ] Application paused (Render dyno stopped or 503 mode)
- [ ] Final MySQL data export completed
- [ ] Data conversion script executed successfully
- [ ] Row count verification: All tables match expected counts
- [ ] Checksum sampling: Sample 10% of rows, verify no corruption
- [ ] `DATABASE_URL` updated in Render environment
- [ ] Application restarted (Render dyno started)

### Post-Migration (30 min window)

- [ ] Health endpoint returns 200 + all deps UP
- [ ] Auth flow: Signup → Login → Refresh → Logout (token in blacklist)
- [ ] P2P flow: Stage → Get → Complete (encryption_key properly retrieved)
- [ ] Biometric flow: Register → Verify (nonce replay protection working)
- [ ] File transfer: Upload → Staging Status → Initiate → Cancel (metadata indexed)
- [ ] Session expiry: 60-second window enforced, batch purge working
- [ ] Gemini vault: Key unsealing, quota handling (24h cooldown), slot rotation
- [ ] Admin audit: Diagnostics endpoint aggregates all metrics
- [ ] Telegram alerts: Critical events logged to system_events_audit

### Ongoing (1h post-migration)

- [ ] Error rate < baseline (compare to 1h before cutover)
- [ ] No 5xx errors in logs
- [ ] No SQL conversion errors in logs
- [ ] Admin dashboard shows all green (no faults)
- [ ] User reports: No new issues

---

## 6. ROLLBACK PROCEDURE

**If Critical Issues Detected:**

1. **Identify Issue:** Check logs for SQL errors, connection failures, type mismatches
2. **Stop Application:** Pause Render (return 503)
3. **Revert DATABASE_URL:** Point back to Aiven MySQL
4. **Restart Application:** Render dyno restart
5. **Verify:** Health check endpoint returns 200
6. **Investigate:** Fix code conversion bugs in Phase 2 PR
7. **Retry:** Prepare corrected cutover (next cycle)

**Estimated Rollback Time:** 5 minutes

**Data Safety:** Supabase PostgreSQL data left intact for forensics

---

## 7. TIMELINE & RESOURCE ALLOCATION

| Phase | Task | Duration | Owner | Status |
|-------|------|----------|-------|--------|
| P1 | Schema deployment (both migrations) | 30 min | DevOps | ✅ Ready |
| P1 | Data export + conversion | 1-2 hours | Backend | 📋 Planned |
| P1 | Cutover execution | 30 min | Backend + DevOps | 📋 Planned |
| P1 | Rollback testing (dry-run) | 30 min | QA | 📋 Planned |
| P2 | Code conversion (all files) | 10-14 hours | Backend | 📋 Planned |
| P2 | Integration testing | 8-15 hours | QA + Backend | 📋 Planned |
| **Total** | **Migration → Code Conversion → Testing** | **46 hours** | | **📋 Planned** |

**Estimated Timeline:** 1-2 weeks (depending on testing feedback loops)

---

## 8. SUCCESS CRITERIA

✅ **All applications fully operational on Supabase PostgreSQL:**
- All 11 API routes return expected status codes
- All workflows (auth, P2P, biometric, file transfer, admin) execute without errors
- No SQL conversion errors in logs
- Query performance within 10% of baseline (MySQL)
- Health endpoint returns 200 + all deps UP
- Admin diagnostics show vault status READY + no critical faults
- Telegram alerts functional for critical events
- Token blacklist working (Redis or in-memory per config)
- Biometric replay defense preventing nonce reuse
- File staging metadata indexed + cleanup job functional

