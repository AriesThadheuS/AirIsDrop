// ─────────────────────────────────────────────────────────────────────────────
// File Transfer & Staging Routes
// Express.js REST endpoints for instant cloud upload & staging
//
// Endpoints:
//   POST /api/v1/transfer/upload-staged       — Stage file to cloud storage
//   GET  /api/v1/transfer/staging-status/:id  — Get staging status
//   GET  /api/v1/transfer/staging-sessions    — List all sessions for user
//   POST /api/v1/transfer/cancel-staging      — Cancel/delete staged file
//   POST /api/v1/transfer/initiate            — Start transfer (after handshake)
// ─────────────────────────────────────────────────────────────────────────────

'use strict';

const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs').promises;
const pool = require('../config/mysql');
const db = require('../config/db');   // PART1-2: withTransaction for atomic multi-table writes
const { normalizeHandLandmarks, validateLivenessMeta } = require('../utils/hand-normalization');
const {
  isSessionWithinWindow,
  registerReceiverAcceptance,
  logTransferCompletion,
  logTransferFailure,
  getSessionWindowStatus,
  getAuditHistory,
} = require('../utils/session-expiry-manager');
const verifyToken = require('../middleware/verifyToken');
const superUser = require('../middleware/superUser');
const { biometricLimiter } = require('../middleware/rateLimiter'); // SEC-P2C
const stagingAdapter = require('../storage/stagingAdapter');      // SRE: persistent staging store
const {
  issueBiometricChallenge,
  consumeBiometricChallenge,
  consumeBiometricChallengeAsync,
  checkBiometricLockout,
  checkBiometricLockoutAsync,
  recordBiometricAttempt,
  recordPipelineEvent,
} = require('../services/biometricTelemetry');

const router = express.Router();

// Helper functions
const ok = (res, data, code = 200) => res.status(code).json({ status: 'ok', data });
const err = (res, code, error_type, message) =>
  res.status(code).json({ status: 'error', code, error_type, message });

// ─────────────────────────────────────────────────────────────────────────────
// PERSISTENT STAGING STORE (SRE fix — survives Render cold-starts)
//
// The original in-process Map() was lost on every process restart, leaving
// receivers with silent 404s when Render's free tier spun up cold.
//
// stagingAdapter (server/storage/stagingAdapter.js) selects a driver in order:
//   1. S3 / S3-compatible   — STAGING_S3_BUCKET + AWS credentials
//   2. GCS                  — STAGING_GCS_BUCKET + GOOGLE_APPLICATION_CREDENTIALS
//   3. In-memory Map        — fallback for local dev / test (no cloud env)
//
// All three call-sites remain unchanged in shape; we wrap async adapter calls
// in .catch() so a cloud I/O error falls back to a clear STAGED_FILE_EXPIRED
// error rather than an unhandled rejection.
// ─────────────────────────────────────────────────────────────────────────────

// MAX_STAGED_BYTES / STAGING_TTL_MS remain env-driven for in-memory cap
const MAX_STAGED_BYTES = parseInt(process.env.MAX_STAGED_BYTES || String(256 * 1024 * 1024), 10);
const STAGING_TTL_MS = parseInt(process.env.STAGING_TTL_MS || String(10 * 60 * 1000), 10);

// Thin async wrappers kept so existing call-sites need minimal changes
async function _stagingPut(sessionId, buffer, userId = null) {
  await stagingAdapter.put(sessionId, buffer, { userId });
}

async function _stagingGet(sessionId) {
  return stagingAdapter.get(sessionId);
}

async function _stagingDelete(sessionId, userId = null) {
  await stagingAdapter.del(sessionId, { userId }).catch(e =>
    console.warn('[TransferAPI] stagingDelete warning:', e.message)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// FILE TYPE SECURITY — blocked dangerous/executable extensions and MIME types.
//
// POLICY:
//   - Extension check: case-insensitive, strip path traversal dots first.
//   - MIME check: browser-supplied value is unreliable but adds a second layer.
//   - Both checks run in multer fileFilter (stream-level, before the buffer is
//     fully received) AND again inside /upload-staged (defense-in-depth).
//   - Return HTTP 415 DANGEROUS_FILE_TYPE with an explicit message so the
//     frontend can render a clear warning rather than a generic error.
//
// BLOCKED: executables, scripts, installers, shared libraries, raw payloads,
//          web server scripts, office macros, and shortcut/link launchers.
// ALLOWED: everything not in the blocked list (images, docs, videos, archives,
//          audio, fonts, plain text, JSON/CSV data files, etc.).
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// SEC-P1A: Expanded denylist — covers double-extension, null-byte, web-active,
//          archive-with-code, and polyglot categories.
// ─────────────────────────────────────────────────────────────────────────────
const BLOCKED_EXTENSIONS = new Set([
  // Windows executables & installers
  'exe', 'msi', 'msp', 'msix', 'appx', 'com', 'scr', 'pif', 'bat', 'cmd',
  // PowerShell / VBScript / WSH
  'ps1', 'ps2', 'psm1', 'psd1', 'ps1xml', 'psc1', 'vbs', 'vbe', 'wsf', 'wsh', 'wsc', 'hta',
  // Registry / INF / ISP
  'reg', 'inf', 'ins', 'isp',
  // Unix/Linux executables & scripts
  'sh', 'bash', 'zsh', 'fish', 'csh', 'ksh', 'run', 'elf',
  // Shared libraries & drivers (executable native code)
  'dll', 'so', 'dylib', 'sys', 'drv', 'ko', 'ocx',
  // Mobile / JVM packages that execute code
  'apk', 'ipa', 'jar', 'jnlp', 'class', 'war', 'ear',
  // PHP — all known variants to prevent double-extension bypass
  'php', 'php3', 'php4', 'php5', 'php6', 'php7', 'phps', 'phtml', 'phar',
  // Other server-side web scripts
  'asp', 'aspx', 'jsp', 'jspx',
  'cgi', 'pl', 'rb', 'py',
  'cfm', 'cfc',                   // ColdFusion
  'lua',                          // Lua scripts
  // Web-active markup that executes in browsers or is parsed by servers
  'html', 'htm', 'xhtml', 'mhtml', 'mht',   // HTML stored XSS
  'svg', 'svgz',                             // inline <script> in SVG
  'xml',                                     // XXE / XSLT payloads
  'xsl', 'xslt',                             // XSLT (can embed scripts)
  'xbap',                                    // XAML Browser App
  // WebAssembly
  'wasm',
  // Server config overrides
  'htaccess', 'htpasswd',
  // Legacy Windows attack formats
  'sct', 'shb', 'shs',
  'cpl', 'gadget', 'msc', 'msh', 'msh1', 'msh2',
  // Office macros
  'xlsm', 'xltm', 'docm', 'dotm', 'pptm', 'potm', 'ppam',
  // Access database (can embed VBA)
  'mdb', 'mde', 'accdb', 'accde',
  // Shortcuts & launchers
  'lnk', 'url', 'webloc', 'desktop',
  // Misc
  'torrent',
]);

const BLOCKED_MIME_PREFIXES = [
  'application/x-msdownload',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-elf',
  'application/x-mach-binary',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-bat',
  'application/x-msi',
  'application/x-ms-installer',
  'application/vnd.android.package-archive',
  'application/java-archive',
  'application/x-java-archive',
  'application/x-httpd-php',
  'application/x-httpd-cgi',
  'application/x-perl',
  'application/x-python',
  'application/x-ruby',
  'application/x-phar',          // PHP archive
  'application/wasm',            // WebAssembly
  'text/html',                   // HTML delivered as "file" → stored XSS
  'application/xhtml+xml',       // XHTML
  'image/svg+xml',               // SVG with inline script
];

/**
 * SEC-P1A: Sanitize a user-supplied filename before extension inspection.
 *
 * Removes:
 *  - Null bytes (\x00) — used to truncate at the OS level
 *  - URL-encoded null bytes (%00, %2500, etc.)
 *  - Directory traversal sequences (../, ..\)
 *  - Strips everything up to the last path separator (/, \)
 *
 * Returns the sanitized basename, never empty (falls back to 'upload').
 */
function sanitizeFilename(raw) {
  if (!raw || typeof raw !== 'string') return 'upload';
  // Decode percent-encoding once to catch %2500 → %00 → \0 chains
  let name = raw;
  try { name = decodeURIComponent(name); } catch (_) { /* leave as-is */ }
  // Strip null bytes
  name = name.replace(/\x00/g, '');
  // Strip directory components
  name = name.split(/[/\\]/).pop() || '';
  // Collapse any remaining path-traversal sequences
  name = name.replace(/\.{2,}/g, '.');
  return name.trim() || 'upload';
}

/**
 * SEC-P1A: Returns blocked=true if ANY dot-delimited segment of the filename
 * is a blocked extension (double-extension defence).
 *
 * Examples blocked:
 *   exploit.php.jpg  → segments ['exploit', 'php', 'jpg'] → 'php' is blocked
 *   shell.phtml.pdf  → 'phtml' is blocked
 *   normal.pdf       → only 'pdf' → allowed
 *
 * @param {string} filename  — original filename (will be sanitized internally)
 * @param {string} mimeType  — browser-supplied MIME type (may be empty)
 */
function isDangerousFile(filename, mimeType) {
  // SEC-P1A: Sanitize first — strips null bytes, traversal, path separators
  const base = sanitizeFilename(filename);

  // SEC-P1A: Check ALL dot-separated extension segments, not just the last.
  // This catches double-extension attacks like .php.jpg where only .jpg would
  // pass a naive lastIndexOf('.') check.
  if (base.includes('.')) {
    const segments = base.split('.');
    // segments[0] is the basename; [1..n] are all extension layers
    for (let i = 1; i < segments.length; i++) {
      const seg = segments[i].toLowerCase().trim();
      if (seg && BLOCKED_EXTENSIONS.has(seg)) {
        return { blocked: true, reason: `extension .${seg} (double-extension detected in ${base})` };
      }
    }
  }

  // MIME type check (secondary — browsers control this, treat as advisory only)
  const mt = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (mt && BLOCKED_MIME_PREFIXES.some(prefix => mt === prefix || mt.startsWith(prefix + '/'))) {
    return { blocked: true, reason: `MIME type ${mt}` };
  }

  return { blocked: false, reason: null };
}

// Export for unit testing (no DB dependency)
isDangerousFile._BLOCKED_EXTENSIONS = BLOCKED_EXTENSIONS;
isDangerousFile._BLOCKED_MIME_PREFIXES = BLOCKED_MIME_PREFIXES;
isDangerousFile._sanitizeFilename = sanitizeFilename;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 1024 * 1024 * 1024,  // 1 GB absolute max (plan limit enforced below)
  },
  fileFilter: (req, file, cb) => {
    // Stream-level file-type block — fires before buffer is fully read
    const check = isDangerousFile(file.originalname, file.mimetype);
    if (check.blocked) {
      // multer requires calling cb with an Error to reject
      const e = new Error(
        `Dangerous file type blocked (${check.reason}). ` +
        `Executable, script, installer, and server-side code files are not allowed. ` +
        `Please send documents, images, videos, or data files instead.`
      );
      e.code = 'DANGEROUS_FILE_TYPE';
      return cb(e, false);
    }
    cb(null, true);
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// PLAN LIMITS — keyed by users.plan_tier
//   fileSizeBytes : maximum single-file upload size (bytes)
//   monthlyCount  : maximum completed transfers per calendar month
//                   (null = unlimited)
// These match the landing page pricing table exactly:
//   FREE       $0        100 MB / 5 transfers per month
//   PRO        $9.99     5 GB  / 100 transfers per month
//   ENTERPRISE $29.99    50 GB / unlimited
// ─────────────────────────────────────────────────────────────────────────────
const PLAN_LIMITS = {
  FREE: { fileSizeBytes: 100 * 1024 * 1024, monthlyCount: 5 },
  PRO: { fileSizeBytes: 5120 * 1024 * 1024, monthlyCount: 100 },
  ENTERPRISE: { fileSizeBytes: 51200 * 1024 * 1024, monthlyCount: null },
};
const _inFlightQuotaByUser = new Map();
const _revokedSessions = new Set();

function _getTransferRedis() {
  if (process.env.REDIS_ENABLED !== 'true') return null;
  try {
    const srv = require('../server');
    if (srv && srv._redisPub && srv._redisPub.status === 'ready') return srv._redisPub;
  } catch (_) { }
  return null;
}

async function _recordTransferAuditHistory(execTarget, {
  sessionId,
  senderId = null,
  receiverId = null,
  fileName = null,
  fileSizeBytes = null,
  transferStatus = 'TRANSFERRED',
  transferredAt = new Date(),
}) {
  if (!sessionId || !execTarget || typeof execTarget.execute !== 'function') return;
  try {
    await execTarget.execute(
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
      [
        sessionId,
        senderId ? String(senderId) : null,
        receiverId ? String(receiverId) : null,
        transferredAt,
        fileName || null,
        fileSizeBytes !== null && fileSizeBytes !== undefined ? Number(fileSizeBytes) : null,
        transferStatus,
        transferredAt,
      ]
    );
  } catch (auditErr) {
    console.warn('[TransferAPI] transfer_audit_history upsert warning:', auditErr.message);
  }
}

async function _markSessionRevokedRedis(sessionId) {
  const redis = _getTransferRedis();
  if (!redis) return;
  try {
    await redis.set(`link:revoked:${sessionId}`, '1', 'EX', 86400);
  } catch (_) { }
}

async function _isSessionRevokedRedis(sessionId) {
  const redis = _getTransferRedis();
  if (!redis) return false;
  try {
    const val = await redis.get(`link:revoked:${sessionId}`);
    return val === '1';
  } catch (_) {
    return false;
  }
}
// Default to FREE if plan_tier is unrecognised / null
const _planLimits = (tier) => PLAN_LIMITS[tier] || PLAN_LIMITS['FREE'];

// PART1-1: Runtime schema ensure — add file_md5 to encrypted_sessions if the
// live Aiven schema predates the column (idempotent, INFORMATION_SCHEMA-guarded).
// The /complete integrity check previously SELECTed a column that did not exist
// on fresh deployments, making checksum verification a silent no-op.
(async function ensureFileMd5Column() {
  // PHASE 2 FIX: Skip schema alterations for PostgreSQL (uses different syntax)
  if (process.env.USE_POSTGRES === 'true' || (process.env.DATABASE_URL || '').trim().startsWith('postgres')) {
    return;
  }
  
  try {
    const [cols] = await pool.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'encrypted_sessions'
         AND COLUMN_NAME = 'file_md5'`
    );
    if (cols.length === 0) {
      await pool.execute(
        `ALTER TABLE encrypted_sessions ADD COLUMN file_md5 VARCHAR(32) NULL`
      );
      console.log('[TransferAPI] Schema ensure: added encrypted_sessions.file_md5');
    }
  } catch (err) {
    console.warn('[TransferAPI] Schema ensure (file_md5) skipped:', err.message);
  }
})();

// ROADMAP: Runtime ensure — composite index idx_enc_sender_status on
// (sender_uid, status) for the O(N) biometric scan query and expiry manager.
// Guards against deployments that ran setup_canonical.sql before this index
// was added to the DDL.
(async function ensureEncSenderStatusIndex() {
  // PHASE 2 FIX: Skip schema alterations for PostgreSQL (uses different syntax)
  if (process.env.USE_POSTGRES === 'true' || (process.env.DATABASE_URL || '').trim().startsWith('postgres')) {
    return;
  }
  
  try {
    const [idxRows] = await pool.execute(
      `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'encrypted_sessions'
         AND INDEX_NAME = 'idx_enc_sender_status'
       LIMIT 1`
    );
    if (idxRows.length === 0) {
      const [colRows] = await pool.execute(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'encrypted_sessions'
           AND COLUMN_NAME IN ('sender_uid', 'sender_id')`
      );
      const cols = new Set(colRows.map((r) => r.COLUMN_NAME));
      const senderCol = cols.has('sender_uid') ? 'sender_uid' : (cols.has('sender_id') ? 'sender_id' : null);
      if (!senderCol) {
        return; // Table not yet initialized or uses different schema — skip silently
      }
      await pool.execute(
        `ALTER TABLE encrypted_sessions
         ADD INDEX idx_enc_sender_status (${senderCol}, status)`
      );
      console.log(`[TransferAPI] Schema ensure: added idx_enc_sender_status on encrypted_sessions(${senderCol}, status)`);
    }
  } catch (err) {
    console.warn('[TransferAPI] Schema ensure (idx_enc_sender_status) skipped:', err.message);
  }
})();

// ─────────────────────────────────────────────────────────────────────────────
// G2 FIX: Pro 60-second multi-receiver window columns.
// pro_window_started_at  — when the PRO grab was confirmed
// pro_window_expires_at  — started_at + 60 s (window closes after 60 s)
// sender_plan_tier       — plan tier of the sender at grab time (cached for
//                          /pending-grabs and /ungrab without extra DB lookups)
//
// Idempotent: guarded by INFORMATION_SCHEMA before ALTER.
// ─────────────────────────────────────────────────────────────────────────────
(async function ensureProWindowColumns() {
  // PHASE 2 FIX: Skip schema alterations for PostgreSQL (uses different syntax)
  if (process.env.USE_POSTGRES === 'true' || (process.env.DATABASE_URL || '').trim().startsWith('postgres')) {
    return;
  }
  
  const columnsNeeded = [
    { col: 'pro_window_started_at', ddl: 'TIMESTAMP NULL COMMENT "PRO multi-receiver window start (NULL = FREE transfer)"' },
    { col: 'pro_window_expires_at', ddl: 'TIMESTAMP NULL COMMENT "PRO multi-receiver window expiry (started_at + 60s)"' },
    { col: 'sender_plan_tier', ddl: 'VARCHAR(32) NULL COMMENT "Sender plan tier at grab time (FREE/PRO/ENTERPRISE)"' },
  ];
  for (const { col, ddl } of columnsNeeded) {
    try {
      const [cols] = await pool.execute(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'encrypted_sessions'
           AND COLUMN_NAME = ?`,
        [col]
      );
      if (cols.length === 0) {
        await pool.execute(`ALTER TABLE encrypted_sessions ADD COLUMN \`${col}\` ${ddl}`);
        console.log(`[TransferAPI] Schema ensure: added encrypted_sessions.${col}`);
      }
    } catch (err) {
      console.warn(`[TransferAPI] Schema ensure (${col}) skipped:`, err.message);
    }
  }
})();

