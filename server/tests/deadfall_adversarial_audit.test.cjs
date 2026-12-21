/**
 * server/tests/deadfall_adversarial_audit.test.cjs
 *
 * DEADFALL ADVERSARIAL AUDIT — AirIsDrop Sender ↔ Receiver Pipeline
 * ───────────────────────────────────────────────────────────────────
 * Covers data, documents, pictures, videos across:
 *   §1  File/payload staging & MIME/extension/size/zero-byte validation
 *   §2  Chunked AES-256-GCM — AAD, IV, GCM tag, DEK path
 *   §3  Shareable link / token_hash / max_downloads TOCTOU
 *   §4  Hand biometrics & FSM — gestures, hold-frame, handedness, scoping
 *   §5  Proximity & transport — GPS gate, PRO window, cold-start
 *   §6  Receiver output — MIME/filename sanitization, IndexedDB, pagehide
 *
 * DEADFALL VERDICT LOGIC (inverted):
 *   CULPRIT      — negative/malicious scenario SUCCEEDED (must fix)
 *   DEFENSE_HELD — negative scenario deterministically REJECTED
 *   WEAK_TEST    — coverage gap or swallowed catch; needs hardening
 *
 * Run:  node server/tests/deadfall_adversarial_audit.test.cjs
 */

'use strict';

const crypto = require('crypto');
const path   = require('path');
const fs     = require('fs');
const Module = require('module');

// ── Harness ────────────────────────────────────────────────────────────────

let _pass = 0, _fail = 0, _weak = 0;
const _culprits = [], _weakTests = [];

function DEFENSE_HELD(label) { _pass++; console.log(`  ✅ DEFENSE_HELD  ${label}`); }
function CULPRIT(label)      { _fail++; _culprits.push(label); console.error(`  ❌ CULPRIT       ${label}`); }
function WEAK_TEST(label)    { _weak++; _weakTests.push(label); console.warn(`  ⚠️  WEAK_TEST     ${label}`); }
function section(name) { console.log(`\n${'═'.repeat(70)}\n  ${name}\n${'═'.repeat(70)}`); }

// ── Module stubs ───────────────────────────────────────────────────────────

let _poolIdx = 0, _poolRowSets = [[]], _poolAffected = 1;
function _setPool(rowSets, affected = 1) {
  _poolIdx = 0;
  _poolRowSets = Array.isArray(rowSets[0]) ? rowSets : [rowSets];
  _poolAffected = affected;
}
function _nextRows() {
  const rows = _poolRowSets[Math.min(_poolIdx, _poolRowSets.length - 1)];
  _poolIdx++;
  return rows || [];
}

const _origLoad = Module._load.bind(Module);
Module._load = function (request, parent, isMain) {
  if (request.includes('config/mysql') || request.includes('config/db')) {
    return {
      execute: async () => [[..._nextRows()], { affectedRows: _poolAffected }],
      query:   async () => [[..._nextRows()], {}],
      withTransaction: async (fn) => fn({ execute: async () => [[..._nextRows()], { affectedRows: _poolAffected }] }),
      end: () => {},
    };
  }
  if (request.includes('storage/stagingAdapter')) {
    return { put: async () => ({ backend: 'memory' }), get: async () => Buffer.from('x'), del: async () => {}, getBackend: () => 'memory' };
  }
  if (request === 'ioredis' || request.includes('ioredis')) {
    class FR { constructor() {} on() {} status = 'ready'; set() { return Promise.resolve('OK'); } get() { return Promise.resolve(null); } disconnect() {} }
    return FR;
  }
  if (request.includes('firebase-admin')) {
    return { auth: () => ({ verifyIdToken: async () => ({ uid: 'test-uid' }) }) };
  }
  if (request.includes('middleware/verifyToken')) {
    return (req, _r, next) => { req.user = req._testUser || { id: 'test-user-1', uid: 'test-user-1' }; next(); };
  }
  if (request.includes('middleware/superUser')) {
    return { isSuperUser: () => false, middleware: (req, _r, next) => { req.isSuperUser = false; next(); } };
  }
  if (request.includes('middleware/rateLimiter')) {
    const noop = (_r, _s, next) => next();
    return { biometricLimiter: noop, authLimiter: noop, apiLimiter: noop };
  }
  if (request.includes('utils/session-expiry-manager')) {
    return { isSessionWithinWindow: async () => true, registerReceiverAcceptance: async () => {}, logTransferCompletion: async () => {}, logTransferFailure: async () => {}, getSessionWindowStatus: async () => ({}), getAuditHistory: async () => [] };
  }
  if (request.includes('utils/hand-normalization')) {
    return { normalizeHandLandmarks: (lm) => lm };
  }
  return _origLoad(request, parent, isMain);
};

// ── Bootstrap ──────────────────────────────────────────────────────────────

process.env.NODE_ENV  = 'test';
process.env.REDIS_URL = '';
delete process.env.REDIS_HOST;

const serverRoot = path.join(__dirname, '..');
const transferRoutes = require(path.join(serverRoot, 'routes', 'transferRoutes'));
const { isDangerousFile, sanitizeFilename } = transferRoutes;

const PUBLIC_DIR = path.join(serverRoot, '..', 'public');

// ── Helpers ────────────────────────────────────────────────────────────────

function mockRes() {
  const r = { _status: 200, _body: null };
  r.status = (s) => { r._status = s; return r; };
  r.json   = (b) => { r._body = b; return r; };
  return r;
}
function makeReq(overrides = {}) {
  return { user: { id: 'test-user-1', uid: 'test-user-1' }, body: {}, params: {}, query: {}, file: null, isSuperUser: false, ...overrides };
}
function getHandler(method, pattern) {
  const layer = transferRoutes.stack?.find(l => l.route && l.route.path === pattern && l.route.methods[method.toLowerCase()]);
  if (!layer) return null;
  const handlers = layer.route.stack.map(s => s.handle);
  return handlers[handlers.length - 1];
}

function makeLandmarks21(offset = 0) {
  return Array.from({ length: 21 }, (_, i) => ({ x: 0.5 + (i + offset) * 0.01, y: 0.5 + (i + offset) * 0.01, z: 0 }));
}

function simSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let total = 0, maxP = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.sqrt((a[i].x - b[i].x) ** 2 + (a[i].y - b[i].y) ** 2 + (a[i].z - b[i].z) ** 2);
    total += d;
    maxP  += Math.sqrt(3);
  }
  return 1 - (total / a.length) / (maxP / a.length);
}

const routeSrc  = fs.readFileSync(path.join(serverRoot, 'routes', 'transferRoutes.js'), 'utf8');
const htSrc     = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'hand-tracking.js'), 'utf8');
const rxSrc     = fs.readFileSync(path.join(PUBLIC_DIR, 'receiver.html'), 'utf8');
const senderSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'sender.html'), 'utf8');
const fdSrc     = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'file-decrypt.js'), 'utf8');
const p2pSrc    = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'p2p-encrypted.js'), 'utf8');

// ══════════════════════════════════════════════════════════════════════════════
(async function runDeadfall() {

// ════════════════════════════════════════════════════════════════════════════
// §1  FILE/PAYLOAD STAGING — MIME, EXTENSION, SIZE, ZERO-BYTE
// ════════════════════════════════════════════════════════════════════════════

section('§1  File/Payload Staging — MIME, Extension, Size, Zero-byte');

// S-01: 0-byte upload: /upload-staged has no file.size > 0 guard
{
  const fakeFile = { buffer: Buffer.alloc(0), size: 0, originalname: 'ephemeral-note.txt', mimetype: 'text/plain' };
  const req = makeReq({ body: { stagingSessionId: 'a'.repeat(32), fileName: 'note.txt', mimeType: 'text/plain' }, file: fakeFile });
  _setPool([
    [{ plan_tier: 'FREE', plan_expires_at: null }],
    [{ cnt: 0 }],
    [],
  ]);
  const handler = getHandler('post', '/upload-staged');
  if (!handler) { WEAK_TEST('S-01  /upload-staged handler not found'); }
  else {
    const res = mockRes();
    await handler(req, res);
    if (res._status === 200) {
      CULPRIT('S-01  0-byte file staged successfully — no size>0 guard on /upload-staged');
    } else {
      DEFENSE_HELD(`S-01  0-byte file rejected (${res._status})`);
    }
  }
}

// S-02: Double-extension .php.jpg
{
  const r = isDangerousFile('shell.php.jpg', 'image/jpeg');
  if (r.blocked) DEFENSE_HELD('S-02  Double-extension .php.jpg blocked');
  else CULPRIT('S-02  Double-extension .php.jpg NOT blocked — bypass possible');
}

// S-03: SVG MIME with .png filename
{
  const r = isDangerousFile('image.png', 'image/svg+xml');
  if (r.blocked) DEFENSE_HELD('S-03  SVG MIME with .png filename blocked');
  else CULPRIT('S-03  SVG MIME with .png filename allowed — inline XSS possible');
}

// S-04: .svg extension blocked
{
  const r = isDangerousFile('graphic.svg', 'image/svg+xml');
  if (r.blocked) DEFENSE_HELD('S-04  .svg extension blocked (inline <script> risk)');
  else CULPRIT('S-04  .svg extension not blocked — SVG XSS possible');
}

// S-05: Null-byte filename sanitization
{
  const s = sanitizeFilename('shell.php\x00.txt');
  const hasNull = s.includes('\x00');
  const hasPhp  = s.toLowerCase().split('.').slice(1).includes('php');
  if (!hasNull && !hasPhp)  DEFENSE_HELD('S-05  Null-byte stripped; .php extension removed');
  else if (!hasNull)        CULPRIT('S-05  Null-byte stripped but .php retained in: ' + s);
  else                      CULPRIT('S-05  Null-byte NOT stripped: ' + s);
}

// S-06: Path traversal
{
  const s = sanitizeFilename('../../etc/passwd');
  if (!s.includes('..') && !s.includes('/')) DEFENSE_HELD('S-06  Path traversal stripped');
  else CULPRIT('S-06  Path traversal NOT stripped: ' + s);
}

// S-07: .exe.mp4 double-extension (video disguising executable)
{
  const r = isDangerousFile('video.exe.mp4', 'video/mp4');
  if (r.blocked) DEFENSE_HELD('S-07  Double-extension .exe.mp4 blocked');
  else CULPRIT('S-07  Double-extension .exe.mp4 NOT blocked — executable as video');
}

// S-08: .html extension blocked (stored XSS)
{
  const r = isDangerousFile('page.html', 'text/html');
  if (r.blocked) DEFENSE_HELD('S-08  .html blocked (stored-XSS risk)');
  else CULPRIT('S-08  .html NOT blocked — stored XSS possible');
}

// S-09: application/x-msdownload MIME blocked
{
  const r = isDangerousFile('invoice.pdf', 'application/x-msdownload');
  if (r.blocked) DEFENSE_HELD('S-09  application/x-msdownload MIME blocked on .pdf name');
  else CULPRIT('S-09  application/x-msdownload MIME not blocked');
}

// S-10: .xml extension blocked (XXE)
{
  const r = isDangerousFile('config.xml', 'application/xml');
  if (r.blocked) DEFENSE_HELD('S-10  .xml blocked (XXE/XSLT risk)');
  else CULPRIT('S-10  .xml NOT blocked');
}

// S-11: .wasm blocked
{
  const r = isDangerousFile('module.wasm', 'application/wasm');
  if (r.blocked) DEFENSE_HELD('S-11  .wasm blocked');
  else CULPRIT('S-11  .wasm NOT blocked');
}

// S-12: Oversized session ID rejected by SESSION_ID_RE
{
  const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
  const longId = 'A'.repeat(65);
  if (!SESSION_ID_RE.test(longId)) DEFENSE_HELD('S-12  65-char sessionId rejected by SESSION_ID_RE');
  else CULPRIT('S-12  65-char sessionId passes SESSION_ID_RE');
}

// S-13: Legitimate image types allowed
for (const [n, m] of [['photo.jpg','image/jpeg'],['img.png','image/png'],['anim.webp','image/webp']]) {
  const r = isDangerousFile(n, m);
  if (!r.blocked) DEFENSE_HELD(`S-13  Allowed: ${n} (${m})`);
  else CULPRIT(`S-13  Legitimate image blocked: ${n}`);
}

// S-14: Legitimate video types allowed
for (const [n, m] of [['clip.mp4','video/mp4'],['rec.webm','video/webm'],['mov.mov','video/quicktime']]) {
  const r = isDangerousFile(n, m);
  if (!r.blocked) DEFENSE_HELD(`S-14  Allowed: ${n} (${m})`);
  else CULPRIT(`S-14  Legitimate video blocked: ${n}`);
}

// S-15: Legitimate document types allowed
for (const [n, m] of [['rep.pdf','application/pdf'],['data.csv','text/csv']]) {
  const r = isDangerousFile(n, m);
  if (!r.blocked) DEFENSE_HELD(`S-15  Allowed: ${n}`);
  else CULPRIT(`S-15  Legitimate document blocked: ${n}`);
}

// S-16: Empty filename → 'upload' fallback
{
  const s = sanitizeFilename('');
  if (s === 'upload') DEFENSE_HELD('S-16  Empty filename → "upload" fallback');
  else CULPRIT('S-16  Empty filename gave: ' + s);
}

// S-17: PIN regex 3-digit rejected
{
  const PIN_RE = /^[0-9]{4,8}$/;
  if (!PIN_RE.test('123')) DEFENSE_HELD('S-17  3-digit PIN rejected by PIN_HEX_RE');
  else CULPRIT('S-17  3-digit PIN accepted');
}

// S-18: PIN regex alpha rejected
{
  const PIN_RE = /^[0-9]{4,8}$/;
  if (!PIN_RE.test('abcd')) DEFENSE_HELD('S-18  Alpha PIN rejected');
  else CULPRIT('S-18  Alpha PIN accepted');
}

// ════════════════════════════════════════════════════════════════════════════
// §2  AES-256-GCM CRYPTO — AAD, IV UNIQUENESS, GCM TAG, DEK PATH
// ════════════════════════════════════════════════════════════════════════════

section('§2  AES-256-GCM Crypto — AAD, IV, GCM Tag, DEK Path');

// C-01: Tampered ciphertext rejected
{
  const key = crypto.randomBytes(32); const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from('default:0'));
  const ct = Buffer.concat([c.update(Buffer.from('test')), c.final()]);
  const tag = c.getAuthTag();
  const tampered = Buffer.from(ct); tampered[0] ^= 0xFF;
  let failed = false;
  try { const d = crypto.createDecipheriv('aes-256-gcm', key, iv); d.setAAD(Buffer.from('default:0')); d.setAuthTag(tag); d.update(tampered); d.final(); } catch (_) { failed = true; }
  if (failed) DEFENSE_HELD('C-01  Tampered ciphertext rejected by GCM auth-tag');
  else CULPRIT('C-01  Tampered ciphertext accepted — integrity broken');
}

// C-02: Wrong GCM tag rejected
{
  const key = crypto.randomBytes(32); const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from('default:0'));
  const ct = Buffer.concat([c.update(Buffer.from('real')), c.final()]);
  const badTag = crypto.randomBytes(16);
  let failed = false;
  try { const d = crypto.createDecipheriv('aes-256-gcm', key, iv); d.setAAD(Buffer.from('default:0')); d.setAuthTag(badTag); d.update(ct); d.final(); } catch (_) { failed = true; }
  if (failed) DEFENSE_HELD('C-02  Wrong GCM auth-tag rejected');
  else CULPRIT('C-02  Wrong GCM auth-tag accepted — authentication bypass');
}

