'use strict';

/**
 * ============================================================
 * AirIsDrop — Phase 4 P2 Validation, Pruning & Docs Tests
 * ============================================================
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  isValidSessionId,
  validateSessionIdParam,
  measureObjectBounds,
  requestValidationMiddleware,
} = require('../middleware/requestValidation');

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

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
  };
}

console.log('\n── P2-A4: Global Request Validation & Boundary Middleware ──');

test('isValidSessionId accepts 8-64 alphanumeric/dash/underscore IDs and rejects injection', () => {
  assert.strictEqual(isValidSessionId('0ceb3cbac0f0fe6e70f5704dbc7eebc3'), true);
  assert.strictEqual(isValidSessionId('sess_1234-abcd'), true);
  assert.strictEqual(isValidSessionId('short'), false);
  assert.strictEqual(isValidSessionId('../secret'), false);
  assert.strictEqual(isValidSessionId("'; DROP TABLE--"), false);
  assert.strictEqual(isValidSessionId('<script>x</script>'), false);
});

test('validateSessionIdParam returns 400 INVALID_SESSION_ID on invalid param and calls next on valid', () => {
  const mw = validateSessionIdParam('sessionId');
  const badRes = mockRes();
  let called = false;
  mw({ params: { sessionId: '../bad' }, method: 'GET', path: '/api/p2p/session' }, badRes, () => { called = true; });
  assert.strictEqual(called, false);
  assert.strictEqual(badRes.statusCode, 400);
  assert.strictEqual(badRes.body.error_type, 'INVALID_SESSION_ID');

  const goodRes = mockRes();
  mw({ params: { sessionId: 'valid_session_1234' }, method: 'GET', path: '/api/p2p/session' }, goodRes, () => { called = true; });
  assert.strictEqual(called, true);
});

test('requestValidationMiddleware rejects unsupported Content-Type on API write with 415', () => {
  const req = {
    method: 'POST',
    originalUrl: '/api/v1/transfer/grab',
    path: '/api/v1/transfer/grab',
    headers: { 'content-type': 'text/xml' },
    body: {},
  };
  const res = mockRes();
  let called = false;
  requestValidationMiddleware(req, res, () => { called = true; });
  assert.strictEqual(called, false);
  assert.strictEqual(res.statusCode, 415);
  assert.strictEqual(res.body.error_type, 'UNSUPPORTED_MEDIA_TYPE');
});

test('requestValidationMiddleware preserves multipart uploads and /api/v1/payments/webhook raw buffers', () => {
  let calledMultipart = false;
  requestValidationMiddleware({
    method: 'POST',
    originalUrl: '/api/v1/transfer/upload-staged',
    path: '/api/v1/transfer/upload-staged',
    headers: { 'content-type': 'multipart/form-data; boundary=----WebKitFormBoundary' },
    body: undefined,
  }, mockRes(), () => { calledMultipart = true; });
  assert.strictEqual(calledMultipart, true);

  let calledWebhook = false;
  requestValidationMiddleware({
    method: 'POST',
    originalUrl: '/api/v1/payments/webhook',
    path: '/api/v1/payments/webhook',
    headers: { 'content-type': 'application/json' },
    body: Buffer.from('{}'),
  }, mockRes(), () => { calledWebhook = true; });
  assert.strictEqual(calledWebhook, true);
});

test('requestValidationMiddleware allows 21-point hand landmarks and blocks excessive JSON depth', () => {
  const landmarks = Array.from({ length: 21 }, (_, i) => ({ x: i * 0.01, y: 0.5, z: 0.1 }));
  let calledLandmarks = false;
  requestValidationMiddleware({
    method: 'POST',
    originalUrl: '/api/user/hand-biometrics',
    path: '/api/user/hand-biometrics',
    headers: { 'content-type': 'application/json' },
    body: { openHand: landmarks, closedHand: landmarks },
  }, mockRes(), () => { calledLandmarks = true; });
  assert.strictEqual(calledLandmarks, true);

  let deep = { a: 1 };
  for (let i = 0; i < 16; i++) deep = { nested: deep };
  assert.strictEqual(measureObjectBounds(deep).ok, false);

  const deepRes = mockRes();
  let calledDeep = false;
  requestValidationMiddleware({
    method: 'POST',
    originalUrl: '/api/auth/login',
    path: '/api/auth/login',
    headers: { 'content-type': 'application/json' },
    body: deep,
  }, deepRes, () => { calledDeep = true; });
  assert.strictEqual(calledDeep, false);
  assert.strictEqual(deepRes.statusCode, 400);
  assert.strictEqual(deepRes.body.error_type, 'JSON_DEPTH_EXCEEDED');
});

console.log('\n── P2-A1/A2/A3/A5: Runbooks & Dependency Pruning Checks ──');

test('Runbooks exist in docs/ and pruned dependencies are absent from package manifests', () => {
  const rootDir = path.join(__dirname, '..', '..');
  assert.ok(fs.existsSync(path.join(rootDir, 'docs', 'AIVEN_PITR_FAILOVER_RUNBOOK.md')));
  assert.ok(fs.existsSync(path.join(rootDir, 'docs', 'REDIS_MULTIPOD_SOCKET_ROUTING.md')));
  assert.ok(fs.existsSync(path.join(rootDir, 'docs', 'RENDER_ZERO_DOWNTIME_DEPLOY.md')));

  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const serverPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'server', 'package.json'), 'utf8'));
  for (const dep of ['crypto-js', 'node-cron', 'ws']) {
    assert.strictEqual(rootPkg.dependencies[dep], undefined, `root package.json should not include ${dep}`);
    assert.strictEqual(serverPkg.dependencies[dep], undefined, `server/package.json should not include ${dep}`);
  }
});

console.log(`\np2_a_validation.test.cjs: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
