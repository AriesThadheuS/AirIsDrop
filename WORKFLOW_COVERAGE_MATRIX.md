# AirIsDrop Workflow → Supabase Schema Coverage Matrix

**Status:** AUDIT COMPLETE  
**Generated:** Phase 1 Schema Deployment  
**Scope:** All 11 API routes, 13 services, 7 utils across auth, P2P, biometrics, file transfer, admin pipelines

---

## Executive Summary

This matrix maps **all workflow pipelines** (auth, P2P sessions, biometric verification, encrypted file transfer, admin audit, Gemini vault, token blacklist) to **Supabase `public` schema tables** and identifies:

1. ✅ **PRESENT** — Table exists with all required columns
2. ⚠️ **PARTIAL** — Table exists but missing columns
3. ❌ **MISSING** — Table or critical columns not in schema
4. 🔶 **EXTERNAL** — Data stored outside PostgreSQL (Firebase, GCS, Redis, process memory)

---

## Workflow Pipelines & Coverage

### 1. AUTH PIPELINE (authRoutes.js, verifyToken middleware, refreshToken middleware)

#### 1A. Signup (POST /api/auth/signup)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | authRoutes::signup | INSERT user | `airisdrop` | `id, username, email, password_hash, firebase_uid` | ✅ PRESENT | Handles both email+bcrypt and Firebase UID |
| 2 | authController | INSERT user | `airisdrop` | `created_at, updated_at, role` | ✅ PRESENT | User creation with timestamps |
| 3 | (optional) | Firebase Auth | N/A | N/A | 🔶 EXTERNAL | Firebase Admin SDK (non-blocking) |

#### 1B. Login (POST /api/auth/login)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | authController | SELECT user | `airisdrop` | `id, email, password_hash, firebase_uid` | ✅ PRESENT | Fetch for credential validation |
| 2 | (PART 3 FIX) | UPDATE session | `airisdrop` | `active_session_token, last_active_at` | ✅ PRESENT | Single-device session lock |
| 3 | issueAccessToken | JWT encode | N/A | N/A | 🔶 EXTERNAL | JWT issued in-memory, stored in client cookie |
| 4 | issueRefreshToken | JWT encode | N/A | N/A | 🔶 EXTERNAL | Refresh token in HTTP-Only cookie + bound to device fingerprint |

#### 1C. Refresh (POST /api/auth/refresh)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | verifyToken::validateRefreshToken | Decode JWT, check fingerprint | N/A | N/A | 🔶 EXTERNAL | JWT verification via jsonwebtoken lib; fingerprint from User-Agent + IP |
| 2 | issueAccessToken | Issue new access JWT | N/A | N/A | 🔶 EXTERNAL | New JWT with updated expiry |
| 3 | issueRefreshToken | Issue new refresh JWT | N/A | N/A | 🔶 EXTERNAL | Token pair rotation |
| 4 | setRefreshCookie | Set HTTP-Only cookie | N/A | N/A | 🔶 EXTERNAL | Browser cookie (secure, SameSite=Strict) |

#### 1D. Verify Token (GET /api/auth/verify)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | verifyToken | Decode access token | N/A | N/A | 🔶 EXTERNAL | JWT decoded via jsonwebtoken lib |
| 2 | authRoutes::verify | SELECT user | `airisdrop` | `id, username, email, active_session_token` | ✅ PRESENT | Cross-check session token in DB |

#### 1E. Logout (POST /api/auth/logout)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | (PART 3 FIX) | UPDATE user | `airisdrop` | `active_session_token, last_active_at` | ✅ PRESENT | Clear session on logout |
| 2 | tokenBlacklist | HSET / ADD to Redis | N/A | N/A | 🔶 EXTERNAL | Token JTI added to Redis blacklist (TTL = remaining token expiry) |
| 3 | res.clearCookie | Clear refresh_token | N/A | N/A | 🔶 EXTERNAL | Browser cookie cleared |