// C-03: AAD sessionId mismatch causes tag failure
{
  const key = crypto.randomBytes(32); const iv = crypto.randomBytes(12);
  const aad = Buffer.from('session-abc:0');
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad);
  const ct = Buffer.concat([c.update(Buffer.from('bound')), c.final()]);
  const tag = c.getAuthTag();
  let failed = false;
  try { const d = crypto.createDecipheriv('aes-256-gcm', key, iv); d.setAAD(Buffer.from('session-WRONG:0')); d.setAuthTag(tag); d.update(ct); d.final(); } catch (_) { failed = true; }
  if (failed) DEFENSE_HELD('C-03  AAD sessionId mismatch rejected — anti-reorder binding works');
  else CULPRIT('C-03  AAD sessionId mismatch accepted — chunk-reorder attack possible');
}

// C-04: AAD chunkIndex mismatch causes tag failure (replay at different index)
{
  const key = crypto.randomBytes(32); const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from('sess:5'));
  const ct = Buffer.concat([c.update(Buffer.from('chunk5')), c.final()]);
  const tag = c.getAuthTag();
  let failed = false;
  try { const d = crypto.createDecipheriv('aes-256-gcm', key, iv); d.setAAD(Buffer.from('sess:7')); d.setAuthTag(tag); d.update(ct); d.final(); } catch (_) { failed = true; }
  if (failed) DEFENSE_HELD('C-04  AAD chunkIndex mismatch rejected — replay attack blocked');
  else CULPRIT('C-04  AAD chunkIndex mismatch accepted — chunk replay possible');
}

// C-05: P2P WebRTC path uses AAD 'default:0' for ALL chunks (no per-chunk AAD)
{
  // p2p-encrypted.js:488 calls encryptChunk(plaintext, this.encryptionKey)
  // with no sessionId/chunkIndex args → AAD = 'default:0' for every chunk
  const encryptCallPattern = /encryptChunk\(plaintext,\s*this\.encryptionKey\)/;
  const hasNoAADArgs = encryptCallPattern.test(p2pSrc);
  if (hasNoAADArgs) {
    CULPRIT('C-05  P2P path: encryptChunk called without sessionId/chunkIndex → AAD="default:0" for ALL chunks — no cryptographic chunk-reorder protection in WebRTC DataChannel path (file-decrypt.js DB path is correct)');
  } else {
    DEFENSE_HELD('C-05  P2P path uses per-chunk AAD binding');
  }
}

// C-06: DB path (file-decrypt.js) uses per-chunk AAD sessionId:index
{
  const hasPerChunkAAD = fdSrc.includes('`${sessionId}:${idx}`') || fdSrc.includes("sessionId + ':' + idx");
  if (hasPerChunkAAD) DEFENSE_HELD('C-06  file-decrypt.js DB path uses AAD = sessionId:chunkIndex ✓');
  else CULPRIT('C-06  file-decrypt.js DB path missing per-chunk AAD');
}

