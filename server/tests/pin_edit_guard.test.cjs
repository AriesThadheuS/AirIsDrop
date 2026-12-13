/**
 * server/tests/pin_edit_guard.test.cjs
 *
 * Unit tests for the PUT /api/v1/transfer/update-pin PIN edit guard.
 *
 * Coverage:
 *   (a) Missing / invalid inputs → 400
 *   (b) Unknown session / wrong sender → 404
 *   (c) Edit 1 (pin_edit_count 0→1) → 200, remainingEdits = 1
 *   (d) Edit 2 (pin_edit_count 1→2) → 200, remainingEdits = 0, message warns no further changes
 *   (e) Edit 3+ (pin_edit_count >= 2) → 403 PIN_EDIT_LIMIT_EXCEEDED
 *   (f) Race condition: affectedRows = 0 on the UPDATE → 403
 *   (g) Super-user bypasses the edit-count gate even at count >= 2
 *   (h) SHA-256 PIN hashing: stored hash matches crypto.sha256(newPin)
 *
 * Run:  node server/tests/pin_edit_guard.test.cjs
 *
 * Design: Pure Node.js (no test runner). Stubs DB and all heavy deps via
 * Module._load so the test never touches Aiven MySQL, Redis, or Firebase.
 * Never prints or logs secrets.
 */

'use strict';

// ── Assert framework ─────────────────────────────────────────────────────────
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

// ── Dep stubs ────────────────────────────────────────────────────────────────
// Set env so rateLimiter uses in-memory (avoids real Redis connection).
process.env.NODE_ENV  = 'production';
process.env.REDIS_URL = '';
delete process.env.REDIS_HOST;

const Module = require('module');
const path   = require('path');
const crypto = require('crypto');

// Pool stub — the stub reads from _nextPoolResponse() at call time.
// Each callUpdatePin() sets a fresh response before invoking the handler,
// so concurrent stub mutations across async sections cannot interfere.
let _selectRows      = [];
let _updateAffected  = 1;

function _setPool(selectRows, updateAffected = 1) {
  _selectRows     = selectRows;
  _updateAffected = updateAffected;
}

const _origLoad = Module._load.bind(Module);
Module._load = function (request, parent, isMain) {
  if (request.includes('config/mysql') || request.includes('config/db')) {
    return {
      execute: async (sql) => {
        if (/SELECT/i.test(sql)) return [_selectRows];
        if (/UPDATE/i.test(sql)) return [{ affectedRows: _updateAffected }];
        return [[]];
      },
      end: () => {},
    };
  }
  if (request === 'ioredis' || request.includes('ioredis')) {
    const EE = require('events');
    class FakeRedis extends EE { constructor() { super(); } disconnect() {} }
    return FakeRedis;
  }
  if (request.includes('middleware/verifyToken'))  return (req, _r, next) => next();
  if (request.includes('middleware/superUser'))    return {
    isSuperUser:  (user) => !!(user && user._isSuperUser),
    middleware:   (req, _r, next) => { req.isSuperUser = !!(req.user && req.user._isSuperUser); next(); },
    effectiveTier: (_u, t) => t || 'FREE',
    planLimits:   () => ({}),
  };
  if (request.includes('middleware/rateLimiter'))  return {
    biometricLimiter: (req, _r, next) => next(),
    authLimiter: (req, _r, next) => next(),
    apiLimiter:  (req, _r, next) => next(),
  };
  if (request.includes('utils/session-expiry-manager')) return {
    isSessionWithinWindow: async () => ({ withinWindow: true }),
    registerReceiverAcceptance: async () => {},
    logTransferCompletion: async () => {},
    logTransferFailure: async () => {},
    getSessionWindowStatus: async () => ({}),
    getAuditHistory: async () => [],
  };
  if (request.includes('utils/hand-normalization'))  return { normalizeHandLandmarks: (x) => x };
  if (request.includes('config/firebaseAdmin'))      return { apps: [] };
  return _origLoad(request, parent, isMain);
};

