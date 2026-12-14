/**
 * server/tests/audit_matrix_smoke.test.cjs
 *
 * Boundary / state-transition / property / fuzz spot checks that mirror the
 * exact production constants and pure logic used across AirIsDrop routes:
 *
 *   - SESSION_ID_RE (/upload-staged authority check)
 *   - PIN pattern + pin_edit_count state machine (PUT /update-pin)
 *   - calculateLandmarkSimilarity invariants (symmetry / identity / range)
 *   - Haversine gate boundaries (identical, ~10 m, antipodal) + fuzz finiteness
 *   - Pro-window secondsLeft clamp + snrDb clamp (socketSignaling.js)
 *   - Denylist double-extension + null-byte + MIME spot checks (Phase 1 logic)
 *
 * Run:  node server/tests/audit_matrix_smoke.test.cjs
 *
 * Design: pure Node.js, no DB/Redis/network. Inline mirrors of production
 * logic only — never secrets or .env values.
 */

'use strict';

// ── Minimal assert framework ─────────────────────────────────────────────────
let _passed = 0, _failed = 0;
function assert(cond, label) {
  if (cond) { console.log(`  ✅  ${label}`); _passed++; }
  else      { console.error(`  ❌  ${label}`); _failed++; }
}
function assertEqual(a, b, label) {
  assert(a === b, `${label} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
}
function section(name) { console.log(`\n── ${name} ──`); }

// ═════════════════════════════════════════════════════════════════════════════
// Production mirrors (keep in sync with transferRoutes.js / socketSignaling.js)
// ═════════════════════════════════════════════════════════════════════════════
const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;                 // /upload-staged
const PIN_RE         = /^[0-9]{4,8}$/;                          // /update-pin
const MAX_PIN_EDITS  = 2;                                       // PRD §3.3
const PROXIMITY_METRES = 10;                                   // /pending-grabs
const SNR_MIN = 0, SNR_MAX = 100;                              // receiver_snr_update
const PRO_SECONDS_MAX = 60;                                    // pro_window_tick

// calculateLandmarkSimilarity mirror (userBiometricRoutes.js / transferRoutes.js)
function similarity(current, registered) {
  if (!current || !registered || current.length !== registered.length) return 0;
  let totalDistance = 0;
  for (let i = 0; i < current.length; i++) {
    const c = current[i], r = registered[i];
    if (!c || !r) continue;
    const cx = Array.isArray(c) ? c[0] : c.x, cy = Array.isArray(c) ? c[1] : c.y, cz = Array.isArray(c) ? c[2] : c.z;
    const rx = Array.isArray(r) ? r[0] : r.x, ry = Array.isArray(r) ? r[1] : r.y, rz = Array.isArray(r) ? r[2] : r.z;
    totalDistance += Math.sqrt((cx-rx)**2 + (cy-ry)**2 + (cz-rz)**2);
  }
  const avgDistance = totalDistance / current.length;
  const maxAvgDistance = Math.sqrt(3);
  return Math.max(0, 1 - (avgDistance / maxAvgDistance));
}

// Haversine mirror (transferRoutes.js /pending-grabs)
function haversineMetres(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const φ1 = lat1 * Math.PI/180, φ2 = lat2 * Math.PI/180;
  const Δφ = (lat2-lat1) * Math.PI/180, Δλ = (lon2-lon1) * Math.PI/180;
  const a = Math.sin(Δφ/2)**2 + Math.cos(φ1)*Math.cos(φ2)*Math.sin(Δλ/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

// sanitizeFilename + denylist mirrors (Phase-1 hardened subset)
const BLOCKED_EXT_SET = new Set(['exe','bat','sh','cmd','ps1','php','phtml','phar','svg','html','htm','wasm','htaccess','xml','jar','lnk','docm','mdb']);
const BLOCKED_MIME_PREFIXES = ['application/x-msdownload','text/html','image/svg+xml','application/wasm','application/x-phar','application/x-httpd-cgi','application/xhtml+xml'];
function sanitizeFilename(raw) {
  if (!raw || typeof raw !== 'string') return 'upload';
  let name = raw;
  try { name = decodeURIComponent(name); } catch (_) {}
  name = name.replace(/\x00/g, '');
  name = name.split(/[/\\]/).pop() || '';
  name = name.replace(/\.{2,}/g, '.');
  return name.trim() || 'upload';
}
function isDangerousFile(filename, mimeType) {
  const base = sanitizeFilename(filename);
  if (base.includes('.')) {
    const segs = base.split('.');
    for (let i = 1; i < segs.length; i++) {
      const s = segs[i].toLowerCase().trim();
      if (s && BLOCKED_EXT_SET.has(s)) return { blocked: true };
    }
  }
  const mt = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (mt && BLOCKED_MIME_PREFIXES.some(p => mt === p || mt.startsWith(p + '/'))) return { blocked: true };
  return { blocked: false };
}

// ── Deterministic PRNG for reproducible fuzz ─────────────────────────────────
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(0xA11D5);

(async () => {

// ═══ (1) SESSION ID boundary / equivalence classes ═══════════════════════════
section('(1) SESSION_ID_RE — boundary & equivalence classes');

// Boundary lengths: exactly 8 and exactly 64 accepted
assert(SESSION_ID_RE.test('sess1234'), '8-char session id accepted (lower boundary)');
assert(SESSION_ID_RE.test('a'.repeat(64)), '64-char session id accepted (upper boundary)');
// Off-boundaries: 7 and 65 rejected
assert(!SESSION_ID_RE.test('a'.repeat(7)), '7-char id rejected (just below lower boundary)');
assert(!SESSION_ID_RE.test('a'.repeat(65)), '65-char id rejected (just above upper boundary)');
// Equivalence classes: uppercase, digits, dash, underscore accepted
assert(SESSION_ID_RE.test('AbC-123_Xy'), 'mixed-case/dash/underscore/digits accepted');
// Hostile classes rejected
for (const bad of ['../../etc/passwd', 'sess\x00id', 'sess id with space', 'sess"id', 'sess?id=1', 'sess;DROP', '<script>', '%2e%2e%2f', 'ses(s)', 'sess\nid']) {
  assert(!SESSION_ID_RE.test(bad), `hostile id rejected: ${JSON.stringify(bad)}`);
}
// Fuzz: 2,000 random strings — accepted iff composed solely of allowed chars and within length bounds
let fuzzPass = true;
for (let i = 0; i < 2000; i++) {
  const len = Math.floor(rand() * 80);
  let s = '';
  for (let j = 0; j < len; j++) {
    const cp = 1 + Math.floor(rand() * 126); // printable + control-ish mix
    s += String.fromCharCode(cp);
  }
  const charsOk = /^[A-Za-z0-9_-]*$/.test(s);
  const expected = charsOk && s.length >= 8 && s.length <= 64;
  if (SESSION_ID_RE.test(s) !== expected) { fuzzPass = false; break; }
}
assert(fuzzPass, 'fuzz(2000): SESSION_ID_RE decision matches chars+length oracle');

// ═══ (2) PIN pattern + edit-count state machine ═══════════════════════════════
section('(2) PIN pattern & ≤2-edit state transition table');

// Boundary lengths: 4 accepted, 3 rejected, 8 accepted, 9 rejected
assert(PIN_RE.test('0000'), '4-digit PIN accepted (lower boundary)');
assert(!PIN_RE.test('123'), '3-digit PIN rejected');
assert(PIN_RE.test('12345678'), '8-digit PIN accepted (upper boundary)');
assert(!PIN_RE.test('123456789'), '9-digit PIN rejected');
// Equivalence classes
for (const bad of ['abcd', '12 34', '12-34', '1234\n', '', '١٢٣٤']) {
  assert(!PIN_RE.test(bad), `non-4-8-digit PIN rejected: ${JSON.stringify(bad)}`);
}

// State-transition table: (count, attempt, superUser) → allowed?
function pinTransitionAllowed(count, isSuper) {
  return isSuper === true || count < MAX_PIN_EDITS;
}
const states = [
  // count, super, expectedAllowed
  [0, false, true], [1, false, true], [2, false, false], [5, false, false],
  [0, true,  true], [2, true,  true], [99, true, true],
];
states.forEach(([c, su, exp]) => {
  assert(pinTransitionAllowed(c, su) === exp,
    `state table: count=${c} super=${su} → allowed=${exp}`);
});
// Boundary value analysis: count exactly MAX-1 allowed, MAX rejected
assert(pinTransitionAllowed(MAX_PIN_EDITS - 1, false) === true, 'BVA: count = MAX-1 allowed');
assert(pinTransitionAllowed(MAX_PIN_EDITS,     false) === false, 'BVA: count = MAX rejected');

// ═══ (3) Similarity invariants (property-based) ═══════════════════════════════
section('(3) Landmark similarity — property-based invariants');

function mkLandmarks(f) { return Array.from({ length: 21 }, (_, i) => ({ x: f(i).x, y: f(i).y, z: f(i).z })); }
const handA = mkLandmarks(i => ({ x: (i % 5) * 0.1, y: 0.9 - Math.floor(i / 5) * 0.1, z: 0 }));
const handB = mkLandmarks(i => ({ x: 0.5 + ((i % 3) - 1) * 0.2, y: 0.5 + ((i % 7) - 3) * 0.05, z: 0.05 * (i % 4) }));

// Identity: s(A,A) === 1
assertEqual(similarity(handA, handA), 1, 'property: identity similarity == 1');
// Symmetry over 500 random perturbations
let symOk = true;
for (let t = 0; t < 500; t++) {
  const jitter = mkLandmarks(() => ({ x: rand(), y: rand(), z: rand() }));
  const lhs = similarity(jitter, handB), rhs = similarity(handB, jitter);
  if (Math.abs(lhs - rhs) > 1e-12) { symOk = false; break; }
}
assert(symOk, 'property(500): symmetry s(a,b) == s(b,a)');
// Range: 0 <= s <= 1 across 500 random pairs
let rangeOk = true;
for (let t = 0; t < 500; t++) {
  const a = mkLandmarks(() => ({ x: rand()*2-1, y: rand()*2-1, z: rand()*2-1 }));
  const b = mkLandmarks(() => ({ x: rand()*2-1, y: rand()*2-1, z: rand()*2-1 }));
  const s = similarity(a, b);
  if (!(s >= 0 && s <= 1)) { rangeOk = false; break; }
}
assert(rangeOk, 'property(500): 0 <= similarity <= 1 for random pairs');
// Metamorphic: small uniform displacement barely reduces similarity; full swap collapses toward 0
const tinyJitter = handA.map(p => ({ x: p.x + 1e-4, y: p.y + 1e-4, z: p.z + 1e-4 }));
assert(similarity(tinyJitter, handA) > 0.99, 'metamorphic: ε-perturbation keeps similarity ≈ 1');
const far = mkLandmarks(() => ({ x: 0, y: 0, z: 1 }));
assert(similarity(far, handA) < similarity(tinyJitter, handA), 'metamorphic: distant landmarks score strictly lower');
// Null / mismatched-length robustness (no crash, returns 0)
assertEqual(similarity(null, handA), 0, 'robustness: null input returns 0');
assertEqual(similarity(handA.slice(0, 10), handA), 0, 'robustness: length mismatch returns 0');
// Enrollment conflict threshold ordering: duplicate-guard (0.985) strictly tighter than grab/ungrab gate (0.85)
const conflictTh = 0.985, grabTh = 0.85;
assert(conflictTh > grabTh, 'ordering: enrollment conflict threshold (0.985) > transfer gate (0.85)');
assert(similarity(handA, handA) >= conflictTh, 'identical hand satisfies enrollment-conflict threshold');
assert(similarity(handA, handB) <= 1 && similarity(handA, handB) >= 0, 'distinct hands produce in-range score');

// ═══ (4) Haversine proximity gate — boundaries + fuzz ═════════════════════════
section('(4) Haversine 10 m gate — boundary, antipodal, fuzz');

const LAT0 = 12.9716, LON0 = 77.5946; // arbitrary origin
// Identity distance ≈ 0
assert(Math.abs(haversineMetres(LAT0, LON0, LAT0, LON0)) < 1e-9, 'boundary: identical coordinates → 0 m');
// Boundary sample: ~9.5 m north of origin — strictly inside the 10 m gate
const dTen = haversineMetres(LAT0, LON0, LAT0 + 9.5 / 111320, LON0);
assert(dTen > 9 && dTen <= 10, `boundary: ~9.5 m displacement measured ${dTen.toFixed(2)} m (9–10 band)`);
// Gate booleans at the boundary: inside sample passes, just-outside sample fails
assert(dTen <= PROXIMITY_METRES, 'gate: measured distance ≤ 10 m passes');
const dJustOutside = haversineMetres(LAT0, LON0, LAT0 + 10.5 / 111320, LON0);
assert(dJustOutside > 9 && dJustOutside < 12, `boundary: ~10.5 m displacement measured ${dJustOutside.toFixed(2)} m`);
assert(dJustOutside > PROXIMITY_METRES, 'gate: ~10.5 m displacement fails (just outside)');
assert(haversineMetres(LAT0, LON0, LAT0 + 0.001, LON0) > PROXIMITY_METRES, 'gate: ~111 m displacement fails');
// Antipodal ≈ πR (semicircumference)
const anti = haversineMetres(LAT0, LON0, -LAT0, LON0 + 180);
assert(Math.abs(anti - Math.PI * 6371000) < 1000, `antipodal ≈ πR (${Math.round(anti)} m)`);
// Fuzz: 2,000 random coordinate pairs — finite, non-negative, ≤ πR + ε
let havOk = true;
for (let t = 0; t < 2000; t++) {
  const lat1 = rand()*180-90, lon1 = rand()*360-180;
  const lat2 = rand()*180-90, lon2 = rand()*360-180;
  const d = haversineMetres(lat1, lon1, lat2, lon2);
  if (!isFinite(d) || d < 0 || d > Math.PI * 6371000 * 1.001) { havOk = false; break; }
}
assert(havOk, 'fuzz(2000): distances finite, ≥0, ≤ πR (+ε)');
// locationAvailable flag semantics mirror (no silent GPS-bypass)
function gateFlags(sLat, sLon, rLat, rLon) {
  const locationAvailable = sLat !== null && sLon !== null && rLat !== null && rLon !== null;
  let withinProximity = true, distanceMetres = null;
  if (locationAvailable) {
    distanceMetres = haversineMetres(rLat, rLon, sLat, sLon);
    withinProximity = distanceMetres <= PROXIMITY_METRES;
  }
  return { locationAvailable, withinProximity, distanceMetres };
}
const withGps      = gateFlags(LAT0 + 9.5 / 111320, LON0, LAT0, LON0);
const noSenderGps  = gateFlags(null, null, LAT0, LON0);
const noReceiverGps = gateFlags(LAT0, LON0, null, null);
assert(withGps.locationAvailable === true && withGps.withinProximity === true, 'gate: both-GPS @10 m → available & within');
assert(noSenderGps.locationAvailable === false && noSenderGps.withinProximity === true, 'gate: missing sender GPS → available=false (unverified, not silently confirmed)');
assert(noReceiverGps.locationAvailable === false && noReceiverGps.distanceMetres === null, 'gate: missing receiver GPS → available=false, distance null');

// ═══ (5) Socket clamp logic — pro_window_tick & receiver_snr_update ══════════
section('(5) Socket telemetry clamps — boundary & adversarial');

function clampProSeconds(raw) {
  // Route behavior mirror: non-numeric/NaN secondsLeft is defensive-coerced to 0
  // so a hostile tick can never leak an unclamped or NaN value into the UI.
  const n = Number.isFinite(raw) ? raw : 0;
  return Math.max(-1, Math.min(PRO_SECONDS_MAX, n));
}
function clampSnr(raw) { return Math.max(SNR_MIN, Math.min(SNR_MAX, raw)); }
// Boundary values around both clamp edges (NaN now maps to 0, matching route)
[[ -5, -1 ], [ -1, -1 ], [ 0, 0 ], [ 60, 60 ], [ 61, 60 ], [ 1e9, 60 ], [ NaN, 0 ]].forEach(([inp, exp]) => {
  assertEqual(clampProSeconds(inp), exp, `pro clamp: ${String(inp)} → ${exp}`);
});
// NaN never yields >60 nor NaN
const nanClamped = clampProSeconds(NaN);
assert(Number.isFinite(nanClamped) && nanClamped <= PRO_SECONDS_MAX, 'pro clamp: NaN coerced to finite ≤ 60 (no leak)');
// SNR clamp edges + adversarial payload
[[ -50, 0 ], [ 0, 0 ], [ 100, 100 ], [ 250, 100 ], [ 12.5, 12.5 ]].forEach(([inp, exp]) => {
  assertEqual(clampSnr(inp), exp, `snr clamp: ${inp} → ${exp}`);
});

// ═══ (6) Denylist spot checks — double-extension, null-byte, MIME ═════════════
section('(6) File denylist — boundary/adversarial samples');

for (const f of ['exploit.php.jpg', 'shell.phtml.pdf', 'icon.svg.png', 'page.html.jpeg', 'db.mdb.bin']) {
  assert(isDangerousFile(f, '').blocked === true, `double-extension blocked: ${f}`);
}
assert(isDangerousFile('shell.php\x00.jpg', '').blocked === true, 'null-byte embedded extension blocked');
assert(isDangerousFile('shell.php%00.jpg', '').blocked === true, 'percent-encoded null variant blocked');
for (const safe of ['photo.jpg', 'report.pdf', 'video.mp4', 'data.json']) {
  assert(isDangerousFile(safe, '').blocked === false, `safe file allowed: ${safe}`);
}
for (const m of ['text/html', 'image/svg+xml', 'application/wasm', 'application/x-phar', 'text/html; charset=utf-8']) {
  assert(isDangerousFile('blob.bin', m).blocked === true, `blocked MIME: ${m}`);
}
for (const m of ['image/jpeg', 'application/pdf', 'text/plain']) {
  assert(isDangerousFile('blob.bin', m).blocked === false, `allowed MIME: ${m}`);
}
// sanitizeFilename adversarial output safety
const trav = sanitizeFilename('../../etc/passwd');
assert(!trav.includes('/') && !trav.includes('..'), `traversal collapsed to basename (${trav})`);
assert(!sanitizeFilename('f\x00.txt').includes('\x00'), 'null byte stripped from sanitized output');
assertEqual(sanitizeFilename(null), 'upload', 'sanitize: null → upload fallback');

})().catch(e => {
  console.error('[FATAL] audit matrix smoke runner:', e.message);
  process.exitCode = 1;
});

// ── Summary ──────────────────────────────────────────────────────────────────
setTimeout(() => {
  const total = _passed + _failed;
  console.log(`\n════════════════════════════════════════════════`);
  console.log(`  Audit Matrix Smoke — ${_passed}/${total} passed`);
  if (_failed > 0) { console.error(`  ${_failed} FAILED`); process.exitCode = 1; }
  else console.log('  All matrix smoke checks passed ✅');
  console.log(`════════════════════════════════════════════════`);
}, 3000);