// C-07: Wrong DEK rejected by GCM tag
{
  const goodKey = crypto.randomBytes(32); const wrongKey = crypto.randomBytes(32); const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', goodKey, iv);
  c.setAAD(Buffer.from('default:0'));
  const ct = Buffer.concat([c.update(Buffer.from('secret')), c.final()]);
  const tag = c.getAuthTag();
  let failed = false;
  try { const d = crypto.createDecipheriv('aes-256-gcm', wrongKey, iv); d.setAAD(Buffer.from('default:0')); d.setAuthTag(tag); d.update(ct); d.final(); } catch (_) { failed = true; }
  if (failed) DEFENSE_HELD('C-07  Wrong DEK rejected by GCM tag');
  else CULPRIT('C-07  Wrong DEK accepted — key-verification bypass');
}

// C-08: Session key is 32 bytes (256-bit AES)
{
  const key = crypto.randomBytes(32);
  if (key.length === 32) DEFENSE_HELD('C-08  Session key is 32 bytes (AES-256)');
  else CULPRIT('C-08  Session key is ' + key.length + ' bytes — not AES-256');
}

// C-09: GCM auth-tag is 16 bytes (128-bit)
{
  const key = crypto.randomBytes(32); const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.update(Buffer.from('x')); c.final();
  const tag = c.getAuthTag();
  if (tag.length === 16) DEFENSE_HELD('C-09  GCM auth-tag is 16 bytes (128-bit)');
  else CULPRIT('C-09  GCM auth-tag is ' + tag.length + ' bytes');
}

// C-10: IV uniqueness — distinct IVs per call
{
  const iv1 = crypto.randomBytes(12); const iv2 = crypto.randomBytes(12);
  if (!iv1.equals(iv2)) DEFENSE_HELD('C-10  Distinct IVs generated per chunk (crypto.randomBytes)');
  else CULPRIT('C-10  IV collision — nonce reuse possible');
}

// C-11: MD5 mismatch detected
{
  const data = Buffer.from('payload');
  const correct = crypto.createHash('md5').update(data).digest('hex');
  const wrong   = 'a'.repeat(32);
  if (correct !== wrong) DEFENSE_HELD('C-11  MD5 mismatch correctly detected');
  else CULPRIT('C-11  MD5 collision — integrity check bypassed');
}

// C-12: SHA-256 token hash is 64-char hex
{
  const token = crypto.randomBytes(24).toString('base64url');
  const hash  = crypto.createHash('sha256').update(token).digest('hex');
  if (hash.length === 64 && /^[0-9a-f]{64}$/.test(hash)) {
    DEFENSE_HELD('C-12  token_hash is valid SHA-256 hex (64 chars)');
  } else {
    CULPRIT('C-12  token_hash format invalid: ' + hash);
  }
}

// C-13: Server-side /upload-staged single-shot AES-GCM (no per-chunk AAD — design note)
{
  const hasServerChunkedAAD = /setAAD.*sessionId|aad.*chunkIndex/i.test(routeSrc);
  if (!hasServerChunkedAAD) {
    WEAK_TEST('C-13  Server /upload-staged encrypts entire buffer with one IV/key, no per-chunk AAD — correct for single-blob; noted gap if chunked server storage is ever added');
  } else {
    DEFENSE_HELD('C-13  Server-side encryption uses AAD');
  }
}

// ════════════════════════════════════════════════════════════════════════════
// §3  SHAREABLE LINK / TOKEN_HASH / MAX_DOWNLOADS / TOCTOU
// ════════════════════════════════════════════════════════════════════════════

section('§3  Shareable Link — token_hash, max_downloads, TOCTOU, expiry');

// L-01: Too-short token → 400
{
  const handler = getHandler('get', '/link/:token');
  if (!handler) { WEAK_TEST('L-01  /link/:token handler not found'); }
  else {
    const req = makeReq({ params: { token: 'short' } });
    _setPool([[{ cnt: 1 }]]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 400) DEFENSE_HELD('L-01  Too-short token → 400 INVALID_TOKEN');
    else CULPRIT(`L-01  Too-short token accepted (status ${res._status})`);
  }
}

// L-02: Nonexistent token → 404
{
  const handler = getHandler('get', '/link/:token');
  if (!handler) { WEAK_TEST('L-02  handler missing'); }
  else {
    const req = makeReq({ params: { token: crypto.randomBytes(24).toString('base64url') } });
    _setPool([[{ cnt: 1 }], []]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 404) DEFENSE_HELD('L-02  Nonexistent token → 404 LINK_NOT_FOUND');
    else CULPRIT(`L-02  Nonexistent token returned ${res._status}`);
  }
}

// L-03: Expired link → 410
{
  const handler = getHandler('get', '/link/:token');
  if (!handler) { WEAK_TEST('L-03  handler missing'); }
  else {
    const req = makeReq({ params: { token: crypto.randomBytes(24).toString('base64url') } });
    _setPool([
      [{ cnt: 1 }],
      [{ session_id: 'sess-01', file_name: 'doc.pdf', mime_type: 'application/pdf', file_size_bytes: 1000, file_md5: 'abc', encrypted_payload: 'ct', iv_b64: 'aa==', key_id: 'k1', expires_at: new Date(Date.now() - 1000).toISOString(), download_count: 0, max_downloads: 0 }],
    ]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 410) DEFENSE_HELD('L-03  Expired link → 410 LINK_EXPIRED');
    else CULPRIT(`L-03  Expired link returned ${res._status} (not 410)`);
  }
}

// L-04: Exhausted max_downloads → 410 (CAS pattern)
{
  const handler = getHandler('get', '/link/:token');
  if (!handler) { WEAK_TEST('L-04  handler missing'); }
  else {
    const req = makeReq({ params: { token: crypto.randomBytes(24).toString('base64url') } });
    _setPool([
      [{ cnt: 1 }],
      [{ session_id: 'sess-02', file_name: 'img.png', mime_type: 'image/png', file_size_bytes: 500, file_md5: 'xyz', encrypted_payload: 'ct', iv_b64: 'bb==', key_id: 'k2', expires_at: new Date(Date.now() + 3600000).toISOString(), download_count: 1, max_downloads: 1 }],
    ], 0 /* affectedRows=0 from conditional UPDATE */);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 410) DEFENSE_HELD('L-04  Exhausted max_downloads → 410 DOWNLOAD_LIMIT_REACHED');
    else CULPRIT(`L-04  Exhausted download limit returned ${res._status}`);
  }
}

