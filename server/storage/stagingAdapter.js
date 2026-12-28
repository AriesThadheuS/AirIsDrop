'use strict';

/**
 * ============================================================
 * AirIsDrop — Persistent Staging Store Adapter
 * ============================================================
 *
 * Replaces the in-process Map() with durable object storage so
 * staged transfer files survive Render cold-starts and restarts.
 *
 * Driver selection (checked in order):
 *   1. S3 / S3-compatible   — STAGING_S3_BUCKET + AWS credentials present
 *   2. GCS                  — STAGING_GCS_BUCKET + GCS credentials present
 *   3. In-memory (fallback) — no cloud env vars; dev/test safe
 *
 * Public interface (all async):
 *   put(sessionId, buffer)              → { backend, key, expiresAt }
 *   get(sessionId)                      → Buffer | null
 *   del(sessionId)                      → void
 *   cleanupExpired()                    → number (entries removed)
 *   getBackend()                        → 's3' | 'gcs' | 'memory'
 *
 * Security:
 *   - Credentials are read from env vars; never logged or returned.
 *   - Object keys are prefixed with 'airisdrop-staged/' + sessionId
 *     so the IAM policy can be scoped to that prefix.
 *   - TTL is enforced both via object-storage lifecycle rules (when
 *     configured) AND by this module's in-memory metadata map.
 *   - On get() after a cold-start, if the in-memory metadata map is
 *     empty but cloud storage is configured, the adapter performs a
 *     HEAD request to confirm the object exists rather than blindly
 *     returning null — giving clear STAGED_FILE_EXPIRED semantics.
 *
 * Environment variables:
 *   STAGING_TTL_MS          — how long a staged file lives (default 10 min)
 *
 *   S3 driver:
 *     STAGING_S3_BUCKET     — bucket name (required to activate S3 driver)
 *     STAGING_S3_REGION     — AWS region (default us-east-1)
 *     STAGING_S3_ENDPOINT   — override endpoint for S3-compatible stores
 *     AWS_ACCESS_KEY_ID     — standard AWS credential env var
 *     AWS_SECRET_ACCESS_KEY — standard AWS credential env var
 *     (or use IAM role / instance profile — no extra config needed)
 *
 *   GCS driver:
 *     STAGING_GCS_BUCKET    — bucket name (required to activate GCS driver)
 *     GOOGLE_APPLICATION_CREDENTIALS — path to service-account JSON
 *     (or use Workload Identity on GKE/Cloud Run — no extra config needed)
 * ============================================================
 */

const STAGING_TTL_HOURS = parseFloat(process.env.STAGING_TTL_HOURS || '0');
const STAGING_TTL_MS = (Number.isFinite(STAGING_TTL_HOURS) && STAGING_TTL_HOURS > 0)
  ? Math.round(STAGING_TTL_HOURS * 3600 * 1000)
  : parseInt(process.env.STAGING_TTL_MS || String(10 * 60 * 1000), 10);
const STAGING_LIFECYCLE_DAYS = Math.max(
  1,
  parseInt(process.env.STAGING_LIFECYCLE_DAYS || String(Math.ceil(STAGING_TTL_MS / (24 * 3600 * 1000))), 10)
);

// ── Object key helper ─────────────────────────────────────────────────────────
const _key = (sessionId) => `airisdrop-staged/${sessionId}`;

// ── In-memory metadata for TTL tracking (all drivers) ────────────────────────
// sessionId → { expiresAt: number }
// This is intentionally lightweight — buffer bytes live only in object storage.
const _meta = new Map();

// ═════════════════════════════════════════════════════════════════════════════
// S3 DRIVER
// ═════════════════════════════════════════════════════════════════════════════

let _s3Client   = null;
let _s3Bucket   = null;
let _s3Ready    = false;

