'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

process.env.REDIS_ENABLED = 'false';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'unit-test-only-db-pass';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-only-jwt-secret-placeholder-32ch';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'unit-test-only-refresh-secret-32chars';

const { HandGestureFSM, ReceiverPipelineFSM } = require('../../public/js/hand-fsm.js');
const telemetry = require('../services/biometricTelemetry');
const transferRouter = require('../routes/transferRoutes');
const pool = require('../config/mysql');
const db = require('../config/db');

let passed = 0;
let failed = 0;
const asyncQueue = [];

function test(name, fn) {
  asyncQueue.push(async () => {
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed++;
      console.error(`  [FAIL] ${name}: ${err.message}`);
    }
  });
}

function makeScaledHand(avgTipDist, handednessOffset = 0) {
  const pts = Array.from({ length: 21 }, (_, i) => ({
    x: 0.5 + (i % 5) * 0.01 + handednessOffset,
    y: 0.5,
    z: 0,
  }));
  pts[0] = { x: 0.5, y: 0.5, z: 0 };
  for (const tip of [4, 8, 12, 16, 20]) {
    pts[tip] = { x: 0.5 + avgTipDist, y: 0.5, z: 0 };
  }
  pts[9] = { x: 0.5, y: 0.4, z: 0 };
  return pts;
}

function makeEnrolledPair() {
  const openHand = [];
  const closedFist = [];
  for (let i = 0; i < 21; i++) {
    openHand.push({ x: 0.5 + (i % 5) * 0.04, y: 0.5 - Math.floor(i / 5) * 0.05, z: 0.01 * (i % 3) });
    closedFist.push({ x: 0.5 + (i % 5) * 0.015, y: 0.5 - Math.floor(i / 5) * 0.015, z: 0.01 * (i % 3) });
  }
  openHand[9] = { x: 0.52, y: 0.35, z: 0.02 };
  closedFist[9] = { x: 0.52, y: 0.35, z: 0.02 };
  return { openHand, closedFist };
}