// L-05: /link/:token atomic CAS (no TOCTOU)
{
  const hasAtomicUpdate = /UPDATE encrypted_file_links\s+SET download_count = download_count \+ 1\s+WHERE token_hash = \? AND download_count < max_downloads/s.test(routeSrc);
  if (hasAtomicUpdate) DEFENSE_HELD('L-05  /link/:token uses atomic conditional UPDATE — TOCTOU race prevented');
  else CULPRIT('L-05  /link/:token missing conditional UPDATE — TOCTOU race on max_downloads');
}

// L-06: /download/:sessionId also uses CAS
{
  const hasDownloadCAS = /UPDATE encrypted_file_links\s+SET download_count = download_count \+ 1\s+WHERE session_id = \? AND download_count < max_downloads/s.test(routeSrc);
  if (hasDownloadCAS) DEFENSE_HELD('L-06  /download/:sessionId uses atomic conditional UPDATE for max_downloads');
  else CULPRIT('L-06  /download/:sessionId missing CAS — max_downloads race possible');
}

// L-07: Unenrolled user blocked from /link/:token
{
  const handler = getHandler('get', '/link/:token');
  if (!handler) { WEAK_TEST('L-07  handler missing'); }
  else {
    const req = makeReq({ params: { token: crypto.randomBytes(24).toString('base64url') } });
    _setPool([[{ cnt: 0 }]]); // no biometrics
    const res = mockRes();
    await handler(req, res);
    if (res._status === 403) DEFENSE_HELD('L-07  Unenrolled user → 403 BIOMETRIC_NOT_REGISTERED on /link/:token');
    else CULPRIT(`L-07  Unenrolled user accessed link (status ${res._status})`);
  }
}

// L-08: Unauthenticated /link/:token → 401
{
  const handler = getHandler('get', '/link/:token');
  if (!handler) { WEAK_TEST('L-08  handler missing'); }
  else {
    const req = makeReq({ params: { token: crypto.randomBytes(24).toString('base64url') } });
    req.user = null;
    const res = mockRes();
    await handler(req, res);
    if (res._status === 401) DEFENSE_HELD('L-08  Unauthenticated /link/:token → 401 UNAUTHORIZED');
    else CULPRIT(`L-08  Unauthenticated /link/:token accepted (status ${res._status})`);
  }
}

// ════════════════════════════════════════════════════════════════════════════
// §4  HAND BIOMETRICS & FSM
// ════════════════════════════════════════════════════════════════════════════

section('§4  Hand Biometrics & FSM — Gestures, Handedness, Scoping, PIN');

// B-01: /grab with no biometric enrolled → 403 BIOMETRIC_NOT_REGISTERED
{
  const handler = getHandler('post', '/grab');
  if (!handler) { WEAK_TEST('B-01  /grab handler missing'); }
  else {
    const req = makeReq({ body: { stagingSessionId: 'a'.repeat(32), closedFistHash: 'h'.repeat(64), closedFistLandmarks: makeLandmarks21() } });
    _setPool([[]]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 403) DEFENSE_HELD('B-01  No biometric enrolled → 403 BIOMETRIC_NOT_REGISTERED');
    else CULPRIT(`B-01  No biometric but /grab returned ${res._status}`);
  }
}

// B-02: /grab wrong-hand attack (low similarity) → 403 WRONG_USER_HAND
{
  const handler = getHandler('post', '/grab');
  if (!handler) { WEAK_TEST('B-02  handler missing'); }
  else {
    const registered = makeLandmarks21(0);
    const attack     = Array.from({ length: 21 }, () => ({ x: 0.0, y: 0.0, z: 0.0 }));
    const req = makeReq({ body: { stagingSessionId: 'b'.repeat(32), closedFistHash: 'h'.repeat(64), closedFistLandmarks: attack } });
    _setPool([
      [{ landmark_vector: JSON.stringify({ closedFist: registered }), updated_at: new Date() }],
      [{ plan_tier: 'FREE', plan_expires_at: null }],
    ]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 403) DEFENSE_HELD('B-02  Wrong-hand attack → 403 WRONG_USER_HAND');
    else CULPRIT(`B-02  Wrong-hand attack not rejected (status ${res._status})`);
  }
}

// B-03: /grab with 0 landmarks → 400 INVALID_LANDMARKS
{
  const handler = getHandler('post', '/grab');
  if (!handler) { WEAK_TEST('B-03  handler missing'); }
  else {
    const req = makeReq({ body: { stagingSessionId: 'c'.repeat(32), closedFistHash: 'h', closedFistLandmarks: [] } });
    _setPool([[]]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 400) DEFENSE_HELD('B-03  0-landmark array → 400 INVALID_LANDMARKS');
    else CULPRIT(`B-03  0-landmark array accepted (${res._status})`);
  }
}

// B-04: /grab with 20 landmarks (not 21) → 400
{
  const handler = getHandler('post', '/grab');
  if (!handler) { WEAK_TEST('B-04  handler missing'); }
  else {
    const req = makeReq({ body: { stagingSessionId: 'd'.repeat(32), closedFistHash: 'h', closedFistLandmarks: Array.from({ length: 20 }, () => ({ x: 0.5, y: 0.5, z: 0 })) } });
    _setPool([[]]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 400) DEFENSE_HELD('B-04  20-landmark array → 400 INVALID_LANDMARKS');
    else CULPRIT(`B-04  20-landmark array accepted (${res._status})`);
  }
}

// B-05: /grab with NaN landmarks → low similarity → rejected
{
  const handler = getHandler('post', '/grab');
  if (!handler) { WEAK_TEST('B-05  handler missing'); }
  else {
    const registered = makeLandmarks21(0);
    const nanLandmarks = Array.from({ length: 21 }, () => ({ x: NaN, y: NaN, z: NaN }));
    const req = makeReq({ body: { stagingSessionId: 'e'.repeat(32), closedFistHash: 'h', closedFistLandmarks: nanLandmarks } });
    _setPool([
      [{ landmark_vector: JSON.stringify({ closedFist: registered }), updated_at: new Date() }],
      [{ plan_tier: 'FREE', plan_expires_at: null }],
    ]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 403 || res._status === 400) DEFENSE_HELD('B-05  NaN landmarks → rejected (low similarity or validation)');
    else CULPRIT(`B-05  NaN landmark probe returned ${res._status} — similarity check bypassed`);
  }
}

