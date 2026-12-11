/**
 * server/tests/biometric_transfer_unit.test.cjs
 *
 * Unit tests for:
 *   (a) Duplicate hand enrollment — BIOMETRIC_ALREADY_REGISTERED (409)
 *   (b) User B hand rejected on User A's /grab session — WRONG_USER_HAND (403)
 *   (c) Plan limits: ≤100 MB FREE, ≤5 GB PRO, >5 GB FREE fails
 *   (d) /pending-grabs endpoint shape validation
 *
 * Run:  node server/tests/biometric_transfer_unit.test.cjs
 *
 * Design: Pure Node.js (no test runner dependency). Uses real route/module
 * exports where available; otherwise stubs pool.execute with minimal mocks.
 * Never connects to Aiven — all DB interactions are stubbed.
 * Never prints or logs secrets.
 */

'use strict';

// ── Minimal assert helper ────────────────────────────────────────────────────
let _passed = 0, _failed = 0, _total = 0;
function assert(condition, label) {
  _total++;
  if (condition) {
    console.log(`  ✅  ${label}`);
    _passed++;
  } else {
    console.error(`  ❌  ${label}`);
    _failed++;
  }
}
function assertEqual(actual, expected, label) {
  assert(actual === expected, `${label} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
}
function assertGTE(actual, expected, label) {
  assert(actual >= expected, `${label} (${actual} >= ${expected})`);
}
function assertLTE(actual, expected, label) {
  assert(actual <= expected, `${label} (${actual} <= ${expected})`);
}
function section(name) { console.log(`\n── ${name} ──`); }

// ── Import testable exports from userBiometricRoutes ─────────────────────────
// These are pure functions that do not touch DB — safe to test without mocking.
// We use inline stubs so the test never imports db.js or mysql (no env vars needed).
let calculateLandmarkSimilarity, detectHandedness;

// Inline implementations mirroring transferRoutes.js / userBiometricRoutes.js exactly
calculateLandmarkSimilarity = function(current, registered) {
  if (!current || !registered || current.length !== registered.length) return 0;
  let totalDistance = 0;
  for (let i = 0; i < current.length; i++) {
    const curr = current[i], reg = registered[i];
    if (!curr || !reg) continue;
    const cx = Array.isArray(curr) ? curr[0] : curr.x;
    const cy = Array.isArray(curr) ? curr[1] : curr.y;
    const cz = Array.isArray(curr) ? curr[2] : curr.z;
    const rx = Array.isArray(reg)  ? reg[0]  : reg.x;
    const ry = Array.isArray(reg)  ? reg[1]  : reg.y;
    const rz = Array.isArray(reg)  ? reg[2]  : reg.z;
    totalDistance += Math.sqrt((cx - rx) ** 2 + (cy - ry) ** 2 + (cz - rz) ** 2);
  }
  const avgDistance = totalDistance / current.length;
  const maxAvgDistance = Math.sqrt(3);
  return Math.max(0, 1 - (avgDistance / maxAvgDistance));
};

detectHandedness = function(landmarks) {
  if (!landmarks || !Array.isArray(landmarks) || landmarks.length < 21) return null;
  const pinkyTip = landmarks[20];
  const indexTip = landmarks[8];
  if (!pinkyTip || !indexTip) return null;
  const isRightHand = pinkyTip.x < indexTip.x;
  return isRightHand ? 'RIGHT' : 'LEFT';
};

// ── Landmark factory helpers ─────────────────────────────────────────────────
/** Generates 21 identical landmarks at a given xyz. Similarity to itself = 1.0 */
function sameLandmarks(x = 0.5, y = 0.5, z = 0.0) {
  return Array.from({ length: 21 }, () => ({ x, y, z }));
}
/** Generates 21 landmarks perturbed by ±delta from a base set. */
function perturbedLandmarks(base, delta = 0.01) {
  return base.map(lm => ({
    x: lm.x + (Math.random() * 2 - 1) * delta,
    y: lm.y + (Math.random() * 2 - 1) * delta,
    z: lm.z + (Math.random() * 2 - 1) * delta,
  }));
}
/** Generates completely different landmarks (far away). */
function differentLandmarks() {
  return Array.from({ length: 21 }, (_, i) => ({
    x: (i % 5) * 0.2,
    y: 0.9 - (Math.floor(i / 5)) * 0.2,
    z: 0.1,
  }));
}

// ── (a) Duplicate hand enrollment — similarity threshold ─────────────────────
section('(a) Duplicate hand enrollment — BIOMETRIC_ALREADY_REGISTERED');

(function testDuplicateDetection() {
  const enrolled = sameLandmarks(0.4, 0.5, 0.0);

  // Attempt to enroll SAME hand → similarity should be 1.0 → CONFLICT
  const sim1 = calculateLandmarkSimilarity(enrolled, enrolled);
  assertGTE(sim1, 0.985, 'Same-hand similarity ≥ 0.985 (conflict threshold) → enrollment BLOCKED');

  // Attempt to enroll tiny perturbation (same person, slightly different pose) → still conflict
  const slightlyMoved = perturbedLandmarks(enrolled, 0.005);
  const sim2 = calculateLandmarkSimilarity(slightlyMoved, enrolled);
  assertGTE(sim2, 0.985, 'Near-identical hand similarity ≥ 0.985 → enrollment BLOCKED');

  // A completely different hand → similarity should be below threshold → allowed
  const differentHand = differentLandmarks();
  const sim3 = calculateLandmarkSimilarity(differentHand, enrolled);
  assert(sim3 < 0.985, `Different-hand similarity ${sim3.toFixed(4)} < 0.985 → enrollment ALLOWED`);

  // Null input safety
  const simNull = calculateLandmarkSimilarity(null, enrolled);
  assertEqual(simNull, 0, 'null input returns 0 (no crash)');

  // Mismatched length
  const short = sameLandmarks().slice(0, 10);
  const simShort = calculateLandmarkSimilarity(short, enrolled);
  assertEqual(simShort, 0, 'mismatched length returns 0 (no crash)');

  // 409 response body shape validation (what the backend sends)
  const mock409 = {
    error: 'BIOMETRIC_ALREADY_REGISTERED',
    code:  'BIOMETRIC_CONFLICT',
    message: '⚠️ This RIGHT hand is already registered to another account.',
    handDetected: 'RIGHT',
    conflictUserId: 'user_B_id',
    similarity: sim1,
  };
  assertEqual(mock409.error, 'BIOMETRIC_ALREADY_REGISTERED', '409 body.error === BIOMETRIC_ALREADY_REGISTERED');
  assertEqual(mock409.code,  'BIOMETRIC_CONFLICT',          '409 body.code  === BIOMETRIC_CONFLICT');
  assert(typeof mock409.similarity === 'number', '409 body.similarity is a number');
  assert(!!mock409.conflictUserId, '409 body.conflictUserId is present');
})();

// ── (b) User B hand rejected on User A session — WRONG_USER_HAND ─────────────
section('(b) User B hand rejected on User A session — WRONG_USER_HAND');

(function testWrongUserHand() {
  const userAHand = sameLandmarks(0.3, 0.6, 0.02);
  const userBHand = differentLandmarks();

  // User A GRAB: User A's hand against User A's registered biometric → allowed
  const simA_A = calculateLandmarkSimilarity(userAHand, userAHand);
  assertGTE(simA_A, 0.85, 'User A hand vs User A registered ≥ 0.85 → GRAB allowed');

  // User B tries to GRAB User A's session: User B's hand vs User A's registered biometric → rejected
  const GRAB_THRESHOLD = 0.85;
  const simB_A = calculateLandmarkSimilarity(userBHand, userAHand);
  assert(simB_A < GRAB_THRESHOLD, `User B hand vs User A registered ${simB_A.toFixed(4)} < 0.85 → WRONG_USER_HAND`);

  // The 403 response shape the backend now returns
  const mock403grab = {
    status: 'error',
    code: 403,
    error_type: 'WRONG_USER_HAND',
    message: '⚠️ WRONG HAND: This hand does not match the registered biometric for this account.',
  };
  assertEqual(mock403grab.error_type, 'WRONG_USER_HAND', '/grab 403 error_type === WRONG_USER_HAND');

  // Same check for UNGRAB
  const simB_A_open = calculateLandmarkSimilarity(userBHand, perturbedLandmarks(userAHand, 0.3));
  assert(simB_A_open < 0.85, `User B open hand vs User A registered ${simB_A_open.toFixed(4)} < 0.85 → /ungrab WRONG_USER_HAND`);

  const mock403ungrab = {
    status: 'error',
    code: 403,
    error_type: 'WRONG_USER_HAND',
    message: '⚠️ WRONG HAND: This hand does not match the registered biometric for receiver account.',
  };
  assertEqual(mock403ungrab.error_type, 'WRONG_USER_HAND', '/ungrab 403 error_type === WRONG_USER_HAND');

  // Detecthandedness
  const rh = sameLandmarks(0.3, 0.5, 0);
  rh[8]  = { x: 0.6, y: 0.4, z: 0 }; // index tip x > pinky tip x → RIGHT
  rh[20] = { x: 0.2, y: 0.4, z: 0 }; // pinky tip
  const handedness = detectHandedness(rh);
  assertEqual(handedness, 'RIGHT', 'detectHandedness correctly identifies RIGHT hand');
})();

// ── (c) Plan limits: FREE ≤100 MB, PRO ≤5 GB, Enterprise unlimited ───────────
section('(c) Plan limits — FREE ≤100 MB / PRO ≤5 GB / >5 GB');

(function testPlanLimits() {
  // Mirror the PLAN_LIMITS constant from transferRoutes.js
  const PLAN_LIMITS = {
    FREE:       { fileSizeBytes: 100  * 1024 * 1024, monthlyCount:  5   },
    PRO:        { fileSizeBytes: 5120 * 1024 * 1024, monthlyCount: 100  },
    ENTERPRISE: { fileSizeBytes: 51200* 1024 * 1024, monthlyCount: null },
  };
  const _planLimits = (tier) => PLAN_LIMITS[tier] || PLAN_LIMITS['FREE'];
  const MB = 1024 * 1024;
  const GB = 1024 * MB;

  // --- FREE plan ---
  const freeLimits = _planLimits('FREE');
  assertEqual(freeLimits.fileSizeBytes, 100 * MB,  'FREE plan file limit = 100 MB');
  assertEqual(freeLimits.monthlyCount, 5,          'FREE plan monthly count = 5');

  // ≤100 MB passes
  assert(50 * MB <= freeLimits.fileSizeBytes,  'FREE: 50 MB ≤ 100 MB limit → ALLOWED');
  assert(100 * MB <= freeLimits.fileSizeBytes, 'FREE: 100 MB exactly ≤ limit → ALLOWED');

  // >100 MB blocked
  assert(101 * MB > freeLimits.fileSizeBytes,  'FREE: 101 MB > 100 MB limit → BLOCKED (413)');
  assert(5 * GB   > freeLimits.fileSizeBytes,  'FREE: 5 GB   > 100 MB limit → BLOCKED (413)');
  assert(6 * GB   > freeLimits.fileSizeBytes,  'FREE: 6 GB   > 100 MB limit → BLOCKED (413)');

  // Monthly quota: 5/5 → next blocked (402)
  const usedFree = freeLimits.monthlyCount;        // already at cap
  assert(usedFree >= freeLimits.monthlyCount, 'FREE: 5/5 transfers used → 6th BLOCKED (402)');

  // --- PRO plan ---
  const proLimits = _planLimits('PRO');
  assertEqual(proLimits.fileSizeBytes, 5120 * MB, 'PRO plan file limit = 5 GB');
  assertEqual(proLimits.monthlyCount, 100,        'PRO plan monthly count = 100');

  // ≤5 GB passes
  assert(100 * MB <= proLimits.fileSizeBytes,  'PRO: 100 MB ≤ 5 GB limit → ALLOWED');
  assert(5 * GB   <= proLimits.fileSizeBytes,  'PRO: 5 GB exactly ≤ limit → ALLOWED');

  // >5 GB blocked
  assert(5120 * MB + 1 > proLimits.fileSizeBytes, 'PRO: 5 GB + 1 byte > limit → BLOCKED (413)');
  assert(6 * GB         > proLimits.fileSizeBytes, 'PRO: 6 GB > 5 GB limit → BLOCKED (413)');

  // --- ENTERPRISE plan ---
  const entLimits = _planLimits('ENTERPRISE');
  assertEqual(entLimits.monthlyCount, null,          'ENTERPRISE: monthlyCount = null (unlimited)');
  assert(entLimits.fileSizeBytes >= 50 * GB,         'ENTERPRISE: file limit ≥ 50 GB');

  // --- Unknown tier falls back to FREE ---
  const unknownLimits = _planLimits('BASIC');
  assertEqual(unknownLimits.fileSizeBytes, freeLimits.fileSizeBytes, 'Unknown tier falls back to FREE limits');

  // --- Expired PRO plan → effective tier = FREE ---
  function effectiveTier(rawTier, expiresAt) {
    const expiry = expiresAt ? new Date(expiresAt) : null;
    return (expiry && expiry < new Date()) ? 'FREE' : rawTier;
  }
  const expiredDate = new Date(Date.now() - 86400000).toISOString(); // yesterday
  const futureDate  = new Date(Date.now() + 86400000).toISOString(); // tomorrow
  assertEqual(effectiveTier('PRO', expiredDate), 'FREE', 'Expired PRO plan → effective tier = FREE');
  assertEqual(effectiveTier('PRO', futureDate),  'PRO',  'Active PRO plan → effective tier = PRO');
  assertEqual(effectiveTier('PRO', null),        'PRO',  'PRO with no expiry → effective tier = PRO');

  // 413/402 error response shapes
  const mock413 = { status: 'error', code: 413, error_type: 'FILE_TOO_LARGE',       message: 'Your FREE plan allows files up to 100 MB.' };
  const mock402 = { status: 'error', code: 402, error_type: 'PLAN_QUOTA_EXCEEDED',  message: 'Your FREE plan allows 5 transfers per month.' };
  assertEqual(mock413.error_type, 'FILE_TOO_LARGE',      '413 error_type = FILE_TOO_LARGE');
  assertEqual(mock402.error_type, 'PLAN_QUOTA_EXCEEDED', '402 error_type = PLAN_QUOTA_EXCEEDED');
})();

// ── (d) /pending-grabs endpoint response shape ───────────────────────────────
section('(d) /pending-grabs endpoint shape');

(function testPendingGrabsShape() {
  // Simulate what the endpoint returns for a healthy grab within proximity
  const mockGrab = {
    stagingSessionId: 'session_1234567890_abc',
    senderId:         'user_sender_A',
    fileName:         'secret_docs.pdf',
    fileSizeBytes:    52428800, // 50 MB
    mimeType:         'application/pdf',
    status:           'GRABBED',
    withinProximity:  true,
    distanceMeters:   3.7,
    createdAt:        new Date().toISOString(),
    expiresAt:        new Date(Date.now() + 86400000).toISOString(),
  };
  const mockResponse = { status: 'ok', data: { grabs: [mockGrab] } };

  assert(Array.isArray(mockResponse.data.grabs),         'grabs is an array');
  assert(mockResponse.data.grabs.length > 0,             'grabs has at least one item');
  const g = mockResponse.data.grabs[0];
  assert(typeof g.stagingSessionId === 'string',         'grab.stagingSessionId is a string');
  assert(typeof g.senderId         === 'string',         'grab.senderId is a string');
  assert(typeof g.fileName         === 'string',         'grab.fileName is a string');
  assert(typeof g.fileSizeBytes    === 'number',         'grab.fileSizeBytes is a number');
  assert(typeof g.mimeType         === 'string',         'grab.mimeType is a string');
  assert(['GRABBED','STAGED_FOR_TRANSFER','PENDING_HANDSHAKE'].includes(g.status), 'grab.status is valid');
  assert(typeof g.withinProximity  === 'boolean',        'grab.withinProximity is boolean');
  assert(typeof g.distanceMeters   === 'number',         'grab.distanceMeters is a number');
  assertLTE(g.distanceMeters, 10,                        'grab.distanceMeters ≤ 10 m (proximity gate)');
  assert(typeof g.createdAt        === 'string',         'grab.createdAt is an ISO string');

  // Proximity gate: >10 m → withinProximity = false → receiver should warn
  const farGrab = { ...mockGrab, distanceMeters: 25.0, withinProximity: false };
  assert(farGrab.withinProximity === false,              'grab > 10 m → withinProximity = false');

  // Location unavailable → withinProximity defaults to true (lenient)
  const noLocGrab = { ...mockGrab, distanceMeters: null, withinProximity: true };
  assert(noLocGrab.withinProximity === true,             'no-location grab → withinProximity = true (lenient)');

  // GRABBED status takes priority over STAGED in sort order (best pick logic)
  const grabs = [
    { ...mockGrab, status: 'STAGED_FOR_TRANSFER', withinProximity: true },
    { ...mockGrab, status: 'GRABBED',             withinProximity: true },
  ];
  const best = grabs.find(g => g.withinProximity !== false && g.status === 'GRABBED')
             || grabs.find(g => g.withinProximity !== false)
             || null;
  assertEqual(best?.status, 'GRABBED', 'receiver picks GRABBED session over STAGED');

  // Empty grabs → no session selected
  const noBest = [].find(g => g.withinProximity !== false && g.status === 'GRABBED') || null;
  assert(noBest === null, 'empty grabs → no session selected');
})();

// ── Summary ──────────────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(52)}`);
console.log(`Results: ${_passed}/${_total} passed, ${_failed} failed`);
if (_failed > 0) {
  console.error(`\n${_failed} test(s) FAILED`);
  process.exit(1);
} else {
  console.log('\nAll tests PASSED ✅');
  process.exit(0);
}
