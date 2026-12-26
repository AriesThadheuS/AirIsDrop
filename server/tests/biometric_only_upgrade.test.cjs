'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const telemetry = require('../services/biometricTelemetry');
const { LivenessDetector } = require('../middleware/biometricLiveness');
const { normalizeHandLandmarks } = require('../utils/hand-normalization');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

function makeHandLandmarks(offsetX = 0, offsetY = 0, scale = 1, jitter = 0) {
  const pts = [];
  for (let i = 0; i < 21; i++) {
    const baseX = i === 0 ? 0.5 : 0.5 + (i % 5) * 0.03 * scale;
    const baseY = i === 0 ? 0.5 : 0.5 - Math.floor(i / 5 + 1) * 0.04 * scale;
    const baseZ = (i % 3) * 0.01 * scale + jitter * (i % 2 === 0 ? 1 : -1);
    pts.push({
      x: baseX + offsetX,
      y: baseY + offsetY,
      z: baseZ,
    });
  }
  // Ensure landmark 9 (middle_mcp) is well separated from wrist 0
  pts[9] = {
    x: pts[0].x + 0.02 * scale,
    y: pts[0].y - 0.12 * scale,
    z: pts[0].z + 0.01 * scale + jitter,
  };
  return pts;
}

console.log('\n=== Biometric-Only Upgrade Adversarial Verification ===');

// 1. Challenge nonce single-use, binding, and replay defense
test('Challenge nonce is single-use and rejects replay', () => {
  telemetry._resetForTests();
  const c = telemetry.issueBiometricChallenge('user-1', 'sess-1');
  assert.ok(c.nonce && c.nonce.length === 32, 'Expected 16-byte hex nonce');
  assert.ok(Date.parse(c.expiresAt) > Date.now(), 'Expected future ISO expiresAt');

  const first = telemetry.consumeBiometricChallenge(c.nonce, 'user-1', 'sess-1');
  assert.strictEqual(first.valid, true);

  const replay = telemetry.consumeBiometricChallenge(c.nonce, 'user-1', 'sess-1');
  assert.strictEqual(replay.valid, false);
  assert.strictEqual(replay.reason, 'NONCE_NOT_FOUND_OR_REPLAYED');

  const summary = telemetry.getBiometricSummary();
  assert.strictEqual(summary.replayBlocked, 1);
});

test('Challenge nonce rejects wrong userId or wrong sessionId', () => {
  telemetry._resetForTests();
  const c1 = telemetry.issueBiometricChallenge('user-A', 'sess-A');
  const badUser = telemetry.consumeBiometricChallenge(c1.nonce, 'user-B', 'sess-A');
  assert.strictEqual(badUser.valid, false);
  assert.strictEqual(badUser.reason, 'NONCE_USER_MISMATCH');

  const c2 = telemetry.issueBiometricChallenge('user-A', 'sess-A');
  const badSess = telemetry.consumeBiometricChallenge(c2.nonce, 'user-A', 'sess-B');
  assert.strictEqual(badSess.valid, false);
  assert.strictEqual(badSess.reason, 'NONCE_SESSION_MISMATCH');
});

// 2. Progressive lockout & masked telemetry summary
test('Progressive lockout triggers after 5 failed attempts and masks embeddings/keys', () => {
  telemetry._resetForTests();
  for (let i = 0; i < 4; i++) {
    telemetry.recordBiometricAttempt('user-lock', false, 0.42, 12, true);
    assert.strictEqual(telemetry.checkBiometricLockout('user-lock').locked, false);
  }
  telemetry.recordBiometricAttempt('user-lock', false, 0.31, 14, true);
  const lockState = telemetry.checkBiometricLockout('user-lock');
  assert.strictEqual(lockState.locked, true);
  assert.ok(lockState.retryAfterSeconds > 0);

  telemetry.recordBiometricAttempt('user-ok', true, 0.96, 8, false);
  const summary = telemetry.getBiometricSummary();
  assert.strictEqual(summary.totalVerifications, 6);
  assert.strictEqual(summary.spoofBlocked, 5);
  assert.strictEqual(summary.lockoutTriggered, 1);
  assert.strictEqual(summary.matchBands.lt_0_70, 5);
  assert.strictEqual(summary.matchBands.gte_0_95, 1);

  const serialized = JSON.stringify(summary);
  assert.ok(!serialized.includes('biometric_cipher_key'), 'Must not leak cipher keys');
  assert.ok(!serialized.includes('landmarks'), 'Must not leak raw landmarks');
});