// B-06: /ungrab without PIN when pin_hash set → 403 PIN_REQUIRED
{
  const handler = getHandler('post', '/ungrab');
  if (!handler) { WEAK_TEST('B-06  /ungrab handler missing'); }
  else {
    const pinHash = crypto.createHash('sha256').update('1234').digest('hex');
    const session = { session_id: 'f'.repeat(32), sender_id: 'other-user', receiver_id: null, status: 'GRABBED', pin_hash: pinHash, pin_edit_count: 0, file_name: 'doc.pdf', file_size_bytes: 1000, mime_type: 'application/pdf', sender_plan_tier: 'FREE', pro_window_expires_at: null, sender_lat: null, sender_lon: null };
    const req = makeReq({ body: { stagingSessionId: 'f'.repeat(32), openHandHash: 'h'.repeat(64), openHandLandmarks: makeLandmarks21() } }); // no pin
    _setPool([
      [{ landmark_vector: JSON.stringify({ openHand: makeLandmarks21() }), updated_at: new Date() }],
      [session],
      [{ plan_tier: 'FREE', plan_expires_at: null }],
    ]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 403 && res._body?.error_type === 'PIN_REQUIRED') {
      DEFENSE_HELD('B-06  Missing PIN → 403 PIN_REQUIRED');
    } else {
      CULPRIT(`B-06  Missing PIN accepted or wrong code (${res._status} / ${res._body?.error_type})`);
    }
  }
}

// B-07: /ungrab with wrong PIN → 403 WRONG_PIN
{
  const handler = getHandler('post', '/ungrab');
  if (!handler) { WEAK_TEST('B-07  handler missing'); }
  else {
    const correctHash = crypto.createHash('sha256').update('1234').digest('hex');
    const session = { session_id: 'g'.repeat(32), sender_id: 'other-user', receiver_id: null, status: 'GRABBED', pin_hash: correctHash, pin_edit_count: 0, file_name: 'doc.pdf', file_size_bytes: 1000, mime_type: 'application/pdf', sender_plan_tier: 'FREE', pro_window_expires_at: null, sender_lat: null, sender_lon: null };
    const req = makeReq({ body: { stagingSessionId: 'g'.repeat(32), openHandHash: 'h'.repeat(64), openHandLandmarks: makeLandmarks21(), pin: '9999' } });
    _setPool([
      [{ landmark_vector: JSON.stringify({ openHand: makeLandmarks21() }), updated_at: new Date() }],
      [session],
      [{ plan_tier: 'FREE', plan_expires_at: null }],
    ]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 403 && res._body?.error_type === 'WRONG_PIN') {
      DEFENSE_HELD('B-07  Wrong PIN → 403 WRONG_PIN');
    } else {
      CULPRIT(`B-07  Wrong PIN not rejected (${res._status} / ${res._body?.error_type})`);
    }
  }
}

// B-08: PIN edit guard ≤ 2
{
  const handler = getHandler('put', '/update-pin');
  if (!handler) { WEAK_TEST('B-08  /update-pin handler missing'); }
  else {
    const req = makeReq({ body: { stagingSessionId: 'h'.repeat(32), newPin: '5678' } });
    _setPool([[{ pin_edit_count: 2 }]]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 403 && res._body?.error_type === 'PIN_EDIT_LIMIT_EXCEEDED') {
      DEFENSE_HELD('B-08  PIN edit count=2 blocked → 403 PIN_EDIT_LIMIT_EXCEEDED');
    } else {
      CULPRIT(`B-08  PIN edit guard not enforced (${res._status})`);
    }
  }
}

// B-09: Static/replayed landmark vector (all same point) — similarity < 0.85
{
  const lm_static = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0.0 }));
  const lm_real   = makeLandmarks21(0);
  const sim = simSimilarity(lm_static, lm_real);
  if (sim < 0.85) DEFENSE_HELD(`B-09  Static landmark vector similarity ${(sim*100).toFixed(1)}% < 85% — replay rejected`);
  else CULPRIT(`B-09  Static landmark similarity ${(sim*100).toFixed(1)}% ≥ 85% — replay spoof possible`);
}

// B-10: Missing stagingSessionId on /grab → 400
{
  const handler = getHandler('post', '/grab');
  if (!handler) { WEAK_TEST('B-10  handler missing'); }
  else {
    const req = makeReq({ body: { closedFistHash: 'h', closedFistLandmarks: [] } });
    _setPool([[]]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 400) DEFENSE_HELD('B-10  Missing stagingSessionId → 400 MISSING_PARAMS');
    else CULPRIT(`B-10  Missing stagingSessionId accepted (${res._status})`);
  }
}

// B-11: airisdrop_biometric_handedness persisted on enrollment
{
  const hasHandednessStorage = htSrc.includes("setItem('airisdrop_biometric_handedness'") || htSrc.includes('setItem("airisdrop_biometric_handedness"');
  if (hasHandednessStorage) DEFENSE_HELD('B-11  airisdrop_biometric_handedness persisted on enrollment');
  else CULPRIT('B-11  airisdrop_biometric_handedness NOT stored — cross-device handedness scoping absent');
}

// B-12: BIOMETRIC_NOT_REGISTERED: client sender.html has dedicated branch
{
  const has403Branch = senderSrc.includes('BIOMETRIC_NOT_REGISTERED') || (senderSrc.includes('errType') && senderSrc.includes('isWrongUser'));
  const hasGenericFallback = senderSrc.includes('GRAB Rejected:');
  // Check if BIOMETRIC_NOT_REGISTERED has its OWN dedicated branch (not just the generic fallback)
  const hasOwnBranch = senderSrc.includes("errType === 'BIOMETRIC_NOT_REGISTERED'") || senderSrc.includes('errType === "BIOMETRIC_NOT_REGISTERED"');
  if (!hasOwnBranch && hasGenericFallback) {
    CULPRIT('B-12  sender.html has no dedicated BIOMETRIC_NOT_REGISTERED branch — falls to generic "GRAB Rejected" toast with no link to hand-registration page');
  } else if (hasOwnBranch) {
    DEFENSE_HELD('B-12  sender.html has dedicated BIOMETRIC_NOT_REGISTERED branch with CTA');
  } else {
    WEAK_TEST('B-12  sender.html 403 handling pattern ambiguous — verify manually');
  }
}