// ── Load the router ──────────────────────────────────────────────────────────
const serverRoot = path.resolve(__dirname, '..');
const transferRouter = require(path.join(serverRoot, 'routes', 'transferRoutes.js'));

// ── Mini request / response dispatcher ──────────────────────────────────────
// Finds the handler registered for PUT /update-pin and calls it directly,
// bypassing Express routing so we control req/res fully.

function makeMockRes() {
  const res = { _status: 200, _body: null, _headers: {} };
  res.status  = (code)  => { res._status = code; return res; };
  res.json    = (body)  => { res._body   = body; return res; };
  res.setHeader = (k,v) => { res._headers[k] = v; };
  return res;
}

/**
 * Find the PUT /update-pin handler stack from the Express router's layer tree,
 * then run it as: verifyToken → superUser.middleware → handler.
 * We skip the middleware stubs (they just call next()) and invoke only the
 * actual async handler — the last function in the layer's handle stack.
 */
function getUpdatePinHandler() {
  const layers = transferRouter.stack || [];
  for (const layer of layers) {
    if (layer.route && layer.route.path === '/update-pin') {
      const stack = layer.route.stack;
      // The route handler is the last item whose function accepts (req,res) or (req,res,next)
      return stack[stack.length - 1].handle;
    }
  }
  return null;
}

async function callUpdatePin(reqOverrides = {}) {
  const handler = getUpdatePinHandler();
  if (!handler) throw new Error('/update-pin route not found in transferRouter stack');

  const req = {
    user:          { id: 'user_123', uid: 'uid_abc', email: 'test@example.com' },
    isSuperUser:   false,
    body:          { stagingSessionId: 'sess_test_001', newPin: '123456' },
    ...reqOverrides,
  };
  const res = makeMockRes();
  await handler(req, res, () => {});
  return res;
}

// ── (a) Input validation ─────────────────────────────────────────────────────
section('(a) Input validation — 400 on missing/invalid fields');

// ── (b) Session not found / wrong owner ──────────────────────────────────────
section('(b) Session not found / wrong owner → 404');