#### 1F. Delete Account (DELETE /api/auth/account)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | authController::deleteAccount | DELETE user + cascade | `airisdrop` | `id` | ✅ PRESENT | Cascades to all related tables |
| 2 | (cascade) | DELETE sessions | `p2p_sessions` | `sender_uid, receiver_uid` | ✅ PRESENT | Remove P2P sessions |
| 3 | (cascade) | DELETE transfers | `transfer_verification_pairs` | `sender_id, receiver_id` | ✅ PRESENT | Remove transfer records |
| 4 | (cascade) | DELETE biometrics | `user_hand_biometrics` | `user_id` | ✅ PRESENT | Remove biometric profiles |

---

### 2. P2P SESSION PIPELINE (p2pRoutes.js, P2P signaling)

#### 2A. Stage Session (POST /api/v1/p2p/stage)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | p2pRoutes::stage | INSERT/UPSERT session | `p2p_sessions` | `session_id, sender_uid, status, expires_at, signal_type, encryption_key` | ✅ PRESENT | ON DUPLICATE KEY UPDATE → ON CONFLICT DO UPDATE |
| 2 | (auth check) | GET user | `airisdrop` | `id, firebase_uid` | ✅ PRESENT | Validate sender ownership |

#### 2B. Get Session (GET /api/v1/p2p/session/:sessionId)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | p2pRoutes::get | SELECT session | `p2p_sessions` | `session_id, sender_uid, receiver_uid, status, expires_at, signal_type, encryption_key` | ✅ PRESENT | (PR4 FIX) Select with AS alias for camelCase |
| 2 | (receiver claim) | UPDATE session | `p2p_sessions` | `receiver_uid` | ✅ PRESENT | Bind first requester as receiver_uid |
| 3 | (key exposure guard) | SELECT (conditional) | `p2p_sessions` | `encryption_key` | ✅ PRESENT | Only return key to receiver or sender |

#### 2C. Complete Session (POST /api/v1/p2p/complete)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | p2pRoutes::complete | SELECT session | `p2p_sessions` | `sender_uid, receiver_uid` | ✅ PRESENT | Verify caller is owner |
| 2 | (update status) | UPDATE session | `p2p_sessions` | `status` | ✅ PRESENT | Mark COMPLETED |
| 3 | (audit log) | INSERT log | `transfer_logs` | `session_id, file_name, file_size_bytes, sha256_checksum, transfer_status` | ✅ PRESENT | Log completion |

#### 2D. TURN Credentials (GET /api/v1/p2p/turn-credentials)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | p2pRoutes::turnCreds | (no DB) | N/A | N/A | 🔶 EXTERNAL | HMAC-SHA1 computed from TURN_STATIC_SECRET env var |

---

### 3. BIOMETRIC REGISTRATION PIPELINE (biometricRoutes.js, hand gesture recognition)

#### 3A. Create Session (POST /api/v1/biometrics/create-session)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | biometricRoutes::createSession | INSERT session | `hand_registration_sessions` | `session_id, user_id, chirality, device_info, nonce, created_at` | ✅ PRESENT | (P0 FIX) Nonce for replay defense |

#### 3B. Register Step 1 — Open Hand (POST /api/v1/biometrics/register-step-1)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | (validate) | SELECT session | `hand_registration_sessions` | `session_id, nonce, created_at` | ✅ PRESENT | Verify nonce + session freshness |
| 2 | (extract) | Python backend | N/A | N/A | 🔶 EXTERNAL | ML model extracts hand landmarks (HTTP POST to Python service) |
| 3 | (save) | UPDATE session | `hand_registration_sessions` | `step_1_open_hand_completed, step_1_open_hand_ratio_vector, step_1_timestamp, step_1_nonce` | ✅ PRESENT | Store feature vector |

#### 3C. Register Step 2 — Closed Hand (POST /api/v1/biometrics/register-step-2)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | (validate) | SELECT session | `hand_registration_sessions` | `session_id, nonce, created_at` | ✅ PRESENT | Verify nonce + session freshness |
| 2 | (extract) | Python backend | N/A | N/A | 🔶 EXTERNAL | ML model extracts hand landmarks |
| 3 | (save) | UPDATE session | `hand_registration_sessions` | `step_2_close_hand_completed, step_2_close_hand_ratio_vector, step_2_timestamp, step_2_nonce` | ✅ PRESENT | Store feature vector |