// 3. LivenessDetector spoof vs live hand
test('LivenessDetector rejects static zero-variance photo spoof and accepts live motion', () => {
  const spoofDet = new LivenessDetector();
  const staticFrame = makeHandLandmarks(0, 0, 1, 0).map((p) => ({ ...p, z: 0 }));
  let spoofRes = { isValid: false };
  for (let i = 0; i < 5; i++) {
    spoofRes = spoofDet.addFrame(staticFrame, 1000 + i * 50);
  }
  assert.strictEqual(spoofRes.isValid, false, 'Static zero-Z frames should be rejected as non-live');

  const liveDet = new LivenessDetector();
  let liveRes = { isValid: false };
  for (let i = 0; i < 10; i++) {
    const f = makeHandLandmarks(i * i * 0.005, i * 0.008, 1, 0.08 + i * 0.02);
    liveRes = liveDet.addFrame(f, 2000 + i * 60);
  }
  assert.strictEqual(liveRes.isValid, true, `Dynamic 3D motion frames should pass liveness (got reason: ${liveRes.reason})`);
});

// 4. Wrist-origin + palm-scale normalization invariance
test('normalizeHandLandmarks is translation and scale invariant', () => {
  const a = normalizeHandLandmarks(makeHandLandmarks(0.1, 0.2, 1.0, 0));
  const b = normalizeHandLandmarks(makeHandLandmarks(-0.25, 0.15, 1.8, 0));
  assert.strictEqual(a[0].x, 0);
  assert.strictEqual(a[0].y, 0);
  assert.strictEqual(a[0].z, 0);
  for (let i = 0; i < 21; i++) {
    assert.ok(Math.abs(a[i].x - b[i].x) < 1e-6, `Mismatch at x[${i}]`);
    assert.ok(Math.abs(a[i].y - b[i].y) < 1e-6, `Mismatch at y[${i}]`);
  }
});

// 5. Static wiring checks across backend & frontend
test('Static wiring for BIOMETRIC_ONLY_MODE, receiver.html, adminRoutes.js, and admin-console.js', () => {
  const root = path.resolve(__dirname, '../..');
  const transferSrc = fs.readFileSync(path.join(root, 'server/routes/transferRoutes.js'), 'utf8');
  const receiverSrc = fs.readFileSync(path.join(root, 'public/receiver.html'), 'utf8');
  const adminRouteSrc = fs.readFileSync(path.join(root, 'server/routes/adminRoutes.js'), 'utf8');
  const adminConsoleSrc = fs.readFileSync(path.join(root, 'public/js/admin-console.js'), 'utf8');

  assert.ok(transferSrc.includes("router.get('/biometric-challenge'"), 'Missing /biometric-challenge route');
  assert.ok(transferSrc.includes('BIOMETRIC_LOCKED_OUT'), 'Missing progressive lockout in /grab');
  assert.ok(transferSrc.includes('BIOMETRIC_ONLY_MODE'), 'Missing BIOMETRIC_ONLY_MODE in /pending-grabs');
  assert.ok(receiverSrc.includes('_biometricOnlyMode'), 'Missing _biometricOnlyMode in receiver.html');
  assert.ok(adminRouteSrc.includes('biometricTelemetry'), 'Missing biometricTelemetry in adminRoutes.js');
  assert.ok(adminConsoleSrc.includes('Biometric Checks / Spoofs'), 'Missing telemetry card in admin-console.js');
  assert.ok(!adminConsoleSrc.includes('innerHTML'), 'admin-console.js must remain XSS-safe without innerHTML');
});

console.log(`\nBiometric-Only Upgrade Summary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