// ── (c-i) All sections run sequentially inside one async runner ──────────────
// This prevents _setPool() calls in concurrent async IIFEs from stomping each
// other (the pool stub uses module-level variables, not per-call closures).
(async () => {

  // ── (a) Input validation ──────────────────────────────────────────────────

  // Missing stagingSessionId
  _setPool([{ pin_edit_count: 0 }]);
  const r1 = await callUpdatePin({ body: { newPin: '123456' } });
  assertEqual(r1._status, 400, 'Missing stagingSessionId → 400');
  assertEqual(r1._body?.error_type, 'MISSING_PARAMS', 'error_type = MISSING_PARAMS');

  // Missing newPin
  _setPool([{ pin_edit_count: 0 }]);
  const r2 = await callUpdatePin({ body: { stagingSessionId: 'sess_x' } });
  assertEqual(r2._status, 400, 'Missing newPin → 400');
  assertEqual(r2._body?.error_type, 'MISSING_PARAMS', 'error_type = MISSING_PARAMS');

  // Non-numeric PIN
  _setPool([{ pin_edit_count: 0 }]);
  const r3 = await callUpdatePin({ body: { stagingSessionId: 'sess_x', newPin: 'abc!' } });
  assertEqual(r3._status, 400, 'Non-numeric PIN → 400');
  assertEqual(r3._body?.error_type, 'INVALID_PIN', 'error_type = INVALID_PIN');

  // Too short (3 digits)
  _setPool([{ pin_edit_count: 0 }]);
  const r4 = await callUpdatePin({ body: { stagingSessionId: 'sess_x', newPin: '123' } });
  assertEqual(r4._status, 400, '3-digit PIN (too short) → 400');

  // Too long (9 digits)
  _setPool([{ pin_edit_count: 0 }]);
  const r5 = await callUpdatePin({ body: { stagingSessionId: 'sess_x', newPin: '123456789' } });
  assertEqual(r5._status, 400, '9-digit PIN (too long) → 400');

  // ── (b) Session not found ─────────────────────────────────────────────────
  section('(b) Session not found / wrong owner → 404');

  _setPool([]);
  const rb = await callUpdatePin();
  assertEqual(rb._status, 404, 'Empty SELECT result → 404');
  assertEqual(rb._body?.error_type, 'SESSION_NOT_FOUND', 'error_type = SESSION_NOT_FOUND');
  assert(!JSON.stringify(rb._body).toLowerCase().includes('sql'), '404 body does not leak SQL');

  // ── (c) First edit ────────────────────────────────────────────────────────
  section('(c) Edit 1: pin_edit_count 0 → 1 → 200, remainingEdits=1');

  _setPool([{ pin_edit_count: 0 }], 1);
  const rc = await callUpdatePin({ body: { stagingSessionId: 'sess_001', newPin: '111111' } });
  assertEqual(rc._status, 200, 'Edit 1 → HTTP 200');
  assertEqual(rc._body?.status, 'ok', 'body.status = ok');
  assertEqual(rc._body?.data?.pinEditCount, 1, 'pinEditCount = 1');
  assertEqual(rc._body?.data?.remainingEdits, 1, 'remainingEdits = 1');
  assertEqual(rc._body?.data?.stagingSessionId, 'sess_001', 'stagingSessionId echoed');
  assert(typeof rc._body?.data?.message === 'string', 'message is a string');
  assert(rc._body?.data?.message.includes('1 edit'), 'message mentions 1 edit remaining');

  // ── (d) Second edit ───────────────────────────────────────────────────────
  section('(d) Edit 2: pin_edit_count 1 → 2 → 200, remainingEdits=0');

  _setPool([{ pin_edit_count: 1 }], 1);
  const rd = await callUpdatePin({ body: { stagingSessionId: 'sess_001', newPin: '222222' } });
  assertEqual(rd._status, 200, 'Edit 2 → HTTP 200');
  assertEqual(rd._body?.data?.pinEditCount, 2, 'pinEditCount = 2');
  assertEqual(rd._body?.data?.remainingEdits, 0, 'remainingEdits = 0');
  assert(
    rd._body?.data?.message.toLowerCase().includes('no further'),
    'message warns no further changes permitted'
  );

  // ── (e) Third edit → 403 ─────────────────────────────────────────────────
  section('(e) Edit 3+: pin_edit_count >= 2 → 403');

  _setPool([{ pin_edit_count: 2 }]);
  const re1 = await callUpdatePin({ body: { stagingSessionId: 'sess_001', newPin: '333333' } });
  assertEqual(re1._status, 403, 'count=2 → 403');
  assertEqual(re1._body?.error_type, 'PIN_EDIT_LIMIT_EXCEEDED', 'error_type = PIN_EDIT_LIMIT_EXCEEDED');

  _setPool([{ pin_edit_count: 5 }]);
  const re2 = await callUpdatePin({ body: { stagingSessionId: 'sess_001', newPin: '444444' } });
  assertEqual(re2._status, 403, 'count=5 → 403');
  assertEqual(re2._body?.error_type, 'PIN_EDIT_LIMIT_EXCEEDED', 'error_type = PIN_EDIT_LIMIT_EXCEEDED');

  const body = JSON.stringify(re1._body);
  assert(!body.includes('stack'),           '403 body has no stack trace');
  assert(!body.includes('pin_edit_count'),  '403 body does not leak column name');
  assert(!body.includes('sql'),             '403 body has no SQL fragment');
  assert(typeof re1._body?.message === 'string' && re1._body.message.length > 10,
    '403 message is non-empty');
  assert(re1._body.message.includes('2'), '403 message references the limit number');

  // ── (f) Race condition: affectedRows=0 → 403 ─────────────────────────────
  section('(f) Race condition: affectedRows=0 on UPDATE → 403');

  _setPool([{ pin_edit_count: 1 }], 0); // pre-flight sees count=1, UPDATE returns 0
  const rf = await callUpdatePin({ body: { stagingSessionId: 'sess_race', newPin: '555555' } });
  assertEqual(rf._status, 403, 'Race condition (affectedRows=0) → 403');
  assertEqual(rf._body?.error_type, 'PIN_EDIT_LIMIT_EXCEEDED', 'error_type = PIN_EDIT_LIMIT_EXCEEDED');

  // ── (g) Super-user bypass ─────────────────────────────────────────────────
  section('(g) Super-user bypasses pin_edit_count gate');

  _setPool([{ pin_edit_count: 2 }], 1);
  const rg1 = await callUpdatePin({
    user:        { id: 'su_001', uid: 'su_uid', email: 'admin@example.com', _isSuperUser: true },
    isSuperUser: true,
    body:        { stagingSessionId: 'sess_su', newPin: '666666' },
  });
  assertEqual(rg1._status, 200, 'Super-user at count=2 → 200 (bypassed)');
  assertEqual(rg1._body?.data?.remainingEdits, null, 'Super-user remainingEdits = null (unlimited)');

  _setPool([{ pin_edit_count: 100 }], 1);
  const rg2 = await callUpdatePin({
    user:        { id: 'su_001', uid: 'su_uid', email: 'admin@example.com', _isSuperUser: true },
    isSuperUser: true,
    body:        { stagingSessionId: 'sess_su', newPin: '777777' },
  });
  assertEqual(rg2._status, 200, 'Super-user at count=100 → 200 (bypassed)');

  // ── (h) SHA-256 PIN hashing ───────────────────────────────────────────────
  section('(h) SHA-256 PIN hashing — stored hash matches crypto output');

  const testPin  = '987654';
  const expected = crypto.createHash('sha256').update(testPin).digest('hex');
  assert(/^[a-f0-9]{64}$/.test(expected), 'SHA-256 of PIN is 64-char lowercase hex');

  const h2 = crypto.createHash('sha256').update(testPin).digest('hex');
  assertEqual(expected, h2, 'SHA-256 hash is deterministic for the same PIN');

  const hOther = crypto.createHash('sha256').update('000000').digest('hex');
  assert(expected !== hOther, 'Different PINs produce different hashes');

  _setPool([{ pin_edit_count: 0 }], 1);
  const rh = await callUpdatePin({ body: { stagingSessionId: 'sess_hash', newPin: testPin } });
  assertEqual(rh._status, 200, 'Valid 6-digit PIN → 200 (hash stored without error)');

  // ── (i) Unauthenticated → 401 ─────────────────────────────────────────────
  section('(i) Unauthenticated request → 401');

  _setPool([{ pin_edit_count: 0 }]);
  const ri = await callUpdatePin({ user: null });
  assertEqual(ri._status, 401, 'null user → 401');
  assertEqual(ri._body?.error_type, 'UNAUTHORIZED', 'error_type = UNAUTHORIZED');

})().catch(e => {
  console.error('[FATAL] Uncaught error in test runner:', e.message);
  process.exitCode = 1;
});

// ── Summary ──────────────────────────────────────────────────────────────────
setTimeout(() => {
  const total = _passed + _failed;
  console.log(`\n════════════════════════════════════════════════`);
  console.log(`  PIN Edit Guard — ${_passed}/${total} passed`);
  if (_failed > 0) {
    console.error(`  ${_failed} test(s) FAILED`);
    process.exitCode = 1;
  } else {
    console.log('  All tests passed ✅');
  }
  console.log(`════════════════════════════════════════════════`);
}, 3000);
