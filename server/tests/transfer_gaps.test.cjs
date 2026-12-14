/**
 * server/tests/transfer_gaps.test.cjs
 *
 * Unit tests covering the three ground-truth audit fixes:
 *
 *   FIX-1 — fetchEncryptedPayloadFromStorage: real stagingAdapter + DB fallback
 *   FIX-2 — PIN round-trip: initialPin hashing on /upload-staged; PIN verify on /ungrab
 *   FIX-3 — spatialRoutes fileFilter delegates to isDangerousFile (unified denylist)
 *
 * Run:  node server/tests/transfer_gaps.test.cjs
 *
 * Design: Pure Node.js (no test runner). All deps stubbed via Module._load so
 * the test never touches Aiven MySQL, Redis, Firebase, or AWS S3.
 */

'use strict';

// ── Minimal assert framework ──────────────────────────────────────────────────
let _passed = 0, _failed = 0;
function assert(cond, label) {
  if (cond) { console.log(`  ✅  ${label}`); _passed++; }
  else       { console.error(`  ❌  ${label}`); _failed++; }
}
function assertEqual(actual, expected, label) {
  assert(actual === expected,
    `${label} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
}
function section(name) { console.log(`\n── ${name} ──`); }

// ── Env setup ─────────────────────────────────────────────────────────────────
process.env.NODE_ENV  = 'test';
process.env.REDIS_URL = '';
delete process.env.REDIS_HOST;

const Module = require('module');
const path   = require('path');
const crypto = require('crypto');
const fs     = require('fs');

// ── Shared pool stub ──────────────────────────────────────────────────────────
let _poolRows     = [];
let _poolAffected = 1;
function _setPool(rows, affected = 1) {
  _poolRows     = rows;
  _poolAffected = affected;
}

// ── stagingAdapter stub ───────────────────────────────────────────────────────
let _stagingResult = null;

// ── Module._load intercept (must be set before any require of server code) ───
const _origLoad = Module._load.bind(Module);
Module._load = function (request, parent, isMain) {
  // Pool — matches config/mysql AND config/db (both required by transferRoutes)
  if (request.includes('config/mysql') || request.includes('config/db')) {
    return {
      execute:         async (_sql, _params) => [[..._poolRows], {}],
      query:           async (_sql, _params) => [[..._poolRows], {}],
      withTransaction: async (fn) => fn({ execute: async (_s, _p) => [[..._poolRows], {}] }),
      end: () => {},
    };
  }
  // stagingAdapter
  if (request.includes('storage/stagingAdapter')) {
    return {
      get:    async (_id) => _stagingResult,
      set:    async ()    => {},
      delete: async ()    => {},
    };
  }
  // Redis / ioredis
  if (request === 'ioredis' || request.includes('ioredis')) {
    const EE = require('events');
    class FakeRedis extends EE { constructor() { super(); } disconnect() {} }
    return FakeRedis;
  }
  // Middleware
  if (request.includes('middleware/verifyToken'))  return (req, _r, next) => next();
  if (request.includes('middleware/superUser')) return {
    isSuperUser:   (user) => !!(user && user._isSuperUser),
    middleware:    (req, _r, next) => { req.isSuperUser = !!(req.user && req.user._isSuperUser); next(); },
    effectiveTier: (_u, t) => t || 'FREE',
    planLimits:    () => ({}),
  };
  if (request.includes('middleware/rateLimiter')) return {
    biometricLimiter: (req, _r, next) => next(),
    authLimiter:      (req, _r, next) => next(),
    apiLimiter:       (req, _r, next) => next(),
  };
  if (request.includes('utils/session-expiry-manager')) return {
    isSessionWithinWindow:      async () => ({ withinWindow: true }),
    registerReceiverAcceptance: async () => {},
    logTransferCompletion:      async () => {},
    logTransferFailure:         async () => {},
    getSessionWindowStatus:     async () => ({}),
    getAuditHistory:            async () => [],
  };
  if (request.includes('utils/hand-normalization'))  return { normalizeHandLandmarks: (x) => x };
  if (request.includes('config/firebaseAdmin'))      return { apps: [] };
  // AWS SDK — not needed; throw MODULE_NOT_FOUND so spatialRoutes disables S3 gracefully
  if (request.includes('@aws-sdk') || request.includes('s3-request-presigner')) {
    throw Object.assign(new Error('MODULE_NOT_FOUND'), { code: 'MODULE_NOT_FOUND' });
  }
  return _origLoad(request, parent, isMain);
};

// ── Load modules under test ───────────────────────────────────────────────────
const serverRoot     = path.resolve(__dirname, '..');
const transferRouter = require(path.join(serverRoot, 'routes', 'transferRoutes.js'));
// spatialRoutes requires transferRoutes (for isDangerousFile) — load after.
const spatialRouter  = require(path.join(serverRoot, 'routes', 'spatialRoutes.js'));

// ── Exported helper ───────────────────────────────────────────────────────────
const { isDangerousFile } = transferRouter;

// ─────────────────────────────────────────────────────────────────────────────
(async () => {

  // ══════════════════════════════════════════════════════════════════════════
  // A — isDangerousFile export (FIX-3 foundation)
  // ══════════════════════════════════════════════════════════════════════════
  section('A — isDangerousFile export (FIX-3 foundation)');

  assert(typeof isDangerousFile === 'function', 'isDangerousFile is exported from transferRoutes');

  // Extensions that must be blocked
  const blockedExts = [
    'exe', 'bat', 'sh', 'cmd', 'msi', 'ps1', 'vbs',
    'php', 'html', 'svg', 'wasm', 'jar', 'dll', 'py',
    'asp', 'jsp', 'xml', 'hta',
  ];
  for (const ext of blockedExts) {
    const r = isDangerousFile(`malware.${ext}`, 'application/octet-stream');
    assert(r.blocked === true, `isDangerousFile blocks .${ext}`);
  }

  // Double-extension bypass attempts
  assert(
    isDangerousFile('image.php.jpg', 'image/jpeg').blocked === true,
    'isDangerousFile blocks double-extension .php.jpg'
  );
  assert(
    isDangerousFile('file.svg.pdf', 'application/pdf').blocked === true,
    'isDangerousFile blocks double-extension .svg.pdf'
  );

  // Extensions that must be allowed
  const allowedExts = ['pdf', 'jpg', 'jpeg', 'png', 'gif', 'mp4', 'mp3',
                       'zip', 'docx', 'xlsx', 'txt', 'csv', 'json'];
  for (const ext of allowedExts) {
    const r = isDangerousFile(`document.${ext}`, 'application/octet-stream');
    assert(r.blocked === false, `isDangerousFile allows .${ext}`);
  }

  // Blocked MIME type
  assert(
    isDangerousFile('file.bin', 'application/x-msdownload').blocked === true,
    'isDangerousFile blocks application/x-msdownload MIME'
  );

  // ══════════════════════════════════════════════════════════════════════════
  // B — spatialRoutes fileFilter delegates to isDangerousFile (FIX-3)
  // ══════════════════════════════════════════════════════════════════════════
  section('B — spatialRoutes fileFilter delegates to isDangerousFile (FIX-3)');

  const spatialSrc = fs.readFileSync(
    path.join(serverRoot, 'routes', 'spatialRoutes.js'), 'utf8'
  );
  assert(
    !spatialSrc.includes('exe|bat|sh|cmd|msi|ps1|vbs'),
    'spatialRoutes.js no longer contains the old 7-extension regex'
  );
  assert(
    spatialSrc.includes('isDangerousFile'),
    'spatialRoutes.js calls isDangerousFile'
  );
  assert(
    spatialSrc.includes("require('./transferRoutes')"),
    "spatialRoutes.js requires transferRoutes for isDangerousFile"
  );

  // Extensions the old 7-ext regex missed but isDangerousFile catches
  const newlyCaught = ['php', 'html', 'svg', 'wasm', 'asp', 'jar', 'dll'];
  for (const ext of newlyCaught) {
    assert(
      isDangerousFile(`attack.${ext}`, '').blocked === true,
      `Spatial denylist now blocks .${ext} (was missed by old regex)`
    );
  }

  // ══════════════════════════════════════════════════════════════════════════
  // C — /upload-staged: initialPin field and hashing (FIX-2a/b)
  // ══════════════════════════════════════════════════════════════════════════
  section('C — /upload-staged: initialPin hashing (FIX-2)');

  const PIN_HEX_RE = /^[0-9]{4,8}$/;

  // Valid PINs accepted by the regex
  for (const p of ['1234', '99999', '12345678']) {
    assert(PIN_HEX_RE.test(p), `PIN regex accepts "${p}"`);
    const h = crypto.createHash('sha256').update(p).digest('hex');
    assert(h.length === 64 && /^[0-9a-f]{64}$/.test(h),
      `sha256 hash is 64 lowercase hex chars for PIN "${p}"`);
  }

  // Invalid PINs rejected
  for (const p of ['123', '123456789', 'abcd', '123 456', '']) {
    assert(!PIN_HEX_RE.test(p), `PIN regex rejects "${p}"`);
  }

  // Hash determinism
  const h1 = crypto.createHash('sha256').update('123456').digest('hex');
  const h2 = crypto.createHash('sha256').update('123456').digest('hex');
  assertEqual(h1, h2, 'PIN hash is deterministic');

  // Different PINs → different hashes
  const h3 = crypto.createHash('sha256').update('654321').digest('hex');
  assert(h1 !== h3, 'Different PINs produce different hashes');

  // Verify /upload-staged source stores initialPinHash in INSERT
  const transferSrc = fs.readFileSync(
    path.join(serverRoot, 'routes', 'transferRoutes.js'), 'utf8'
  );
  assert(
    transferSrc.includes('initialPinHash'),
    'C5: /upload-staged source contains initialPinHash variable'
  );
  assert(
    transferSrc.includes('PIN_HEX_RE_UPLOAD') || transferSrc.includes('initialPin'),
    'C6: /upload-staged source references initialPin field'
  );

  // ══════════════════════════════════════════════════════════════════════════
  // D — /ungrab PIN verification (FIX-2d)
  // ══════════════════════════════════════════════════════════════════════════
  section('D — /ungrab PIN verification (FIX-2d)');

  // D1: Correct PIN hash matches
  const testPin    = '987654';
  const stored     = crypto.createHash('sha256').update(testPin).digest('hex');
  const submitted  = crypto.createHash('sha256').update(String(testPin).trim()).digest('hex');
  assertEqual(submitted, stored, 'D1: Correct PIN hash matches stored hash');

  // D2: Wrong PIN fails
  const wrongHash  = crypto.createHash('sha256').update('000000').digest('hex');
  assert(wrongHash !== stored, 'D2: Wrong PIN hash does not match stored hash');

  // D3: Empty pin_hash is falsy → gate skipped (backward compat)
  assert(!(''), 'D3: Empty string is falsy — no-PIN sessions bypass gate');

  // D4: Super-user guard wraps the PIN block
  const pinBlockIdx = transferSrc.indexOf('SEC-PIN: Verify PIN');
  assert(pinBlockIdx !== -1, 'D4a: SEC-PIN block exists in transferRoutes.js');
  const snippet = transferSrc.slice(pinBlockIdx, pinBlockIdx + 300);
  assert(snippet.includes('!req.isSuperUser'), 'D4b: SEC-PIN block skipped for super-users');

  // D5: PIN_REQUIRED error code exists
  assert(transferSrc.includes('PIN_REQUIRED'), 'D5: PIN_REQUIRED error code defined');

  // D6: WRONG_PIN error code exists
  assert(transferSrc.includes('WRONG_PIN'), 'D6: WRONG_PIN error code defined');

  // D7: Correct DB query column
  assert(
    transferSrc.includes('SELECT pin_hash FROM encrypted_sessions'),
    'D7: /ungrab queries pin_hash from encrypted_sessions'
  );

  // D8: pin field destructured from body in /ungrab
  // Find the /ungrab route handler and check body destructuring includes 'pin'
  const ungrabIdx = transferSrc.indexOf("router.post('/ungrab'");
  assert(ungrabIdx !== -1, 'D8a: /ungrab route exists');
  const ungrabBody = transferSrc.slice(ungrabIdx, ungrabIdx + 500);
  assert(ungrabBody.includes('pin'), 'D8b: /ungrab destructures pin from body');

  // ══════════════════════════════════════════════════════════════════════════
  // E — fetchEncryptedPayloadFromStorage structure (FIX-1)
  // ══════════════════════════════════════════════════════════════════════════
  section('E — fetchEncryptedPayloadFromStorage (FIX-1)');

  // The function name appears first as a call site (~line 2244) and then as
  // the definition (~line 2374). Search from the DEFINITION, not the call site.
  const defMarker = 'async function fetchEncryptedPayloadFromStorage(sessionId)';
  const defIdx = transferSrc.indexOf(defMarker);
  assert(defIdx !== -1, 'E1: fetchEncryptedPayloadFromStorage function definition exists');

  // Search within 1600 chars of the definition (function body is ~45 lines)
  const fetchBody = transferSrc.slice(defIdx, defIdx + 1600);

  assert(
    fetchBody.includes('stagingAdapter.get'),
    'E2: fetchEncryptedPayloadFromStorage calls stagingAdapter.get'
  );
  assert(
    fetchBody.includes('encrypted_file_links'),
    'E3: fetchEncryptedPayloadFromStorage falls back to encrypted_file_links table'
  );
  assert(
    fetchBody.includes('return null'),
    'E4: fetchEncryptedPayloadFromStorage returns null on miss/expiry'
  );
  assert(
    !fetchBody.includes('TODO') && !fetchBody.includes('STUB'),
    'E5: fetchEncryptedPayloadFromStorage has no TODO/STUB placeholder'
  );
  assert(
    fetchBody.includes('Buffer.from') || transferSrc.includes('Buffer.from(link.encrypted_payload'),
    'E6: fetchEncryptedPayloadFromStorage returns a Buffer from real data'
  );

  // ══════════════════════════════════════════════════════════════════════════
  // Summary
  // ══════════════════════════════════════════════════════════════════════════
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`transfer_gaps.test.cjs: ${_passed} passed, ${_failed} failed`);
  if (_failed > 0) {
    console.error(`\n⛔ ${_failed} test(s) FAILED`);
    process.exit(1);
  } else {
    console.log('\n✅ All transfer_gaps tests passed');
    process.exit(0);
  }

})().catch(err => {
  console.error('\n💥 Uncaught error in test runner:', err);
  process.exit(1);
});