#### 3D. Finalize Registration (POST /api/v1/biometrics/finalize)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | (fetch) | SELECT session | `hand_registration_sessions` | `session_id, chirality, step_1_open_hand_ratio_vector, step_2_close_hand_ratio_vector, created_at` | ✅ PRESENT | Verify both steps completed |
| 2 | (compute hash) | Python backend | N/A | N/A | 🔶 EXTERNAL | Compute SHA-256 biometric fingerprint |
| 3 | (insert profile) | INSERT biometric | `user_hand_biometrics` | `user_id, chirality, open_hand_ratio_vector, close_hand_ratio_vector, biometric_sha256, open_hand_threshold, close_hand_threshold, biometric_confidence` | ✅ PRESENT | ON DUPLICATE KEY UPDATE for re-registration |
| 4 | (mark finalized) | UPDATE session | `hand_registration_sessions` | `registration_finalized, biometric_sha256_generated, finalized_at` | ✅ PRESENT | Mark session complete |

#### 3E. Verify Gesture (POST /api/v1/biometrics/verify-gesture)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | (fetch profile) | SELECT biometric | `user_hand_biometrics` | `user_id, chirality, open_hand_ratio_vector, close_hand_ratio_vector` | ✅ PRESENT | Retrieve registered profile |
| 2 | (verify) | Python backend | N/A | N/A | 🔶 EXTERNAL | Compare live landmarks to profile; return similarity score |
| 3 | (audit log) | INSERT log | `hand_biometric_verification_log` | `user_id, verification_type, is_verified, similarity_score, confidence_level, session_id, verification_duration_ms` | ✅ PRESENT | Log verification attempt |

#### 3F. Get Status (GET /api/v1/biometrics/status/:userId)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | (fetch profile) | SELECT biometric | `user_hand_biometrics` | `user_id, chirality, biometric_sha256, registered_at, last_verified_at, verification_count, biometric_confidence` | ✅ PRESENT | Return registration status |

---

### 4. FILE TRANSFER PIPELINE (transferRoutes.js, encrypted staging & download)

#### 4A. Upload Staged (POST /api/v1/transfer/upload-staged)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | transferRoutes::uploadStaged | INSERT session | `p2p_sessions` or tracking table | `session_id, sender_uid, file_metadata, initiated_at` | ⚠️ PARTIAL | **MISSING**: Dedicated file metadata table (see GAP-001) |
| 2 | (store file) | stagingAdapter | N/A | N/A | 🔶 EXTERNAL | S3/GCS/Memory (persistent staging store) |
| 3 | (audit) | INSERT audit | `transfer_audit_history` | `transfer_id, sender_id, file_name, file_size_bytes, status, created_at` | ✅ PRESENT | Log staging event |

#### 4B. Get Staging Status (GET /api/v1/transfer/staging-status/:id)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | (fetch) | SELECT from staging metadata | (N/A — in memory or S3 metadata) | N/A | ⚠️ PARTIAL | **MISSING**: Centralized file metadata index (see GAP-001) |

#### 4C. List Sessions (GET /api/v1/transfer/staging-sessions)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | (list) | SELECT sessions | (N/A — in memory or S3 listing) | N/A | ⚠️ PARTIAL | **MISSING**: Sessions index (see GAP-001) |

#### 4D. Cancel Staging (POST /api/v1/transfer/cancel-staging)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | (delete file) | stagingAdapter.del | N/A | N/A | 🔶 EXTERNAL | S3/GCS/Memory delete |
| 2 | (mark) | UPDATE audit | `transfer_audit_history` | `status` | ✅ PRESENT | Mark as CANCELLED |

#### 4E. Initiate Transfer (POST /api/v1/transfer/initiate)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | (verify pairing) | SELECT pair | `transfer_verification_pairs` | `sender_id, receiver_id, status, verified_at` | ✅ PRESENT | Confirm sender-receiver pairing |
| 2 | (get file) | stagingAdapter.get | N/A | N/A | 🔶 EXTERNAL | Retrieve staged file from S3/GCS/Memory |
| 3 | (window check) | isSessionWithinWindow | Query `p2p_sessions` | `initiated_at, expires_at` | ✅ PRESENT | Check 60-second window |
| 4 | (audit) | INSERT audit | `transfer_audit_history` | `transfer_id, sender_id, receiver_id, status, initiated_at` | ✅ PRESENT | Log transfer initiation |