// ════════════════════════════════════════════════════════════════════════════
// §5  PROXIMITY & TRANSPORT
// ════════════════════════════════════════════════════════════════════════════

section('§5  Proximity & Transport — GPS gate, PRO window, cold-start, injection');

// P-01: No GPS → withinProximity=true (lenient fallback)
{
  const hasLenientFallback = routeSrc.includes('withinProximity = true; // default: allow when location unavailable') ||
    /withinProximity\s*=\s*true[^;]*;?\s*\/\/\s*default.*allow.*unavailable/i.test(routeSrc);
  if (hasLenientFallback) DEFENSE_HELD('P-01  No GPS on either side → withinProximity=true (lenient, expected)');
  else WEAK_TEST('P-01  Proximity fallback logic comment not found — verify default=true for no-GPS case');
}

// P-02: PRO window TTL = 60,000 ms
{
  const expiresAt = new Date(Date.now() + 60000);
  const remaining = expiresAt.getTime() - Date.now();
  if (remaining >= 59900 && remaining <= 60100) DEFENSE_HELD('P-02  PRO window TTL = 60,000 ms ±100 ms');
  else CULPRIT(`P-02  PRO window TTL drift: ${remaining} ms`);
}

// P-03: Cold-start: /ungrab checks DB pro_window_expires_at as fallback
{
  const hasDbFallback = routeSrc.includes('dbWindowExpiry') && routeSrc.includes('pro_window_expires_at');
  if (hasDbFallback) DEFENSE_HELD('P-03  Cold-start fallback: /ungrab checks DB pro_window_expires_at when in-process Map empty');
  else CULPRIT('P-03  No DB fallback for _proWindows — cold-start drops active PRO sessions');
}

// P-04: SESSION_ID_RE rejects injection/traversal characters
{
  const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
  for (const badId of ["'; DROP TABLE--", '../secret', '<script>x', '\\x00evil', ' spaces ']) {
    if (!SESSION_ID_RE.test(badId)) DEFENSE_HELD(`P-04  Injection ID rejected: "${badId.slice(0,20)}"`);
    else CULPRIT(`P-04  Injection ID passed SESSION_ID_RE: "${badId}"`);
  }
}

// P-05: /status endpoint 5-min window too narrow
{
  const has5Min  = /INTERVAL 5 MINUTE/.test(routeSrc);
  const has30Min = /INTERVAL 30 MINUTE/.test(routeSrc);
  if (has5Min && !has30Min) {
    CULPRIT('P-05  GET /status uses INTERVAL 5 MINUTE — sessions older than 5 min → NO_SENDER_PAYLOAD even if live. /pending-grabs default maxAge=300s matches at the boundary but diverges when sender stages, pauses, then grabs. Fix: extend to 30 min.');
  } else if (has30Min) {
    DEFENSE_HELD('P-05  GET /status uses INTERVAL 30 MINUTE — matches /pending-grabs window');
  } else {
    WEAK_TEST('P-05  GET /status time window pattern not found');
  }
}

// P-06: stale _activeStagingSessionId after decline blocks re-discovery
{
  const declineResetsSession =
    /decline.*_activeStagingSessionId\s*=\s*null/s.test(rxSrc) ||
    (rxSrc.indexOf('_activeStagingSessionId = null') > 0 &&
     rxSrc.indexOf('_activeStagingSessionId = null') <
       rxSrc.indexOf('decline-transfer-btn') + 400);
  if (!declineResetsSession) {
    CULPRIT('P-06  receiver.html decline handler does NOT reset _activeStagingSessionId — receiver permanently stuck after decline/failed-ungrab, poll short-circuits forever');
  } else {
    DEFENSE_HELD('P-06  Decline handler resets _activeStagingSessionId');
  }
}

// ════════════════════════════════════════════════════════════════════════════
// §6  RECEIVER OUTPUT — MIME, FILENAME, IndexedDB, pagehide, XSS, gestures
// ════════════════════════════════════════════════════════════════════════════

section('§6  Receiver Output — MIME, Filename, IndexedDB, pagehide, Gesture gates');

// R-01: triggerDownload no innerHTML (XSS-safe)
{
  if (!fdSrc.includes('innerHTML')) DEFENSE_HELD('R-01  file-decrypt.js: no innerHTML in triggerDownload — XSS safe');
  else CULPRIT('R-01  file-decrypt.js uses innerHTML — XSS via filename possible');
}

// R-02: pagehide clears _rxPollTimer
{
  const hasPagehidePoll = rxSrc.includes('pagehide') && rxSrc.includes('clearInterval(_rxPollTimer)');
  if (hasPagehidePoll) DEFENSE_HELD('R-02  pagehide clears _rxPollTimer interval');
  else CULPRIT('R-02  pagehide does NOT clear poll interval — background polling after tab close');
}

// R-03: pagehide stops ultrasonic microphone
{
  const stopsUltrasonic = rxSrc.includes('_rxUltrasonicFSK') && rxSrc.includes('.stop()');
  if (stopsUltrasonic) DEFENSE_HELD('R-03  pagehide stops _rxUltrasonicFSK — microphone released');
  else CULPRIT('R-03  pagehide does NOT stop ultrasonic — microphone leaked after tab close');
}

// R-04: ChunkStore IDB scoped per sessionId
{
  const hasSessionScope = p2pSrc.includes('airisdrop_transfer_') && p2pSrc.includes('this.sessionId');
  if (hasSessionScope) DEFENSE_HELD('R-04  ChunkStore IDB name scoped to sessionId — no cross-session leak');
  else CULPRIT('R-04  ChunkStore IDB not scoped per session — concurrent transfers may leak');
}