function getUngrabHandler() {
  const layer = transferRouter.stack.find(
    (l) => l.route && l.route.path === '/ungrab' && l.route.methods.post
  );
  assert.ok(layer, 'POST /ungrab route must exist');
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function invokeHandler(handler, body, user = { id: 'rx-1', uid: 'rx-1', email: 'rx@airisdrop.test' }) {
  return new Promise((resolve) => {
    const req = { body, user, headers: {}, ip: '127.0.0.1' };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    Promise.resolve(handler(req, res)).catch((err) => resolve({ status: 500, body: { message: err.message } }));
  });
}

console.log('\n=== Sender + Receiver CV Pipeline Upgrade Tests ===');

test('HandGestureFSM hysteresis prevents jitter and latches CLOSED_FIST -> OPEN_PALM release', () => {
  const events = [];
  const fsm = new HandGestureFSM(null, {
    minHoldFrames: 2,
    expectedHandedness: 'Right',
    onReleaseSequence: (e) => events.push(e),
  });

  // Wrong handedness ignored
  fsm.processLandmarks(makeScaledHand(0.20), { handedness: 'Left' });
  fsm.processLandmarks(makeScaledHand(0.20), { handedness: 'Left' });
  assert.strictEqual(fsm.currentState, 'UNKNOWN');

  // Enter CLOSED_FIST (2 hold frames < 0.28)
  fsm.processLandmarks(makeScaledHand(0.22), { handedness: 'Right' });
  fsm.processLandmarks(makeScaledHand(0.22), { handedness: 'Right' });
  assert.strictEqual(fsm.currentState, 'CLOSED_FIST');

  // Jitter to 0.30 stays CLOSED_FIST because closedExit = 0.32
  fsm.processLandmarks(makeScaledHand(0.30), { handedness: 'Right' });
  fsm.processLandmarks(makeScaledHand(0.30), { handedness: 'Right' });
  assert.strictEqual(fsm.currentState, 'CLOSED_FIST');

  // Transition to OPEN_PALM (> 0.45) triggers release latch
  fsm.processLandmarks(makeScaledHand(0.50), { handedness: 'Right' });
  fsm.processLandmarks(makeScaledHand(0.50), { handedness: 'Right' });
  assert.strictEqual(fsm.currentState, 'OPEN_PALM');
  assert.strictEqual(events.length, 1);
  assert.strictEqual(fsm.consumeReleaseSequence(), true);
  assert.strictEqual(fsm.consumeReleaseSequence(), false);
});

test('ReceiverPipelineFSM transitions HIBERNATING -> WAITING_GESTURE -> STATUS_CHECK -> DECRYPT_READY', () => {
  const history = [];
  const rx = new ReceiverPipelineFSM((next, prev) => history.push(`${prev}->${next}`));
  assert.strictEqual(rx.state, 'HIBERNATING');
  assert.strictEqual(rx.getRecommendedPollMs(true), 15000);
  assert.strictEqual(rx.getRecommendedPollMs(false), 2500);

  rx.transition('WAITING_GESTURE');
  rx.transition('STATUS_CHECK');
  rx.transition('DECRYPT_READY');
  assert.deepStrictEqual(history, [
    'HIBERNATING->WAITING_GESTURE',
    'WAITING_GESTURE->STATUS_CHECK',
    'STATUS_CHECK->DECRYPT_READY',
  ]);
});

test('POST /ungrab: identity mismatch rejects with 403 WRONG_USER_HAND ("No data grabbed") and increments identity_mismatches', async () => {
  telemetry._resetForTests();
  const { openHand } = makeEnrolledPair();
  const mismatchedOpen = openHand.map((p, i) => ({ x: p.x + (i % 3) * 0.15, y: p.y - (i % 2) * 0.12, z: 0.05 }));

  const origExec = pool.execute;
  pool.execute = async (sql) => {
    if (sql.includes('FROM hand_biometrics')) {
      return [[{ landmark_vector: JSON.stringify({ openHand }) }]];
    }
    throw new Error('Unexpected DB query after biometric mismatch: ' + sql);
  };

  try {
    const handler = getUngrabHandler();
    const res = await invokeHandler(handler, {
      stagingSessionId: 'sess_mismatch_1',
      openHandHash: 'hash_mismatch',
      openHandLandmarks: mismatchedOpen,
    });
    assert.strictEqual(res.status, 403);
    assert.strictEqual(res.body.error_type, 'WRONG_USER_HAND');
    assert.ok(String(res.body.message).includes('No data grabbed'), 'Must surface explicit no data grabbed message');
    assert.strictEqual(telemetry.getBiometricSummary().pipelineTransitions.identity_mismatches, 1);
  } finally {
    pool.execute = origExec;
  }
});

test('POST /ungrab: identity match + DB status=EXPIRED returns 410 SESSION_EXPIRED and increments expired_status_blocks', async () => {
  telemetry._resetForTests();
  const { openHand } = makeEnrolledPair();

  const origExec = pool.execute;
  pool.execute = async (sql) => {
    if (sql.includes('FROM hand_biometrics')) {
      return [[{ landmark_vector: JSON.stringify({ openHand }) }]];
    }
    if (sql.includes('SELECT pin_hash FROM encrypted_sessions')) {
      return [[{ pin_hash: null }]];
    }
    if (sql.includes('FROM encrypted_sessions WHERE session_id = ? LIMIT 1')) {
      return [[{
        session_id: 'sess_expired_1',
        sender_id: 'tx-1',
        file_name: 'secret.pdf',
        file_size_bytes: 1024,
        status: 'EXPIRED',
        expires_at: new Date(Date.now() - 60000),
        sender_plan_tier: 'FREE',
        pro_window_expires_at: null,
      }]];
    }
    return [[]];
  };

  try {
    const handler = getUngrabHandler();
    const res = await invokeHandler(handler, {
      stagingSessionId: 'sess_expired_1',
      openHandHash: 'hash_ok',
      openHandLandmarks: openHand,
      releaseTransition: 'CLOSED_FIST->OPEN_PALM',
    });
    assert.strictEqual(res.status, 410);
    assert.strictEqual(res.body.error_type, 'SESSION_EXPIRED');
    const pt = telemetry.getBiometricSummary().pipelineTransitions;
    assert.strictEqual(pt.gesture_releases, 1);
    assert.strictEqual(pt.expired_status_blocks, 1);
  } finally {
    pool.execute = origExec;
  }
});

test('POST /ungrab: identity match + DB status=GRABBED returns 200 statusActive=true and unlocks transfer', async () => {
  telemetry._resetForTests();
  const { openHand } = makeEnrolledPair();

  const origExec = pool.execute;
  const origWithTx = db.withTransaction;
  pool.execute = async (sql) => {
    if (sql.includes('FROM hand_biometrics')) {
      return [[{ landmark_vector: JSON.stringify({ openHand }) }]];
    }
    if (sql.includes('SELECT pin_hash FROM encrypted_sessions')) {
      return [[{ pin_hash: null }]];
    }
    if (sql.includes('FROM encrypted_sessions WHERE session_id = ? LIMIT 1')) {
      return [[{
        session_id: 'sess_ok_1',
        sender_id: 'tx-1',
        file_name: 'secret.pdf',
        file_size_bytes: 2048,
        status: 'GRABBED',
        expires_at: new Date(Date.now() + 600000),
        sender_plan_tier: 'FREE',
        pro_window_expires_at: null,
      }]];
    }
    if (sql.includes('FROM users WHERE')) {
      return [[{ email: 'tx@airisdrop.test', plan_tier: 'FREE', plan_expires_at: null }]];
    }
    return [[]];
  };
  db.withTransaction = async (fn) => {
    const conn = {
      execute: async () => [{ affectedRows: 1 }],
    };
    return fn(conn);
  };

  try {
    const handler = getUngrabHandler();
    const res = await invokeHandler(handler, {
      stagingSessionId: 'sess_ok_1',
      openHandHash: 'hash_ok',
      openHandLandmarks: openHand,
      releaseTransition: 'CLOSED_FIST->OPEN_PALM',
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.data.status, 'TRANSFERRED');
    assert.strictEqual(res.body.data.statusActive, true);
    assert.strictEqual(telemetry.getBiometricSummary().pipelineTransitions.gesture_releases, 1);
  } finally {
    pool.execute = origExec;
    db.withTransaction = origWithTx;
  }
});

test('Static wiring: sender.html, receiver.html, and admin-console.js include hand-fsm & telemetry', () => {
  const root = path.resolve(__dirname, '../..');
  const senderSrc = fs.readFileSync(path.join(root, 'public/sender.html'), 'utf8');
  const receiverSrc = fs.readFileSync(path.join(root, 'public/receiver.html'), 'utf8');
  const adminSrc = fs.readFileSync(path.join(root, 'public/js/admin-console.js'), 'utf8');
  const appV8Src = fs.readFileSync(path.join(root, 'public/js/app.v8.js'), 'utf8');
  const handTrackSrc = fs.readFileSync(path.join(root, 'public/js/hand-tracking.js'), 'utf8');

  assert.ok(senderSrc.includes('js/hand-fsm.js'), 'sender.html must load hand-fsm.js');
  assert.ok(senderSrc.includes('_senderDbStatusActive'), 'sender.html must latch _senderDbStatusActive');
  assert.ok(senderSrc.includes('_senderChallengeNonce'), 'sender.html must expose _senderChallengeNonce');
  assert.ok(receiverSrc.includes('js/hand-fsm.js'), 'receiver.html must load hand-fsm.js');
  assert.ok(receiverSrc.includes('_rxPipelineFsm'), 'receiver.html must use ReceiverPipelineFSM');
  assert.ok(adminSrc.includes('Pipeline (Hib/Rel/Mis/Exp)'), 'admin-console.js must render pipeline transitions');
  assert.ok(!appV8Src.includes("Object.defineProperty(Element.prototype, 'innerHTML'"), 'app.v8.js must not monkey-patch Element.prototype.innerHTML');
  assert.ok(handTrackSrc.includes('window.HandGestureFSM'), 'hand-tracking.js must unify onto HandGestureFSM');
});

test('Redis adapter: biometricTelemetry persists challenges & lockouts across pods via Redis', async () => {
  telemetry._resetForTests();
  const store = new Map();
  const mockRedis = {
    async set(k, v) { store.set(k, v); return 'OK'; },
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async del(k) { store.delete(k); return 1; },
  };
  telemetry._setRedisClientForTests(mockRedis);
  const c = telemetry.issueBiometricChallenge('pod-user', 'pod-sess');
  assert.ok(store.has(`bio:nonce:${c.nonce}`), 'Nonce must be written to Redis');

  // Simulate Pod 2 where in-memory _challenges is empty by clearing local state but keeping mockRedis
  telemetry._resetForTests();
  telemetry._setRedisClientForTests(mockRedis);
  const res = await telemetry.consumeBiometricChallengeAsync(c.nonce, 'pod-user', 'pod-sess');
  assert.strictEqual(res.valid, true, 'Pod 2 should consume nonce from Redis');
  assert.strictEqual(store.has(`bio:nonce:${c.nonce}`), false, 'Consumed nonce must be deleted from Redis');

  for (let i = 0; i < 5; i++) {
    telemetry.recordBiometricAttempt('pod-lock-user', false, 0.4, 10, true);
  }
  assert.ok(store.has('bio:lock:pod-lock-user'), 'Lockout must be written to Redis');
  telemetry._resetForTests();
  telemetry._setRedisClientForTests(mockRedis);
  const lock = await telemetry.checkBiometricLockoutAsync('pod-lock-user');
  assert.strictEqual(lock.locked, true, 'Pod 2 should enforce lockout from Redis');
  telemetry._resetForTests();
});

test('REQUIRE_CHALLENGE_NONCE=true rejects missing challengeNonce on POST /ungrab with 400', async () => {
  const prev = process.env.REQUIRE_CHALLENGE_NONCE;
  process.env.REQUIRE_CHALLENGE_NONCE = 'true';
  try {
    const handler = getUngrabHandler();
    const { openHand } = makeEnrolledPair();
    const res = await invokeHandler(handler, {
      stagingSessionId: 'sess_req_nonce',
      openHandHash: 'hash_ok',
      openHandLandmarks: openHand,
    });
    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.body.error_type, 'BIOMETRIC_CHALLENGE_REQUIRED');
  } finally {
    if (prev === undefined) delete process.env.REQUIRE_CHALLENGE_NONCE;
    else process.env.REQUIRE_CHALLENGE_NONCE = prev;
  }
});

(async () => {
  for (const run of asyncQueue) {
    await run();
  }
  console.log(`\nCV Pipeline Upgrade Summary: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