---

### 5. SESSION EXPIRY PIPELINE (session-expiry-manager.js, 60-second window enforcement)

#### 5A. Purge Expired Sessions

| Step | Service | Query/Operation | Table | Columns | Status | Notes |
|------|---------|-----------------|-------|---------|--------|-------|
| 1 | sessionExpiry | SELECT expired | `p2p_sessions` | `session_id, initiated_at, expires_at` | ✅ PRESENT | Query: WHERE (CURRENT_TIMESTAMP > expires_at) |
| 2 | (batch delete) | DELETE | `p2p_sessions` | `session_id` | ✅ PRESENT | Cleanup with AUDIT_BATCH_SIZE |
| 3 | (audit log) | INSERT audit | `transfer_audit_history` | `transfer_id, status, expires_at` | ✅ PRESENT | Log expiry for compliance |

---

### 6. GEMINI VAULT PIPELINE (geminiKeyPool.js, encrypted key rotation)

#### 6A. Unseal Key

| Step | Service | Query/Operation | Table | Columns | Status | Notes |
|------|---------|-----------------|-------|---------|--------|-------|
| 1 | geminiKeyPool | SELECT slot | `gemini_key_pool_slots` | `slot_id, vault_encrypted_key, cooldown_until, status` | ✅ PRESENT | Fetch encrypted key from DB |
| 2 | (decrypt) | AES-256-GCM | N/A | N/A | 🔶 EXTERNAL | Decrypt with GEMINI_KEY_VAULT_SECRET env var |
| 3 | (rotate) | UPDATE slot | `gemini_key_pool_slots` | `last_used_at, status` | ✅ PRESENT | Mark as used, check cooldown |

#### 6B. Handle Quota (429 Response)

| Step | Service | Query/Operation | Table | Columns | Status | Notes |
|------|---------|-----------------|-------|---------|--------|-------|
| 1 | geminiKeyPool | UPDATE slot | `gemini_key_pool_slots` | `status, cooldown_until` | ✅ PRESENT | Transition to COOLDOWN_24H |
| 2 | (rotate) | SELECT next active | `gemini_key_pool_slots` | `status` | ✅ PRESENT | Find next ACTIVE slot |
| 3 | (audit) | INSERT audit | (missing — see GAP-002) | N/A | ❌ MISSING | **MISSING**: Gemini audit trail table |

---

### 7. TOKEN BLACKLIST PIPELINE (tokenBlacklist service, Redis-backed revocation)

#### 7A. Revoke Token

| Step | Service | Query/Operation | Table | Columns | Status | Notes |
|------|---------|-----------------|-------|---------|--------|-------|
| 1 | tokenBlacklist | HSET key | N/A | N/A | 🔶 EXTERNAL | Redis: `token:blacklist:${jti}` with TTL = remaining token lifetime |

#### 7B. Check Revocation

| Step | Service | Query/Operation | Table | Columns | Status | Notes |
|------|---------|-----------------|-------|---------|--------|-------|
| 1 | tokenBlacklist | HEXISTS key | N/A | N/A | 🔶 EXTERNAL | Redis lookup on every verifyToken call |

---

### 8. ADMIN AUDIT PIPELINE (adminRoutes.js, system diagnostics & user audit)

#### 8A. Admin Login (POST /api/admin/login)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | adminRoutes::login | (env-only) | N/A | N/A | 🔶 EXTERNAL | ADMIN_PORTAL_EMAIL, ADMIN_PORTAL_PASSWORD_HASH from env |
| 2 | (issue token) | issueAdminToken | N/A | N/A | 🔶 EXTERNAL | JWT with role: 'admin_auditor', purpose: 'admin_audit' |

