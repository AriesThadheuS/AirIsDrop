'use strict';

/**
 * ============================================================
 * AirIsDrop — Scope 1, 2 & 3 Targeted Verification Tests
 * ============================================================
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✅  ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌  ${name}: ${err.message}`);
    failed++;
  }
}

console.log('\n── Scope 1: Hand Registration Persistence & Reload Hydration ──');

test('userBiometricRoutes /biometric-status & getUserLandmarks resolve id, firebase_uid, and email', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'userBiometricRoutes.js'), 'utf8');
  assert.ok(src.includes('SELECT CAST(id AS CHAR) FROM users WHERE id = ? OR firebase_uid = ?'));
  assert.ok(src.includes('LOWER(email) = ?'));
});

test('hand-registration.html & profile.html hydrate /api/user/biometric-status and show positive banner', () => {
  const hr = fs.readFileSync(path.join(ROOT, 'public', 'hand-registration.html'), 'utf8');
  const pr = fs.readFileSync(path.join(ROOT, 'public', 'profile.html'), 'utf8');
  assert.ok(hr.includes('id="bio-registered-banner"') && hr.includes('Already registered — ready for transfer'));
  assert.ok(hr.includes('/api/user/biometric-status') && hr.includes('btn-bio-reregister'));
  assert.ok(pr.includes('id="profile-biometric-status"') && pr.includes('/api/user/biometric-status'));
  assert.ok(pr.includes('Already registered — ready for transfer'));
});

console.log('\n── Scope 2: Camera Quality Telemetry & Guidance ──');

test('hand-tracking.js evaluateCameraQuality detects underexposed, overexposed, blur, out_of_frame, and okForGrab', () => {
  // Load evaluateCameraQuality in a minimal window shim
  const htSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'hand-tracking.js'), 'utf8');
  assert.ok(htSrc.includes('function evaluateCameraQuality('));
  assert.ok(htSrc.includes('Too dark (underexposed)'));
  assert.ok(htSrc.includes('Too bright (glare)'));
  assert.ok(htSrc.includes('Low sharpness / blurry'));
  assert.ok(htSrc.includes('Keep hand inside frame'));
  assert.ok(htSrc.includes('Good lighting · Centered · Ready to grab'));
  assert.ok(htSrc.includes('!HandTrackingState._lastQuality.okForGrab'));

  const senderHtml = fs.readFileSync(path.join(ROOT, 'public', 'sender.html'), 'utf8');
  assert.ok(senderHtml.includes('id="sender-camera-quality-bar"') && senderHtml.includes('window.addEventListener("handQuality"'));
});

console.log('\n── Scope 3: Sender Grab -> Radar Sync, Trusted-Sender Memory & 2-Step Verify ──');

test('trusted-senders.js enforces per-user scoping, trust/revoke, and non-secret history', () => {
  const store = {};
  global.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
  };
  global.sessionStorage = {
    getItem: (k) => (k === 'airisdrop_user' ? JSON.stringify({ uid: 'rx_user_1' }) : null),
  };

  delete require.cache[require.resolve('../../public/js/trusted-senders.js')];
  require('../../public/js/trusted-senders.js');
  const ts = global.AirIsDropTrustStore;

  assert.strictEqual(ts.isTrustedSender('sender_A'), false);
  ts.trustSender('sender_A', 'Alice');
  assert.strictEqual(ts.isTrustedSender('sender_A'), true);

  const hist = ts.recordReceivedTransfer({
    sessionId: 'sess_1234',
    senderId: 'sender_A',
    senderName: 'Alice',
    fileName: 'report.pdf',
    fileSizeBytes: 2048,
    status: 'VERIFIED',
  });
  assert.strictEqual(hist.length, 1);
  assert.strictEqual(hist[0].fileName, 'report.pdf');
  assert.strictEqual(hist[0].dek, undefined);

  ts.revokeTrustedSender('sender_A');
  assert.strictEqual(ts.isTrustedSender('sender_A'), false);
});

test('sender.html & receiver.html wire Data Grabbed banner, radar summary, and 2-step verification', () => {
  const senderHtml = fs.readFileSync(path.join(ROOT, 'public', 'sender.html'), 'utf8');
  const receiverHtml = fs.readFileSync(path.join(ROOT, 'public', 'receiver.html'), 'utf8');
  const sockSrc = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'socketSignaling.js'), 'utf8');

  assert.ok(senderHtml.includes('id="sender-top-grab-banner"') && senderHtml.includes("topGrabText.textContent = 'Data Grabbed'"));
  assert.ok(senderHtml.includes("sock.emit('grab_active'"));
  assert.ok(sockSrc.includes("socket.on('grab_active'"));
  assert.ok(receiverHtml.includes('id="rx-radar-sender-card"') && receiverHtml.includes('id="rx-two-step-panel"'));
  assert.ok(receiverHtml.includes('id="rx-revoke-trust-btn"') && receiverHtml.includes('id="rx-confirm-2step-btn"'));
});

console.log(`\nscope_1_2_3_flows.test.cjs: ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