function _initS3() {
  const bucket = process.env.STAGING_S3_BUCKET;
  if (!bucket) return;

  try {
    // AWS SDK v3 — optional peer dep; fail gracefully if not installed
    const { S3Client, PutObjectCommand, GetObjectCommand,
            DeleteObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');

    const cfg = {
      region: process.env.STAGING_S3_REGION || 'us-east-1',
    };
    if (process.env.STAGING_S3_ENDPOINT) {
      cfg.endpoint = process.env.STAGING_S3_ENDPOINT;
      cfg.forcePathStyle = true;
    }
    // Credentials are picked up automatically from env vars or IAM role.
    // We do NOT pass them explicitly here to avoid accidental logging.
    _s3Client = new S3Client(cfg);
    _s3Bucket = bucket;
    _s3Ready  = true;

    console.log(`[StagingAdapter] ✅ S3 driver active — bucket=${bucket}`);
  } catch (e) {
    console.warn(`[StagingAdapter] @aws-sdk/client-s3 not installed or S3 init error: ${e.message}`);
  }
}

async function _s3Put(sessionId, buffer) {
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  await _s3Client.send(new PutObjectCommand({
    Bucket:      _s3Bucket,
    Key:         _key(sessionId),
    Body:        buffer,
    ContentType: 'application/octet-stream',
    Metadata:    { 'x-staged-by': 'airisdrop', 'x-session-id': sessionId },
    // Advise S3 lifecycle rules (they must be configured separately on the bucket)
    // No server-side-encryption key is embedded — use bucket-default encryption.
  }));
}

async function _s3Get(sessionId) {
  const { GetObjectCommand, HeadObjectCommand, NoSuchKey, NotFound } = require('@aws-sdk/client-s3');
  try {
    // HEAD first — cheap check before streaming body
    await _s3Client.send(new HeadObjectCommand({ Bucket: _s3Bucket, Key: _key(sessionId) }));
    const resp = await _s3Client.send(new GetObjectCommand({ Bucket: _s3Bucket, Key: _key(sessionId) }));
    // Collect stream into Buffer (Node.js ≥16 async iterable)
    const chunks = [];
    for await (const chunk of resp.Body) chunks.push(chunk);
    return Buffer.concat(chunks);
  } catch (e) {
    if (e.name === 'NoSuchKey' || e.name === 'NotFound' || e.$metadata?.httpStatusCode === 404) {
      return null; // object gone — treat as expired
    }
    throw e;
  }
}

async function _s3Del(sessionId) {
  const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
  try {
    await _s3Client.send(new DeleteObjectCommand({ Bucket: _s3Bucket, Key: _key(sessionId) }));
  } catch (e) {
    console.warn(`[StagingAdapter] S3 delete warning (${sessionId}):`, e.message);
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// GCS DRIVER
// ═════════════════════════════════════════════════════════════════════════════

let _gcsBucket  = null;
let _gcsStorage = null;
let _gcsReady   = false;

function _initGCS() {
  const bucket = process.env.STAGING_GCS_BUCKET;
  if (!bucket) return;

  try {
    const { Storage } = require('@google-cloud/storage');
    // Credentials from GOOGLE_APPLICATION_CREDENTIALS or Workload Identity
    _gcsStorage = new Storage();
    _gcsBucket  = _gcsStorage.bucket(bucket);
    _gcsReady   = true;

    console.log(`[StagingAdapter] ✅ GCS driver active — bucket=${bucket}`);
  } catch (e) {
    console.warn(`[StagingAdapter] @google-cloud/storage not installed or GCS init error: ${e.message}`);
  }
}

async function _gcsPut(sessionId, buffer) {
  const file = _gcsBucket.file(_key(sessionId));
  await file.save(buffer, {
    contentType: 'application/octet-stream',
    metadata:    { 'x-staged-by': 'airisdrop', 'x-session-id': sessionId },
  });
}

async function _gcsGet(sessionId) {
  const file = _gcsBucket.file(_key(sessionId));
  try {
    const [exists] = await file.exists();
    if (!exists) return null;
    const [contents] = await file.download();
    return contents;
  } catch (e) {
    if (e.code === 404) return null;
    throw e;
  }
}

async function _gcsDel(sessionId) {
  const file = _gcsBucket.file(_key(sessionId));
  try {
    await file.delete({ ignoreNotFound: true });
  } catch (e) {
    console.warn(`[StagingAdapter] GCS delete warning (${sessionId}):`, e.message);
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// IN-MEMORY FALLBACK DRIVER (dev / test)
// ═════════════════════════════════════════════════════════════════════════════

// MAX_STAGED_BYTES for in-memory cap — read from env, same as before
const MAX_STAGED_BYTES = parseInt(process.env.MAX_STAGED_BYTES || String(256 * 1024 * 1024), 10);
const _memStore  = new Map(); // sessionId → Buffer
let   _memTotal  = 0;

function _memEvict() {
  const now = Date.now();
  for (const [id, buf] of _memStore.entries()) {
    const m = _meta.get(id);
    if (!m || m.expiresAt < now) {
      _memTotal -= buf.length;
      _memStore.delete(id);
      _meta.delete(id);
    }
  }
}

function _memPut(sessionId, buffer) {
  _memEvict();
  if (_memTotal + buffer.length > MAX_STAGED_BYTES) {
    // Evict oldest by expiresAt
    const sorted = [..._memStore.entries()].sort((a, b) => {
      const ma = _meta.get(a[0])?.expiresAt ?? 0;
      const mb = _meta.get(b[0])?.expiresAt ?? 0;
      return ma - mb;
    });
    for (const [id, buf] of sorted) {
      _memTotal -= buf.length;
      _memStore.delete(id);
      _meta.delete(id);
      if (_memTotal + buffer.length <= MAX_STAGED_BYTES) break;
    }
  }
  if (_memTotal + buffer.length > MAX_STAGED_BYTES) {
    throw new Error(`Staging store full (${MAX_STAGED_BYTES} bytes). Try again shortly.`);
  }
  _memStore.set(sessionId, buffer);
  _memTotal += buffer.length;
}

function _memGet(sessionId) {
  const m = _meta.get(sessionId);
  if (m && m.expiresAt < Date.now()) {
    _memTotal -= (_memStore.get(sessionId)?.length || 0);
    _memStore.delete(sessionId);
    _meta.delete(sessionId);
    return null;
  }
  return _memStore.get(sessionId) ?? null;
}

function _memDel(sessionId) {
  const buf = _memStore.get(sessionId);
  if (buf) { _memTotal -= buf.length; _memStore.delete(sessionId); }
}

// ═════════════════════════════════════════════════════════════════════════════
// DRIVER SELECTION & INITIALISATION
// ═════════════════════════════════════════════════════════════════════════════

_initS3();
if (!_s3Ready) _initGCS();

if (!_s3Ready && !_gcsReady) {
  console.info(
    '[StagingAdapter] No STAGING_S3_BUCKET or STAGING_GCS_BUCKET configured — ' +
    'using in-memory fallback. Files will NOT survive process restarts.'
  );
}

function getBackend() {
  if (_s3Ready)  return 's3';
  if (_gcsReady) return 'gcs';
  return 'memory';
}

const _fallbackOps = { puts: 0, gets: 0, lastFallbackAt: null };

function getStagingStatus() {
  const backend = getBackend();
  const durable = backend === 's3' || backend === 'gcs';
  const failClosed = process.env.NODE_ENV === 'production' && process.env.STAGING_FAIL_CLOSED_IN_PROD === 'true';
  return {
    backend,
    durable,
    degraded: !durable,
    status: durable ? `DURABLE_${backend.toUpperCase()}` : (failClosed ? 'STAGING_FAIL_CLOSED' : 'STAGING_DEGRADED'),
    failClosedInProd: failClosed,
    fallbackOps: { ..._fallbackOps },
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// PUBLIC API
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Store a file buffer.  Returns metadata for the response body.
 * @param {string} sessionId
 * @param {Buffer} buffer
 * @returns {{ backend: string, key: string, expiresAt: Date }}
 */
async function put(sessionId, buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('buffer must be a Buffer');

  const st = getStagingStatus();
  if (!st.durable && st.failClosedInProd) {
    const err = new Error('STAGING_UNCONFIGURED_FAIL_CLOSED: Set STAGING_S3_BUCKET or STAGING_GCS_BUCKET in production.');
    err.code = 'STAGING_UNCONFIGURED_FAIL_CLOSED';
    throw err;
  }

  const expiresAt = new Date(Date.now() + STAGING_TTL_MS);

  if (_s3Ready) {
    await _s3Put(sessionId, buffer);
  } else if (_gcsReady) {
    await _gcsPut(sessionId, buffer);
  } else {
    _fallbackOps.puts += 1;
    _fallbackOps.lastFallbackAt = new Date().toISOString();
    _memPut(sessionId, buffer); // may throw STAGING_FULL
  }

  _meta.set(sessionId, { expiresAt: expiresAt.getTime() });

  // Schedule in-process cleanup so the meta map doesn't grow unbounded
  setTimeout(() => del(sessionId).catch(() => {}), STAGING_TTL_MS + 5000);

  return { backend: getBackend(), key: _key(sessionId), expiresAt };
}

/**
 * Retrieve a file buffer.
 * Returns null when the file is not found or has expired.
 * Callers should map null → 404/STAGED_FILE_EXPIRED.
 * @param {string} sessionId
 * @returns {Promise<Buffer | null>}
 */
async function get(sessionId) {
  // Fast TTL check using in-memory metadata (avoids a cloud round-trip after expiry)
  const m = _meta.get(sessionId);
  if (m && m.expiresAt < Date.now()) {
    // Expired — delete from cloud asynchronously (non-blocking)
    del(sessionId).catch(() => {});
    return null;
  }

  if (_s3Ready) {
    return _s3Get(sessionId);
  } else if (_gcsReady) {
    return _gcsGet(sessionId);
  } else {
    _fallbackOps.gets += 1;
    _fallbackOps.lastFallbackAt = new Date().toISOString();
    return _memGet(sessionId);
  }
}

/**
 * Delete a staged file.  Safe to call multiple times.
 * @param {string} sessionId
 */
async function del(sessionId) {
  _meta.delete(sessionId);

  if (_s3Ready) {
    await _s3Del(sessionId);
  } else if (_gcsReady) {
    await _gcsDel(sessionId);
  } else {
    _memDel(sessionId);
  }
}

/**
 * Remove all expired in-memory metadata entries (and their cloud objects).
 * Call periodically if desired; not required for correctness.
 * @returns {Promise<number>} count of entries cleaned up
 */
async function cleanupExpired() {
  const now = Date.now();
  const expired = [..._meta.entries()].filter(([, v]) => v.expiresAt < now).map(([id]) => id);
  await Promise.all(expired.map((id) => del(id).catch(() => {})));
  return expired.length;
}

/**
 * P1-A3: Build S3/GCS lifecycle policy descriptors for staged object TTL.
 * S3 & GCS lifecycle rules operate on whole days (minimum 1 day).
 */
function getLifecyclePolicy(days = STAGING_LIFECYCLE_DAYS) {
  const expireDays = Math.max(1, parseInt(days, 10) || 1);
  return {
    prefix: 'airisdrop-staged/',
    ttlMs: STAGING_TTL_MS,
    lifecycleDays: expireDays,
    s3: {
      Rules: [
        {
          ID: 'airisdrop-staged-ttl',
          Status: 'Enabled',
          Filter: { Prefix: 'airisdrop-staged/' },
          Expiration: { Days: expireDays },
        },
      ],
    },
    gcs: {
      rule: [
        ...(expireDays > 1
          ? [{
              action: { type: 'SetStorageClass', storageClass: 'NEARLINE' },
              condition: { age: 1, matchesPrefix: ['airisdrop-staged/'] },
            }]
          : []),
        {
          action: { type: 'Delete' },
          condition: { age: expireDays, matchesPrefix: ['airisdrop-staged/'] },
        },
      ],
    },
  };
}

/**
 * P1-A3: Opt-in helper to apply lifecycle TTL rules to the active cloud bucket.
 * Requires STAGING_AUTO_APPLY_LIFECYCLE=true.
 */
async function applyCloudLifecyclePolicy() {
  if (process.env.STAGING_AUTO_APPLY_LIFECYCLE !== 'true') {
    return { applied: false, reason: 'OPT_IN_DISABLED', backend: getBackend() };
  }
  const policy = getLifecyclePolicy();
  if (_s3Ready && _s3Client && _s3Bucket) {
    const { PutBucketLifecycleConfigurationCommand } = require('@aws-sdk/client-s3');
    await _s3Client.send(new PutBucketLifecycleConfigurationCommand({
      Bucket: _s3Bucket,
      LifecycleConfiguration: policy.s3,
    }));
    return { applied: true, backend: 's3', lifecycleDays: policy.lifecycleDays };
  }
  if (_gcsReady && _gcsBucket) {
    await _gcsBucket.setMetadata({ lifecycle: policy.gcs });
    return { applied: true, backend: 'gcs', lifecycleDays: policy.lifecycleDays };
  }
  return { applied: false, reason: 'MEMORY_BACKEND', backend: 'memory' };
}

/**
 * P1-A3: Reconcile object deletion for an explicit list of expired session IDs.
 * Active GRAB/UNGRAB/PRO sessions are never passed here.
 * @param {string[]} expiredSessionIds
 * @returns {Promise<{ deleted: number, errors: number }>}
 */
async function reconcileExpiredSessions(expiredSessionIds = []) {
  if (!Array.isArray(expiredSessionIds) || expiredSessionIds.length === 0) {
    return { deleted: 0, errors: 0 };
  }
  let deleted = 0;
  let errors = 0;
  for (const sessionId of expiredSessionIds) {
    if (!sessionId || typeof sessionId !== 'string') continue;
    try {
      await del(sessionId);
      deleted += 1;
    } catch {
      errors += 1;
    }
  }
  return { deleted, errors };
}

module.exports = {
  put,
  get,
  del,
  cleanupExpired,
  getBackend,
  getStagingStatus,
  getLifecyclePolicy,
  applyCloudLifecyclePolicy,
  reconcileExpiredSessions,
};

/**
 * TEST INJECTION — for unit tests only.
 * Allows tests to swap in mock S3/GCS clients without installing real SDKs.
 * Never call this in production code.
 */
module.exports._testInject = function(overrides = {}) {
  if (overrides.s3Client !== undefined) {
    _s3Client = overrides.s3Client;
    _s3Bucket  = overrides.s3Bucket  || _s3Bucket;
    _s3Ready   = overrides.s3Client !== null;
  }
  if (overrides.gcsBucket !== undefined) {
    _gcsBucket = overrides.gcsBucket;
    _gcsReady  = overrides.gcsBucket !== null;
  }
  if (overrides.reset) {
    // Reset to in-memory only
    _s3Client = null; _s3Ready = false;
    _gcsBucket = null; _gcsReady = false;
  }
};