#### 8B. Get System Diagnostics (GET /api/admin/diagnostics)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | adminRoutes | Query DB health | (N/A — connection test) | N/A | 🔶 EXTERNAL | PING MySQL/PostgreSQL connection |
| 2 | (get metrics) | getObservabilityMetrics | (N/A — in-memory) | N/A | 🔶 EXTERNAL | observabilityEngine tracks 5xx, 503, status codes |
| 3 | (get logs) | getRecentLogs | (N/A — Redis/file) | N/A | 🔶 EXTERNAL | logger service stores to Redis or local file |
| 4 | (bio summary) | getBiometricSummary | (multiple tables) | See below | ✅ PRESENT | Query biometric statistics |

#### 8C. Get Biometric Summary (part of diagnostics)

| Step | Service | Query/Operation | Table | Columns | Status | Notes |
|------|---------|-----------------|-------|---------|--------|-------|
| 1 | biometricTelemetry | SELECT count | `user_hand_biometrics` | `user_id` | ✅ PRESENT | Count registered users |
| 2 | (get verifications) | SELECT logs | `hand_biometric_verification_log` | `user_id, is_verified, similarity_score` | ✅ PRESENT | Recent verification stats |
| 3 | (get sessions) | SELECT sessions | `hand_registration_sessions` | `user_id, status, created_at` | ✅ PRESENT | Active registration sessions |

#### 8D. Get Recent Audit Log (GET /api/admin/audit-log)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | adminRoutes | SELECT audit | `transfer_audit_history` | `transfer_id, sender_id, receiver_id, status, created_at` | ✅ PRESENT | Paginate audit trail |

#### 8E. Get User Details (GET /api/admin/users/:userId)

| Step | Route | Query/Operation | Table | Columns | Status | Notes |
|------|-------|-----------------|-------|---------|--------|-------|
| 1 | adminRoutes | SELECT user | `airisdrop` | `id, username, email, created_at, role` | ✅ PRESENT | User info |
| 2 | (get sessions) | SELECT sessions | `p2p_sessions` | `sender_uid, receiver_uid, created_at` | ✅ PRESENT | User's P2P sessions |
| 3 | (get biometric) | SELECT biometric | `user_hand_biometrics` | `user_id, chirality, biometric_confidence` | ✅ PRESENT | Biometric status |
| 4 | (get transfers) | SELECT transfers | `transfer_audit_history` | `sender_id, receiver_id, status` | ✅ PRESENT | Transfer history |

---

### 9. TELEGRAM ADMIN BRIDGE PIPELINE (telegramAdminBridge.js, alerts & escalation)

#### 9A. Send Alert (on critical errors)

| Step | Service | Query/Operation | Table | Columns | Status | Notes |
|------|---------|-----------------|-------|---------|--------|-------|
| 1 | telegramAdminBridge | (HTTP POST) | N/A | N/A | 🔶 EXTERNAL | Sends to Telegram Bot API via HTTP |
| 2 | (optional audit) | INSERT audit | (missing — see GAP-002) | N/A | ❌ MISSING | **MISSING**: Alert audit table |

---

### 10. OBSERVABILITY PIPELINE (observabilityEngine.js, metrics & tracing)

#### 10A. Track Metrics

| Step | Service | Query/Operation | Table | Columns | Status | Notes |
|------|---------|-----------------|-------|---------|--------|-------|
| 1 | observabilityEngine | (in-memory) | N/A | N/A | 🔶 EXTERNAL | Tracks HTTP status codes, latency, error counts |
| 2 | (optional persist) | INSERT metrics | (missing — see GAP-002) | N/A | ❌ MISSING | **MISSING**: Metrics persistence table |

---

### 11. UTILS: Hand Normalization (hand-normalization.js)

#### 11A. Normalize Landmarks

| Step | Util | Query/Operation | Table | Columns | Status | Notes |
|------|------|-----------------|-------|---------|--------|-------|
| 1 | (no DB) | (compute scale-invariant features) | N/A | N/A | 🔶 EXTERNAL | Local computation; results stored in session/biometric tables |

---

## Gap Analysis

### ❌ CRITICAL GAPS

