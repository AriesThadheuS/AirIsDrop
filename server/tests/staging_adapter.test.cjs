/**
 * server/tests/staging_adapter.test.cjs
 *
 * Unit tests for server/storage/stagingAdapter.js
 *
 * Uses _testInject() dependency-injection API to swap in mock S3/GCS clients
 * without requiring real cloud SDKs or credentials.
 * Never prints or logs secrets, passwords, or env values.
 *
 * Coverage:
 *   (a) in-memory driver  — put/get/del, TTL expiry, overflow/LRU eviction
 *   (b) S3 driver         — put, get (found), get (404 → null), del
 *   (c) GCS driver        — put, get (found), get (not-found → null), del
 *   (d) driver selection  — getBackend() reflects injected state
 *   (e) cleanupExpired    — removes expired in-memory metadata
 *   (f) object key format — always prefixed with airisdrop-staged/
 *   (g) safety guards     — non-Buffer input rejected, del is idempotent
 *
 * Run:  node server/tests/staging_adapter.test.cjs
 */

'use strict';

const path = require('path');

// ── Assert framework ──────────────────────────────────────────────────────────
let _passed = 0, _failed = 0;
function assert(cond, label) {
  if (cond) { console.log(`  ✅  ${label}`); _passed++; }
  else      { console.error(`  ❌  ${label}`); _failed++; }
}
function assertEqual(a, b, label) {
  assert(a === b, `${label} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
}
function section(name) { console.log(`\n── ${name} ──`); }

// ── Force in-memory mode at module load time (no cloud env vars) ──────────────
delete process.env.STAGING_S3_BUCKET;
delete process.env.STAGING_GCS_BUCKET;
process.env.STAGING_TTL_MS   = '500';     // short TTL for expiry tests
process.env.MAX_STAGED_BYTES = String(5 * 1024); // 5 KB for overflow test

// Load adapter once — _testInject() resets state between sections
const adapter = require(path.join(__dirname, '../storage/stagingAdapter.js'));

// ── Mock S3 client factory ────────────────────────────────────────────────────
function makeMockS3({ getReturnsNull = false } = {}) {
  const fakeBody = {
    [Symbol.asyncIterator]: async function*() {
      yield Buffer.from('s3-mock-content');
    }
  };
  return {
    send(cmd) {
      const name = cmd.constructor?.name || (cmd._name || '');
      if (name === 'PutObjectCommand')    return Promise.resolve({});
      if (name === 'DeleteObjectCommand') return Promise.resolve({});
      if (name === 'HeadObjectCommand') {
        if (getReturnsNull) return Promise.reject(Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } }));
        return Promise.resolve({});
      }
      if (name === 'GetObjectCommand') {
        if (getReturnsNull) return Promise.reject(Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' }));
        return Promise.resolve({ Body: fakeBody });
      }
      return Promise.resolve({});
    }
  };
}

// ── Mock GCS bucket factory ────────────────────────────────────────────────────
function makeMockGCSBucket({ getReturnsNull = false } = {}) {
  return {
    file() {
      return {
        exists:   () => Promise.resolve([!getReturnsNull]),
        download: () => getReturnsNull
          ? Promise.reject(Object.assign(new Error('Not found'), { code: 404 }))
          : Promise.resolve([Buffer.from('gcs-mock-content')]),
        save:     () => Promise.resolve(),
        delete:   () => Promise.resolve(),
      };
    }
  };
}

// ── Minimal S3 SDK command shims (names are what send() dispatches on) ────────
function makeS3Commands() {
  function named(n) { return class { constructor(o) { this.input = o; this.constructor = { name: n }; } }; }
  return {
    PutObjectCommand:    named('PutObjectCommand'),
    GetObjectCommand:    named('GetObjectCommand'),
    DeleteObjectCommand: named('DeleteObjectCommand'),
    HeadObjectCommand:   named('HeadObjectCommand'),
  };
}

// Patch the S3 command classes into stagingAdapter's require cache so its
// internal `require('@aws-sdk/client-s3')` can destructure them.
// We override via Module._load to intercept any require() call for the SDK.
const Module = require('module');
const origLoad = Module._load.bind(Module);
Module._load = function(req, parent, isMain) {
  if (req === '@aws-sdk/client-s3') return makeS3Commands();
  if (req === '@google-cloud/storage') return { Storage: class { bucket() { return makeMockGCSBucket(); } } };
  return origLoad(req, parent, isMain);
};

(async () => {

  // ── (a) In-memory driver ───────────────────────────────────────────────────
  section('(a) In-memory driver — put / get / del / TTL / overflow');

  // Reset to pure memory mode
  adapter._testInject({ reset: true });
  assertEqual(adapter.getBackend(), 'memory', 'backend = memory when no cloud state injected');

  // put → get round-trip
  const buf = Buffer.from('hello-airisdrop');
  const info = await adapter.put('sess-mem-1', buf);
  assert(info.backend === 'memory', 'put returns backend=memory');
  assert(info.expiresAt instanceof Date, 'put returns expiresAt Date');
  assert(info.key.startsWith('airisdrop-staged/'), 'put key prefixed correctly');

  const got = await adapter.get('sess-mem-1');
  assert(got !== null && Buffer.isBuffer(got), 'get returns Buffer for existing session');
  assertEqual(got.toString(), 'hello-airisdrop', 'get returns correct content');

  // del
  await adapter.del('sess-mem-1');
  assertEqual(await adapter.get('sess-mem-1'), null, 'get returns null after del');

  // unknown session
  assertEqual(await adapter.get('sess-nonexistent-xyz'), null, 'get returns null for unknown session');

  // non-Buffer input is rejected
  try {
    await adapter.put('sess-bad-input', 'not-a-buffer');
    assert(false, 'non-Buffer input should throw TypeError');
  } catch (e) {
    assert(e instanceof TypeError, 'non-Buffer throws TypeError');
  }

  // TTL expiry: put with very short TTL, then wait
  process.env.STAGING_TTL_MS = '80';
  // We need a fresh adapter instance for the new TTL to take effect
  const adapterTTL = (() => {
    delete require.cache[require.resolve(path.join(__dirname, '../storage/stagingAdapter.js'))];
    const a = require(path.join(__dirname, '../storage/stagingAdapter.js'));
    a._testInject({ reset: true });
    return a;
  })();
  await adapterTTL.put('sess-ttl', Buffer.from('ephemeral'));
  await new Promise(r => setTimeout(r, 160));
  assertEqual(await adapterTTL.get('sess-ttl'), null, 'TTL-expired entry returns null');

  // Overflow / LRU eviction with 5 KB cap
  process.env.STAGING_TTL_MS   = '500';
  process.env.MAX_STAGED_BYTES = String(5 * 1024);
  const adapterOvf = (() => {
    delete require.cache[require.resolve(path.join(__dirname, '../storage/stagingAdapter.js'))];
    const a = require(path.join(__dirname, '../storage/stagingAdapter.js'));
    a._testInject({ reset: true });
    return a;
  })();
  await adapterOvf.put('sess-big-1', Buffer.alloc(3000));
  // second put should evict sess-big-1 to make room
  await adapterOvf.put('sess-big-2', Buffer.alloc(2500));
  const big2 = await adapterOvf.get('sess-big-2');
  assert(big2 !== null, 'second large put succeeds after LRU eviction');

  // ── (b) S3 driver (via _testInject) ───────────────────────────────────────
  section('(b) S3 driver — put / get (found) / get (404→null) / del');

  // Reinstate adapter for remaining tests
  delete require.cache[require.resolve(path.join(__dirname, '../storage/stagingAdapter.js'))];
  const ad = require(path.join(__dirname, '../storage/stagingAdapter.js'));

  const { PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } = makeS3Commands();

  // Inject mock S3 client
  ad._testInject({ s3Client: makeMockS3(), s3Bucket: 'test-bucket', reset: false });
  assertEqual(ad.getBackend(), 's3', 'backend = s3 after S3 client injected');

  // put
  const s3info = await ad.put('sess-s3-1', Buffer.from('s3-payload'));
  assert(s3info.backend === 's3', 'S3 put returns backend=s3');

  // get — found
  const s3got = await ad.get('sess-s3-1');
  assert(s3got !== null && Buffer.isBuffer(s3got), 'S3 get returns Buffer when object exists');

  // get — 404 → null
  ad._testInject({ s3Client: makeMockS3({ getReturnsNull: true }), s3Bucket: 'test-bucket', reset: false });
  // Clear in-memory metadata for this session so TTL check doesn't short-circuit
  await ad.del('sess-s3-missing');
  const s3miss = await ad.get('sess-s3-missing');
  assertEqual(s3miss, null, 'S3 get returns null for NoSuchKey (404)');

  // del — no-throw
  ad._testInject({ s3Client: makeMockS3(), s3Bucket: 'test-bucket', reset: false });
  await ad.del('sess-s3-1');
  assert(true, 'S3 del completes without throw');

  // ── (c) GCS driver (via _testInject) ──────────────────────────────────────
  section('(c) GCS driver — put / get (found) / get (not-found→null) / del');

  // Reset to memory then inject GCS
  ad._testInject({ reset: true });
  ad._testInject({ gcsBucket: makeMockGCSBucket(), reset: false });
  assertEqual(ad.getBackend(), 'gcs', 'backend = gcs after GCS bucket injected');

  // put
  const gcsinfo = await ad.put('sess-gcs-1', Buffer.from('gcs-payload'));
  assert(gcsinfo.backend === 'gcs', 'GCS put returns backend=gcs');

  // get — found
  const gcsgot = await ad.get('sess-gcs-1');
  assert(gcsgot !== null && Buffer.isBuffer(gcsgot), 'GCS get returns Buffer when object exists');

  // get — not-found → null
  ad._testInject({ gcsBucket: makeMockGCSBucket({ getReturnsNull: true }), reset: false });
  await ad.del('sess-gcs-missing'); // clear metadata
  const gcsmiss = await ad.get('sess-gcs-missing');
  assertEqual(gcsmiss, null, 'GCS get returns null for not-found (404)');

  // del — no-throw
  ad._testInject({ gcsBucket: makeMockGCSBucket(), reset: false });
  await ad.del('sess-gcs-1');
  assert(true, 'GCS del completes without throw');

  // ── (d) Driver selection ───────────────────────────────────────────────────
  section('(d) Driver selection — S3 > GCS > memory priority');

  // Both injected → S3 wins
  ad._testInject({ s3Client: makeMockS3(), s3Bucket: 'my-s3', gcsBucket: makeMockGCSBucket(), reset: false });
  assertEqual(ad.getBackend(), 's3', 'S3 takes priority when both clients injected');

  // Only GCS
  ad._testInject({ reset: true });
  ad._testInject({ gcsBucket: makeMockGCSBucket(), reset: false });
  assertEqual(ad.getBackend(), 'gcs', 'GCS used when only GCS client injected');

  // Neither
  ad._testInject({ reset: true });
  assertEqual(ad.getBackend(), 'memory', 'memory used when no cloud clients injected');

  // ── (e) cleanupExpired ─────────────────────────────────────────────────────
  section('(e) cleanupExpired — removes expired in-memory metadata');

  process.env.STAGING_TTL_MS = '80';
  const adClean = (() => {
    delete require.cache[require.resolve(path.join(__dirname, '../storage/stagingAdapter.js'))];
    const a = require(path.join(__dirname, '../storage/stagingAdapter.js'));
    a._testInject({ reset: true });
    return a;
  })();
  await adClean.put('exp-1', Buffer.from('a'));
  await adClean.put('exp-2', Buffer.from('b'));
  assert((await adClean.get('exp-1')) !== null, 'entries present before expiry');

  await new Promise(r => setTimeout(r, 160));
  const count = await adClean.cleanupExpired();
  assert(typeof count === 'number' && count >= 0, 'cleanupExpired returns numeric count');
  assertEqual(await adClean.get('exp-1'), null, 'exp-1 returns null after cleanupExpired');
  assertEqual(await adClean.get('exp-2'), null, 'exp-2 returns null after cleanupExpired');

  // ── (f) Object key format ──────────────────────────────────────────────────
  section('(f) Object key format — prefixed with airisdrop-staged/');

  process.env.STAGING_TTL_MS = '5000';
  const adKey = (() => {
    delete require.cache[require.resolve(path.join(__dirname, '../storage/stagingAdapter.js'))];
    const a = require(path.join(__dirname, '../storage/stagingAdapter.js'));
    a._testInject({ reset: true });
    return a;
  })();
  const keyInfo = await adKey.put('my-unique-session', Buffer.from('x'));
  assertEqual(keyInfo.key, 'airisdrop-staged/my-unique-session', 'key = airisdrop-staged/<sessionId>');

  // ── (g) Safety guards ──────────────────────────────────────────────────────
  section('(g) Safety guards — non-Buffer rejected, del is idempotent');

  // non-Buffer → TypeError
  try {
    await adKey.put('sess-string', 'plain string');
    assert(false, 'string input should throw TypeError');
  } catch (e) {
    assert(e instanceof TypeError, 'string input throws TypeError');
  }
  try {
    await adKey.put('sess-obj', { data: 'object' });
    assert(false, 'object input should throw TypeError');
  } catch (e) {
    assert(e instanceof TypeError, 'object input throws TypeError');
  }

  // del of non-existent session should not throw
  await adKey.del('sess-does-not-exist-at-all');
  assert(true, 'del of non-existent session does not throw');

  // double del — idempotent
  await adKey.put('sess-double-del', Buffer.from('x'));
  await adKey.del('sess-double-del');
  await adKey.del('sess-double-del'); // second del should be silent
  assert(true, 'double del is idempotent');

})().catch(e => {
  console.error('[FATAL] staging_adapter runner:', e.message, e.stack?.split('\n').slice(0, 4).join('\n'));
  process.exitCode = 1;
});

// ── Summary ───────────────────────────────────────────────────────────────────
setTimeout(() => {
  const total = _passed + _failed;
  console.log(`\n════════════════════════════════════════════════`);
  console.log(`  Staging Adapter — ${_passed}/${total} passed`);
  if (_failed > 0) { console.error(`  ${_failed} FAILED`); process.exitCode = 1; }
  else console.log('  All tests passed ✅');
  console.log(`════════════════════════════════════════════════`);
}, 3500);