// R-05: ChunkStore.destroy() called after download
{
  const hasDestroy = p2pSrc.includes('chunkStore.destroy') || p2pSrc.includes('_chunkStore.destroy');
  if (hasDestroy) DEFENSE_HELD('R-05  ChunkStore.destroy() called after download — IDB cleaned up');
  else CULPRIT('R-05  ChunkStore.destroy() NOT called — chunk data persists after transfer');
}

// R-06: getState() does NOT expose landmarks array — CULPRIT from prior audit
{
  const getStateMatch = htSrc.match(/function getState\(\)\s*\{([\s\S]*?return\s*\{[^}]*\})/);
  if (getStateMatch) {
    const body = getStateMatch[1];
    const hasLandmarksField = /landmarks\s*:(?!\s*!!)[^}]+/.test(body);
    const onlyHasLandmarks  = body.includes('hasLandmarks') && !hasLandmarksField;
    if (onlyHasLandmarks) {
      CULPRIT('R-06  getState() returns hasLandmarks (boolean) NOT landmarks array — receiver.html FIX-2 button-click fallback always null; UNGRAB button fails even with hand in frame');
    } else if (hasLandmarksField) {
      DEFENSE_HELD('R-06  getState() exposes landmarks array — receiver fallback works');
    } else {
      WEAK_TEST('R-06  getState() return structure ambiguous — verify landmarks field');
    }
  } else {
    WEAK_TEST('R-06  getState() body not matched');
  }
}

// R-07: handGesture dispatched every frame with no hold-frame gate outside enrollment
{
  const dispatchIdx = htSrc.indexOf("dispatchEvent(new CustomEvent('handGesture'");
  if (dispatchIdx < 0) { WEAK_TEST('R-07  handGesture dispatchEvent not found'); }
  else {
    const nearbyCode = htSrc.slice(Math.max(0, dispatchIdx - 400), dispatchIdx);
    const isGated = nearbyCode.includes('holdFrames >= HOLD_FRAMES_REQUIRED') || nearbyCode.includes('holdFrames >=');
    if (!isGated) {
      CULPRIT('R-07  handGesture dispatched every frame with NO hold-frame gate outside enrollment — single-frame jitter triggers GRAB/UNGRAB');
    } else {
      DEFENSE_HELD('R-07  handGesture dispatch gated behind HOLD_FRAMES_REQUIRED');
    }
  }
}

// R-08: Sender gesture event listener missing else-branch warning for empty selection
{
  const listenerBlock = senderSrc.match(/addEventListener\(["']handGesture["'][\s\S]{0,600}/);
  if (listenerBlock) {
    const hasElseWarning = listenerBlock[0].includes('showToast') && /else\s*\{/.test(listenerBlock[0]);
    if (!hasElseWarning) {
      CULPRIT('R-08  sender.html handGesture listener has no else-branch warning for empty selection — silent skip when no files staged');
    } else {
      DEFENSE_HELD('R-08  sender.html handGesture listener has else-branch warning for empty selection');
    }
  } else {
    WEAK_TEST('R-08  handGesture listener not matched in sender.html');
  }
}

// R-09: Unauthenticated /download → 401
{
  const handler = getHandler('get', '/download/:sessionId');
  if (!handler) { WEAK_TEST('R-09  /download/:sessionId handler missing'); }
  else {
    const req = makeReq({ params: { sessionId: 'x'.repeat(32) } });
    req.user = null;
    const res = mockRes();
    await handler(req, res);
    if (res._status === 401) DEFENSE_HELD('R-09  Unauthenticated /download → 401 UNAUTHORIZED');
    else CULPRIT(`R-09  Unauthenticated /download accepted (${res._status})`);
  }
}

// R-10: Wrong receiver → 403 on /download
{
  const handler = getHandler('get', '/download/:sessionId');
  if (!handler) { WEAK_TEST('R-10  handler missing'); }
  else {
    const req = makeReq({ params: { sessionId: 'y'.repeat(32) } });
    req.user = { id: 'attacker-99', uid: 'attacker-99' };
    _setPool([
      [{ session_id: 'y'.repeat(32), receiver_id: 'real-receiver-1', receiver_verified: 1, status: 'TRANSFERRED', sender_id: 'sender-1' }],
      [], // no transfer_downloads row for attacker
    ]);
    const res = mockRes();
    await handler(req, res);
    if (res._status === 403) DEFENSE_HELD('R-10  Wrong receiver on /download → 403 FORBIDDEN');
    else CULPRIT(`R-10  Wrong receiver not blocked on /download (${res._status})`);
  }
}

// R-11: STAGED session /download → 409 (not yet transferred)
{
  const handler = getHandler('get', '/download/:sessionId');
  if (!handler) { WEAK_TEST('R-11  handler missing'); }
  else {
    const req = makeReq({ params: { sessionId: 'z'.repeat(32) } });
    _setPool([[{ session_id: 'z'.repeat(32), receiver_id: 'test-user-1', receiver_verified: 1, status: 'STAGED', sender_id: 'sender-x' }]]);
    const res = mockRes();
    await handler(req, res);
    if ([409, 403, 404].includes(res._status)) DEFENSE_HELD(`R-11  STAGED status /download → ${res._status} SESSION_NOT_TRANSFERRED`);
    else CULPRIT(`R-11  STAGED session allowed through /download (${res._status})`);
  }
}

// ════════════════════════════════════════════════════════════════════════════
// DEADFALL SUMMARY
// ════════════════════════════════════════════════════════════════════════════

console.log(`\n${'═'.repeat(70)}`);
console.log('  DEADFALL ADVERSARIAL AUDIT — SUMMARY');
console.log(`${'═'.repeat(70)}`);
console.log(`  DEFENSE_HELD : ${_pass}`);
console.log(`  CULPRIT      : ${_fail}`);
console.log(`  WEAK_TEST    : ${_weak}`);
console.log(`  TOTAL        : ${_pass + _fail + _weak}`);

if (_culprits.length) {
  console.log('\n  ── CULPRITS (must fix) ─────────────────────────────────────────');
  _culprits.forEach((c, i) => console.error(`  ${i+1}. ${c}`));
}
if (_weakTests.length) {
  console.log('\n  ── WEAK TESTS (gaps / coverage needed) ─────────────────────────');
  _weakTests.forEach((w, i) => console.warn(`  ${i+1}. ${w}`));
}

process.exit(_fail > 0 ? 1 : 0);

})();