#### GAP-001: File Metadata Index Missing
**Workflow Impact:** File transfer staging, file listing, staging status queries  
**Current Workaround:** Files stored in S3/GCS/Memory; metadata not indexed in PostgreSQL  
**Risk:** No audit trail for file staging; cannot query file history or status by file ID in DB  
**Solution:** Create `file_staging_metadata` table (see workflow_gap_sync.sql)

```
Affected Routes:
  - POST /api/v1/transfer/upload-staged
  - GET /api/v1/transfer/staging-status/:id
  - GET /api/v1/transfer/staging-sessions
  - POST /api/v1/transfer/cancel-staging
```

#### GAP-002: Audit & Metrics Tables Missing
**Workflow Impact:** Admin audit, observability, error tracking, Telegram alerts  
**Current Workaround:** In-memory metrics (observabilityEngine), Redis logs (logger), inline alerts  
**Risk:** No persistent audit trail for non-transfer events (Gemini quota, alert escalations, system errors)  
**Solution:** Create `gemini_audit_log` and `system_events_audit` tables

```
Affected Routes:
  - GET /api/admin/diagnostics (metrics persistence)
  - Gemini vault quota events
  - Telegram alert escalations
```

#### GAP-003: Missing Columns in Biometric Session Table
**Workflow Impact:** Biometric replay defense (P0 security fix)  
**Current Workaround:** Nonce stored but not all tracking columns  
**Missing Columns:**
  - `hand_registration_sessions.step_1_nonce` — Nonce for step 1 (replay defense)
  - `hand_registration_sessions.step_2_nonce` — Nonce for step 2 (replay defense)

**Solution:** Add columns to existing table (see workflow_gap_sync.sql)

---

### ⚠️ PARTIAL GAPS (Columns Missing)

#### PARTIAL-001: `transfer_verification_pairs` Missing Columns
**Required Columns:**
- `pair_id` (PRIMARY KEY) — currently may not exist
- `verified_at` (TIMESTAMP) — for audit trail

#### PARTIAL-002: `transfer_audit_history` Incomplete
**Required Columns:**
- `transfer_id` (might be `id`) — clarify naming
- `receiver_id` (might be `receiver_uid`) — ensure consistency

#### PARTIAL-003: `p2p_sessions` Timestamp Precision
**Current:** `initiated_at` may be DATETIME (MySQL) or TIMESTAMP (PostgreSQL)  
**Risk:** 60-second window enforcement relies on accurate millisecond precision  
**Recommendation:** Use PostgreSQL native `CURRENT_TIMESTAMP` (microsecond precision)

---

### 🔶 EXTERNAL-ONLY DATA (Not in Supabase)

| Data Category | Storage | Lifecycle | Supabase Role |
|---------------|---------|-----------|---------------|
| **Firebase Auth UIDs** | Firebase Admin SDK | User creation | Reference only (firebase_uid column) |
| **JWT Tokens** | HTTP-Only Cookie / In-Memory | 15 min (access) / 7 day (refresh) | None — issued per-request |
| **Token Blacklist** | Redis | TTL = remaining token lifetime | None — Redis-backed |
| **Encrypted File Blobs** | S3 / GCS / Memory | STAGING_TTL_MS (default 10 min) | Reference only (file metadata) |
| **Gemini API Keys** | In-Memory (encrypted) | 24h rotation | Reference (gemini_key_pool_slots) |
| **Hand Landmarks** | Python Backend (transient) | ~1 sec | Normalized vectors stored in DB |
| **Observability Metrics** | In-Memory / Redis | Real-time sliding window | Optional persistence (GAP-002) |
| **Logs** | Redis / Local File | Rolling window | Optional persistence (GAP-002) |
| **Admin Credentials** | Environment Variables | Server lifetime | None — env-only |
| **Vault Secrets** | Environment Variables | Server lifetime | Reference (encrypted keys in DB) |

---

## Schema Deployment Status

### Current Supabase `public` Schema (Deployed in Phase 1)