// ─────────────────────────────────────────────────────────────────────────────
// G2 FIX: transfer_downloads table — per-receiver download tracking for PRO.
// On FREE the existing encrypted_sessions.receiver_id / status = TRANSFERRED
// is sufficient. On PRO, multiple receivers can download concurrently within
// the 60s window; we track each one here without locking the session.
// ─────────────────────────────────────────────────────────────────────────────
(async function ensureTransferDownloadsTable() {
  // PHASE 2 FIX: Skip schema creation for PostgreSQL (uses different syntax)
  if (process.env.USE_POSTGRES === 'true' || (process.env.DATABASE_URL || '').trim().startsWith('postgres')) {
    return;
  }
  
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS \`transfer_downloads\` (
        \`id\`             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        \`session_id\`     VARCHAR(64)   NOT NULL,
        \`receiver_id\`    VARCHAR(128)  NOT NULL,
        \`similarity\`     DECIMAL(5,2)  NULL,
        \`downloaded_at\`  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`file_name\`      VARCHAR(255)  NULL,
        \`file_size_bytes\`BIGINT        NULL,
        UNIQUE KEY \`uq_session_receiver\` (\`session_id\`, \`receiver_id\`),
        INDEX \`idx_td_session\` (\`session_id\`),
        INDEX \`idx_td_receiver\` (\`receiver_id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        COMMENT='Per-receiver download log — supports PRO multi-receiver window'
    `);
    console.log('[TransferAPI] Schema ensure: transfer_downloads table ready');
  } catch (err) {
    console.warn('[TransferAPI] Schema ensure (transfer_downloads) skipped:', err.message);
  }
})();

// ─────────────────────────────────────────────────────────────────────────────
// G2 FIX: In-process PRO window registry.
// Key  : stagingSessionId
// Value: { expiresAt: Date, senderPlanTier: string, warningEmitted: boolean }
// Used by /ungrab (gate check), /pending-grabs (exposure), and the countdown
// ticker in socketSignaling.js.
// Bounded by the same 60s TTL — entries are deleted by the expiry setTimeout.
// ─────────────────────────────────────────────────────────────────────────────
const _proWindows = new Map(); // sessionId → { expiresAt, senderPlanTier, warningEmitted }

// ─────────────────────────────────────────────────────────────────────────────
// REDIS-BACKED PRO WINDOW STORE (multi-instance ready)
//
// When REDIS_HOST / REDIS_URL is configured, PRO windows are persisted in Redis
// under key `prowin:{sessionId}` with a TTL of windowMs + 5 s grace.
// This means /ungrab on a different pod (Render multi-instance, PM2 cluster)
// correctly sees windows registered by /grab on any other pod.
//
// When Redis is absent (REDIS_ENABLED=false, free tier), the in-process Map
// above is the sole store — identical behaviour to the previous implementation.
//
// Key schema:
//   prowin:{sessionId}  →  JSON { expiresAt: ISO8601, senderPlanTier, warningEmitted }
//   TTL: windowMs + 5000 ms (auto-evicted by Redis)
//
// Security: session IDs are validated upstream by SESSION_ID_RE before this
// function is called, so the Redis key suffix is safe.
// ─────────────────────────────────────────────────────────────────────────────

// Lazily resolve the shared ioredis client created in server.js.
// server.js exports `_redisPub` (the pub client used for signaling); we reuse
// that same client for prowin: keys since it is DB 2 and is already connected.
// Falls back to null (in-memory Map only) if the export is not set.
let _proWinRedis = null;
function _getProWinRedis() {
  if (_proWinRedis) return _proWinRedis;
  try {
    // Resolve the pub client from the main server module.  It is set at boot
    // in server.js as `module.exports._redisPub = _redisPub`.
    // We guard with a try/catch because during unit tests the server module is
    // not loaded, so require() would throw.
    const srv = require('../server');
    if (srv && srv._redisPub && srv._redisPub.status === 'ready') {
      _proWinRedis = srv._redisPub;
    }
  } catch (_) {
    // Not available (unit test context or server.js not yet loaded).
    // Fall through to in-process Map.
  }
  return _proWinRedis;
}

const PRO_WIN_KEY = (sid) => `prowin:${sid}`;

/**
 * Register a new PRO window.
 * Writes to Redis (if available) AND the in-process Map (always).
 * The Map serves as an L1 cache so hot paths (same pod) avoid a Redis RTT.
 */
async function _registerProWindow(sessionId, senderPlanTier, windowMs = 60000) {
  const expiresAt = new Date(Date.now() + windowMs);
  const entry = { expiresAt: expiresAt.toISOString(), senderPlanTier, warningEmitted: false };

  // Always update in-process Map (L1, synchronous)
  _proWindows.set(sessionId, { expiresAt, senderPlanTier, warningEmitted: false });
  setTimeout(() => _proWindows.delete(sessionId), windowMs + 5000);

  // Best-effort Redis write (L2, cross-instance) — never blocks the response
  const redis = _getProWinRedis();
  if (redis) {
    redis.set(PRO_WIN_KEY(sessionId), JSON.stringify(entry), 'PX', windowMs + 5000)
      .catch((e) => console.warn('[TransferAPI] prowin Redis write failed (non-fatal):', e.message));
  }

  console.info(`[TransferAPI] PRO window registered: session ${sessionId} expires ${expiresAt.toISOString()} [${redis ? 'Redis+Map' : 'Map-only'}]`);
  return expiresAt;
}

/**
 * Returns true if a valid (non-expired) PRO window exists for this session.
 * Checks in-process Map first (L1), then Redis (L2) if Map misses.
 * Async so callers must await — the in-process path resolves immediately.
 */
async function _isProWindowActive(sessionId) {
  // L1: in-process Map (sub-millisecond, same pod)
  const local = _proWindows.get(sessionId);
  if (local) return local.expiresAt > new Date();

  // L2: Redis (cross-pod — only reached on a cold Map after failover/restart)
  const redis = _getProWinRedis();
  if (!redis) return false;

  try {
    const raw = await redis.get(PRO_WIN_KEY(sessionId));
    if (!raw) return false;
    const entry = JSON.parse(raw);
    const expiresAt = new Date(entry.expiresAt);
    if (expiresAt > new Date()) {
      // Re-hydrate local Map so subsequent calls skip Redis for this session
      const remainingMs = expiresAt.getTime() - Date.now();
      _proWindows.set(sessionId, { expiresAt, senderPlanTier: entry.senderPlanTier, warningEmitted: entry.warningEmitted || false });
      setTimeout(() => _proWindows.delete(sessionId), remainingMs + 5000);
      return true;
    }
    return false;
  } catch (e) {
    console.warn('[TransferAPI] prowin Redis read failed (non-fatal, using Map):', e.message);
    return false;
  }
}

/** Expose the registry read-only for socketSignaling.js (see countdown ticker). */
module.exports._proWindows = _proWindows;

// ─────────────────────────────────────────────────────────────────────────────
// ENCRYPTED FILE LINKS TABLE — space-efficient URL/reference persistence.
//
// WHY: Storing raw file blobs (even base64) inside MySQL rows bloats row
// storage, hits row-size limits, and makes SELECT queries slow for all callers.
//
// MODEL: After plan check + file-type check in /upload-staged, the server
// AES-256-GCM encrypts the file buffer with a one-time session key, then
// stores ONLY the compact encrypted data-URL reference (base64 ciphertext
// + IV, NOT the raw plaintext) in this table.  The encrypted_sessions row
// still holds only lightweight metadata (name, size, MIME, status).
// The receiver calls GET /api/v1/transfer/download/:sessionId after UNGRAB
// verification, which returns the encrypted payload + IV; the browser-side
// file-decrypt.js decrypts it back to the original Blob and triggers download.
//
// SPACE PROFILE: One row ≈ 150 bytes metadata + base64(ciphertext) ≈ 4/3×N.
// For the FREE plan (100 MB max), one link row ≈ 133 MB base64 — intentional
// for the CURRENT in-process fallback path.  Production migration path: swap
// encrypted_payload for a GCS/S3 presigned URL (<512 chars) once object storage
// is wired; the table schema and /download endpoint stay identical.
// ─────────────────────────────────────────────────────────────────────────────
(async function ensureEncryptedFileLinksTable() {
  // PHASE 2 FIX: Skip schema creation for PostgreSQL (uses different syntax)
  if (process.env.USE_POSTGRES === 'true' || (process.env.DATABASE_URL || '').trim().startsWith('postgres')) {
    return;
  }
  
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS \`encrypted_file_links\` (
        \`id\`                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        \`session_id\`        VARCHAR(64)   NOT NULL,
        \`sender_id\`         VARCHAR(128)  NOT NULL,
        \`file_name\`         VARCHAR(255)  NOT NULL,
        \`mime_type\`         VARCHAR(128)  NOT NULL DEFAULT 'application/octet-stream',
        \`file_size_bytes\`   BIGINT        NOT NULL DEFAULT 0,
        \`file_md5\`          VARCHAR(32)   NULL,
        \`encrypted_payload\` MEDIUMTEXT    NOT NULL COMMENT 'base64(AES-GCM ciphertext)',
        \`iv_b64\`            VARCHAR(32)   NOT NULL COMMENT 'base64(12-byte AES-GCM IV)',
        \`key_id\`            VARCHAR(64)   NOT NULL COMMENT 'session-scoped key identifier',
        \`created_at\`        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`expires_at\`        TIMESTAMP     NULL,
        \`token_hash\`        VARCHAR(64)   NULL,
        \`download_count\`    INT           NOT NULL DEFAULT 0,
        \`max_downloads\`     INT           NOT NULL DEFAULT 0,
        UNIQUE KEY \`uq_session_id\` (\`session_id\`),
        INDEX \`idx_efl_sender\` (\`sender_id\`),
        INDEX \`idx_efl_expires\` (\`expires_at\`),
        INDEX \`idx_efl_token_hash\` (\`token_hash\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
        COMMENT='Compact encrypted file link/reference — no raw plaintext stored'
    `);
    const [eflCols] = await pool.execute('DESCRIBE encrypted_file_links');
    const colSet = new Set(eflCols.map(c => c.Field));
    if (!colSet.has('token_hash')) {
      await pool.execute('ALTER TABLE encrypted_file_links ADD COLUMN token_hash VARCHAR(64) NULL, ADD INDEX idx_efl_token_hash (token_hash)');
    }
    if (!colSet.has('download_count')) {
      await pool.execute('ALTER TABLE encrypted_file_links ADD COLUMN download_count INT NOT NULL DEFAULT 0');
    }
    if (!colSet.has('max_downloads')) {
      await pool.execute('ALTER TABLE encrypted_file_links ADD COLUMN max_downloads INT NOT NULL DEFAULT 0');
    }
    console.log('[TransferAPI] Schema ensure: encrypted_file_links table ready');
  } catch (err) {
    console.warn('[TransferAPI] Schema ensure (encrypted_file_links) skipped:', err.message);
  }
})();

// POST /api/v1/transfer/upload-staged
// Stage file to cloud storage with instant metadata entry
// SECURITY: Requires authentication via verifyToken middleware
// ─────────────────────────────────────────────────────────────────────────────

