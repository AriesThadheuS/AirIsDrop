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

// ── Object key helpers (legacy + canonical Supabase/dual-backend path) ────────
const _key = (sessionId) => `airisdrop-staged/${sessionId}`;
const _canonicalKey = (sessionId, userId = 'shared') =>
  `sessions/${String(userId || 'shared').replace(/[^a-zA-Z0-9_-]/g, '_')}/${sessionId}/payload.enc`;

/**
 * Resolve all possible object keys for a session (legacy + canonical) so
 * dual_read and del() never leave orphan objects behind during migration.
 */
function resolveObjectKeys(sessionId, userId = null) {
  const keys = [_canonicalKey(sessionId, userId || 'shared'), _key(sessionId)];
  return [...new Set(keys)];
}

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

const _fallbackOps = { puts: 0, gets: 0, lastFallbackAt: null };
const _stagingMetrics = {
  latenciesMs: [],
  signedUrlFailures: 0,
  missingObject404Count: 0,
  orphanDeleteFailures: 0,
};
let _supabaseClient = null;
let _supabaseBucket = process.env.SUPABASE_STAGING_BUCKET || 'airisdrop-staging';
let _supabaseReady = false;

function _recordBucketLatency(ms) {
  if (!Number.isFinite(ms) || ms < 0) return;
  _stagingMetrics.latenciesMs.push(ms);
  if (_stagingMetrics.latenciesMs.length > 200) _stagingMetrics.latenciesMs.shift();
}

function getStagingMetrics() {
  const arr = [..._stagingMetrics.latenciesMs].sort((a, b) => a - b);
  const p95 = arr.length ? Math.round(arr[Math.min(arr.length - 1, Math.floor(0.95 * arr.length))]) : 0;
  return {
    bucketLatencyP95Ms: p95,
    signedUrlFailures: _stagingMetrics.signedUrlFailures,
    missingObject404Count: _stagingMetrics.missingObject404Count,
    orphanDeleteFailures: _stagingMetrics.orphanDeleteFailures,
  };
}

function _getStagingProvider() {
  const raw = String(process.env.STAGING_PROVIDER || '').trim().toLowerCase();
  if (raw === 'supabase' || raw === 'gcs' || raw === 'dual_read') return raw;
  return null;
}