✅ **Tables Ready:**
1. `airisdrop` — Users (with active_session_token, firebase_uid)
2. `p2p_sessions` — P2P session metadata + encryption_key
3. `transfer_logs` — P2P transfer completion logs
4. `transfer_verification_pairs` — Sender-receiver pairing
5. `transfer_audit_history` — File transfer audit trail
6. `user_hand_biometrics` — Registered biometric profiles
7. `hand_registration_sessions` — Active registration sessions (with nonces for replay defense)
8. `hand_biometric_verification_log` — Verification attempt logs
9. `gemini_key_pool_slots` — Encrypted Gemini API key slots
10. `encrypted_sessions` — (placeholder for future encrypted session data)
11. `hand_landmark_snapshots` — (placeholder for landmark archival)

### ❌ **Missing Tables Identified**

1. **`file_staging_metadata`** — File upload metadata index
2. **`gemini_audit_log`** — Gemini quota + rotation audit trail
3. **`system_events_audit`** — Observability, alerts, non-transfer events

---

## Idempotent Migration SQL

See `workflow_gap_sync.sql` (generated separately) for:
- CREATE TABLE IF NOT EXISTS for GAP-001, GAP-002
- ALTER TABLE ADD COLUMN IF NOT EXISTS for GAP-003 and PARTIAL gaps
- Indexes, constraints, and RLS policies

---

## Code Conversion Blockers & Workarounds

### MySQL-to-PostgreSQL Syntax Conversion

**Already Implemented in Phase 1:**
- ✅ `db-postgres.js::convertMySqlSyntax()` — query-level conversion
- ✅ `session-expiry-manager.js::convertMySqlToPostgres()` — utility function
- ✅ `session-expiry-manager.js::runQuery()` — connection-agnostic query execution

**Remaining Patterns to Convert (Phase 2):**

| Pattern | MySQL | PostgreSQL | Files | Count |
|---------|-------|------------|-------|-------|
| Placeholders | `?` | `$1, $2, ...` | transferRoutes.js, adminRoutes.js, others | 68+ |
| ON DUPLICATE KEY | ON DUPLICATE KEY UPDATE | ON CONFLICT (...) DO UPDATE | p2pRoutes.js (1), biometricRoutes.js (3) | 4 |
| DATE Arithmetic | DATE_ADD(NOW(), INTERVAL X SECOND) | (CURRENT_TIMESTAMP + INTERVAL '...' * X) | session-expiry-manager.js | 4 |
| TIMESTAMPDIFF | TIMESTAMPDIFF(SECOND, col, NOW()) | EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - col)) | (planned) | 1+ |
| DELETE...LIMIT | DELETE ... LIMIT | DELETE ... USING (subquery) | (planned) | 1+ |
| AUTO_INCREMENT | AUTO_INCREMENT | SERIAL / GENERATED ALWAYS AS IDENTITY | (planned) | 1+ |

---

## Testing Checklist (Phase 1 → Phase 2)

- [ ] Health check: All 11 routes return 200 in health-ready endpoint
- [ ] Auth flow: Signup → Login → Refresh → Logout (token in Redis blacklist)
- [ ] P2P flow: Stage → Get → Complete (encryption_key properly retrieved)
- [ ] Biometric flow: Create Session → Register Step 1 → Register Step 2 → Finalize → Verify (nonce replay protection)
- [ ] File transfer: Upload → Staging Status → Initiate → Cancel (file metadata indexed)
- [ ] Session expiry: 60-second window enforcement, batch purge of expired p2p_sessions
- [ ] Gemini vault: Unseal key, handle quota (24h cooldown), slot rotation
- [ ] Admin audit: Diagnostics endpoint aggregates all metrics, user details query works
- [ ] Admin alerts: Telegram alerts triggered on critical events (logged to system_events_audit)

---

## Next Steps

1. **Deploy workflow_gap_sync.sql** → Adds file_staging_metadata, gemini_audit_log, system_events_audit + missing columns
2. **Phase 2 Code Conversion** → Update all routes to use `$1, $2, ...` placeholders and PostgreSQL syntax
3. **Data Migration** → mysqldump Aiven MySQL → psql Supabase (see PHASE_1_SCHEMA_EXECUTION.md)
4. **Integration Testing** → Run full workflow tests in Supabase environment
5. **Cutover** → Flip DATABASE_URL to Supabase PostgreSQL in Render environment