router.post('/upload-staged', verifyToken, (req, res, next) => {
  // Run multer with custom error handler so DANGEROUS_FILE_TYPE gets a clean 415
  upload.single('file')(req, res, (multerErr) => {
    if (multerErr) {
      if (multerErr.code === 'DANGEROUS_FILE_TYPE') {
        return err(res, 415, 'DANGEROUS_FILE_TYPE', multerErr.message);
      }
      if (multerErr.code === 'LIMIT_FILE_SIZE') {
        return err(res, 413, 'FILE_TOO_LARGE', `File exceeds the 1 GB absolute limit.`);
      }
      return err(res, 400, 'UPLOAD_ERROR', multerErr.message);
    }
    next();
  });
}, async (req, res) => {
  try {
    const {
      stagingSessionId,
      fileName,
      mimeType,
      fileSizeBytes,
      md5Checksum,
      description,
      initialPin,  // SEC-PIN: optional 4-8 digit PIN set at upload time
    } = req.body;

    // SECURITY FIX: Extract userId from authenticated user, not request body
    const userId = req.user?.id || req.user?.uid;
    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    // Validate required fields
    if (!stagingSessionId || !fileName || !req.file) {
      return err(res, 400, 'MISSING_PARAMS', 'Required fields missing');
    }

    // ── SESSION-ID INTEGRITY (SEC-SESS) ─────────────────────────────────────
    // The server is the authority on session identifiers. A client-supplied
    // stagingSessionId is accepted ONLY when it matches a strict, URL-safe,
    // bounded charset. Anything else (traversal payloads, oversized strings,
    // injection attempts) is rejected with 400. This prevents crafted IDs from
    // colliding with or probing other users' sessions while keeping the
    // existing client flow (sender.html performGrab) fully working.
    const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
    if (typeof stagingSessionId !== 'string' || !SESSION_ID_RE.test(stagingSessionId)) {
      console.warn(`[TransferAPI] Rejected malformed stagingSessionId from user ${userId}`);
      return err(res, 400, 'INVALID_SESSION_ID',
        'Session identifier must be 8–64 URL-safe characters (letters, digits, - or _)');
    }

    // ── SEC-PIN: Optional initial PIN hashing ─────────────────────────────
    // If the sender includes an initialPin, validate it matches 4-8 digits
    // and hash it to SHA-256 for storage.  An empty string '' is stored when
    // no PIN is provided; /ungrab only enforces PIN if pin_hash is non-empty.
    const PIN_HEX_RE_UPLOAD = /^[0-9]{4,8}$/;
    let initialPinHash = '';
    if (initialPin !== undefined && initialPin !== null && initialPin !== '') {
      const pinStr = String(initialPin).trim();
      if (!PIN_HEX_RE_UPLOAD.test(pinStr)) {
        return err(res, 400, 'INVALID_PIN',
          'initialPin must be a 4–8 digit numeric code');
      }
      initialPinHash = crypto.createHash('sha256').update(pinStr).digest('hex');
    }

    // ── FILE TYPE SECURITY — defense-in-depth server-side check ──────────
    // multer fileFilter already blocked dangerous files at stream level.
    // This second check catches edge cases where fileFilter was bypassed
    // (e.g., direct API calls that bypass multer, or future middleware changes).
    const fileTypeCheck = isDangerousFile(fileName, mimeType || req.file.mimetype || '');
    if (fileTypeCheck.blocked) {
      console.warn(
        `[TransferAPI] DANGEROUS_FILE_TYPE blocked: user ${userId} tried to stage ` +
        `"${fileName}" (${fileTypeCheck.reason})`
      );
      return err(res, 415, 'DANGEROUS_FILE_TYPE',
        `❌ File type blocked (${fileTypeCheck.reason}). ` +
        `Executable, script, installer, and server-side code files are not permitted. ` +
        `Allowed: documents, images, videos, audio, archives, and data files.`
      );
    }

    console.log(
      `[TransferAPI] Staging file: ${fileName} (${req.file.size} bytes) ` +
      `from user ${userId}`
    );

    // ── SFTP-INVARIANT: reject zero-byte payloads before staging ──────────
    // A 0-byte file is not a valid transfer payload. The gesture-event path
    // in sender.html can silently create a 0-byte ephemeral-note.txt stub
    // when no file is staged and the textarea is empty.  Catch it here as the
    // server authority so the client guard is defense-in-depth, not the only
    // line of protection.
    if (req.file.size === 0) {
      return err(res, 400, 'EMPTY_FILE',
        'File must not be empty. Stage at least one byte of content before initiating a transfer.');
    }

    // ── PLAN QUOTA ENFORCEMENT ─────────────────────────────────────────────
    // 1. Fetch the user's current plan_tier and check per-file size limit.
    // 2. Count completed/in-progress transfers this calendar month and check
    //    the monthly transfer limit.
    // Returns 413 (file too large) or 402 (quota exceeded) with a structured
    // upgrade prompt so the frontend can show the right modal.
    //
    // SUPER-USER BYPASS: authenticated super-users (resolved server-side from
    // SUPER_USER_EMAILS env var) skip all quota gates entirely.
    if (superUser.isSuperUser(req.user)) {
      // Super-users proceed directly to staging — no quota checks applied.
      console.info(`[transfer] super-user bypass: userId=${userId}`);
    } else
      try {
        const [userRows] = await pool.execute(
          `SELECT plan_tier, plan_expires_at FROM users WHERE id = ? OR firebase_uid = ? LIMIT 1`,
          [userId, String(userId)]
        );
        const rawTier = userRows[0]?.plan_tier || 'FREE';
        // Treat expired paid plans as FREE
        const planExpiry = userRows[0]?.plan_expires_at ? new Date(userRows[0].plan_expires_at) : null;
        const effectiveTier = (planExpiry && planExpiry < new Date()) ? 'FREE' : rawTier;
        const limits = _planLimits(effectiveTier);

        // 1. Per-file size check
        if (req.file.size > limits.fileSizeBytes) {
          const limitMB = Math.round(limits.fileSizeBytes / (1024 * 1024));
          return err(res, 413, 'FILE_TOO_LARGE',
            `Your ${effectiveTier} plan allows files up to ${limitMB} MB. ` +
            `This file is ${Math.round(req.file.size / (1024 * 1024))} MB. ` +
            `Upgrade to Pro to send up to 5 GB.`
          );
        }

        // 2. Monthly transfer count check + atomic in-flight reservation (prevents parallel quota double-spend)
        if (limits.monthlyCount !== null) {
          const quotaKey = String(userId);
          const currentInFlight = _inFlightQuotaByUser.get(quotaKey) || 0;
          const [countRows] = await pool.execute(
            `SELECT COUNT(*) AS cnt FROM encrypted_sessions
           WHERE sender_id = ?
             AND status IN ('STAGED_FOR_TRANSFER','GRABBED','TRANSFER_IN_PROGRESS','TRANSFERRED')
             AND YEAR(created_at)  = YEAR(NOW())
             AND MONTH(created_at) = MONTH(NOW())`,
            [userId]
          );
          const used = Number(countRows[0]?.cnt || 0);
          if ((used + currentInFlight) >= limits.monthlyCount) {
            return err(res, 402, 'PLAN_QUOTA_EXCEEDED',
              `Your ${effectiveTier} plan allows ${limits.monthlyCount} transfers per month. ` +
              `You have used ${used}/${limits.monthlyCount} this month. ` +
              `Upgrade to Pro for 100 transfers/month or Enterprise for unlimited.`
            );
          }
          _inFlightQuotaByUser.set(quotaKey, currentInFlight + 1);
          res.on('finish', () => {
            const cur = _inFlightQuotaByUser.get(quotaKey) || 0;
            if (cur <= 1) _inFlightQuotaByUser.delete(quotaKey);
            else _inFlightQuotaByUser.set(quotaKey, cur - 1);
          });
        }
      } catch (quotaErr) {
        // Non-fatal: log and continue rather than blocking legitimate users on DB hiccup
        console.warn('[TransferAPI] Plan quota check failed (non-fatal):', quotaErr.message);
      }
    // ── END PLAN QUOTA ENFORCEMENT ─────────────────────────────────────────

    // Verify MD5 checksum
    const fileBuffer = req.file.buffer;
    const computedMd5 = crypto.createHash('md5').update(fileBuffer).digest('hex');

    if (md5Checksum && computedMd5 !== md5Checksum) {
      console.warn(
        `[TransferAPI] MD5 mismatch: expected ${md5Checksum}, got ${computedMd5}`
      );
      return err(res, 400, 'CHECKSUM_MISMATCH', 'File integrity check failed');
    }

    // ── ENCRYPTED FILE LINK PERSISTENCE ───────────────────────────────────
    // Encrypt the file buffer with AES-256-GCM using a one-time 32-byte key
    // derived from crypto.randomBytes.  Store ONLY the encrypted ciphertext
    // (base64) + IV in encrypted_file_links — zero raw plaintext in the DB.
    //
    // The session key is embedded in the response so p2p-encrypted.js can
    // pass it to the receiver via the WebRTC METADATA frame.  The receiver
    // calls GET /download/:sessionId (after UNGRAB) to fetch the encrypted
    // payload and decrypts it in the browser with file-decrypt.js.
    //
    // Space model: 1 encrypted_file_links row per transfer.
    //   Payload: base64(ciphertext) ≈ 4/3 × fileSize (stored in MEDIUMTEXT, max 16 MB).
    //   For FREE plan (≤100 MB): row ≈ 133 MB — fits MEDIUMTEXT (16 MB limit).
    //   CAVEAT: files > 12 MB exceed MEDIUMTEXT; for those we fall back to
    //   in-memory staging only (P2P DataChannel path) and skip DB link storage.
    //   The /download endpoint returns 404 in that case; frontend falls back to P2P.
    // Create staging session in MySQL FIRST (PK guard prevents overwriting an existing session's encrypted_file_links)
    try {
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);  // 24h expiry

      await pool.execute(
        `INSERT INTO encrypted_sessions 
         (session_id, sender_id, file_name, file_path, file_size_bytes, 
          mime_type, status, subject, file_md5, pin_hash, pin_edit_count, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NOW(), ?)`,
        [
          stagingSessionId,
          userId,
          fileName,
          `/staged/${stagingSessionId}/${fileName}`,
          fileBuffer.length,
          mimeType,
          'STAGED_FOR_TRANSFER',
          description || 'Spatial transfer',
          computedMd5,
          initialPinHash,  // SEC-PIN: '' when no PIN supplied; SHA-256 hex when PIN provided
          expiresAt,
        ]
      );

      console.log(`[TransferAPI] Session created: ${stagingSessionId}`);

    } catch (dbErr) {
      // Duplicate session_id (PK collision) → clean 409 instead of opaque 500
      if (dbErr && (dbErr.code === 'ER_DUP_ENTRY' || /Duplicate entry/i.test(dbErr.message || ''))) {
        console.warn(`[TransferAPI] Duplicate session_id on stage: ${stagingSessionId}`);
        return err(res, 409, 'SESSION_ID_CONFLICT',
          'A session with this ID already exists. Start a new transfer.');
      }
      console.error('[TransferAPI] DB error creating session:', dbErr.message);
      return err(res, 500, 'DB_ERROR', 'Failed to create staging session');
    }

    const MEDIUMTEXT_MAX_PAYLOAD_BYTES = 12 * 1024 * 1024; // conservative 12 MB cleartext threshold
    let encryptedLinkStored = false;
    let sessionKeyB64 = null;
    let shareToken = null;

    // Encrypt buffer up front with AES-256-GCM (AAD = sessionId:0) so NEITHER DB nor _stagingPut ever holds plaintext
    const sessionKey = crypto.randomBytes(32);                      // 256-bit AES key
    const iv = crypto.randomBytes(12);                      // 96-bit GCM IV
    const cipher = crypto.createCipheriv('aes-256-gcm', sessionKey, iv);
    cipher.setAAD(Buffer.from(`${stagingSessionId}:0`, 'utf8'));    // C-13 FIX: bind ciphertext to sessionId:0
    const ct1 = cipher.update(fileBuffer);
    const ct2 = cipher.final();
    const authTag = cipher.getAuthTag();
    const ciphertext = Buffer.concat([ct1, ct2, authTag]);          // ciphertext || authTag (16 bytes)
    const encPayload = ciphertext.toString('base64');
    const ivB64 = iv.toString('base64');
    sessionKeyB64 = sessionKey.toString('base64');               // returned to sender
    const stagedEnvelopeBuf = Buffer.from(
      JSON.stringify({ v: 1, alg: 'aes-256-gcm', aad: `${stagingSessionId}:0`, ivB64, payloadB64: encPayload }),
      'utf8'
    );

    if (fileBuffer.length <= MEDIUMTEXT_MAX_PAYLOAD_BYTES) {
      try {
        const keyId = crypto.randomBytes(16).toString('hex');      // opaque key reference
        shareToken = crypto.randomBytes(24).toString('base64url');
        const tokenHash = crypto.createHash('sha256').update(shareToken).digest('hex');
        const maxDownloads = Math.max(0, parseInt(req.body.maxDownloads || '0', 10) || 0);
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

        await pool.execute(
          `INSERT INTO encrypted_file_links
             (session_id, sender_id, file_name, mime_type, file_size_bytes,
              file_md5, encrypted_payload, iv_b64, key_id, expires_at,
              token_hash, download_count, max_downloads)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
          [
            stagingSessionId, userId, fileName,
            mimeType || req.file.mimetype || 'application/octet-stream',
            fileBuffer.length, computedMd5,
            encPayload, ivB64, keyId, expiresAt,
            tokenHash, maxDownloads,
          ]
        );
        encryptedLinkStored = true;
        console.log(
          `[TransferAPI] Encrypted link stored for session ${stagingSessionId} ` +
          `(${fileBuffer.length} bytes → ${encPayload.length} chars base64)`
        );
      } catch (linkErr) {
        // Non-fatal: log and continue — P2P DataChannel path is the primary delivery
        console.warn('[TransferAPI] Encrypted link storage failed (non-fatal):', linkErr.message);
      }
    } else {
      console.info(
        `[TransferAPI] File ${fileBuffer.length} bytes > MEDIUMTEXT threshold — ` +
        `skipping DB link, using encrypted staging/P2P path.`
      );
    }

    // SRE: Use persistent staging adapter (S3/GCS/memory) with encrypted envelope (never raw plaintext).
    const stagingStatus = stagingAdapter.getStagingStatus ? stagingAdapter.getStagingStatus() : { backend: stagingAdapter.getBackend(), status: 'UNKNOWN' };
    try {
      await _stagingPut(stagingSessionId, stagedEnvelopeBuf);
    } catch (storeErr) {
      if (storeErr && storeErr.code === 'STAGING_UNCONFIGURED_FAIL_CLOSED') {
        console.warn('[TransferAPI] Staging fail-closed in production:', storeErr.message);
        return err(res, 503, 'STAGING_UNCONFIGURED_FAIL_CLOSED', storeErr.message);
      }
      console.warn('[TransferAPI] Staging store full:', storeErr.message);
      return err(res, 503, 'STAGING_FULL', storeErr.message);
    }

    console.log(`[TransferAPI] ✓ File staged successfully: ${stagingSessionId} (${stagingStatus.status})`);

    return ok(res, {
      stagingSessionId,
      fileName,
      fileSizeBytes: fileBuffer.length,
      mimeType,
      md5Checksum: computedMd5,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      status: 'WAIT',
      statusActive: false,
      stageState: 'STAGED_PENDING_GRAB',
      message: 'File staged — waiting for sender Hand Grab',
      // Encrypted link info — sender passes sessionKey to receiver via WebRTC METADATA
      encryptedLinkStored,
      sessionKey: sessionKeyB64, // base64 AES-256 key; only returned once, never stored
      shareToken,
    }, 200);

  } catch (e) {
    console.error('[TransferAPI] Upload staged error:', e.message);
    return err(res, 500, 'UPLOAD_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/staging-status/:stagingSessionId
// Get staging session status
// SECURITY: Requires authentication + ownership verification
// ─────────────────────────────────────────────────────────────────────────────

router.get('/staging-status/:stagingSessionId', verifyToken, async (req, res) => {
  try {
    const { stagingSessionId } = req.params;
    const userId = req.user?.id || req.user?.uid;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    // SECURITY FIX: Verify ownership of the staging session
    const [sessions] = await pool.execute(
      `SELECT session_id, sender_id, file_name, file_size_bytes, mime_type,
              status, created_at, expires_at
       FROM encrypted_sessions WHERE session_id = ? AND sender_id = ?`,
      [stagingSessionId, userId]
    );

    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Staging session not found or access denied');
    }

    const session = sessions[0];

    return ok(res, {
      stagingSessionId: session.session_id,
      fileName: session.file_name,
      fileSizeBytes: session.file_size_bytes,
      mimeType: session.mime_type,
      status: session.status,
      createdAt: session.created_at.toISOString(),
      expiresAt: session.expires_at.toISOString(),
    });

  } catch (e) {
    console.error('[TransferAPI] Status check error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/staging-sessions
// List all staging sessions for authenticated user
// SECURITY: Requires authentication via verifyToken middleware
// ─────────────────────────────────────────────────────────────────────────────

router.get('/staging-sessions', verifyToken, async (req, res) => {
  try {
    // Get userId from authenticated user (fixed - was accepting from body)
    const userId = req.user?.id || req.user?.uid;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'User not authenticated');
    }

    const [sessions] = await pool.execute(
      `SELECT session_id, file_name, file_size_bytes, mime_type, status,
              created_at, expires_at
       FROM encrypted_sessions 
       WHERE sender_id = ? AND status IN ('STAGED_FOR_TRANSFER', 'PENDING_HANDSHAKE')
       ORDER BY created_at DESC
       LIMIT 50`,
      [userId]
    );

    const formattedSessions = sessions.map(s => ({
      stagingSessionId: s.session_id,
      fileName: s.file_name,
      fileSizeBytes: s.file_size_bytes,
      mimeType: s.mime_type,
      status: s.status,
      createdAt: s.created_at.toISOString(),
      expiresAt: s.expires_at.toISOString(),
    }));

    return ok(res, formattedSessions);

  } catch (e) {
    console.error('[TransferAPI] List sessions error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/transfer/cancel-staging
// Cancel/delete a staged file
// SECURITY: Requires authentication + ownership verification
// ─────────────────────────────────────────────────────────────────────────────

router.post('/cancel-staging', verifyToken, async (req, res) => {
  try {
    const { stagingSessionId } = req.body;
    const userId = req.user?.id || req.user?.uid;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    if (!stagingSessionId) {
      return err(res, 400, 'MISSING_PARAMS', 'stagingSessionId required');
    }

    // SECURITY FIX: Verify ownership before cancelling
    const [sessions] = await pool.execute(
      `SELECT session_id FROM encrypted_sessions WHERE session_id = ? AND sender_id = ? LIMIT 1`,
      [stagingSessionId, userId]
    );

    if (sessions.length === 0) {
      return err(res, 403, 'FORBIDDEN', 'You do not own this staging session');
    }

    // Mark as cancelled in DB
    const [result] = await pool.execute(
      `UPDATE encrypted_sessions 
       SET status = 'CANCELLED' 
       WHERE session_id = ? AND sender_id = ? AND status = 'STAGED_FOR_TRANSFER'`,
      [stagingSessionId, userId]
    );

    if (result.affectedRows === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Staging session not found or already cancelled');
    }

    console.log(`[TransferAPI] Staging cancelled: ${stagingSessionId} by user ${userId}`);

    // SRE: Delete from persistent staging store (async, non-blocking)
    _stagingDelete(stagingSessionId).catch(() => { });

    return ok(res, {
      stagingSessionId,
      message: 'Staging cancelled',
    });

  } catch (e) {
    console.error('[TransferAPI] Cancel staging error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT /api/v1/transfer/update-pin
//
// PRD §3.3 — Strict 2-Attempt PIN Edit Guard
//
// Allows the sender to change the 6-digit PIN on a session they own.
// The guard enforces a hard limit of MAX_PIN_EDITS (2) changes per session;
// further attempts are rejected with HTTP 403 and a clear, non-leaking message.
//
// Security design:
//   - Ownership enforced: only the session's sender_id may update its PIN.
//   - Atomicity: a single conditional UPDATE increments pin_edit_count and
//     sets pin_hash in one statement.  A separate pre-flight SELECT is used
//     only to surface a human-readable 403 vs. a silent no-op.
//   - Super-users bypass the edit-count gate (consistent with plan bypasses).
//   - The new PIN is accepted as a raw value and stored as a SHA-256 hex digest
//     (matching the hash format the receiver will verify against).
//   - Expired / non-existent sessions return 404 so callers cannot probe
//     session IDs via the 403 path.
//   - No internal detail (stack traces, DB column names, counters beyond the
//     human message) is leaked in the 403 response body.
//
// Request body:  { stagingSessionId: string, newPin: string }
// Response 200:  { stagingSessionId, pinEditCount, remainingEdits }
// Response 403:  PIN_EDIT_LIMIT_EXCEEDED
// Response 404:  SESSION_NOT_FOUND
// ─────────────────────────────────────────────────────────────────────────────

const MAX_PIN_EDITS = 2; // PRD §3.3: max 2 edits per session
const PIN_HEX_RE = /^[0-9]{4,8}$/; // 4–8 digit numeric PINs

router.put('/update-pin', verifyToken, superUser.middleware, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.uid;
    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const { stagingSessionId, newPin } = req.body;

    // ── Input validation ──────────────────────────────────────────────────
    if (!stagingSessionId || typeof stagingSessionId !== 'string') {
      return err(res, 400, 'MISSING_PARAMS', 'stagingSessionId is required');
    }
    if (!newPin || typeof newPin !== 'string') {
      return err(res, 400, 'MISSING_PARAMS', 'newPin is required');
    }
    if (!PIN_HEX_RE.test(newPin.trim())) {
      return err(res, 400, 'INVALID_PIN',
        'PIN must be a 4–8 digit numeric code');
    }

    // ── Ownership + current counter pre-flight ────────────────────────────
    const [rows] = await pool.execute(
      `SELECT pin_edit_count FROM encrypted_sessions
       WHERE session_id = ? AND sender_id = ?
       LIMIT 1`,
      [stagingSessionId, userId]
    );

    if (rows.length === 0) {
      // Session doesn't exist or belongs to someone else — return 404 so
      // callers cannot determine which is the case (no session-ID probing).
      return err(res, 404, 'SESSION_NOT_FOUND',
        'Session not found or you are not the sender');
    }

    const currentCount = rows[0].pin_edit_count || 0;

    // ── Super-user bypass ─────────────────────────────────────────────────
    // Super-users are exempt from the edit limit (consistent with plan gates).
    if (!req.isSuperUser && currentCount >= MAX_PIN_EDITS) {
      console.warn(
        `[TransferAPI] PIN_EDIT_LIMIT_EXCEEDED: session=${stagingSessionId} ` +
        `user=${userId} count=${currentCount}`
      );
      return err(res, 403, 'PIN_EDIT_LIMIT_EXCEEDED',
        'PIN edit limit reached. You may change the session PIN at most ' +
        `${MAX_PIN_EDITS} times. Create a new transfer to use a different PIN.`
      );
    }

    // ── Hash the new PIN (SHA-256 hex, matching receiver verification) ────
    const crypto = require('crypto');
    const newPinHash = crypto.createHash('sha256').update(newPin.trim()).digest('hex');

    // ── Atomic conditional UPDATE ─────────────────────────────────────────
    // The WHERE clause on pin_edit_count provides a last-write-wins guard
    // against races (two concurrent requests on the same session).
    // Super-users skip the counter cap; the UPDATE still increments so the
    // audit trail remains accurate.
    const [updateResult] = await pool.execute(
      `UPDATE encrypted_sessions
       SET pin_hash       = ?,
           pin_edit_count = pin_edit_count + 1,
           updated_at     = NOW()
       WHERE session_id  = ?
         AND sender_id   = ?
         AND (pin_edit_count < ? OR ? = TRUE)`,
      [
        newPinHash,
        stagingSessionId,
        userId,
        MAX_PIN_EDITS,
        Boolean(req.isSuperUser),  // P2-2 FIX: PostgreSQL uses TRUE/FALSE not 1/0
      ]
    );

    if (updateResult.affectedRows === 0) {
      // Race condition: another concurrent request consumed the last slot
      // between our pre-flight SELECT and this UPDATE.
      return err(res, 403, 'PIN_EDIT_LIMIT_EXCEEDED',
        'PIN edit limit reached. You may change the session PIN at most ' +
        `${MAX_PIN_EDITS} times. Create a new transfer to use a different PIN.`
      );
    }

    const newCount = currentCount + 1;
    const remaining = req.isSuperUser
      ? null   // unlimited for super-users
      : Math.max(0, MAX_PIN_EDITS - newCount);

    console.info(
      `[TransferAPI] PIN updated: session=${stagingSessionId} ` +
      `user=${userId} editCount=${newCount} remaining=${remaining}`
    );

    return ok(res, {
      stagingSessionId,
      pinEditCount: newCount,
      remainingEdits: remaining,
      message: remaining === 0
        ? 'PIN updated. No further changes are permitted for this session.'
        : `PIN updated. You have ${remaining} edit${remaining === 1 ? '' : 's'} remaining.`,
    });

  } catch (e) {
    console.error('[TransferAPI] /update-pin error:', e.message);
    return err(res, 500, 'SERVER_ERROR', 'An unexpected error occurred');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// CULPRIT 6: POST /api/v1/transfer/grab
// PART 1B: Sender Biometric Ownership Verification
//
// Strict Sender Hand Authorization:
//   1. Extract live GRAB (closed fist) landmarks
//   2. Compare against sender's registered biometric (≥0.85 similarity)
//   3. If mismatch: Return 403 UNAUTHORIZED_HAND with clear alert
//   4. If match: Lock file to sender, broadcast session to receivers
// ─────────────────────────────────────────────────────────────────────────────

// ─── POST /api/v1/transfer/telemetry-event ───────────────────────────────────
// Records masked pipeline transition counters (zero PII, zero embeddings).
router.post('/telemetry-event', verifyToken, (req, res) => {
  const userId = req.user?.id || req.user?.uid;
  if (!userId) return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
  const recorded = recordPipelineEvent(req.body?.eventType);
  if (!recorded) return err(res, 400, 'INVALID_EVENT', 'Unsupported pipeline telemetry event');
  return res.json({ success: true });
});

// ─── GET /api/v1/transfer/biometric-challenge ────────────────────────────────
// Issues a single-use, 60s TTL challenge nonce bound to (userId, sessionId)
// to prevent replay of captured biometric landmark payloads.
router.get('/biometric-challenge', verifyToken, (req, res) => {
  const userId = req.user?.id || req.user?.uid;
  if (!userId) {
    return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
  }
  const sessionId = String(req.query.sessionId || 'global').slice(0, 128);
  const challenge = issueBiometricChallenge(userId, sessionId);
  return res.json({ success: true, ...challenge });
});

router.post('/grab', verifyToken, biometricLimiter, async (req, res) => {
  const _grabStartMs = Date.now();
  try {
    // P2 FIX: Warn if liveness validation required but not available
    if (process.env.REQUIRE_BIOMETRIC_LIVENESS === 'true' && typeof validateLivenessMeta !== 'function') {
      console.warn('[TransferAPI] WARNING: REQUIRE_BIOMETRIC_LIVENESS=true but validateLivenessMeta not found. Biometric liveness checks will NOT work.');
    }
    
    const {
      stagingSessionId,
      closedFistHash,       // SHA-256 hash of closed hand landmarks
      closedFistLandmarks,  // 21-point MediaPipe landmarks for verification
      challengeNonce,       // Optional single-use replay-defense nonce
      livenessMeta,         // Optional temporal liveness variance telemetry
    } = req.body;

    // SECURITY FIX: Extract userId from authenticated user, not request body
    const senderUserId = req.user?.id || req.user?.uid;
    if (!senderUserId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const lockout = await checkBiometricLockoutAsync(senderUserId);
    if (lockout.locked) {
      return err(res, 429, 'BIOMETRIC_LOCKED_OUT',
        `Too many failed biometric attempts. Retry in ${lockout.retryAfterSeconds}s.`
      );
    }

    if (!stagingSessionId || !closedFistHash) {
      return err(res, 400, 'MISSING_PARAMS', 'stagingSessionId and closedFistHash required');
    }

    if (challengeNonce) {
      const challengeRes = await consumeBiometricChallengeAsync(challengeNonce, senderUserId, stagingSessionId);
      if (!challengeRes.valid) {
        return err(res, 403, 'BIOMETRIC_CHALLENGE_INVALID', `Challenge verification failed (${challengeRes.reason}).`);
      }
    } else if (process.env.REQUIRE_CHALLENGE_NONCE === 'true') {
      return err(res, 400, 'BIOMETRIC_CHALLENGE_REQUIRED', 'Single-use challengeNonce is required.');
    }

    // ── PART 1B-1: Validate incoming landmarks ─────────────────────────────
    if (!Array.isArray(closedFistLandmarks) || closedFistLandmarks.length !== 21) {
      return err(res, 400, 'INVALID_LANDMARKS', 'closedFistLandmarks must be array of 21 MediaPipe points');
    }

    const grabLiveness = typeof validateLivenessMeta === 'function'
      ? validateLivenessMeta(livenessMeta, process.env.REQUIRE_BIOMETRIC_LIVENESS === 'true')
      : { valid: true };
    if (!grabLiveness.valid) {
      recordBiometricAttempt(senderUserId, false, 0, Date.now() - _grabStartMs, true);
      return err(res, 403, 'SPOOF_STATIC_IMAGE_DETECTED', grabLiveness.reason);
    }

    // Normalize incoming landmarks for scale-invariance
    let normalizedClosedFist;
    try {
      normalizedClosedFist = normalizeHandLandmarks(closedFistLandmarks);
    } catch (normErr) {
      console.warn(`[TransferAPI] GRAB: Landmark normalization failed for user ${senderUserId}:`, normErr.message);
      return err(res, 400, 'INVALID_LANDMARKS', 'Could not normalize hand landmarks');
    }

    // ── PART 1B-2: Retrieve sender's registered biometric ──────────────────
    try {
      let bioRows;
      try {
        [bioRows] = await pool.execute(
          `SELECT landmark_vector, is_active FROM hand_biometrics 
           WHERE user_id = ? OR user_id = (
             SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
           )
           ORDER BY updated_at DESC LIMIT 1`,
          [senderUserId, String(senderUserId)]
        );
      } catch (colErr) {
        if (String(colErr.message || '').includes('is_active')) {
          [bioRows] = await pool.execute(
            `SELECT landmark_vector FROM hand_biometrics 
             WHERE user_id = ? OR user_id = (
               SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
             )
             ORDER BY updated_at DESC LIMIT 1`,
            [senderUserId, String(senderUserId)]
          );
        } else {
          throw colErr;
        }
      }

      if (bioRows.length === 0) {
        console.warn(`[TransferAPI] GRAB: No registered biometric for user ${senderUserId}`);
        return err(res, 403, 'BIOMETRIC_NOT_REGISTERED',
          'Hand biometric not enrolled. Please visit the Hand Registration page to register your hand before sending files.');
      }
      if (bioRows[0].is_active === 0 || bioRows[0].is_active === false) {
        return err(res, 403, 'BIOMETRIC_INACTIVE',
          'Hand biometric is inactive (is_active=false). Re-register your hand before sending.');
      }

      // Parse registered landmarks (mysql2 auto-parses JSON columns into objects)
      const registeredLandmarks = typeof bioRows[0].landmark_vector === 'string'
        ? JSON.parse(bioRows[0].landmark_vector)
        : bioRows[0].landmark_vector;
      const registeredClosedFist = registeredLandmarks.closedFist || [];

      if (!Array.isArray(registeredClosedFist) || registeredClosedFist.length !== 21) {
        console.error(`[TransferAPI] GRAB: Invalid registered landmarks for user ${senderUserId}`);
        return err(res, 500, 'BIOMETRIC_CORRUPT', 'Registered biometric data is corrupt');
      }

      // ── PART 1B-3: Normalize registered landmarks for fair comparison ────
      let normalizedRegisteredClosedFist;
      try {
        normalizedRegisteredClosedFist = normalizeHandLandmarks(registeredClosedFist);
      } catch (normErr) {
        console.error(`[TransferAPI] GRAB: Could not normalize registered landmarks for user ${senderUserId}:`, normErr.message);
        return err(res, 500, 'BIOMETRIC_ERROR', 'Could not process registered biometric');
      }

      // ── PART 1B-4: Calculate similarity with normalized landmarks ───────
      const rawSimilarity = calculateLandmarkSimilarity(normalizedClosedFist, normalizedRegisteredClosedFist);
      let similarity = rawSimilarity;
      if (Number.isFinite(rawSimilarity) && rawSimilarity > 0) {
        const { compareWeightedHandGeometry } = require('../utils/hand-normalization');
        if (typeof compareWeightedHandGeometry === 'function') {
          const weighted = compareWeightedHandGeometry(normalizedClosedFist, normalizedRegisteredClosedFist);
          if (weighted && Number.isFinite(weighted.similarity) && weighted.thumbOnlyDrift) {
            similarity = Math.max(rawSimilarity, weighted.similarity);
          }
        }
      }
      const BIOMETRIC_THRESHOLD = 0.85;

      // DEADFALL B-05 FIX: reject NaN/non-finite similarity (degenerate or all-NaN input)
      if (!Number.isFinite(similarity)) {
        console.warn(`[TransferAPI] GRAB: Non-finite similarity (${similarity}) for user ${senderUserId} — rejecting`);
        return err(res, 400, 'INVALID_LANDMARKS', 'Hand landmarks produced a non-finite similarity score. Ensure your camera is unobstructed and your hand is fully in frame.');
      }

      console.info(`[TransferAPI] GRAB: Similarity score ${(similarity * 100).toFixed(1)}% for user ${senderUserId}`);

      // ── PART 1B-5: Ownership verification — strict check with reason-split ───
      if (similarity < BIOMETRIC_THRESHOLD) {
        const { classifyMatchReason } = require('../utils/hand-normalization');
        const reason = typeof classifyMatchReason === 'function'
          ? classifyMatchReason(similarity, { threshold: BIOMETRIC_THRESHOLD, detectionConfidence: req.body?.detectionConfidence ?? 1 })
          : 'WRONG_USER_HAND';
        recordBiometricAttempt(senderUserId, false, similarity, Date.now() - _grabStartMs, similarity === 0);
        if (reason === 'LOW_CONFIDENCE_POSE') {
          return err(res, 403, 'LOW_CONFIDENCE_POSE',
            `Pose unclear or partially occluded — recenter your hand and retry. (Similarity: ${(similarity * 100).toFixed(1)}%)`
          );
        }
        recordPipelineEvent('identity_mismatch');
        console.warn(
          `[TransferAPI] GRAB DENIED: Wrong hand for user ${senderUserId}. ` +
          `Similarity ${(similarity * 100).toFixed(1)}% < threshold ${(BIOMETRIC_THRESHOLD * 100).toFixed(0)}%`
        );

        // Return 403 WRONG_USER_HAND for true biometric mismatch
        return err(res, 403, 'WRONG_USER_HAND',
          `⚠️ WRONG HAND: No data grabbed — unauthorized biometric for this account. ` +
          `Transfer blocked. (Similarity: ${(similarity * 100).toFixed(1)}%, required ≥${(BIOMETRIC_THRESHOLD * 100).toFixed(0)}%)`
        );
      }

      recordBiometricAttempt(senderUserId, true, similarity, Date.now() - _grabStartMs, false);

      // ── PART 1B-6: Ownership verified — lock file to sender ─────────────
      // For PRO/ENTERPRISE: register a 60s multi-receiver window and persist
      // pro_window_expires_at + sender_plan_tier to the DB row.
      // For FREE: single-receiver flow, no window.
      const grabSenderUserId = senderUserId; // already validated above
      const [userPlanRows] = await pool.execute(
        `SELECT plan_tier, plan_expires_at FROM users WHERE id = ? OR firebase_uid = ? LIMIT 1`,
        [grabSenderUserId, String(grabSenderUserId)]
      );
      const rawGrabTier = userPlanRows[0]?.plan_tier || 'FREE';
      const grabPlanExpiry = userPlanRows[0]?.plan_expires_at ? new Date(userPlanRows[0].plan_expires_at) : null;
      // Super-users always get the full PRO/60s multi-receiver window regardless of DB tier
      const effectiveGrabTier = superUser.isSuperUser(req.user)
        ? 'PRO'
        : (grabPlanExpiry && grabPlanExpiry < new Date()) ? 'FREE' : rawGrabTier;
      const isProGrab = effectiveGrabTier === 'PRO' || effectiveGrabTier === 'ENTERPRISE';

      const PRO_WINDOW_MS = 60000; // 60 seconds
      let proWindowExpiresAt = null;

      if (isProGrab) {
        proWindowExpiresAt = await _registerProWindow(stagingSessionId, effectiveGrabTier, PRO_WINDOW_MS);
        // F-05: Atomic state guard — allow initial STAGED -> GRABBED or controlled PRO window refresh
        const [proUpdateRes] = await pool.execute(
          `UPDATE encrypted_sessions
           SET status = 'GRABBED', sender_verified = TRUE,
               sender_plan_tier = ?,
               pro_window_started_at = NOW(),
               pro_window_expires_at = DATE_ADD(NOW(), INTERVAL 60 SECOND),
               updated_at = NOW()
           WHERE session_id = ? AND sender_id = ? AND status IN ('STAGED', 'GRABBED')`,
          [effectiveGrabTier, stagingSessionId, senderUserId]
        );
        if (proUpdateRes.affectedRows === 0) {
          const [existsRows] = await pool.execute(
            `SELECT status FROM encrypted_sessions WHERE session_id = ? AND sender_id = ? LIMIT 1`,
            [stagingSessionId, senderUserId]
          );
          if (existsRows.length > 0) {
            return err(res, 409, 'SESSION_STATE_CONFLICT', `Cannot grab session in state ${existsRows[0].status}`);
          }
          return err(res, 404, 'SESSION_NOT_FOUND', 'Staging session not found or not owned by sender');
        }
      } else {
        // F-05: Atomic CAS guard — only STAGED sessions may transition to GRABBED
        const [updateResult] = await pool.execute(
          `UPDATE encrypted_sessions
           SET status = 'GRABBED', sender_verified = TRUE,
               sender_plan_tier = ?,
               updated_at = NOW()
           WHERE session_id = ? AND sender_id = ? AND status = 'STAGED'`,
          [effectiveGrabTier, stagingSessionId, senderUserId]
        );
        if (updateResult.affectedRows === 0) {
          const [existsRows] = await pool.execute(
            `SELECT status FROM encrypted_sessions WHERE session_id = ? AND sender_id = ? LIMIT 1`,
            [stagingSessionId, senderUserId]
          );
          if (existsRows.length > 0) {
            return err(res, 409, 'SESSION_STATE_CONFLICT', `Cannot grab session in state ${existsRows[0].status}`);
          }
          return err(res, 404, 'SESSION_NOT_FOUND', 'Staging session not found or not owned by sender');
        }
      }

      console.info(
        `[TransferAPI] GRAB verified: session ${stagingSessionId}, ` +
        `user ${senderUserId}, similarity ${(similarity * 100).toFixed(1)}%, tier ${effectiveGrabTier}`
      );

      return ok(res, {
        status: 'GRABBED',
        statusActive: true,
        similarity: parseFloat((similarity * 100).toFixed(1)),
        senderVerified: true,
        senderPlanTier: effectiveGrabTier,
        isProWindow: isProGrab,
        proWindowExpiresAt: proWindowExpiresAt ? proWindowExpiresAt.toISOString() : null,
        proWindowSeconds: isProGrab ? 60 : null,
        message: isProGrab
          ? `✅ PRO: Sender biometric verified — 60s multi-receiver window open`
          : `✅ Sender biometric verified — file locked for transfer`,
      }, 200);

    } catch (bioErr) {
      console.error('[TransferAPI] GRAB biometric verification error:', bioErr.message);
      return err(res, 500, 'BIOMETRIC_VERIFY_ERROR', bioErr.message);
    }

  } catch (e) {
    console.error('[TransferAPI] GRAB error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// CULPRIT 7: POST /api/v1/transfer/ungrab
// Receiver performs UNGRAB gesture (open hand) — verify biometric & initiate transfer
// Returns 403 if hand not registered or doesn't match, 200 if verified & transferred
// ─────────────────────────────────────────────────────────────────────────────

router.post('/ungrab', verifyToken, biometricLimiter, async (req, res) => {
  const _ungrabStartMs = Date.now();
  try {
    // P2 FIX: Warn if liveness validation required but not available
    if (process.env.REQUIRE_BIOMETRIC_LIVENESS === 'true' && typeof validateLivenessMeta !== 'function') {
      console.warn('[TransferAPI] WARNING: REQUIRE_BIOMETRIC_LIVENESS=true but validateLivenessMeta not found. Biometric liveness checks will NOT work.');
    }
    
    const {
      stagingSessionId,
      openHandHash,         // SHA-256 hash of open hand landmarks
      openHandLandmarks,    // 21-point MediaPipe landmarks for verification
      pin,                  // SEC-PIN: optional 4-8 digit PIN to verify against stored pin_hash
      challengeNonce,       // Optional single-use replay-defense nonce
      releaseTransition,    // Optional 'CLOSED_FIST->OPEN_PALM' FSM latch marker
      livenessMeta,         // Optional temporal liveness variance telemetry
    } = req.body;

    // SECURITY FIX: Extract userId from authenticated user, not request body
    const receiverUserId = req.user?.id || req.user?.uid;
    if (!receiverUserId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    const lockout = await checkBiometricLockoutAsync(receiverUserId);
    if (lockout.locked) {
      return err(res, 429, 'BIOMETRIC_LOCKED_OUT',
        `Too many failed biometric attempts. Retry in ${lockout.retryAfterSeconds}s.`
      );
    }

    if (!stagingSessionId || !openHandHash) {
      return err(res, 400, 'MISSING_PARAMS', 'stagingSessionId and openHandHash required');
    }

    if (challengeNonce) {
      const challengeRes = await consumeBiometricChallengeAsync(challengeNonce, receiverUserId, stagingSessionId);
      if (!challengeRes.valid) {
        return err(res, 403, 'BIOMETRIC_CHALLENGE_INVALID', `Challenge verification failed (${challengeRes.reason}).`);
      }
    } else if (process.env.REQUIRE_CHALLENGE_NONCE === 'true') {
      return err(res, 400, 'BIOMETRIC_CHALLENGE_REQUIRED', 'Single-use challengeNonce is required.');
    }

    // CULPRIT 7 FIX: Verify receiver's registered biometric against current UNGRAB gesture
    try {
      let bioRows;
      try {
        [bioRows] = await pool.execute(
          `SELECT landmark_vector, is_active FROM hand_biometrics 
           WHERE user_id = ? OR user_id = (
             SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
           )
           ORDER BY updated_at DESC LIMIT 1`,
          [receiverUserId, String(receiverUserId)]
        );
      } catch (colErr) {
        if (String(colErr.message || '').includes('is_active')) {
          [bioRows] = await pool.execute(
            `SELECT landmark_vector FROM hand_biometrics 
             WHERE user_id = ? OR user_id = (
               SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
             )
             ORDER BY updated_at DESC LIMIT 1`,
            [receiverUserId, String(receiverUserId)]
          );
        } else {
          throw colErr;
        }
      }

      if (bioRows.length === 0) {
        console.warn(`[TransferAPI] UNGRAB: No registered biometric for user ${receiverUserId}`);
        return err(res, 403, 'BIOMETRIC_NOT_REGISTERED',
          'Hand biometric not enrolled for this account. Please visit the Hand Registration page to register before receiving files.');
      }
      if (bioRows[0].is_active === 0 || bioRows[0].is_active === false) {
        return err(res, 403, 'BIOMETRIC_INACTIVE',
          'Hand biometric is inactive (is_active=false). Re-register your hand before receiving.');
      }

      // Parse registered landmarks and compare with current UNGRAB gesture
      const registeredLandmarks = typeof bioRows[0].landmark_vector === 'string'
        ? JSON.parse(bioRows[0].landmark_vector)
        : bioRows[0].landmark_vector;
      const registeredOpenHand = registeredLandmarks.openHand || [];

      if (!Array.isArray(openHandLandmarks) || openHandLandmarks.length !== 21 ||
        !Array.isArray(registeredOpenHand) || registeredOpenHand.length !== 21) {
        return err(res, 400, 'INVALID_LANDMARKS', 'openHandLandmarks must be array of 21 MediaPipe points');
      }

      const ungrabLiveness = typeof validateLivenessMeta === 'function'
        ? validateLivenessMeta(livenessMeta, process.env.REQUIRE_BIOMETRIC_LIVENESS === 'true')
        : { valid: true };
      if (!ungrabLiveness.valid) {
        recordBiometricAttempt(receiverUserId, false, 0, Date.now() - _ungrabStartMs, true);
        return err(res, 403, 'SPOOF_STATIC_IMAGE_DETECTED', ungrabLiveness.reason);
      }

      const normCurrentOpen = normalizeHandLandmarks(openHandLandmarks);
      const normRegOpen = normalizeHandLandmarks(registeredOpenHand);

      // Calculate similarity between current and registered open hand
      const similarity = calculateLandmarkSimilarity(normCurrentOpen, normRegOpen);
      const BIOMETRIC_THRESHOLD = 0.85;

      // DEADFALL B-05 FIX (UNGRAB path): reject non-finite similarity
      if (!Number.isFinite(similarity)) {
        console.warn(`[TransferAPI] UNGRAB: Non-finite similarity (${similarity}) for user ${receiverUserId}`);
        return err(res, 400, 'INVALID_LANDMARKS', 'Hand landmarks produced a non-finite similarity score. Ensure your camera is unobstructed and your open palm is clearly visible.');
      }

      if (similarity < BIOMETRIC_THRESHOLD) {
        const { classifyMatchReason } = require('../utils/hand-normalization');
        const reason = typeof classifyMatchReason === 'function'
          ? classifyMatchReason(similarity, { threshold: BIOMETRIC_THRESHOLD, detectionConfidence: req.body?.detectionConfidence ?? 1 })
          : 'WRONG_USER_HAND';
        recordBiometricAttempt(receiverUserId, false, similarity, Date.now() - _ungrabStartMs, similarity === 0);
        if (reason === 'LOW_CONFIDENCE_POSE') {
          return err(res, 403, 'LOW_CONFIDENCE_POSE',
            `Pose unclear or partially occluded — hold your open palm steady and retry. (Similarity: ${(similarity * 100).toFixed(1)}%)`
          );
        }
        recordPipelineEvent('identity_mismatch');
        console.warn(`[TransferAPI] UNGRAB: Wrong hand for user ${receiverUserId}, similarity ${similarity} < threshold ${BIOMETRIC_THRESHOLD}`);
        return err(res, 403, 'WRONG_USER_HAND',
          `⚠️ WRONG HAND: No data grabbed — unauthorized biometric for receiver account. ` +
          `(Similarity: ${(similarity * 100).toFixed(1)}%, required ≥${(BIOMETRIC_THRESHOLD * 100).toFixed(0)}%)`
        );
      }

      recordBiometricAttempt(receiverUserId, true, similarity, Date.now() - _ungrabStartMs, false);
      if (releaseTransition === 'CLOSED_FIST->OPEN_PALM') {
        recordPipelineEvent('gesture_release');
      }

      // ── SEC-PIN: Verify PIN if one was set on this session ────────────────────
      if (!req.isSuperUser) {
        const [pinRows] = await pool.execute(
          `SELECT pin_hash FROM encrypted_sessions WHERE session_id = ? LIMIT 1`,
          [stagingSessionId]
        );
        const storedPinHash = pinRows[0]?.pin_hash || '';
        if (storedPinHash) {
          if (!pin) {
            return err(res, 403, 'PIN_REQUIRED', 'This transfer is PIN-protected. Please provide the PIN.');
          }
          const submittedHash = crypto.createHash('sha256').update(String(pin).trim()).digest('hex');
          if (submittedHash !== storedPinHash) {
            console.warn(`[TransferAPI] UNGRAB: Wrong PIN for session ${stagingSessionId}`);
            return err(res, 403, 'WRONG_PIN', 'Incorrect PIN. Transfer blocked.');
          }
        }
      }

      // Similarity passed — re-verify DB status === 'GRABBED' AND sender_verified (server-authoritative)
      const [sessions] = await pool.execute(
        `SELECT session_id, sender_id, sender_verified, file_name, file_size_bytes, status, expires_at,
                sender_plan_tier, pro_window_expires_at
         FROM encrypted_sessions WHERE session_id = ? LIMIT 1`,
        [stagingSessionId]
      );

      if (sessions.length === 0) {
        return err(res, 404, 'SESSION_NOT_GRABBED', 'Transfer session not in GRABBED status (sender may not have verified)');
      }

      const session = sessions[0];
      const isRowExpired = session.status === 'EXPIRED' || (session.expires_at && new Date(session.expires_at) < new Date());
      if (isRowExpired) {
        recordPipelineEvent('expired_status_block');
        return err(res, 410, 'SESSION_EXPIRED', 'Transfer session expired or timed out before decryption unlock');
      }
      if (session.status !== 'GRABBED') {
        return err(res, 404, 'SESSION_NOT_GRABBED', 'Transfer session not in GRABBED status (sender may not have verified)');
      }
      if (!session.sender_verified) {
        return err(res, 403, 'SENDER_NOT_VERIFIED', 'Sender biometric attestation is missing; transfer blocked fail-closed.');
      }

      // ── G1 FIX: PRO multi-receiver vs FREE single-receiver ───────────────
      // FREE: atomic TRANSFERRED transition (original behaviour, one receiver locks it)
      // PRO:  keep status = GRABBED during the 60s window so multiple receivers can
      //       each verify and download; track each receiver in transfer_downloads.
      const dbPlanTier = session.sender_plan_tier || 'FREE';
      const dbWindowExpiry = session.pro_window_expires_at ? new Date(session.pro_window_expires_at) : null;

      // ── SEC-P2A: Cross-verify sender plan tier from users table ─────────────
      // The encrypted_sessions.sender_plan_tier is cached at GRAB time and could
      // theoretically be stale (plan downgrade after grab) or tampered with if DB
      // integrity is compromised. Re-query the sender's current users.plan_tier
      // and use the lower of the two values (defence-in-depth).
      let verifiedPlanTier = dbPlanTier;
      try {
        const senderId = session.sender_id;
        if (senderId) {
          const [senderRows] = await pool.execute(
            `SELECT email, plan_tier, plan_expires_at FROM users WHERE (id = ? OR firebase_uid = ?) LIMIT 1`,
            [String(senderId), String(senderId)]
          );
          if (senderRows.length > 0) {
            const senderPlanExpiry = senderRows[0].plan_expires_at ? new Date(senderRows[0].plan_expires_at) : null;
            const senderTierLive = (senderPlanExpiry && senderPlanExpiry < new Date())
              ? 'FREE'
              : (senderRows[0].plan_tier || 'FREE');
            // Super-users are always PRO regardless of users.plan_tier
            const senderIsSU = superUser.isSuperUser({ email: senderRows[0].email || null });
            if (!senderIsSU) {
              // Downgrade if live plan is lower than cached plan
              const TIER_ORDER = { 'FREE': 0, 'PRO': 1, 'ENTERPRISE': 2, 'SUPER_USER': 3 };
              const cachedOrd = TIER_ORDER[dbPlanTier] ?? 0;
              const liveOrd = TIER_ORDER[senderTierLive] ?? 0;
              if (liveOrd < cachedOrd) {
                console.warn(
                  `[TransferAPI] SEC-P2A: Plan downgrade detected for session ${stagingSessionId}: ` +
                  `cached=${dbPlanTier} live=${senderTierLive} — using live (lower) tier`
                );
                verifiedPlanTier = senderTierLive;
              }
            }
          }
        }
      } catch (tierCheckErr) {
        // Non-fatal: fall back to cached tier but log the error
        console.warn('[TransferAPI] SEC-P2A: Plan re-verify failed (non-fatal):', tierCheckErr.message);
      }

      const isActiveProWindow = (verifiedPlanTier === 'PRO' || verifiedPlanTier === 'ENTERPRISE' || verifiedPlanTier === 'SUPER_USER')
        && (await _isProWindowActive(stagingSessionId) || (dbWindowExpiry && dbWindowExpiry > new Date()));

      if (isActiveProWindow) {
        // ── PRO path: register this receiver's download without locking the session ──
        // Upsert into transfer_downloads (idempotent — same receiver can't double-count)
        const transferredAt = new Date();
        try {
          await pool.execute(
            `INSERT INTO transfer_downloads
               (session_id, receiver_id, similarity, downloaded_at, file_name, file_size_bytes)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               similarity      = VALUES(similarity),
               downloaded_at   = VALUES(downloaded_at)`,
            [stagingSessionId, receiverUserId, parseFloat((similarity * 100).toFixed(1)),
              transferredAt, session.file_name, session.file_size_bytes]
          );
        } catch (tdErr) {
          // Non-fatal — log and continue; download should still proceed
          console.warn('[TransferAPI] transfer_downloads insert failed (non-fatal):', tdErr.message);
        }

        // Also update p2p_sessions receiver_uid if not yet set (first receiver claims it)
        await pool.execute(
          `UPDATE p2p_sessions SET receiver_uid = ? WHERE session_id = ? AND receiver_uid IS NULL`,
          [String(receiverUserId), stagingSessionId]
        ).catch(() => { });

        // Schedule purge timer only on the first receiver (others share the existing timer)
        if (!purgeTimers.has(stagingSessionId)) {
          // P1 FIX: Atomic in-memory guard � set to true before calling scheduleSessionPurge
          purgeTimers.set(stagingSessionId, true);
          const msLeft = dbWindowExpiry ? Math.max(0, dbWindowExpiry - Date.now()) + 5000 : 65000;
          scheduleSessionPurge(stagingSessionId, msLeft);
        }

        console.info(
          `[TransferAPI] PRO UNGRAB: session ${stagingSessionId}, receiver ${receiverUserId}, ` +
          `similarity ${(similarity * 100).toFixed(1)}%, window active until ${dbWindowExpiry?.toISOString()}`
        );

        const verificationToken = _issueUngrabVerificationToken(stagingSessionId, receiverUserId);
        return ok(res, {
          status: 'PRO_DOWNLOAD',
          statusActive: true,
          senderPlanTier: dbPlanTier,
          isProWindow: true,
          proWindowExpiresAt: dbWindowExpiry ? dbWindowExpiry.toISOString() : null,
          similarity: parseFloat((similarity * 100).toFixed(1)),
          fileName: session.file_name,
          fileSizeBytes: session.file_size_bytes,
          verificationToken,
          requiresExplicitOk: true,
          message: `✅ PRO: Receiver verified — click OK to decrypt and download (window open for all receivers)`,
        }, 200);

      } else {
        // ── FREE path: single-receiver atomic TRANSFERRED transition ─────────
        const transferredAt = new Date();
        let freeUpdatedRows = 0;
        await db.withTransaction(async (conn) => {
          const [upd] = await conn.execute(
            `UPDATE encrypted_sessions
             SET status = 'TRANSFERRED', receiver_id = ?, receiver_verified = TRUE,
                 transferred_at = ?, updated_at = NOW()
             WHERE session_id = ? AND status = 'GRABBED'`,
            [receiverUserId, transferredAt, stagingSessionId]
          );
          freeUpdatedRows = upd?.affectedRows ?? 1;
          if (freeUpdatedRows > 0) {
            await conn.execute(
              `UPDATE p2p_sessions SET receiver_uid = ? WHERE session_id = ? AND receiver_uid IS NULL`,
              [String(receiverUserId), stagingSessionId]
            );
            await _recordTransferAuditHistory(conn, {
              sessionId: stagingSessionId,
              senderId: session.sender_id,
              receiverId: receiverUserId,
              fileName: session.file_name,
              fileSizeBytes: session.file_size_bytes,
              transferStatus: 'TRANSFERRED',
              transferredAt,
            });
          }
        });
        if (freeUpdatedRows === 0) {
          return err(res, 409, 'SESSION_ALREADY_TRANSFERRED', 'Session was already claimed or is no longer GRABBED');
        }

        scheduleSessionPurge(stagingSessionId, 60000);

        console.info(
          `[TransferAPI] FREE UNGRAB: session ${stagingSessionId}, receiver ${receiverUserId}, ` +
          `similarity ${(similarity * 100).toFixed(1)}%`
        );

        const verificationToken = _issueUngrabVerificationToken(stagingSessionId, receiverUserId);
        return ok(res, {
          status: 'TRANSFERRED',
          statusActive: true,
          senderPlanTier: dbPlanTier,
          isProWindow: false,
          similarity: (similarity * 100).toFixed(1),
          fileName: session.file_name,
          fileSizeBytes: session.file_size_bytes,
          verificationToken,
          requiresExplicitOk: true,
          message: 'Receiver biometric verified — click OK to decrypt and download',
        }, 200);
      }

    } catch (bioErr) {
      console.error('[TransferAPI] UNGRAB biometric verification error:', bioErr.message);
      return err(res, 500, 'BIOMETRIC_VERIFY_ERROR', bioErr.message);
    }

  } catch (e) {
    console.error('[TransferAPI] UNGRAB error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Helper: Calculate landmark similarity (Euclidean distance-based)
// ─────────────────────────────────────────────────────────────────────────────

function calculateLandmarkSimilarity(current, registered) {
  if (!current || !registered || current.length !== registered.length) return 0;

  // DEADFALL B-09 FIX: Reject degenerate (zero-variance) landmark vectors.
  // A static/flat vector where all 21 points share the same (x,y) can produce
  // an artificially high similarity score against a real registered template
  // because the normalization collapses variance.  Measure spatial spread of
  // the incoming vector; anything below a minimum threshold is degenerate.
  let sumX = 0, sumY = 0, sumX2 = 0, sumY2 = 0, n = 0;
  for (const p of current) {
    if (!p) continue;
    const px = Array.isArray(p) ? p[0] : p.x;
    const py = Array.isArray(p) ? p[1] : p.y;
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    sumX += px; sumY += py; sumX2 += px * px; sumY2 += py * py; n++;
  }
  if (n > 0) {
    const varX = (sumX2 / n) - (sumX / n) ** 2;
    const varY = (sumY2 / n) - (sumY / n) ** 2;
    const totalVar = varX + varY;
    if (totalVar < 1e-6) {
      // All points are essentially coincident — static/replayed vector
      return 0;
    }
  }

  let totalDistance = 0;
  for (let i = 0; i < current.length; i++) {
    const curr = current[i];
    const reg = registered[i];

    if (!curr || !reg) continue;

    // Handle both [x, y, z] arrays and {x, y, z} objects
    const cx = Array.isArray(curr) ? curr[0] : curr.x;
    const cy = Array.isArray(curr) ? curr[1] : curr.y;
    const cz = Array.isArray(curr) ? curr[2] : curr.z;

    const rx = Array.isArray(reg) ? reg[0] : reg.x;
    const ry = Array.isArray(reg) ? reg[1] : reg.y;
    const rz = Array.isArray(reg) ? reg[2] : reg.z;

    const dist = Math.sqrt((cx - rx) ** 2 + (cy - ry) ** 2 + (cz - rz) ** 2);
    totalDistance += dist;
  }

  const avgDistance = totalDistance / current.length;
  const maxAvgDistance = Math.sqrt(3); // Max distance in normalized coords
  return Math.max(0, 1 - (avgDistance / maxAvgDistance));
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper: Schedule session purge after timeout (CULPRIT 8)
// BUG-MED-7 FIX: purgeTimers Map now has a hard cap (MAX_PURGE_TIMERS) to
// prevent unbounded growth on high transfer volume.  Entries are always deleted
// on completion OR error so the Map stays bounded in normal operation.
// ─────────────────────────────────────────────────────────────────────────────

const purgeTimers = new Map();
const MAX_PURGE_TIMERS = 2000; // Safety cap: ~2000 concurrent in-flight purge timers

const _consumedVerificationTokens = new Set();
const MAX_CONSUMED_VERIFY_TOKENS = 5000;

function _resolveUngrabTokenSecret(explicitSecret) {
  const s = explicitSecret !== undefined ? explicitSecret : (process.env.UNGRAB_TOKEN_SECRET || process.env.JWT_SECRET);
  if (!s && process.env.NODE_ENV === 'production') return null;
  return s || 'airisdrop-ungrab-gate-secret';
}

function _issueUngrabVerificationToken(sessionId, receiverUserId) {
  const secret = _resolveUngrabTokenSecret();
  if (!secret) {
    const err = new Error('UNGRAB_TOKEN_SECRET_MISSING: UNGRAB_TOKEN_SECRET or JWT_SECRET required in production.');
    err.code = 'UNGRAB_TOKEN_SECRET_MISSING';
    throw err;
  }
  const payload = JSON.stringify({
    sid: String(sessionId || ''),
    uid: String(receiverUserId || ''),
    exp: Date.now() + 120000,
    jti: crypto.randomBytes(8).toString('hex'),
  });
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyUngrabVerificationToken(token, expectedSessionId, expectedUserId, secret) {
  const effectiveSecret = _resolveUngrabTokenSecret(secret);
  if (typeof token !== 'string' || !effectiveSecret) return { valid: false };
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false };

  const [payloadB64, sigB64] = parts;
  const expectedSig = crypto.createHmac('sha256', effectiveSecret).update(payloadB64).digest();
  const actualSig = Buffer.from(sigB64, 'base64url');
  if (actualSig.length !== expectedSig.length) return { valid: false };
  if (!crypto.timingSafeEqual(actualSig, expectedSig)) return { valid: false };

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false };
  }
  if (!payload || String(payload.sid) !== String(expectedSessionId) || String(payload.uid) !== String(expectedUserId)) {
    return { valid: false };
  }
  if (typeof payload.exp !== 'number' || payload.exp < Date.now()) {
    return { valid: false };
  }
  return { valid: true, jti: payload.jti || null, payload };
}

async function consumeVerificationTokenOnce(jti) {
  if (!jti) return false;
  const redis = _getTransferRedis();
  if (redis) {
    try {
      const res = await redis.set(`verify_tok:used:${jti}`, '1', 'EX', 120, 'NX');
      return res === 'OK';
    } catch (_) {
      // fall through to bounded in-memory set
    }
  }
  if (_consumedVerificationTokens.has(jti)) return false;
  if (_consumedVerificationTokens.size >= MAX_CONSUMED_VERIFY_TOKENS) {
    _consumedVerificationTokens.clear();
  }
  _consumedVerificationTokens.add(jti);
  return true;
}

async function purgeScopedSession(dbConn, stagingDeleteFn, sessionId) {
  const [result] = await dbConn.execute(
    `DELETE FROM encrypted_sessions
     WHERE session_id = ?
       AND status IN ('TRANSFERRED', 'DOWNLOAD_FETCHED')`,
    [sessionId]
  );
  if (typeof stagingDeleteFn === 'function') {
    await stagingDeleteFn(sessionId).catch(() => { });
  }
  return result?.affectedRows || 0;
}

function scheduleSessionPurge(sessionId, delayMs) {
  // Clear any existing timer for this session
  if (purgeTimers.has(sessionId)) {
    clearTimeout(purgeTimers.get(sessionId));
    purgeTimers.delete(sessionId);
  }

  // BUG-MED-7 FIX: refuse to register new timer if map is at capacity
  if (purgeTimers.size >= MAX_PURGE_TIMERS) {
    console.warn(`[TransferAPI] purgeTimers at cap (${MAX_PURGE_TIMERS}) — skipping purge timer for ${sessionId}`);
    return;
  }

  const timerId = setTimeout(async () => {
    // Always delete from map first (before async DB call that might throw)
    purgeTimers.delete(sessionId);
    // SRE: evict from persistent staging store when session TTL fires
    _stagingDelete(sessionId).catch(() => { });
    try {
      const [result] = await pool.execute(
        `DELETE FROM encrypted_sessions 
         WHERE session_id = ?
           AND status IN ('TRANSFERRED', 'DOWNLOAD_FETCHED')
           AND COALESCE(transferred_at, updated_at) < DATE_SUB(NOW(), INTERVAL 1 MINUTE)`,
        [sessionId]
      );
      if (result.affectedRows > 0) {
        console.log(`[TransferAPI] Purged session ${sessionId} after timeout (${result.affectedRows} rows deleted)`);
      }
    } catch (purgeErr) {
      console.error(`[TransferAPI] Purge error for session ${sessionId}:`, purgeErr.message);
    }
  }, delayMs);

  purgeTimers.set(sessionId, timerId);
}

// ─────────────────────────────────────────────────────────────────────────────
// PART1-3: Idempotency-Key store for /initiate (single-instance in-memory).
// A retried /initiate with the same Idempotency-Key within 24h returns the
// original response instead of inserting a duplicate transfer_verification_pair.
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_MAX_KEYS = 1000;
const _initiateIdempotency = new Map();

function _idempotencyEvict() {
  const now = Date.now();
  for (const [k, v] of _initiateIdempotency.entries()) {
    if (v.expiresAt < now) _initiateIdempotency.delete(k);
  }
  while (_initiateIdempotency.size >= IDEMPOTENCY_MAX_KEYS) {
    _initiateIdempotency.delete(_initiateIdempotency.keys().next().value);
  }
}

function _idempotencyGet(storeKey) {
  const hit = _initiateIdempotency.get(storeKey);
  if (hit && hit.expiresAt > Date.now()) return hit.response;
  if (hit) _initiateIdempotency.delete(storeKey);
  return null;
}

async function _idempotencyGetAsync(storeKey) {
  const local = _idempotencyGet(storeKey);
  if (local) return local;
  const redis = _getProWinRedis();
  if (!redis) return null;
  try {
    const raw = await redis.get(`idem:${storeKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    _initiateIdempotency.set(storeKey, { response: parsed, expiresAt: Date.now() + IDEMPOTENCY_TTL_MS });
    return parsed;
  } catch (_) {
    return null;
  }
}

async function _idempotencySetAsync(storeKey, response) {
  _initiateIdempotency.set(storeKey, { response, expiresAt: Date.now() + IDEMPOTENCY_TTL_MS });
  const redis = _getProWinRedis();
  if (redis) {
    redis.set(`idem:${storeKey}`, JSON.stringify(response), 'PX', IDEMPOTENCY_TTL_MS).catch(() => { });
  }
}

// POST /api/v1/transfer/initiate
// Initiate transfer after handshake verification
// Supports Idempotency-Key header for retry safety
// ─────────────────────────────────────────────────────────────────────────────

router.post('/initiate', verifyToken, async (req, res) => {
  try {
    const {
      stagingSessionId,
      distance,
      biometricSha256,
    } = req.body;

    // PART1-3: idempotency replay check
    const idemKey = (req.headers['idempotency-key'] || '').trim();
    const storeKey = idemKey ? `${req.user?.id || req.user?.uid}:${idemKey}` : null;
    if (storeKey) {
      _idempotencyEvict();
      const cached = await _idempotencyGetAsync(storeKey);
      if (cached) {
        console.log(`[TransferAPI] /initiate idempotent replay for key ${idemKey.slice(0, 8)}…`);
        return res.status(cached.status).json(cached.body);
      }
    }

    // SECURITY FIX: Extract userIds from authenticated user and request validation
    // BUG-CRIT-1 FIX: `receiverUserId` was used further down (UPDATE + INSERT) but was
    // never declared in this scope — only `receiverUserIdFromBody` was declared.
    // Every call to /initiate crashed with ReferenceError → 500, silently breaking all
    // file-transfer initiations. Rename to the canonical variable used throughout.
    const senderUserId = req.user?.id || req.user?.uid;
    const receiverUserId = req.body.receiverUserId;   // BUG-CRIT-1 FIX: was `receiverUserIdFromBody`

    if (!senderUserId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    if (!stagingSessionId || !receiverUserId) {
      return err(res, 400, 'MISSING_PARAMS', 'stagingSessionId and receiverUserId required');
    }

    // P1-2 FIX: String-coerce senderUserId for comparison; add firebase_uid fallback
    // so Firebase-auth users (uid != numeric DB id) are not falsely rejected.
    const [ownershipCheck] = await pool.execute(
      `SELECT sender_id FROM encrypted_sessions WHERE session_id = ? LIMIT 1`,
      [stagingSessionId]
    );

    if (ownershipCheck.length === 0 ||
      (String(ownershipCheck[0].sender_id) !== String(senderUserId))) {
      // Also accept when the session's sender_id matches the user's numeric DB id
      // resolved from firebase_uid (covers Firebase-auth users whose DB row has
      // a numeric PK different from their uid string).
      let allowed = false;
      if (ownershipCheck.length > 0) {
        const [fbRows] = await pool.execute(
          `SELECT id FROM users WHERE firebase_uid = ? LIMIT 1`,
          [String(senderUserId)]
        );
        if (fbRows.length > 0 && String(fbRows[0].id) === String(ownershipCheck[0].sender_id)) {
          allowed = true;
        }
      }
      if (!allowed) {
        return err(res, 403, 'FORBIDDEN', 'You do not own this staging session');
      }
    }

    // Verify handshake first
    if (distance > 10) {
      return err(res, 400, 'DISTANCE_EXCEEDED', 'Distance > 10m');
    }

    // Fetch staged session
    const [sessions] = await pool.execute(
      `SELECT session_id, file_name, file_size_bytes 
       FROM encrypted_sessions WHERE session_id = ? AND status = 'STAGED_FOR_TRANSFER' AND sender_id = ?`,
      [stagingSessionId, senderUserId]
    );

    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Staged file not found or access denied');
    }

    const session = sessions[0];

    // Update session status to transfer in progress
    await pool.execute(
      `UPDATE encrypted_sessions 
       SET status = 'TRANSFER_IN_PROGRESS', receiver_id = ?, updated_at = NOW()
       WHERE session_id = ?`,
      [receiverUserId, stagingSessionId]
    );

    // Create transfer verification pair
    await pool.execute(
      `INSERT INTO transfer_verification_pairs 
       (transfer_session_id, sender_user_id, sender_biometric_sha256, 
        receiver_user_id, receiver_biometric_sha256, distance_meters, distance_verified)
       VALUES (?, ?, ?, ?, ?, ?, TRUE)`,
      [stagingSessionId, senderUserId, biometricSha256, receiverUserId, biometricSha256, distance]
    );

    console.log(
      `[TransferAPI] Transfer initiated: ${senderUserId} → ${receiverUserId} ` +
      `(distance ${distance}m, file: ${session.file_name})`
    );

    // PART1-3: build the response once; cache under idempotency key if present
    const status = 200;
    const body = {
      status: 'ok', data: {
        stagingSessionId,
        transferStatus: 'TRANSFER_IN_PROGRESS',
        fileName: session.file_name,
        fileSizeBytes: session.file_size_bytes,
        message: 'Transfer initiated',
      }
    };
    if (storeKey) {
      await _idempotencySetAsync(storeKey, { status, body });
    }
    return res.status(status).json(body);

  } catch (e) {
    console.error('[TransferAPI] Initiate transfer error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/transfer/complete
// Mark transfer as complete (after file delivery)
// ─────────────────────────────────────────────────────────────────────────────

router.post('/complete', verifyToken, async (req, res) => {
  try {
    const { stagingSessionId, deliveryChecksum } = req.body;

    // SECURITY FIX: Extract receiverUserId from authenticated user
    const receiverUserId = req.user?.id || req.user?.uid;
    if (!receiverUserId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    if (!stagingSessionId) {
      return err(res, 400, 'MISSING_PARAMS', 'stagingSessionId required');
    }

    // P1-2 FIX: use dual-resolution (id OR firebase_uid) so Firebase-auth users
    // who set receiver_id during UNGRAB resolve correctly.
    const [sessionCheck] = await pool.execute(
      `SELECT session_id FROM encrypted_sessions
       WHERE session_id = ?
         AND (receiver_id = ? OR receiver_id = (SELECT id FROM users WHERE firebase_uid = ? LIMIT 1))
       LIMIT 1`,
      [stagingSessionId, String(receiverUserId), String(receiverUserId)]
    );

    if (sessionCheck.length === 0) {
      return err(res, 403, 'FORBIDDEN', 'You are not the receiver of this transfer');
    }

    // Verify checksum matches (integrity check)
    // PART1-1: enforcement now REAL — file_md5 is written at upload-staged and
    // compared here. Previously the column did not exist, so sessions[0].file_md5
    // was always undefined and every checksum "passed" silently.
    const [sessions] = await pool.execute(
      `SELECT file_md5 FROM encrypted_sessions WHERE session_id = ?`,
      [stagingSessionId]
    );

    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Transfer session not found');
    }

    const storedMd5 = sessions[0].file_md5;
    if (storedMd5 && deliveryChecksum && storedMd5 !== deliveryChecksum) {
      console.warn(
        `[TransferAPI] Delivery checksum mismatch: expected ${storedMd5}, got ${deliveryChecksum}`
      );
      return err(res, 400, 'CHECKSUM_MISMATCH', 'Delivery integrity check failed — file corrupted in transit');
    }

    // Mark transfer as complete + record immutable audit history
    await pool.execute(
      `UPDATE encrypted_sessions 
       SET status = 'TRANSFERRED', transfer_completed_at = NOW()
       WHERE session_id = ? AND receiver_id = ?`,
      [stagingSessionId, receiverUserId]
    );
    await _recordTransferAuditHistory(pool, {
      sessionId: stagingSessionId,
      senderId: sessions[0].sender_id || null,
      receiverId: receiverUserId,
      fileName: sessions[0].file_name || null,
      fileSizeBytes: sessions[0].file_size_bytes || null,
      transferStatus: 'TRANSFERRED',
      transferredAt: new Date(),
    });

    console.log(`[TransferAPI] ✓ Transfer completed: ${stagingSessionId} by receiver ${receiverUserId}`);

    return ok(res, {
      stagingSessionId,
      status: 'TRANSFERRED',
      message: 'Transfer completed successfully',
    });

  } catch (e) {
    console.error('[TransferAPI] Complete transfer error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/status
// Receiver queries this to validate:
//   (a) User's hand biometrics are registered
//   (b) Active sender payload is staged and ready
// Returns deterministic status codes for UI alerting
// SECURITY: Requires authentication via verifyToken middleware
// ─────────────────────────────────────────────────────────────────────────────

router.get('/status', verifyToken, async (req, res) => {
  try {
    // SECURITY FIX: Extract userId from authenticated user, not query params
    const userId = req.user?.id || req.user?.uid;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'User not authenticated');
    }

    // Check 1: Is user's hand biometric registered?
    // BUG-E2E-6 FIX: hand_biometrics does not have a 'status' column.
    const [biometricRows] = await pool.execute(
      `SELECT COUNT(*) as count FROM hand_biometrics 
       WHERE user_id = ? OR user_id = (
         SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
       )`,
      [String(userId), String(userId)]
    );

    const handRegistered = biometricRows[0].count > 0;

    if (!handRegistered) {
      console.log(`[TransferAPI] Hand NOT registered for user ${userId}`);
      return ok(res, {
        status: 'HAND_NOT_REGISTERED',
        message: '⚠️ Your hand biometric is not registered. Complete Step 1: Hand Registration first.',
        canReceive: false,
      }, 200);
    }

    // Check 2: Is there an active sender payload staged or grabbed?
    // Query for staged/grabbed files from OTHER users (senders)
    const [stagedRows] = await pool.execute(
      `SELECT session_id, sender_id, file_name, file_size_bytes, status
       FROM encrypted_sessions 
       WHERE status IN ('STAGED_FOR_TRANSFER', 'PENDING_HANDSHAKE', 'GRABBED')
       AND sender_id != ?
       AND created_at > DATE_SUB(NOW(), INTERVAL 30 MINUTE)
       AND (expires_at IS NULL OR expires_at > NOW())
       AND NOT EXISTS (
         SELECT 1 FROM p2p_sessions p
         WHERE p.session_id COLLATE utf8mb4_0900_ai_ci = encrypted_sessions.session_id COLLATE utf8mb4_0900_ai_ci
           AND p.status IN ('EXPIRED', 'COMPLETED', 'FAILED')
       )
       ORDER BY created_at DESC
       LIMIT 1`,
      [String(userId)]
    );

    const activeSession = stagedRows[0] || null;

    if (!activeSession) {
      console.log(`[TransferAPI] No active sender payload for receiver ${userId}`);
      return ok(res, {
        status: 'NO_SENDER_PAYLOAD',
        message: '⚠️ No active sender data: The sender has not selected/staged any files yet. Sender must complete Step 2: Select Data to Send.',
        canReceive: false,
      }, 200);
    }

    // Both checks passed: ready to receive
    console.log(`[TransferAPI] Receiver ${userId} is READY — hand registered + sender payload active (${activeSession.session_id})`);
    return ok(res, {
      status: 'READY',
      message: '✓ System ready: Your hand is registered and sender data is staged. Show open hand gesture to receive.',
      canReceive: true,
      stagingSessionId: activeSession.session_id,
      fileName: activeSession.file_name,
      fileSizeBytes: activeSession.file_size_bytes,
      senderId: activeSession.sender_id,
      sessionStatus: activeSession.status,
    }, 200);

  } catch (e) {
    console.error('[TransferAPI] Transfer status error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/hand-biometrics-status
// Check if user's hand biometric is registered (simpler endpoint)
// Returns: { registered: boolean, message: string }
// ─────────────────────────────────────────────────────────────────────────────

router.get('/hand-biometrics-status', verifyToken, async (req, res) => {
  try {
    // SECURITY FIX: Extract userId from authenticated user
    const userId = req.user?.id || req.user?.uid;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'User not authenticated');
    }

    const [biometricRows] = await pool.execute(
      `SELECT status FROM hand_biometrics 
       WHERE user_id = ? OR user_id = (SELECT id FROM users WHERE firebase_uid = ? LIMIT 1)
       ORDER BY created_at DESC LIMIT 1`,
      [userId, String(userId)]
    );

    if (biometricRows.length === 0) {
      console.log(`[BiometricAPI] Hand biometrics NOT found for user ${userId}`);
      return ok(res, {
        registered: false,
        status: 'NOT_REGISTERED',
        message: 'Hand biometrics not registered. Complete hand registration to proceed.',
      }, 200);
    }

    const biometricStatus = biometricRows[0].status;
    const isRegistered = biometricStatus === 'REGISTERED';

    return ok(res, {
      registered: isRegistered,
      status: biometricStatus,
      message: isRegistered
        ? 'Hand biometrics registered and active.'
        : `Hand biometrics in status: ${biometricStatus}`,
    }, 200);

  } catch (e) {
    console.error('[BiometricAPI] Hand biometrics status error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// CULPRIT 7: GET /api/v1/transfer/status/:sessionId
// Poll transfer status for real-time UI updates
// Receiver uses this to show "SENDER DATA GRABBED" alert banner
// ─────────────────────────────────────────────────────────────────────────────

router.get('/status/:sessionId', verifyToken, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const userId = req.user?.id || req.user?.uid;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    if (!sessionId) {
      return err(res, 400, 'MISSING_PARAMS', 'sessionId required');
    }

    // SECURITY FIX: Verify user is either sender or receiver
    const [sessions] = await pool.execute(
      `SELECT session_id, sender_id, receiver_id, file_name, file_size_bytes, 
              status, sender_verified, receiver_verified, created_at, updated_at, transferred_at
       FROM encrypted_sessions WHERE session_id = ? AND (sender_id = ? OR receiver_id = ?)`,
      [sessionId, userId, userId]
    );

    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Transfer session not found or access denied');
    }

    const session = sessions[0];

    return ok(res, {
      sessionId: session.session_id,
      status: session.status,
      senderId: session.sender_id,
      receiverId: session.receiver_id,
      fileName: session.file_name,
      fileSizeBytes: session.file_size_bytes,
      senderVerified: session.sender_verified,
      receiverVerified: session.receiver_verified,
      createdAt: session.created_at.toISOString(),
      updatedAt: session.updated_at.toISOString(),
      transferredAt: session.transferred_at?.toISOString() || null,
    });

  } catch (e) {
    console.error('[TransferAPI] Status check error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PART 2A: GET /api/v1/transfer/session/:sessionId
// Receiver queries this to validate transfer within 60-second window
//
// Returns:
//   200 OK: Session is valid and within 60s window
//   410 Gone: Session window expired (past 60 seconds)
//   404 Not Found: Session does not exist
//   500 Server Error: Internal error
//
// Response includes:
//   - isValid: boolean
//   - secondsRemaining: number
//   - status: current session status
//   - windowStatus: ACTIVE | EXPIRED
// SECURITY: Requires authentication via verifyToken middleware
// ─────────────────────────────────────────────────────────────────────────────

router.get('/session/:sessionId', verifyToken, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const userId = req.user?.id || req.user?.uid;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    if (!sessionId) {
      return err(res, 400, 'MISSING_PARAMS', 'sessionId required');
    }

    // ── Check 1: Session exists and user is authorized ───────────────────────
    // BUG-FIX: p2p_sessions uses sender_uid/receiver_uid (not sender_id/receiver_id)
    const [sessions] = await pool.execute(
      `SELECT session_id, sender_uid AS sender_id, receiver_uid AS receiver_id, status,
              created_at, initiated_at, receiver_accepted_at, multi_share_enabled
       FROM p2p_sessions WHERE session_id = ? AND (sender_uid = ? OR receiver_uid = ?)
       UNION
       SELECT session_id, sender_id, NULL, status, created_at, created_at, NULL, 0
       FROM encrypted_sessions WHERE session_id = ? AND sender_id = ?`,
      [sessionId, userId, userId, sessionId, userId]
    );

    if (sessions.length === 0) {
      console.warn(`[TransferAPI] Session not found or access denied: ${sessionId} for user ${userId}`);
      return err(res, 404, 'SESSION_NOT_FOUND', 'Transfer session does not exist or access denied');
    }

    const session = sessions[0];

    // ── Check 2: Validate window (60-second check) ──────────────────────────
    const windowCheck = await isSessionWithinWindow(sessionId);

    if (!windowCheck.isValid && windowCheck.statusCode === 410) {
      // Window expired — return 410 Gone
      console.warn(`[TransferAPI] Session window expired (410 Gone): ${sessionId}`);
      return res.status(410).json({
        status: 'error',
        code: 'SESSION_EXPIRED',
        error_type: 'EXPIRED_SESSION',
        message: '⏱️ Transfer window has expired. The 60-second window has passed.',
        sessionId,
        windowStatus: 'EXPIRED',
        secondsRemaining: 0,
      });
    }

    if (!windowCheck.isValid) {
      // Other error
      return err(res, windowCheck.statusCode || 400, 'WINDOW_CHECK_ERROR', windowCheck.message);
    }

    // ── Window is valid — return 200 OK ──────────────────────────────────────
    return ok(res, {
      sessionId,
      isValid: true,
      status: session.status,
      senderId: session.sender_id,
      receiverId: session.receiver_id,
      windowStatus: 'ACTIVE',
      secondsRemaining: windowCheck.secondsRemaining,
      multiShareEnabled: session.multi_share_enabled || false,
      createdAt: session.created_at?.toISOString(),
      message: `✓ Session valid: ${windowCheck.secondsRemaining}s remaining in 60-second window`,
    }, 200);

  } catch (e) {
    console.error('[TransferAPI] Session window check error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PART 2A: POST /api/v1/transfer/session/:sessionId/register-receiver
// Receiver registers acceptance within 60-second window
//
// Request body:
//   receiverId: Receiver's user ID
//
// Returns:
//   200: Receiver registered successfully
//   410: Session window expired
//   404: Session not found
// SECURITY: Requires authentication via verifyToken middleware
// ─────────────────────────────────────────────────────────────────────────────

router.post('/session/:sessionId/register-receiver', verifyToken, async (req, res) => {
  try {
    const { sessionId } = req.params;

    // SECURITY FIX: Extract receiverId from authenticated user
    const receiverId = req.user?.id || req.user?.uid;
    if (!receiverId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    if (!sessionId) {
      return err(res, 400, 'MISSING_PARAMS', 'sessionId required');
    }

    // ── Check window validity first ──────────────────────────────────────────
    const windowCheck = await isSessionWithinWindow(sessionId);

    if (!windowCheck.isValid) {
      if (windowCheck.statusCode === 410) {
        return res.status(410).json({
          status: 'error',
          code: 'SESSION_EXPIRED',
          error_type: 'EXPIRED_SESSION',
          message: '⏱️ Transfer window has expired. Cannot register receiver.',
          windowStatus: 'EXPIRED',
        });
      }
      return err(res, windowCheck.statusCode || 400, 'WINDOW_ERROR', windowCheck.message);
    }

    // ── Register receiver within window ──────────────────────────────────────
    const registerResult = await registerReceiverAcceptance(sessionId, receiverId);

    if (!registerResult.success) {
      return err(res, 409, 'RECEIVER_REGISTRATION_FAILED', registerResult.message);
    }

    console.log(`[TransferAPI] ✓ Receiver ${receiverId} registered for session ${sessionId}`);

    return ok(res, {
      sessionId,
      receiverId,
      message: '✓ Receiver registered successfully',
      secondsRemaining: windowCheck.secondsRemaining,
    }, 200);

  } catch (e) {
    console.error('[TransferAPI] Receiver registration error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PART 2A: GET /api/v1/transfer/session/:sessionId/audit
// Get audit history for a transfer session
//
// Returns audit trail entries showing:
//   - COMPLETED transfers
//   - FAILED attempts
//   - EXPIRED sessions
//   - CANCELLED transfers
// SECURITY: Requires authentication + ownership verification
// ─────────────────────────────────────────────────────────────────────────────

router.get('/session/:sessionId/audit', verifyToken, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const userId = req.user?.id || req.user?.uid;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    if (!sessionId) {
      return err(res, 400, 'MISSING_PARAMS', 'sessionId required');
    }

    const auditHistory = await getAuditHistory(sessionId);

    return ok(res, {
      sessionId,
      auditCount: auditHistory.length,
      entries: auditHistory,
    }, 200);

  } catch (e) {
    console.error('[TransferAPI] Audit history error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PART 2C: GET /api/v1/transfer/session/:sessionId/encrypted-payload
// Receiver requests encrypted file payload for AES-256-GCM decryption
//
// FLOW:
//   1. Check session exists and is within 60-second window
//   2. Verify receiver's biometric is registered (if applicable)
//   3. Return encrypted binary data with IV + ciphertext + tag
//   4. Log access to audit trail
//
// Returns:
//   200: Encrypted binary data (application/octet-stream)
//   410: Session window expired (410 Gone)
//   404: Session not found
//   403: Receiver not authorized or biometric not registered
// SECURITY: Requires authentication + ownership verification
// ─────────────────────────────────────────────────────────────────────────────

router.get('/session/:sessionId/encrypted-payload', verifyToken, async (req, res) => {
  try {
    const { sessionId } = req.params;
    // SECURITY FIX: Extract receiverId from authenticated user
    const receiverId = req.user?.id || req.user?.uid;

    if (!receiverId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    if (!sessionId) {
      return err(res, 400, 'MISSING_PARAMS', 'sessionId required');
    }

    // ── Check 1: Session exists and is within window ──────────────────────────
    const windowCheck = await isSessionWithinWindow(sessionId);

    if (!windowCheck.isValid) {
      if (windowCheck.statusCode === 410) {
        console.warn(`[TransferAPI] Encrypted payload requested for expired session: ${sessionId}`);
        return res.status(410).json({
          status: 'error',
          code: 'SESSION_EXPIRED',
          error_type: 'EXPIRED_SESSION',
          message: '⏱️ Transfer window has expired. Cannot download encrypted payload.',
          sessionId,
        });
      }
      return err(res, windowCheck.statusCode || 400, 'WINDOW_ERROR', windowCheck.message);
    }

    // ── Check 2: Fetch session and encrypted payload ──────────────────────────
    // BUG-FIX: p2p_sessions uses sender_uid/receiver_uid columns
    const [sessions] = await pool.execute(
      `SELECT 
         session_id, sender_uid AS sender_id, receiver_uid AS receiver_id,
         file_name, file_size_bytes,
         status, initiated_at, receiver_accepted_at
       FROM p2p_sessions 
       WHERE session_id = ? AND status IN ('INITIATED', 'PAIRING', 'ACTIVE')`,
      [sessionId]
    );

    if (sessions.length === 0) {
      console.warn(`[TransferAPI] Encrypted payload session not found: ${sessionId}`);
      return err(res, 404, 'SESSION_NOT_FOUND', 'Transfer session not found or not in active state');
    }

    const session = sessions[0];

    // ── Check 3: Receiver biometric check (optional, but recommended) ────────
    if (receiverId) {
      const [bioRows] = await pool.execute(
        `SELECT status FROM hand_biometrics 
         WHERE user_id = ? OR user_id = (SELECT id FROM users WHERE firebase_uid = ? LIMIT 1)
         ORDER BY created_at DESC LIMIT 1`,
        [receiverId, String(receiverId)]
      );

      if (bioRows.length === 0 || bioRows[0].status !== 'REGISTERED') {
        console.warn(`[TransferAPI] Receiver biometric not registered: ${receiverId}`);
        return err(res, 403, 'BIOMETRIC_NOT_REGISTERED', 'Receiver hand biometric not registered');
      }
    }

    // ── Check 4: Fetch encrypted data from storage ──────────────────────────
    // TODO: Implement storage fetch (currently stubbed with mock data)
    // In production, fetch from GCS, S3, or local storage
    const encryptedPayload = await fetchEncryptedPayloadFromStorage(sessionId);

    if (!encryptedPayload || encryptedPayload.length === 0) {
      console.error(`[TransferAPI] No encrypted payload found for session: ${sessionId}`);
      return err(res, 404, 'PAYLOAD_NOT_FOUND', 'Encrypted payload not found in storage');
    }

    // ── Register receiver acceptance and log access ──────────────────────────
    if (receiverId && session.receiver_id === null) {
      try {
        await registerReceiverAcceptance(sessionId, receiverId);
      } catch (regErr) {
        console.warn('[TransferAPI] Could not register receiver:', regErr.message);
      }
    }

    // ── Return encrypted binary ──────────────────────────────────────────────
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': encryptedPayload.length,
      'Content-Disposition': `attachment; filename="encrypted_${sessionId}.bin"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
    });

    console.log(
      `[TransferAPI] ✓ Encrypted payload served: ${sessionId} ` +
      `(${encryptedPayload.length} bytes) to receiver ${receiverId}`
    );

    res.status(200).end(Buffer.from(encryptedPayload));

  } catch (e) {
    console.error('[TransferAPI] Encrypted payload error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PART 2C: POST /api/v1/transfer/session/handshake-complete
// Receiver reports handshake completion (for audit logging)
//
// Called by receiver-handshake-v6.js after successful decryption
// ─────────────────────────────────────────────────────────────────────────────

router.post('/session/handshake-complete', verifyToken, async (req, res) => {
  try {
    const {
      sessionId,
      handshakeStatus,  // 'COMPLETED' | 'FAILED'
      gestureSequence,
      decryptedFileSize,
      reasonIfFailed,
    } = req.body;

    // SECURITY FIX: Extract receiverId from authenticated user
    const receiverId = req.user?.id || req.user?.uid;
    if (!receiverId) {
      return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    }

    if (!sessionId || !handshakeStatus) {
      return err(res, 400, 'MISSING_PARAMS', 'sessionId and handshakeStatus required');
    }

    // Log handshake result
    if (handshakeStatus === 'COMPLETED') {
      console.log(
        `[TransferAPI] ✓ Handshake COMPLETED: session ${sessionId}, ` +
        `receiver ${receiverId}, gestures: ${gestureSequence.join(' → ')}`
      );

      // PART1 fix: p2p_sessions uses receiver_uid, not receiver_id — the old
      // UPDATE silently affected 0 rows (column does not exist in canonical schema).
      await pool.execute(
        `UPDATE p2p_sessions 
         SET status = 'COMPLETED', receiver_uid = ?, receiver_accepted_at = NOW()
         WHERE session_id = ?`,
        [String(receiverId), sessionId]
      );

      // Log to audit
      await logTransferCompletion(sessionId, null, receiverId, 'handshake_success', decryptedFileSize);

      return ok(res, {
        sessionId,
        status: 'COMPLETED',
        message: '✓ Handshake logged successfully',
      }, 200);

    } else {
      console.warn(
        `[TransferAPI] Handshake FAILED: session ${sessionId}, ` +
        `reason: ${reasonIfFailed}`
      );

      // Log failure
      await logTransferFailure(sessionId, null, receiverId, reasonIfFailed);

      return ok(res, {
        sessionId,
        status: 'FAILED',
        message: `Handshake failed: ${reasonIfFailed}`,
      }, 200);
    }

  } catch (e) {
    console.error('[TransferAPI] Handshake complete error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Helper: Fetch encrypted payload from storage
// (STUB — implement based on your storage backend)
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Helper: Fetch encrypted payload from storage
//
// Resolution order (mirrors the /download endpoint):
//   1. stagingAdapter (S3/GCS/memory) — present for P2P DataChannel path
//   2. encrypted_file_links DB table  — present for the AES-256-GCM link path
//
// Returns a Buffer on success, null when genuinely not found, or throws on
// unexpected storage errors (the caller maps null → 404, expiry → 410).
// Never leaks internal path names, bucket URLs, or key material in errors.
// ─────────────────────────────────────────────────────────────────────────────

async function fetchEncryptedPayloadFromStorage(sessionId) {
  // ── Path 1: in-process / S3 / GCS staging store (P2P DataChannel path) ──
  try {
    const buf = await stagingAdapter.get(sessionId);
    if (buf && buf.length > 0) {
      // Unwrap v1 encrypted staging envelope if present, preserving Buffer return type
      if (buf[0] === 0x7b /* '{' */) {
        try {
          const parsed = JSON.parse(buf.toString('utf8'));
          if (parsed && parsed.v === 1 && typeof parsed.payloadB64 === 'string') {
            return Buffer.from(parsed.payloadB64, 'base64');
          }
        } catch (_) {
          // Not JSON envelope — return raw buffer
        }
      }
      return buf;
    }
    // null = expired/missing in adapter; fall through to DB path
  } catch (adapterErr) {
    // Non-fatal: log and try the DB path before giving up
    console.warn(`[TransferAPI] stagingAdapter.get failed for ${sessionId}:`, adapterErr.message);
  }

  // ── Path 2: encrypted_file_links DB table (AES-256-GCM link path) ────────
  try {
    const [rows] = await pool.execute(
      `SELECT encrypted_payload, file_size_bytes, expires_at
       FROM encrypted_file_links
       WHERE session_id = ?
       LIMIT 1`,
      [sessionId]
    );

    if (rows.length === 0) {
      return null; // caller maps this to 404
    }

    const link = rows[0];

    // Honour expiry: expired links are treated as gone (caller maps to 410)
    if (link.expires_at && new Date(link.expires_at) < new Date()) {
      console.info(`[TransferAPI] fetchEncryptedPayloadFromStorage: link expired for ${sessionId}`);
      return null;
    }

    if (!link.encrypted_payload) {
      return null;
    }

    // DB stores base64 ciphertext; convert to Buffer for uniform return type
    return Buffer.from(link.encrypted_payload, 'base64');

  } catch (dbErr) {
    console.error('[TransferAPI] fetchEncryptedPayloadFromStorage DB error:', dbErr.message);
    throw dbErr; // propagate; caller returns 500
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/pending-grabs
// Receiver signal-wait endpoint: returns all GRABBED sessions from other users
// that are within the optional proximity gate (senderLat/senderLon ≤ 10 m).
//
// Query params (all optional):
//   lat        — receiver latitude  (float, WGS-84)
//   lon        — receiver longitude (float, WGS-84)
//   maxAge     — max session age in seconds (default 300 = 5 min)
//
// Response: { grabs: [{ stagingSessionId, fileName, fileSizeBytes, mimeType,
//                       senderId, status, withinProximity, distanceMeters,
//                       createdAt }] }
//
// withinProximity is true when:
//   (a) sender stored lat/lon AND receiver provided lat/lon AND distance ≤ 10 m, OR
//   (b) either side has no location data (proximity enforcement requires both sides)
//
// SECURITY: Requires authentication via verifyToken middleware.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/pending-grabs', verifyToken, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.uid;
    if (!userId) return err(res, 401, 'UNAUTHORIZED', 'Authentication required');

    const rxLat = parseFloat(req.query.lat) || null;
    const rxLon = parseFloat(req.query.lon) || null;
    const maxAge = Math.min(parseInt(req.query.maxAge || '300', 10), 1800); // cap at 30 min

    // Fetch all GRABBED or STAGED sessions from other users, fresh enough to be relevant
    const [rows] = await pool.execute(
      `SELECT
         es.session_id,
         es.sender_id,
         es.file_name,
         es.file_size_bytes,
         es.mime_type,
         es.status,
         es.sender_lat,
         es.sender_lon,
         es.created_at,
         es.expires_at,
         es.sender_plan_tier,
         es.pro_window_expires_at
       FROM encrypted_sessions es
       WHERE es.status IN ('GRABBED', 'STAGED_FOR_TRANSFER', 'PENDING_HANDSHAKE')
         AND es.sender_id != ?
         AND es.created_at > DATE_SUB(NOW(), INTERVAL ? SECOND)
         AND (es.expires_at IS NULL OR es.expires_at > NOW())
         AND NOT EXISTS (
           SELECT 1 FROM p2p_sessions p
           WHERE p.session_id COLLATE utf8mb4_0900_ai_ci = es.session_id COLLATE utf8mb4_0900_ai_ci
             AND p.status IN ('EXPIRED', 'COMPLETED', 'FAILED')
         )
       ORDER BY
         es.status = 'GRABBED' DESC,   -- GRABBED sessions first
         es.created_at DESC
       LIMIT 20`,
      [String(userId), maxAge]
    );

    // ── Haversine distance helper (metres) ──────────────────────────────────
    function haversineMetres(lat1, lon1, lat2, lon2) {
      const R = 6371000; // Earth radius metres
      const φ1 = lat1 * Math.PI / 180, φ2 = lat2 * Math.PI / 180;
      const Δφ = (lat2 - lat1) * Math.PI / 180;
      const Δλ = (lon2 - lon1) * Math.PI / 180;
      const a = Math.sin(Δφ / 2) ** 2 +
        Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
      return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    const PROXIMITY_METRES = 10; // 10-metre gate

    const grabs = rows.map(row => {
      const sLat = row.sender_lat != null ? parseFloat(row.sender_lat) : null;
      const sLon = row.sender_lon != null ? parseFloat(row.sender_lon) : null;

      let distanceMetres = null;
      let withinProximity = true; // default: allow when location unavailable on either side
      // locationAvailable = true only when BOTH sides provided GPS — false means proximity is unverified
      const locationAvailable = sLat !== null && sLon !== null && rxLat !== null && rxLon !== null;

      if (process.env.BIOMETRIC_ONLY_MODE === 'true') {
        withinProximity = true;
      } else if (locationAvailable) {
        distanceMetres = parseFloat(haversineMetres(rxLat, rxLon, sLat, sLon).toFixed(2));
        withinProximity = distanceMetres <= PROXIMITY_METRES;
      }

      return {
        stagingSessionId: row.session_id,
        senderId: row.sender_id,
        fileName: row.file_name,
        fileSizeBytes: row.file_size_bytes,
        mimeType: row.mime_type || 'application/octet-stream',
        status: row.status,
        withinProximity,
        biometricOnlyMode: process.env.BIOMETRIC_ONLY_MODE === 'true',
        locationAvailable, // NEW: false = GPS unavailable on sender or receiver; proximity is unverified
        distanceMetres,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
        expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : (row.expires_at || null),
        // G3/G7: PRO window metadata — receiver uses these to bypass 10m gate on PRO
        senderPlanTier: row.sender_plan_tier || 'FREE',
        proWindowExpiresAt: row.pro_window_expires_at instanceof Date
          ? row.pro_window_expires_at.toISOString()
          : (row.pro_window_expires_at || null),
        isProWindow: !!(row.pro_window_expires_at && new Date(row.pro_window_expires_at) > new Date()),
      };
    });

    // Log summary (no PII)
    console.log(
      `[TransferAPI] /pending-grabs for receiver ${userId}: ` +
      `${rows.length} total, ${grabs.filter(g => g.withinProximity).length} within ${PROXIMITY_METRES}m`
    );

    return ok(res, { grabs });

  } catch (e) {
    console.error('[TransferAPI] /pending-grabs error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/download/:sessionId
// Encrypted file link retrieval for receiver-side decryption.
//
// Flow:
//   1. Receiver completes UNGRAB (status = TRANSFERRED, receiver_verified = TRUE).
//   2. Receiver calls this endpoint with their JWT.
//   3. Server verifies receiver ownership + UNGRAB completion.
//   4. Returns the encrypted payload (base64 AES-256-GCM ciphertext) + IV.
//   5. Browser's file-decrypt.js decrypts with the session key (received via
//      WebRTC METADATA frame from the sender) → original Blob → download.
//
// SECURITY:
//   - Only the verified receiver (receiver_id matches JWT uid) may fetch.
//   - Session must be in TRANSFERRED status (UNGRAB completed).
//   - Payload is encrypted — the DB stores no plaintext.
//   - After fetch the link is marked DOWNLOAD_FETCHED to prevent replay.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/download/:sessionId', verifyToken, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const userId = req.user?.id || req.user?.uid;

    if (!userId) return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
    if (!sessionId) return err(res, 400, 'MISSING_PARAMS', 'sessionId required');

    const verificationToken = (
      typeof req.get === 'function'
        ? req.get('X-Verification-Token')
        : (req.headers?.['x-verification-token'] || req.headers?.['X-Verification-Token'])
    ) || req.query?.vt || '';
    const tokenCheck = verifyUngrabVerificationToken(
      verificationToken,
      sessionId,
      String(userId),
      process.env.UNGRAB_TOKEN_SECRET || process.env.JWT_SECRET
    );
    if (!tokenCheck.valid || (tokenCheck.jti && !(await consumeVerificationTokenOnce(tokenCheck.jti)))) {
      return res.status(403).json({
        ok: false,
        code: 'VERIFICATION_TOKEN_REQUIRED',
        error_type: 'VERIFICATION_TOKEN_REQUIRED',
        message: 'Explicit OK confirmation token is required before download.',
      });
    }

    // 1. Verify the caller is the confirmed receiver of this TRANSFERRED session
    let identityIds = [String(userId)];
    let [sessionRows] = await pool.execute(
      `SELECT session_id, receiver_id, receiver_verified, status,
              file_name, file_size_bytes, mime_type
       FROM encrypted_sessions
       WHERE session_id = ? AND (receiver_id = ? OR sender_id = ?)
       LIMIT 1`,
      [sessionId, userId, userId]
    );

    // Dual-identity fallback (users.id OR users.firebase_uid) only if direct match missed
    if (sessionRows.length === 0) {
      try {
        const [idRows] = await pool.execute(
          `SELECT id, firebase_uid FROM users WHERE id = ? OR firebase_uid = ? LIMIT 1`,
          [userId, String(userId)]
        );
        if (idRows.length > 0) {
          if (idRows[0].id != null) identityIds.push(String(idRows[0].id));
          if (idRows[0].firebase_uid) identityIds.push(String(idRows[0].firebase_uid));
          identityIds = [...new Set(identityIds)];
          if (identityIds.length > 1) {
            const idPlaceholders = identityIds.map(() => '?').join(', ');
            [sessionRows] = await pool.execute(
              `SELECT session_id, receiver_id, receiver_verified, status,
                      file_name, file_size_bytes, mime_type
               FROM encrypted_sessions
               WHERE session_id = ? AND (receiver_id IN (${idPlaceholders}) OR sender_id IN (${idPlaceholders}))
               LIMIT 1`,
              [sessionId, ...identityIds, ...identityIds]
            );
          }
        }
      } catch (_) { }
    }

    if (sessionRows.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Transfer session not found or access denied');
    }

    const session = sessionRows[0];

    // ── FIX-1: PRO_DOWNLOAD ownership check ──────────────────────────────────
    // FREE sessions set encrypted_sessions.receiver_id on UNGRAB.
    // PRO sessions never set receiver_id (multiple receivers share the session)
    // — their download entitlement is recorded in transfer_downloads instead.
    // So we accept the caller if EITHER:
    //   (a) they are the named receiver_id on the session (FREE path), OR
    //   (b) they have a row in transfer_downloads for this session (PRO path).
    const isSessionReceiver = session.receiver_id !== null && identityIds.includes(String(session.receiver_id));

    if (!isSessionReceiver) {
      // Check PRO path: transfer_downloads row confirms UNGRAB was verified
      const [tdRows] = await pool.execute(
        `SELECT receiver_id FROM transfer_downloads
         WHERE session_id = ? AND receiver_id = ? LIMIT 1`,
        [sessionId, userId]
      );
      if (tdRows.length === 0) {
        return err(res, 403, 'FORBIDDEN', 'Only the verified receiver may fetch the encrypted file payload');
      }
    }

    // receiver_verified flag is set on FREE path; skip the check for PRO receivers
    // (their entitlement is their transfer_downloads row, checked above).
    if (isSessionReceiver && !session.receiver_verified) {
      return err(res, 403, 'UNGRAB_REQUIRED', 'Receiver biometric verification (UNGRAB) must be completed before downloading');
    }

    // Accept GRABBED (PRO window open), TRANSFERRED (FREE), TRANSFER_IN_PROGRESS,
    // and DOWNLOAD_FETCHED (idempotent re-download after the first fetch).
    if (!['GRABBED', 'TRANSFERRED', 'TRANSFER_IN_PROGRESS', 'DOWNLOAD_FETCHED'].includes(session.status)) {
      return err(res, 409, 'SESSION_NOT_TRANSFERRED',
        `Session status is '${session.status}' — file is not yet ready for download. ` +
        `Wait for the sender to complete GRAB and your UNGRAB to be verified.`
      );
    }

    // 2. Fetch encrypted link from encrypted_file_links
    const [linkRows] = await pool.execute(
      `SELECT encrypted_payload, iv_b64, key_id, file_name, mime_type,
              file_size_bytes, file_md5, expires_at, download_count, max_downloads
       FROM encrypted_file_links
       WHERE session_id = ?
       LIMIT 1`,
      [sessionId]
    );

    if (linkRows.length === 0) {
      // Link not stored (file > 12 MB threshold or storage failed) — P2P only
      return err(res, 404, 'ENCRYPTED_LINK_NOT_AVAILABLE',
        'Encrypted link not stored for this session (file may be too large for DB path). ' +
        'Use the P2P WebRTC DataChannel delivery instead.'
      );
    }

    const link = linkRows[0];

    // 3. Check expiry & max_downloads limit
    if (link.expires_at && new Date(link.expires_at) < new Date()) {
      return err(res, 410, 'LINK_EXPIRED',
        'The encrypted file link has expired. Request a new transfer.'
      );
    }
    if (link.max_downloads > 0 && link.download_count >= link.max_downloads) {
      return err(res, 410, 'DOWNLOAD_LIMIT_REACHED',
        'Maximum download limit reached for this encrypted link.'
      );
    }

    // 3b. Increment download_count atomically when max_downloads is enforced (or track usage)
    if (link.max_downloads > 0) {
      const [incRes] = await pool.execute(
        `UPDATE encrypted_file_links
         SET download_count = download_count + 1
         WHERE session_id = ? AND download_count < max_downloads`,
        [sessionId]
      );
      if (incRes.affectedRows === 0) {
        return err(res, 410, 'DOWNLOAD_LIMIT_REACHED',
          'Maximum download limit reached for this encrypted link.'
        );
      }
    } else {
      pool.execute(
        `UPDATE encrypted_file_links SET download_count = download_count + 1 WHERE session_id = ?`,
        [sessionId]
      ).catch(() => { });
    }

    console.log(
      `[TransferAPI] /download: receiver ${userId} fetching encrypted payload ` +
      `for session ${sessionId} (${link.file_name}, ${link.file_size_bytes} bytes)`
    );

    // 4. Mark as fetched + upsert transfer_audit_history
    await pool.execute(
      `UPDATE encrypted_sessions SET status = 'DOWNLOAD_FETCHED', updated_at = NOW()
       WHERE session_id = ? AND receiver_id = ?`,
      [sessionId, userId]
    ).catch(e => console.warn('[TransferAPI] /download: status update failed:', e.message));
    await _recordTransferAuditHistory(pool, {
      sessionId,
      senderId: session.sender_id || null,
      receiverId: userId,
      fileName: link.file_name,
      fileSizeBytes: link.file_size_bytes,
      transferStatus: 'DOWNLOAD_FETCHED',
      transferredAt: new Date(),
    });

    // 5. Return encrypted payload + metadata — receiver decrypts in browser
    return ok(res, {
      sessionId,
      fileName: link.file_name,
      mimeType: link.mime_type,
      fileSizeBytes: link.file_size_bytes,
      fileMd5: link.file_md5,
      encryptedPayload: link.encrypted_payload,  // base64 AES-256-GCM ciphertext + authTag
      ivB64: link.iv_b64,             // base64 12-byte IV
      keyId: link.key_id,             // opaque key reference (key itself comes via P2P)
      expiresAt: link.expires_at ? new Date(link.expires_at).toISOString() : null,
    });

  } catch (e) {
    console.error('[TransferAPI] /download error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/link/:token
// Algorithm 2 token_hash lookup (biometric-gated, atomic download_count)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/link/:token', verifyToken, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.uid;
    if (!userId) return err(res, 401, 'UNAUTHORIZED', 'Authentication required');

    const rawToken = String(req.params.token || '').trim();
    if (!rawToken || rawToken.length < 16 || rawToken.length > 128) {
      return err(res, 400, 'INVALID_TOKEN', 'Valid share token required');
    }

    // Verify receiver has enrolled hand biometrics
    const [bioRows] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM hand_biometrics
       WHERE user_id = ? OR user_id = (SELECT id FROM users WHERE firebase_uid = ? LIMIT 1)`,
      [String(userId), String(userId)]
    );
    if (!bioRows[0]?.cnt) {
      return err(res, 403, 'BIOMETRIC_NOT_REGISTERED', 'Hand biometric enrollment required before retrieving encrypted links');
    }

    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const [rows] = await pool.execute(
      `SELECT efl.session_id, efl.file_name, efl.mime_type, efl.file_size_bytes, efl.file_md5,
              efl.encrypted_payload, efl.iv_b64, efl.key_id, efl.expires_at, efl.download_count, efl.max_downloads,
              es.status AS session_status
       FROM encrypted_file_links efl
       LEFT JOIN encrypted_sessions es ON es.session_id = efl.session_id
       WHERE efl.token_hash = ?
       LIMIT 1`,
      [tokenHash]
    );

    if (rows.length === 0) {
      return err(res, 404, 'LINK_NOT_FOUND', 'Encrypted share link not found');
    }

    const link = rows[0];
    if (
      _revokedSessions.has(link.session_id) ||
      link.session_status === 'REVOKED' ||
      (await _isSessionRevokedRedis(link.session_id))
    ) {
      return err(res, 410, 'LINK_REVOKED', 'This encrypted share link has been revoked');
    }
    if (link.expires_at && new Date(link.expires_at) < new Date()) {
      return err(res, 410, 'LINK_EXPIRED', 'The encrypted share link has expired');
    }
    if (link.max_downloads > 0) {
      const [incRes] = await pool.execute(
        `UPDATE encrypted_file_links SET download_count = download_count + 1
         WHERE token_hash = ? AND download_count < max_downloads`,
        [tokenHash]
      );
      if (incRes.affectedRows === 0) {
        return err(res, 410, 'DOWNLOAD_LIMIT_REACHED', 'Maximum download limit reached for this encrypted link');
      }
    } else {
      pool.execute(`UPDATE encrypted_file_links SET download_count = download_count + 1 WHERE token_hash = ?`, [tokenHash]).catch(() => { });
    }

    return ok(res, {
      sessionId: link.session_id,
      fileName: link.file_name,
      mimeType: link.mime_type,
      fileSizeBytes: link.file_size_bytes,
      fileMd5: link.file_md5,
      encryptedPayload: link.encrypted_payload,
      ivB64: link.iv_b64,
      keyId: link.key_id,
      expiresAt: link.expires_at ? new Date(link.expires_at).toISOString() : null,
    });
  } catch (e) {
    console.error('[TransferAPI] /link/:token error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/transfer/link/:sessionId/revoke
// Owner-only share link / session revocation
// ─────────────────────────────────────────────────────────────────────────────
router.post('/link/:sessionId/revoke', verifyToken, async (req, res) => {
  const userId = String(req.user?.id || req.user?.uid || '');
  const sessionId = String(req.params.sessionId || '').trim();
  if (!userId) return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(sessionId)) return err(res, 400, 'INVALID_SESSION_ID', 'Invalid session ID');
  try {
    const [rows] = await pool.execute(
      `SELECT sender_id FROM encrypted_sessions WHERE session_id = ? LIMIT 1`,
      [sessionId]
    );
    if (!rows || rows.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Transfer session not found');
    }
    if (String(rows[0].sender_id) !== userId) {
      return err(res, 403, 'FORBIDDEN', 'Only the session owner may revoke this share link');
    }
    _revokedSessions.add(sessionId);
    await _markSessionRevokedRedis(sessionId);
    await pool.execute(
      `UPDATE encrypted_sessions SET status = 'REVOKED', updated_at = NOW() WHERE session_id = ? AND sender_id = ?`,
      [sessionId, userId]
    );
    await stagingAdapter.del(sessionId).catch(() => { });
    return ok(res, { revoked: true, sessionId });
  } catch (e) {
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/transfer/session/:sessionId/ack-saved
// Receiver ACK after local decrypt + IndexedDB/file save — scoped purge only
// (never touches other users' sessions or transfer_audit_history)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/session/:sessionId/ack-saved', verifyToken, async (req, res) => {
  const userId = String(req.user?.id || req.user?.uid || '');
  const sessionId = String(req.params.sessionId || '').trim();
  if (!userId) return err(res, 401, 'UNAUTHORIZED', 'Authentication required');
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(sessionId)) return err(res, 400, 'INVALID_SESSION_ID', 'Invalid session ID');
  if (req.body?.savedLocal !== true) {
    return err(res, 400, 'SAVED_LOCAL_ACK_REQUIRED', 'savedLocal=true confirmation required');
  }
  try {
    const [rows] = await pool.execute(
      `SELECT session_id, receiver_id, status FROM encrypted_sessions WHERE session_id = ? LIMIT 1`,
      [sessionId]
    );
    if (!rows || rows.length === 0) {
      return ok(res, { purged: true, affectedRows: 0, alreadyPurged: true });
    }
    const row = rows[0];
    if (String(row.receiver_id || '') !== userId) {
      return err(res, 403, 'FORBIDDEN', 'Only the verified receiver may acknowledge and purge this session');
    }
    if (!['TRANSFERRED', 'DOWNLOAD_FETCHED'].includes(row.status)) {
      return err(res, 409, 'SESSION_NOT_COMPLETED', `Cannot purge session in state ${row.status}`);
    }
    const affectedRows = await purgeScopedSession(pool, _stagingDelete, sessionId);
    return ok(res, { purged: true, affectedRows, sessionId });
  } catch (e) {
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

module.exports = router;
module.exports._proWindows = _proWindows;
module.exports._inFlightQuotaByUser = _inFlightQuotaByUser;
module.exports._revokedSessions = _revokedSessions;
module.exports.isDangerousFile = isDangerousFile;
module.exports.sanitizeFilename = sanitizeFilename;
module.exports.calculateLandmarkSimilarity = calculateLandmarkSimilarity;
module.exports.purgeScopedSession = purgeScopedSession;
module.exports._issueUngrabVerificationToken = _issueUngrabVerificationToken;
module.exports.verifyUngrabVerificationToken = verifyUngrabVerificationToken;
module.exports.consumeVerificationTokenOnce = consumeVerificationTokenOnce;