function _initSupabase() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return;
  _supabaseBucket = (process.env.SUPABASE_STAGING_BUCKET || 'airisdrop-staging').trim();
  // Lightweight REST-compatible adapter (zero extra SDK dependency required)
  const baseUrl = url.replace(/\/+$/, '');
  _supabaseClient = {
    async upload(objectPath, buffer) {
      const resp = await fetch(`${baseUrl}/storage/v1/object/${encodeURIComponent(_supabaseBucket)}/${objectPath}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          apikey: key,
          'Content-Type': 'application/octet-stream',
          'x-upsert': 'false',
        },
        body: buffer,
      });
      if (!resp.ok) throw new Error(`SUPABASE_UPLOAD_FAILED_${resp.status}`);
    },
    async download(objectPath) {
      const resp = await fetch(`${baseUrl}/storage/v1/object/${encodeURIComponent(_supabaseBucket)}/${objectPath}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, apikey: key },
      });
      if (resp.status === 404) {
        _stagingMetrics.missingObject404Count += 1;
        return null;
      }
      if (!resp.ok) throw new Error(`SUPABASE_DOWNLOAD_FAILED_${resp.status}`);
      return Buffer.from(await resp.arrayBuffer());
    },
    async remove(objectPaths) {
      const resp = await fetch(`${baseUrl}/storage/v1/object/${encodeURIComponent(_supabaseBucket)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${key}`,
          apikey: key,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prefixes: objectPaths }),
      });
      if (!resp.ok && resp.status !== 404) {
        _stagingMetrics.orphanDeleteFailures += 1;
        console.warn('[StagingAdapter] ORPHAN_STAGING_OBJECT delete failed:', resp.status, objectPaths);
      }
    },
    async createSignedUrl(objectPath, expiresInSec = 60, download = true) {
      const resp = await fetch(`${baseUrl}/storage/v1/object/sign/${encodeURIComponent(_supabaseBucket)}/${objectPath}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          apikey: key,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expiresIn: Math.min(120, Math.max(1, Number(expiresInSec) || 60)) }),
      });
      if (!resp.ok) {
        _stagingMetrics.signedUrlFailures += 1;
        throw new Error(`SUPABASE_SIGN_FAILED_${resp.status}`);
      }
      const data = await resp.json();
      const signedPath = data?.signedURL || data?.signedUrl || '';
      const suffix = download ? '&download=' : '';
      return signedPath.startsWith('http') ? signedPath : `${baseUrl}/storage/v1${signedPath}${suffix}`;
    },
  };
  _supabaseReady = true;
}
_initSupabase();

function getBackend() {
  const provider = _getStagingProvider();
  if (provider === 'supabase' && _supabaseReady) return 'supabase';
  if (provider === 'dual_read' && _supabaseReady) return 'supabase';
  if (provider === 'gcs' && _gcsReady) return 'gcs';
  if (_s3Ready) return 's3';
  if (_gcsReady) return 'gcs';
  if (_supabaseReady) return 'supabase';
  return 'memory';
}

function getStagingStatus() {
  const backend = getBackend();
  const provider = _getStagingProvider() || backend;
  const durable = backend === 's3' || backend === 'gcs' || backend === 'supabase';
  const failClosed = process.env.NODE_ENV === 'production' && process.env.STAGING_FAIL_CLOSED_IN_PROD === 'true';
  return {
    backend,
    provider,
    durable,
    degraded: !durable,
    status: durable ? `DURABLE_${backend.toUpperCase()}` : (failClosed ? 'STAGING_FAIL_CLOSED' : 'STAGING_DEGRADED'),
    failClosedInProd: failClosed,
    fallbackOps: { ..._fallbackOps },
    metrics: getStagingMetrics(),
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
async function put(sessionId, buffer, opts = {}) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('buffer must be a Buffer');

  const st = getStagingStatus();
  if (!st.durable && st.failClosedInProd) {
    const err = new Error('STAGING_UNCONFIGURED_FAIL_CLOSED: Set STAGING_S3_BUCKET, STAGING_GCS_BUCKET, or SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in production.');
    err.code = 'STAGING_UNCONFIGURED_FAIL_CLOSED';
    throw err;
  }

  const expiresAt = new Date(Date.now() + STAGING_TTL_MS);
  const t0 = Date.now();
  const backend = getBackend();
  const outKey = backend === 'supabase' ? _canonicalKey(sessionId, opts.userId) : _key(sessionId);

  if (backend === 'supabase' && _supabaseReady) {
    await _supabaseClient.upload(outKey, buffer);
  } else if (_s3Ready) {
    await _s3Put(sessionId, buffer);
  } else if (_gcsReady) {
    await _gcsPut(sessionId, buffer);
  } else {
    _fallbackOps.puts += 1;
    _fallbackOps.lastFallbackAt = new Date().toISOString();
    _memPut(sessionId, buffer); // may throw STAGING_FULL
  }
  _recordBucketLatency(Date.now() - t0);

  _meta.set(sessionId, { expiresAt: expiresAt.getTime(), userId: opts.userId || null, key: outKey });

  // Schedule in-process cleanup so the meta map doesn't grow unbounded
  setTimeout(() => del(sessionId, { userId: opts.userId || null }).catch(() => {}), STAGING_TTL_MS + 5000);

  return { backend, key: outKey, expiresAt };
}

/**
 * Retrieve a file buffer.
 * Supports STAGING_PROVIDER=dual_read (canonical Supabase key first, legacy GCS/S3 fallback).
 */
async function get(sessionId, opts = {}) {
  const m = _meta.get(sessionId);
  if (m && m.expiresAt < Date.now()) {
    del(sessionId, { userId: opts.userId || m.userId }).catch(() => {});
    return null;
  }

  const provider = _getStagingProvider();
  const userId = opts.userId || m?.userId || null;
  const t0 = Date.now();
  let buf = null;

  if ((provider === 'supabase' || provider === 'dual_read') && _supabaseReady) {
    for (const k of resolveObjectKeys(sessionId, userId)) {
      buf = await _supabaseClient.download(k);
      if (buf !== null) break;
    }
    if (buf !== null) {
      _recordBucketLatency(Date.now() - t0);
      return buf;
    }
    if (provider === 'supabase') {
      _recordBucketLatency(Date.now() - t0);
      return null;
    }
  }

  if (_s3Ready) {
    buf = await _s3Get(sessionId);
  } else if (_gcsReady) {
    buf = await _gcsGet(sessionId);
  } else {
    _fallbackOps.gets += 1;
    _fallbackOps.lastFallbackAt = new Date().toISOString();
    buf = _memGet(sessionId);
  }
  _recordBucketLatency(Date.now() - t0);
  return buf;
}

/**
 * Delete a staged file across ALL resolved keys (legacy + canonical) so
 * dual_read migrations never leave orphan objects behind.
 */
async function del(sessionId, opts = {}) {
  const m = _meta.get(sessionId);
  const userId = opts.userId || m?.userId || null;
  const keys = resolveObjectKeys(sessionId, userId);
  _meta.delete(sessionId);

  const tasks = [];
  if (_supabaseReady && _supabaseClient) {
    tasks.push(_supabaseClient.remove(keys).catch((e) => {
      _stagingMetrics.orphanDeleteFailures += 1;
      console.warn('[StagingAdapter] ORPHAN_STAGING_OBJECT supabase del failed:', e.message);
    }));
  }
  if (_s3Ready) {
    tasks.push(_s3Del(sessionId).catch((e) => {
      _stagingMetrics.orphanDeleteFailures += 1;
      console.warn('[StagingAdapter] ORPHAN_STAGING_OBJECT s3 del failed:', e.message);
    }));
  }
  if (_gcsReady) {
    tasks.push(_gcsDel(sessionId).catch((e) => {
      _stagingMetrics.orphanDeleteFailures += 1;
      console.warn('[StagingAdapter] ORPHAN_STAGING_OBJECT gcs del failed:', e.message);
    }));
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  } else {
    _memDel(sessionId);
  }
}

async function createSignedDownloadUrl(sessionId, userId, expiresInSec = 60) {
  if (!_supabaseReady || !_supabaseClient?.createSignedUrl) return null;
  const objectPath = _canonicalKey(sessionId, userId);
  return _supabaseClient.createSignedUrl(objectPath, Math.min(60, Math.max(1, Number(expiresInSec) || 60)), true);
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
  resolveObjectKeys,
  createSignedDownloadUrl,
  getStagingMetrics,
  cleanupExpired,
  getBackend,
  getStagingStatus,
  getLifecyclePolicy,
  applyCloudLifecyclePolicy,
  reconcileExpiredSessions,
};

/**
 * TEST INJECTION — for unit tests only.
 * Allows tests to swap in mock S3/GCS/Supabase clients without installing real SDKs.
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
  if (overrides.supabaseClient !== undefined) {
    _supabaseClient = overrides.supabaseClient;
    _supabaseReady  = overrides.supabaseClient !== null;
  }
  if (overrides.reset) {
    // Reset to in-memory only
    _s3Client = null; _s3Ready = false;
    _gcsBucket = null; _gcsReady = false;
    _supabaseClient = null; _supabaseReady = false;
    _stagingMetrics.latenciesMs.length = 0;
    _stagingMetrics.signedUrlFailures = 0;
    _stagingMetrics.missingObject404Count = 0;
    _stagingMetrics.orphanDeleteFailures = 0;
  }
};
