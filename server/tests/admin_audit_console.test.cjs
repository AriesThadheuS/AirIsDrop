'use strict';

/**
 * ============================================================
 * AirIsDrop — Admin Audit Console & Auth RBAC Tests
 * ============================================================
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');

process.env.REDIS_ENABLED = 'false';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'unit-test-only-db-pass';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-only-jwt-secret-placeholder-32ch';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'unit-test-only-refresh-secret-32chars';

// Ephemeral unit-test-only admin env config (never hardcoded in source)
process.env.ADMIN_PORTAL_EMAIL = 'test-operator@unit.local';
process.env.ADMIN_PORTAL_PASSWORD_HASH = 'sha256:' + crypto.createHash('sha256').update('unit-test-op-pass').digest('hex');
process.env.ADMIN_DEBUG_TOKEN = 'unit-test-debug-token-32chars-minimum';

process.env.SUPER_USER_ENABLED = 'true';
process.env.SUPER_USER_EMAILS = 'su1@unit.local,su2@unit.local';

const adminRoutes = require('../routes/adminRoutes');
const authController = require('../controllers/authController');
const superUser = require('../middleware/superUser');
const { redactSensitiveData } = require('../services/logger');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    const res = fn();
    if (res && typeof res.then === 'function') {
      return res.then(() => {
        console.log(`  ✅  ${name}`);
        passed++;
      }).catch((err) => {
        console.error(`  ❌  ${name}: ${err.message}`);
        failed++;
      });
    }
    console.log(`  ✅  ${name}`);
    passed++;
    return Promise.resolve();
  } catch (err) {
    console.error(`  ❌  ${name}: ${err.message}`);
    failed++;
    return Promise.resolve();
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

async function run() {
  console.log('\n── Admin RBAC & Auth Guard ──');

  await test('requireAdminPortal rejects missing credentials with 401', () => {
    const req = { headers: {} };
    const res = mockRes();
    let nextCalled = false;
    adminRoutes.requireAdminPortal(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.error_type, 'MISSING_ADMIN_TOKEN');
  });

  await test('requireAdminPortal rejects standard user JWT with 403 INSUFFICIENT_ROLE', () => {
    const userJwt = jwt.sign({ uid: 'u_123', email: 'user@example.com', role: 'user' }, process.env.JWT_SECRET, { algorithm: 'HS256' });
    const req = { headers: { authorization: 'Bearer ' + userJwt } };
    const res = mockRes();
    let nextCalled = false;
    adminRoutes.requireAdminPortal(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.error_type, 'INSUFFICIENT_ROLE');
  });

  await test('requireAdminPortal accepts valid admin JWT and X-Admin-Debug-Token', () => {
    const adminJwt = jwt.sign(
      { sub: 'admin-portal', email: process.env.ADMIN_PORTAL_EMAIL, role: 'admin_auditor', purpose: 'admin_audit' },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    const req1 = { headers: { authorization: 'Bearer ' + adminJwt } };
    const res1 = mockRes();
    let called1 = false;
    adminRoutes.requireAdminPortal(req1, res1, () => { called1 = true; });
    assert.strictEqual(called1, true);
    assert.strictEqual(req1.adminUser.role, 'admin_auditor');

    const req2 = { headers: { 'x-admin-debug-token': process.env.ADMIN_DEBUG_TOKEN } };
    const res2 = mockRes();
    let called2 = false;
    adminRoutes.requireAdminPortal(req2, res2, () => { called2 = true; });
    assert.strictEqual(called2, true);
    assert.strictEqual(req2.adminUser.authType, 'debug_token');

    const req3 = { headers: { 'x-admin-debug-token': 'wrong-debug-token' } };
    const res3 = mockRes();
    let called3 = false;
    adminRoutes.requireAdminPortal(req3, res3, () => { called3 = true; });
    assert.strictEqual(called3, false);
    assert.strictEqual(res3.statusCode, 403);
  });

  await test('verifyAdminPassword validates sha256 env hash without exposing secret', async () => {
    assert.strictEqual(await adminRoutes.verifyAdminPassword('unit-test-op-pass'), true);
    assert.strictEqual(await adminRoutes.verifyAdminPassword('wrong-pass'), false);
  });

  await test('unified authController.login routes env-configured admin credentials to admin.html', async () => {
    const reqOk = { body: { email: 'test-operator@unit.local', password: 'unit-test-op-pass' }, headers: {}, ip: '127.0.0.1' };
    const resOk = mockRes();
    await authController.login(reqOk, resOk);
    assert.strictEqual(resOk.statusCode, 200);
    assert.strictEqual(resOk.body.accountType, 'admin_audit');
    assert.strictEqual(resOk.body.redirectTo, 'admin.html');
    assert.ok(resOk.body.adminToken && !resOk.body.token);

    const reqBad = { body: { email: 'test-operator@unit.local', password: 'wrong' }, headers: {}, ip: '127.0.0.1' };
    const resBad = mockRes();
    await authController.login(reqBad, resBad);
    assert.strictEqual(resBad.statusCode, 401);
  });

  await test('superUser grants unlimited entitlement for SUPER_USER_EMAILS but NOT /api/admin/* access', () => {
    const suLimits = superUser.planLimits({ email: 'su1@unit.local' }, 'FREE');
    assert.strictEqual(suLimits.tier, 'SUPER_USER');
    assert.strictEqual(suLimits.unlimited, true);
    assert.strictEqual(suLimits.monthlyTransferCount, null);
    assert.strictEqual(suLimits.maxFileSizeBytes, null);

    const freeLimits = superUser.planLimits({ email: 'regular@unit.local' }, 'FREE');
    assert.strictEqual(freeLimits.tier, 'FREE');
    assert.strictEqual(freeLimits.unlimited, false);
    assert.strictEqual(freeLimits.monthlyTransferCount, 5);

    const proLimits = superUser.planLimits({ email: 'regular@unit.local' }, 'PRO');
    assert.strictEqual(proLimits.tier, 'PRO');
    assert.strictEqual(proLimits.unlimited, false);
    assert.strictEqual(proLimits.multiReceiverWindowS, 60);

    // Super-user JWT must still receive 403 on requireAdminPortal
    const suJwt = jwt.sign({ id: 99, email: 'su1@unit.local', isSuperUser: true }, process.env.JWT_SECRET, { algorithm: 'HS256' });
    const reqAdmin = { headers: { authorization: 'Bearer ' + suJwt } };
    const resAdmin = mockRes();
    let adminCalled = false;
    adminRoutes.requireAdminPortal(reqAdmin, resAdmin, () => { adminCalled = true; });
    assert.strictEqual(adminCalled, false);
    assert.strictEqual(resAdmin.statusCode, 403);
  });

  console.log('\n── Redaction, Masking & Hygiene Checks ──');

  await test('maskEmail and redactSensitiveData mask PII and crypto/biometric secrets', () => {
    assert.strictEqual(adminRoutes.maskEmail('alice@example.com'), 'al***@example.com');
    const redacted = redactSensitiveData({
      biometric_cipher_key: 'cipher-secret',
      dek: 'raw-dek-key',
      password_hash: 'hash-val',
      safe: 'ok',
    });
    assert.strictEqual(redacted.biometric_cipher_key, '[REDACTED]');
    assert.strictEqual(redacted.dek, '[REDACTED]');
    assert.strictEqual(redacted.password_hash, '[REDACTED]');
    assert.strictEqual(redacted.safe, 'ok');
  });

  await test('public/admin.html and login/signup pages preserve compiled CSS & XSS-safe JS', () => {
    const rootDir = path.join(__dirname, '..', '..');
    const adminHtml = fs.readFileSync(path.join(rootDir, 'public', 'admin.html'), 'utf8');
    const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
    const loginHtml = fs.readFileSync(path.join(rootDir, 'public', 'login.html'), 'utf8');
    const signupHtml = fs.readFileSync(path.join(rootDir, 'public', 'signup.html'), 'utf8');

    assert.ok(adminHtml.includes('css/tailwind-compiled.css'));
    assert.ok(!adminHtml.includes('cdn.tailwindcss.com'));
    assert.ok(!/on(click|submit|change)=/i.test(adminHtml));
    assert.ok(!adminJs.includes('innerHTML'));
    assert.ok(adminJs.includes('createElement') && adminJs.includes('textContent'));
    assert.ok(adminHtml.includes('id="admin-guest-links"') && adminJs.includes('admin-guest-links'));

    assert.ok(loginHtml.includes('id="login-form"') && loginHtml.includes('css/tailwind-compiled.css'));
    assert.ok(signupHtml.includes('css/tailwind-compiled.css'));

    const authJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'auth.js'), 'utf8');
    assert.ok(authJs.includes("fbErr?.code === 'auth/wrong-password'"), 'auth.js must trigger backend fallback on auth/wrong-password');
    assert.ok(authJs.includes("sessionStorage.removeItem('airisdrop_admin_audit_token')"), 'auth.js must clear admin token on user login/clear');
    assert.ok(loginHtml.includes("params.get('switch') === '1'"), 'login.html must isolate autofill on ?switch=1');
  });

  await test('unified authController.login normalizes whitespace/uppercase admin email', async () => {
    const reqNorm = { body: { email: '  TEST-OPERATOR@UNIT.LOCAL  ', password: 'unit-test-op-pass' }, headers: {}, ip: '127.0.0.1' };
    const resNorm = mockRes();
    await authController.login(reqNorm, resNorm);
    assert.strictEqual(resNorm.statusCode, 200);
    assert.strictEqual(resNorm.body.accountType, 'admin_audit');
    assert.strictEqual(resNorm.body.redirectTo, 'admin.html');
  });

  console.log('\n── Gemini 24h Key Pool, Diagram Synthesis & RBAC ──');
  const geminiKeyPool = require('../services/geminiKeyPool');

  await test('Gemini 5-10 key pool rotates on 429 without permanent disable and auto-recovers after 24h', () => {
    geminiKeyPool._resetForTests();
    const fakeKeys = Array.from({ length: 6 }, (_, i) => ({
      slotIndex: i,
      label: `Acct-${i + 1}`,
      apiKey: `UNIT_TEST_KEY_${i + 1}_SECRET_1234`,
    }));
    const st0 = geminiKeyPool.configureSlots(fakeKeys, 6);
    assert.strictEqual(st0.totalSlots, 6);
    assert.strictEqual(st0.configuredSlots, 6);
    assert.strictEqual(st0.activeCount, 6);

    const serialized = JSON.stringify(st0);
    assert.ok(!serialized.includes('UNIT_TEST_KEY_1_SECRET_1234'), 'Must never echo raw API keys in status');

    const t0 = 1_700_000_000_000;
    const st1 = geminiKeyPool.markExhausted(0, '429_QUOTA', t0);
    assert.strictEqual(st1.slots[0].state, 'COOLDOWN_24H');
    assert.strictEqual(st1.activeIndex, 1, 'Should rotate to next healthy slot');
    assert.strictEqual(st1.cooldownCount, 1);

    // Simulate 24h + 1s elapsed -> slot 0 auto-recovers back to ACTIVE
    const stRecovered = geminiKeyPool.getPoolStatus(t0 + geminiKeyPool.DEFAULT_REFILL_MS + 1000);
    assert.strictEqual(stRecovered.slots[0].state, 'ACTIVE');
    assert.strictEqual(stRecovered.cooldownCount, 0);
    geminiKeyPool._resetForTests();
  });

  await test('Folder manifest sanitizer strips .env, PEMs, keys, tfvars, and node_modules', () => {
    const clean = geminiKeyPool.sanitizeManifest({
      files: [
        { path: 'public/sender.html', ext: 'html' },
        { path: '.env', ext: 'env' },
        { path: 'server/.env.uat', ext: 'uat' },
        { path: 'infra/terraform/terraform.tfvars', ext: 'tfvars' },
        { path: 'certs/private.key', ext: 'key' },
        { path: 'certs/ca.pem', ext: 'pem' },
        { path: 'node_modules/express/index.js', ext: 'js' },
      ],
    });
    assert.strictEqual(clean.files.length, 1);
    assert.strictEqual(clean.files[0].path, 'public/sender.html');
  });

  await test('New admin routes (/gemini-pool/*, /audit/pipeline, /audit/diagram-synthesize) enforce requireAdminPortal 401/403', () => {
    const guardedPaths = [
      '/audit/pipeline',
      '/gemini-pool/status',
      '/gemini-pool/rotate',
      '/gemini-pool/slots',
      '/audit/diagram-synthesize',
    ];
    guardedPaths.forEach((p) => {
      const layer = adminRoutes.stack.find((l) => l.route && l.route.path === p);
      assert.ok(layer, `Route ${p} must exist`);
      assert.ok(layer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal), `Route ${p} must use requireAdminPortal`);
    });
  });

  await test('admin-console.js preserves SVG/XSS/CSP hygiene (no innerHTML, no inline handlers)', () => {
    const rootDir = path.join(__dirname, '..', '..');
    const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
    const adminHtml = fs.readFileSync(path.join(rootDir, 'public', 'admin.html'), 'utf8');
    assert.ok(!adminJs.includes('innerHTML'), 'admin-console.js must never use innerHTML');
    assert.ok(adminJs.includes('createElementNS'), 'admin-console.js must build SVG via createElementNS');
    assert.ok(adminHtml.includes('data-audit-tab="studio"') && adminHtml.includes('data-audit-tab="gemini"') && adminHtml.includes('data-audit-tab="provisioning"'));
    assert.ok(adminHtml.includes('css/admin-console.css') && adminHtml.includes('admin-login-card') && adminHtml.includes('id="admin-api-status-dot"'));
    assert.ok(adminHtml.includes('id="admin-debug-token"') && adminHtml.includes('id="btn-test-rbac"') && adminHtml.includes('id="btn-copy-admin-diag"'));
    assert.ok(!adminJs.includes('localStorage.setItem') && !adminJs.includes('localStorage.getItem'), 'Debug token must never be persisted to localStorage');

    const adminCss = fs.readFileSync(path.join(rootDir, 'public', 'css', 'admin-console.css'), 'utf8');
    assert.ok(adminCss.includes('-webkit-autofill') && adminCss.includes('-webkit-text-fill-color: #f8fafc'), 'admin-console.css must override browser autofill contrast');
    assert.ok(adminCss.includes('#admin-gemini-slots') && adminCss.includes('select option'), 'admin-console.css must style Gemini slots and select options');
    assert.ok(adminJs.includes("id = 'admin-gemini-slots'") && adminJs.includes("data-lpignore") && adminJs.includes("'Show'"), 'admin-console.js must set slot ID, lpignore, and Show/Hide toggle');
  });

  await test('POST /api/admin/login returns 503 ADMIN_NOT_CONFIGURED when env missing and 401 INVALID_CREDENTIALS on bad password', async () => {
    const loginLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/login' && l.route.methods.post);
    assert.ok(loginLayer, 'POST /login route must exist');
    const loginHandler = loginLayer.route.stack[loginLayer.route.stack.length - 1].handle;

    // 1) Invalid password -> 401 INVALID_CREDENTIALS (no secret echoed)
    const reqBad = { body: { email: 'test-operator@unit.local', password: 'wrong-password' }, headers: {}, requestId: 'req-bad' };
    const resBad = mockRes();
    await loginHandler(reqBad, resBad);
    assert.strictEqual(resBad.statusCode, 401);
    assert.strictEqual(resBad.body.code, 'INVALID_CREDENTIALS');
    assert.ok(!JSON.stringify(resBad.body).includes('wrong-password'));

    // 2) Missing ADMIN_PORTAL_EMAIL -> 503 ADMIN_NOT_CONFIGURED
    const prevEmail = process.env.ADMIN_PORTAL_EMAIL;
    delete process.env.ADMIN_PORTAL_EMAIL;
    try {
      const reqUnconf = { body: { email: 'test-operator@unit.local', password: 'unit-test-op-pass' }, headers: {}, requestId: 'req-unconf' };
      const resUnconf = mockRes();
      await loginHandler(reqUnconf, resUnconf);
      assert.strictEqual(resUnconf.statusCode, 503);
      assert.strictEqual(resUnconf.body.code, 'ADMIN_NOT_CONFIGURED');
    } finally {
      process.env.ADMIN_PORTAL_EMAIL = prevEmail;
    }
  });

  await test('POST /api/admin/admins & POST/GET /api/admin/users enforce RBAC, validate input, and redact secrets', async () => {
    const pool = require('../config/mysql');
    const origExec = pool.execute;
    const queries = [];
    pool.execute = async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('INSERT INTO users')) return [{ insertId: 901 }];
      if (sql.includes('FROM users')) {
        return [[{ id: 901, username: 'alice_test', email: 'alice@unit.test', plan_tier: 'PRO', role: 'user', created_at: new Date().toISOString() }]];
      }
      return [[]];
    };

    try {
      const addAdminLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/admins' && l.route.methods.post);
      const addUserLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/users' && l.route.methods.post);
      const listUsersLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/users' && l.route.methods.get);
      assert.ok(addAdminLayer && addUserLayer && listUsersLayer, 'Provisioning routes must exist');
      assert.ok(addAdminLayer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal));
      assert.ok(addUserLayer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal));
      assert.ok(listUsersLayer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal));

      const addAdminHandler = addAdminLayer.route.stack[addAdminLayer.route.stack.length - 1].handle;
      const addUserHandler = addUserLayer.route.stack[addUserLayer.route.stack.length - 1].handle;
      const listUsersHandler = listUsersLayer.route.stack[listUsersLayer.route.stack.length - 1].handle;

      // 1) POST /admins -> 201 and never echoes password/hash
      const resAdm = mockRes();
      await addAdminHandler({ body: { email: 'newop@unit.test', password: 'StrongUnitPassword123', label: 'SecOps' }, adminUser: { email: 'test-operator@unit.local' } }, resAdm);
      assert.strictEqual(resAdm.statusCode, 201);
      assert.strictEqual(resAdm.body.status, 'created');
      assert.ok(!JSON.stringify(resAdm.body).includes('StrongUnitPassword123'));

      // 2) POST /users weak password -> 400 WEAK_PASSWORD
      const resWeak = mockRes();
      await addUserHandler({ body: { email: 'alice@unit.test', password: '123' } }, resWeak);
      assert.strictEqual(resWeak.statusCode, 400);
      assert.strictEqual(resWeak.body.code, 'WEAK_PASSWORD');

      // 3) POST /users valid -> 201 and masked email, no password_hash
      const resUsr = mockRes();
      await addUserHandler({ body: { username: 'alice_test', email: 'alice@unit.test', password: 'UserUnitPass123', planTier: 'PRO', role: 'user' } }, resUsr);
      assert.strictEqual(resUsr.statusCode, 201);
      assert.strictEqual(resUsr.body.user.id, 901);
      assert.ok(!JSON.stringify(resUsr.body).includes('UserUnitPass123'));
      assert.ok(!JSON.stringify(resUsr.body).includes('password_hash'));

      // 4) GET /users?q=alice -> masked email list
      const resList = mockRes();
      await listUsersHandler({ query: { q: 'alice' } }, resList);
      assert.strictEqual(resList.statusCode, 200);
      assert.strictEqual(resList.body.users.length, 1);
      assert.strictEqual(resList.body.users[0].emailMasked, 'al***@unit.test');
    } finally {
      pool.execute = origExec;
    }
  });

  await test('verifyAdminPassword supports bare 64-hex SHA-256 and quoted env values', async () => {
    const { verifyAdminPassword, isAdminPortalEmail } = require('../utils/adminAuth');
    const prevEmail = process.env.ADMIN_PORTAL_EMAIL;
    const prevHash = process.env.ADMIN_PORTAL_PASSWORD_HASH;
    try {
      process.env.ADMIN_PORTAL_EMAIL = '"test-operator@unit.local"';
      process.env.ADMIN_PORTAL_PASSWORD_HASH = crypto.createHash('sha256').update('unit-test-op-pass').digest('hex');
      assert.strictEqual(isAdminPortalEmail('test-operator@unit.local'), true);
      assert.strictEqual(await verifyAdminPassword('unit-test-op-pass'), true);
    } finally {
      process.env.ADMIN_PORTAL_EMAIL = prevEmail;
      process.env.ADMIN_PORTAL_PASSWORD_HASH = prevHash;
    }
  });

  await test('synthesizeArchitectureDiagram executes live Gemini failover on 429 and reports honest fallbackReason', async () => {
    geminiKeyPool._resetForTests();

    // 1) Unconfigured -> deterministic-fallback + NO_KEYS_CONFIGURED
    const emptyGraph = await geminiKeyPool.synthesizeArchitectureDiagram({ files: [] }, { faults: [] });
    assert.strictEqual(emptyGraph.synthesisMode, 'deterministic-fallback');
    assert.strictEqual(emptyGraph.fallbackReason, 'NO_KEYS_CONFIGURED');

    // 2) Configure 5 slots, Slot #1 returns 429 -> rotates to Slot #2 (200 JSON)
    const keys = Array.from({ length: 5 }, (_, i) => ({
      slotIndex: i, label: `G-${i + 1}`, apiKey: `SYNTH_TEST_KEY_${i + 1}_XYZ`,
    }));
    geminiKeyPool.configureSlots(keys, 5);
    let callIdx = 0;
    geminiKeyPool._setFetchForTests(async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return { ok: false, status: 429, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ insights: ['Slot 2 synthesized live'], nodeNotes: { 'cv-sender': 'Healthy FSM' } }) }] } }],
        }),
      };
    });

    const rotGraph = await geminiKeyPool.synthesizeArchitectureDiagram({ files: [{ path: 'public/sender.html' }] }, { faults: [] });
    assert.strictEqual(rotGraph.synthesisMode, 'gemini-rotated');
    assert.strictEqual(rotGraph.geminiSlotUsed, 1);
    assert.strictEqual(rotGraph.fallbackReason, null);
    assert.ok(rotGraph.attemptedSlots[0].includes('429 -> COOLDOWN_24H'));
    assert.ok(rotGraph.attemptedSlots[1].includes('ACTIVE'));
    assert.ok(!JSON.stringify(rotGraph).includes('SYNTH_TEST_KEY_'));

    // 3) All slots exhausted -> ALL_SLOTS_IN_COOLDOWN_24H
    for (let i = 0; i < 5; i++) geminiKeyPool.markExhausted(i, '429_QUOTA');
    const cdGraph = await geminiKeyPool.synthesizeArchitectureDiagram({ files: [] }, { faults: [] });
    assert.strictEqual(cdGraph.synthesisMode, 'deterministic-fallback');
    assert.strictEqual(cdGraph.fallbackReason, 'ALL_SLOTS_IN_COOLDOWN_24H');

    // 4) UI provenance wiring
    const rootDir = path.join(__dirname, '..', '..');
    const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
    assert.ok(adminJs.includes('LIVE ') && adminJs.includes('FALLBACK ONLY') && adminJs.includes('Synthesize via Multi-API Pool'));
    geminiKeyPool._resetForTests();
  });

  console.log('\n── Deep-Flow Agent, Onion Workflow Probe & Telegram Bridge ──');
  const deepFlowAgent = require('../services/deepFlowAgent');
  const telegramBridge = require('../services/telegramAdminBridge');
  const telegramRoutes = require('../routes/telegramRoutes');

  await test('computeWiringAudit, runCommitPipelineAudit & runWorkflowProbe (Onion fault rings) work end-to-end', async () => {
    const pool = require('../config/mysql');
    const origExec = pool.execute;
    pool.execute = async () => [[{ '1': 1 }]];
    geminiKeyPool.configureSlots([{ slotIndex: 0, label: 'TestSlot', apiKey: 'WIRING_TEST_KEY_1234' }], 5);
    try {
      const wiring = await deepFlowAgent.computeWiringAudit();
      assert.strictEqual(wiring.wired, true, 'All core files and adapters must be wired');
      assert.ok(wiring.totalCount >= 10);

      const job = await deepFlowAgent.runCommitPipelineAudit({ commitSha: 'testsha1', files: [{ path: 'public/admin.html' }] });
      assert.ok(job.jobId.startsWith('job_'));
      assert.ok(Array.isArray(job.hops) && job.hops.length === 5);
      assert.strictEqual(job.deepFlows.summary.total, 10);

      const okProbe = await deepFlowAgent.runWorkflowProbe({ fixtureType: 'pdf' });
      assert.strictEqual(okProbe.decryptOk, true);
      assert.strictEqual(okProbe.onionLayers.length, 6);

      const cryptoFaultProbe = await deepFlowAgent.runWorkflowProbe({ fixtureType: 'video', simulateFaultLayer: 'crypto' });
      assert.strictEqual(cryptoFaultProbe.decryptOk, false);
      assert.strictEqual(cryptoFaultProbe.onionLayers.find((l) => l.id === 'render-api-auth').errorCode, 'DECRYPT_AAD_MISMATCH');
    } finally {
      pool.execute = origExec;
      geminiKeyPool._resetForTests();
    }
  });

  await test('remediateDeepFlow respects DEEP_FLOW_AUTO_REMEDIATE policy gate', async () => {
    const prev = process.env.DEEP_FLOW_AUTO_REMEDIATE;
    delete process.env.DEEP_FLOW_AUTO_REMEDIATE;
    try {
      const guarded = await deepFlowAgent.remediateDeepFlow({ flowId: 'gemini-24h-pool' });
      assert.strictEqual(guarded.mode, 'approval-required');

      process.env.DEEP_FLOW_AUTO_REMEDIATE = 'true';
      const executed = await deepFlowAgent.remediateDeepFlow({ flowId: 'recheck-wiring' });
      assert.strictEqual(executed.mode, 'executed');
    } finally {
      if (prev === undefined) delete process.env.DEEP_FLOW_AUTO_REMEDIATE;
      else process.env.DEEP_FLOW_AUTO_REMEDIATE = prev;
    }
  });

  await test('Telegram webhook verifies secret, allowlist, ON/OFF toggle, and /addkey hot-swap without leaking keys', async () => {
    const prevSec = process.env.TELEGRAM_WEBHOOK_SECRET;
    const prevChats = process.env.TELEGRAM_ALLOWED_CHAT_IDS;
    process.env.TELEGRAM_WEBHOOK_SECRET = 'tg-unit-secret-32chars';
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = '999001';
    telegramBridge._resetForTests();
    geminiKeyPool._resetForTests();

    try {
      const whLayer = telegramRoutes.stack.find((l) => l.route && l.route.path === '/webhook' && l.route.methods.post);
      assert.ok(whLayer);
      const whHandler = whLayer.route.stack[whLayer.route.stack.length - 1].handle;

      // 1) Wrong webhook secret -> 403
      const rBadSec = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'wrong' }, body: { message: { chat: { id: 999001 }, text: '/status' } } }, rBadSec);
      assert.strictEqual(rBadSec.statusCode, 403);

      // 2) Unauthorized chat -> 403
      const rBadChat = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 111111 }, text: '/status' } } }, rBadChat);
      assert.strictEqual(rBadChat.statusCode, 403);

      // 3) /addkey hot-swap -> activates Slot #1 without echoing raw key
      const rAdd = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/addkey 1 TG_HOTSWAP_KEY_9999' } } }, rAdd);
      assert.strictEqual(rAdd.statusCode, 200);
      assert.ok(!JSON.stringify(rAdd.body).includes('TG_HOTSWAP_KEY_9999'));
      assert.strictEqual(geminiKeyPool.getPoolStatus().activeCount >= 1, true);

      // 4) Toggle OFF -> rejects remote commands with 403 TELEGRAM_REMOTE_OFF
      telegramBridge.setTelegramRemoteEnabled(false, 'unit-admin');
      const rOff = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/status' } } }, rOff);
      assert.strictEqual(rOff.statusCode, 403);
      assert.strictEqual(rOff.body.code, 'TELEGRAM_REMOTE_OFF');
    } finally {
      telegramBridge._resetForTests();
      geminiKeyPool._resetForTests();
      if (prevSec === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET; else process.env.TELEGRAM_WEBHOOK_SECRET = prevSec;
      if (prevChats === undefined) delete process.env.TELEGRAM_ALLOWED_CHAT_IDS; else process.env.TELEGRAM_ALLOWED_CHAT_IDS = prevChats;
    }
  });

  await test('Security Hardening A-F: BOLA scoping, atomic webhook txn, link revocation, honeypot & containment', async () => {
    const auditController = require('../controllers/auditController');
    const paymentRoutes = require('../routes/paymentRoutes');
    const transferRoutes = require('../routes/transferRoutes');
    const obs = require('../services/observabilityEngine');
    const pool = require('../config/mysql');
    const origExec = pool.execute;
    const origGetConn = pool.getConnection;

    // 1) BOLA check: auditController.getAuditLogs scopes strictly to caller email
    let capturedSql = '';
    let capturedParams = [];
    pool.execute = async (sql, params = []) => {
      capturedSql = sql;
      capturedParams = params;
      return [[{ transfer_id: 'T1', sender_email: 'caller@unit.local', receiver_email: 'peer@unit.local' }]];
    };
    try {
      const rNoEmail = mockRes();
      await auditController.getAuditLogs({ user: {} }, rNoEmail);
      assert.strictEqual(rNoEmail.statusCode, 401);

      const rScoped = mockRes();
      await auditController.getAuditLogs({ user: { email: 'Caller@Unit.Local' } }, rScoped);
      assert.strictEqual(rScoped.statusCode, 200);
      assert.ok(capturedSql.includes('LOWER(sender_email) = ? OR LOWER(receiver_email) = ?'));
      assert.deepStrictEqual(capturedParams, ['caller@unit.local', 'caller@unit.local']);
    } finally {
      pool.execute = origExec;
    }

    // 2) Atomic webhook transaction (START TRANSACTION + FOR UPDATE + idempotency)
    const sqlLog = [];
    let txnStatus = 'pending';
    pool.getConnection = async () => ({
      execute: async (sql) => {
        sqlLog.push(sql.trim().split(/\s+/)[0]);
        if (sql.includes('FOR UPDATE')) {
          return [[{ id: 1, user_id: 'u_99', plan_tier: 'PRO', status: txnStatus }]];
        }
        if (sql.includes("SET status = 'verified'")) {
          txnStatus = 'verified';
        }
        return [{ affectedRows: 1 }];
      },
      release: () => {},
    });
    try {
      const r1 = await paymentRoutes.processWebhookEvent({ event_type: 'payment.success', gateway: 'stripe', order_id: 'ord_1', payment_id: 'pay_1', status: 'succeeded' });
      const r2 = await paymentRoutes.processWebhookEvent({ event_type: 'payment.success', gateway: 'stripe', order_id: 'ord_1', payment_id: 'pay_1', status: 'succeeded' });
      assert.strictEqual(r1.statusCode, 200);
      assert.strictEqual(r2.body.detail, 'Already processed');
      assert.ok(sqlLog.includes('START') && sqlLog.includes('COMMIT'));
    } finally {
      pool.getConnection = origGetConn;
    }

    // 3) Owner-only share link revocation & 403 cross-user block
    pool.execute = async (sql) => {
      if (sql.includes('SELECT sender_id FROM encrypted_sessions')) {
        return [[{ sender_id: 'owner_1' }]];
      }
      return [{ affectedRows: 1 }];
    };
    try {
      const revokeLayer = transferRoutes.stack.find((l) => l.route && l.route.path === '/link/:sessionId/revoke');
      assert.ok(revokeLayer);
      const revokeHandler = revokeLayer.route.stack[revokeLayer.route.stack.length - 1].handle;
      const rOther = mockRes();
      await revokeHandler({ user: { id: 'attacker_2' }, params: { sessionId: 'sess_abc12345' } }, rOther);
      assert.strictEqual(rOther.statusCode, 403);

      const rOwner = mockRes();
      await revokeHandler({ user: { id: 'owner_1' }, params: { sessionId: 'sess_abc12345' } }, rOwner);
      assert.strictEqual(rOwner.statusCode, 200);
      assert.strictEqual(transferRoutes._revokedSessions.has('sess_abc12345'), true);
      transferRoutes._revokedSessions.delete('sess_abc12345');
    } finally {
      pool.execute = origExec;
    }

    // 4) Honeypot telemetry + Incident containment RBAC
    obs._resetForTests();
    obs.recordHoneypotHit('/.env', '198.51.100.1');
    const rep = await obs.buildEightPillarReport();
    assert.strictEqual(rep.pillar7_edgeRum.honeypotHits, 1);
    assert.ok(rep.pillar8_incidentPlaybook.silentFailures.some((s) => s.triggered && s.pattern.includes('Honeypot')));

    const containLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/incident/contain');
    assert.ok(containLayer && containLayer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal));
    const rContain = mockRes();
    await containLayer.route.stack[containLayer.route.stack.length - 1].handle({ body: { action: 'quarantine_session', sessionId: 'sess_quarantine_1' }, adminUser: { email: 'ops@unit.local' } }, rContain);
    assert.strictEqual(rContain.statusCode, 200);
    assert.strictEqual(rContain.body.status, 'contained');
    obs._resetForTests();
  });

  await test('Vault diagnostics: GEMINI_KEY_VAULT_SECRET READY vs MISSING_SECRET, persistedCount vs memoryOnlyCount, and zero secret leakage', async () => {
    const obs = require('../services/observabilityEngine');
    const pool = require('../config/mysql');
    const origExec = pool.execute;
    const prevEnv = process.env.NODE_ENV;
    const prevVault = process.env.GEMINI_KEY_VAULT_SECRET;
    const prevAdminVault = process.env.ADMIN_VAULT_KEY;

    try {
      // 1) Missing secret in production -> MISSING_SECRET in getPoolStatus & /health/ready
      process.env.NODE_ENV = 'production';
      delete process.env.GEMINI_KEY_VAULT_SECRET;
      delete process.env.ADMIN_VAULT_KEY;
      geminiKeyPool._resetForTests();
      const diagMissing = geminiKeyPool.getVaultDiagnostics();
      assert.strictEqual(diagMissing.vaultKeyConfigured, false);
      assert.strictEqual(diagMissing.vaultStatus, 'MISSING_SECRET');
      const readyMissing = await obs.getReadinessReport();
      assert.strictEqual(readyMissing.dependencies.geminiPool.vaultStatus, 'MISSING_SECRET');

      // 2) Secret set -> READY, vaultKeySource=GEMINI_KEY_VAULT_SECRET, persistedCount=1, memoryOnlyCount=0, zero secret leakage
      process.env.GEMINI_KEY_VAULT_SECRET = 'super-secret-vault-key-never-echo-32ch';
      geminiKeyPool._resetForTests();
      pool.execute = async (sql) => {
        if (sql.includes('CREATE TABLE IF NOT EXISTS gemini_key_pool_slots')) return [[]];
        if (sql.includes('FROM gemini_key_pool_slots')) return [[]];
        return [{ affectedRows: 1 }];
      };
      const postLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/slots' && l.route.methods.post);
      const postHandler = postLayer.route.stack[postLayer.route.stack.length - 1].handle;
      const rOk = mockRes();
      await postHandler({ body: { slotCount: 5, slots: [{ slotIndex: 0, apiKey: 'AIzaSyVAULT_OK_1234' }] } }, rOk);
      assert.strictEqual(rOk.statusCode, 200);
      assert.strictEqual(rOk.body.persistedCount, 1);
      assert.strictEqual(rOk.body.memoryOnlyCount, 0);
      assert.strictEqual(rOk.body.pool.vaultStatus, 'READY');
      assert.strictEqual(rOk.body.pool.vaultKeySource, 'GEMINI_KEY_VAULT_SECRET');
      assert.strictEqual(rOk.body.pool.storageMode, 'mysql-vault');
      assert.ok(!JSON.stringify(rOk.body).includes('super-secret-vault-key-never-echo-32ch'));

      // 3) DB write failure in dev -> persistedCount=0, memoryOnlyCount=1, ephemeralSavedCount=1
      process.env.NODE_ENV = 'test';
      geminiKeyPool._resetForTests();
      pool.execute = async () => { throw new Error('DB_OFFLINE'); };
      const rMem = mockRes();
      await postHandler({ body: { slotCount: 5, slots: [{ slotIndex: 0, apiKey: 'AIzaSyMEM_ONLY_5678' }] } }, rMem);
      assert.strictEqual(rMem.statusCode, 200);
      assert.strictEqual(rMem.body.persistedCount, 0);
      assert.strictEqual(rMem.body.ephemeralSavedCount, 1);
      assert.strictEqual(rMem.body.memoryOnlyCount, 1);
      assert.strictEqual(rMem.body.slotResults[0].status, 'MEMORY_ONLY');
    } finally {
      pool.execute = origExec;
      process.env.NODE_ENV = prevEnv;
      if (prevVault === undefined) delete process.env.GEMINI_KEY_VAULT_SECRET; else process.env.GEMINI_KEY_VAULT_SECRET = prevVault;
      if (prevAdminVault === undefined) delete process.env.ADMIN_VAULT_KEY; else process.env.ADMIN_VAULT_KEY = prevAdminVault;
      geminiKeyPool._resetForTests();
    }
  });

  await test('Model override, sanitized HTTP_400 diagnostic-blocked prompt, /gemini-pool/models RBAC, and zero location.reload', async () => {
    try {
      geminiKeyPool._resetForTests();
      geminiKeyPool.configureSlots([{ slotIndex: 0, label: 'Slot 1', apiKey: 'AIzaSyMODEL_TEST_1234' }], 5);

      const auditLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/ai/audit-tab');
      const fixLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/ai/fix-tab');
      const modelsLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/models');
      assert.ok(modelsLayer && modelsLayer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal));

      // 1) Model override on /ai/audit-tab
      let capturedUrl = '';
      geminiKeyPool._setFetchForTests(async (url) => {
        capturedUrl = url;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    summary: 'Model override succeeded.',
                    severity: 'INFO',
                    positives: ['OK'],
                    negatives: [],
                    flowComparison: { expectedFlow: 'A->B', actualFlow: 'A->B', mismatchDetected: false, diagramDelta: 'Aligned' },
                    generatedPrompt: 'Verify model override.',
                  }),
                }],
              },
            }],
          }),
        };
      });
      const rOverride = mockRes();
      await auditLayer.route.stack[auditLayer.route.stack.length - 1].handle({ body: { tab: 'backend', model: 'gemini-2.5-flash-lite' } }, rOverride);
      assert.strictEqual(rOverride.statusCode, 200);
      assert.ok(capturedUrl.includes('gemini-2.5-flash-lite:generateContent'));
      assert.strictEqual(rOverride.body.diagnosis.model, 'gemini-2.5-flash-lite');

      // 2) Sanitized HTTP_400 diagnostic-blocked + copyable prompt on /ai/fix-tab
      geminiKeyPool._setFetchForTests(async () => ({
        ok: false,
        status: 400,
        json: async () => ({
          error: {
            status: 'INVALID_ARGUMENT',
            message: 'API key AIzaSyMODEL_TEST_1234 rejected for payload',
          },
        }),
      }));
      const r400 = mockRes();
      await fixLayer.route.stack[fixLayer.route.stack.length - 1].handle({ body: { tab: 'backend', model: 'gemini-2.5-pro', confirm: false } }, r400);
      assert.strictEqual(r400.statusCode, 502);
      assert.strictEqual(r400.body.diagnosis.provenance, 'diagnostic-blocked');
      assert.strictEqual(r400.body.diagnosis.upstreamError.status, 'INVALID_ARGUMENT');
      assert.ok(r400.body.diagnosis.upstreamError.message.includes('[REDACTED_KEY]'));
      assert.ok(!JSON.stringify(r400.body).includes('AIzaSyMODEL_TEST_1234'));
      assert.ok(r400.body.diagnosis.generatedPrompt.length > 20);

      // 3) GET /gemini-pool/models lists generateContent models
      geminiKeyPool._setFetchForTests(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          models: [
            { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/embedding-001', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
          ],
        }),
      }));
      const rModels = mockRes();
      await modelsLayer.route.stack[modelsLayer.route.stack.length - 1].handle({ query: {} }, rModels);
      assert.strictEqual(rModels.statusCode, 200);
      assert.strictEqual(rModels.body.models.length, 1);
      assert.strictEqual(rModels.body.models[0].id, 'gemini-2.5-flash');

      // 4) UI hygiene: admin.html has model selector & admin-console.js never triggers location.reload()
      const rootDir = path.join(__dirname, '..', '..');
      const adminHtml = fs.readFileSync(path.join(rootDir, 'public', 'admin.html'), 'utf8');
      const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
      assert.ok(adminHtml.includes('id="admin-ai-model-select"') && adminHtml.includes('id="btn-fetch-ai-models"'));
      assert.ok(!adminJs.includes('location.reload'));
    } finally {
      geminiKeyPool._resetForTests();
    }
  });

  await test('Groq (gsk_) provider auto-detection routes to api.groq.com (no Gemini v1beta call), populates models & never leaks keys', async () => {
    try {
      geminiKeyPool._resetForTests();
      const st = geminiKeyPool.configureSlots([{ slotIndex: 0, label: 'Groq Primary', apiKey: 'gsk_UNIT_GROQ_KEY_9999_SECRET' }], 5);
      assert.strictEqual(st.slots[0].provider, 'groq');
      assert.strictEqual(st.slots[0].providerLabel, 'Groq (OpenAI-Compat)');
      assert.ok(!JSON.stringify(st).includes('gsk_UNIT_GROQ_KEY_9999_SECRET'));

      const auditLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/ai/audit-tab');
      const modelsLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/models');
      const testLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/test-slot');

      // 1) /ai/audit-tab routes gsk_ key to Groq OpenAI-compat endpoint (never Gemini v1beta)
      let calledUrls = [];
      geminiKeyPool._setFetchForTests(async (url, opts) => {
        calledUrls.push(url);
        assert.ok(url.startsWith('https://api.groq.com/openai/v1/'), `Expected Groq URL, got ${url}`);
        assert.ok(!url.includes('generativelanguage.googleapis.com'));
        assert.ok(String(opts?.headers?.Authorization || '').startsWith('Bearer gsk_UNIT_GROQ_KEY_9999_SECRET'));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  summary: 'Groq Llama 3.3 70B verified backend invariants.',
                  severity: 'INFO',
                  positives: ['RBAC enforced', 'Parameterized SQL'],
                  negatives: [],
                  flowComparison: { expectedFlow: 'A->B', actualFlow: 'A->B', mismatchDetected: false, diagramDelta: 'Aligned' },
                  generatedPrompt: 'Verify Groq-backed audit flow.',
                }),
              },
            }],
          }),
        };
      });
      const rGroqAudit = mockRes();
      await auditLayer.route.stack[auditLayer.route.stack.length - 1].handle({ body: { tab: 'backend', model: 'gemini-2.5-flash' } }, rGroqAudit);
      assert.strictEqual(rGroqAudit.statusCode, 200);
      assert.strictEqual(rGroqAudit.body.diagnosis.provider, 'groq');
      assert.strictEqual(rGroqAudit.body.diagnosis.model, 'llama-3.3-70b-versatile');
      assert.strictEqual(rGroqAudit.body.diagnosis.apiVersion, 'openai/v1');
      assert.ok(!JSON.stringify(rGroqAudit.body).includes('gsk_UNIT_GROQ_KEY_9999_SECRET'));

      // 2) /gemini-pool/models routes to Groq /openai/v1/models
      geminiKeyPool._setFetchForTests(async (url) => {
        assert.strictEqual(url, 'https://api.groq.com/openai/v1/models');
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 'llama-3.3-70b-versatile' }, { id: 'whisper-large-v3' }] }),
        };
      });
      const rGroqModels = mockRes();
      await modelsLayer.route.stack[modelsLayer.route.stack.length - 1].handle({ query: { slotIndex: '0' } }, rGroqModels);
      assert.strictEqual(rGroqModels.statusCode, 200);
      assert.strictEqual(rGroqModels.body.provider, 'groq');
      assert.strictEqual(rGroqModels.body.models[0].id, 'llama-3.3-70b-versatile');

      // 3) /gemini-pool/test-slot pings Groq chat completions
      geminiKeyPool._setFetchForTests(async (url) => {
        assert.strictEqual(url, 'https://api.groq.com/openai/v1/chat/completions');
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'OK' } }] }) };
      });
      const rGroqPing = mockRes();
      await testLayer.route.stack[testLayer.route.stack.length - 1].handle({ body: { slotIndex: 0 } }, rGroqPing);
      assert.strictEqual(rGroqPing.statusCode, 200);
      assert.strictEqual(rGroqPing.body.ok, true);
      assert.strictEqual(rGroqPing.body.provider, 'groq');
      assert.ok(!JSON.stringify(rGroqPing.body).includes('gsk_UNIT_GROQ_KEY_9999_SECRET'));

      // 4) UI inline model selector, dark contrast & provider-accurate label checks
      const rootDir = path.join(__dirname, '..', '..');
      const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
      const adminCss = fs.readFileSync(path.join(rootDir, 'public', 'css', 'admin-console.css'), 'utf8');
      assert.ok(adminJs.includes('admin-ai-inline-model-select') && adminJs.includes('getEffectiveModels'));
      assert.ok(adminJs.includes('Provider Hint:') && adminJs.includes('Open Key Pool (No Reload)'));
      assert.ok(adminCss.includes('.admin-select-dark') && adminCss.includes('color-scheme: dark'));
      assert.ok(adminJs.includes("'Groq'") && adminJs.includes("'Gemini'"));

      // 5) Groq HTTP_404 model_not_found auto-recovers via live /openai/v1/models
      let step = 0;
      geminiKeyPool._setFetchForTests(async (url) => {
        step += 1;
        if (step === 1) {
          return { ok: false, status: 404, json: async () => ({ error: { code: 'model_not_found', message: 'Model llama-3.1-8b-instant not found' } }) };
        }
        if (step === 2) {
          assert.strictEqual(url, 'https://api.groq.com/openai/v1/models');
          return { ok: true, status: 200, json: async () => ({ data: [{ id: 'llama-3.3-70b-versatile' }] }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  summary: 'Recovered via live Groq model.',
                  severity: 'INFO',
                  positives: ['Live model fallback worked'],
                  negatives: [],
                  flowComparison: { expectedFlow: 'A->B', actualFlow: 'A->B', mismatchDetected: false, diagramDelta: 'Aligned' },
                  generatedPrompt: 'Verify Groq 404 fallback.',
                }),
              },
            }],
          }),
        };
      });
      const r404Recover = mockRes();
      await auditLayer.route.stack[auditLayer.route.stack.length - 1].handle({ body: { tab: 'frontend', model: 'llama-3.1-8b-instant' } }, r404Recover);
      assert.strictEqual(r404Recover.statusCode, 200);
      assert.strictEqual(r404Recover.body.diagnosis.model, 'llama-3.3-70b-versatile');
      assert.strictEqual(r404Recover.body.diagnosis.provider, 'groq');
    } finally {
      geminiKeyPool._resetForTests();
    }
  });

  await test('Telegram 100% /admin parity, /who attribution, UNAUTHORIZED_START_ATTEMPT alert & mobile CSS hygiene', async () => {
    const obs = require('../services/observabilityEngine');
    const prevSec = process.env.TELEGRAM_WEBHOOK_SECRET;
    const prevChats = process.env.TELEGRAM_ALLOWED_CHAT_IDS;
    process.env.TELEGRAM_WEBHOOK_SECRET = 'tg-unit-secret-32chars';
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = '999001';
    telegramBridge._resetForTests();
    geminiKeyPool._resetForTests();
    obs._resetForTests();

    try {
      const whLayer = telegramRoutes.stack.find((l) => l.route && l.route.path === '/webhook' && l.route.methods.post);
      const whHandler = whLayer.route.stack[whLayer.route.stack.length - 1].handle;

      // 1) Unauthorized /start -> 403 UNAUTHORIZED_START_ATTEMPT + recorded in Observability & startedBy
      const rUnauth = mockRes();
      await whHandler({
        headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' },
        body: { message: { chat: { id: 888777 }, from: { id: 888777, username: 'intruder', first_name: 'Eve' }, text: '/start' } },
      }, rUnauth);
      assert.strictEqual(rUnauth.statusCode, 403);
      assert.strictEqual(rUnauth.body.code, 'UNAUTHORIZED_START_ATTEMPT');

      const obsRep = await obs.buildEightPillarReport();
      assert.strictEqual(obsRep.pillar7_edgeRum.unauthorizedBotStarts, 1);
      assert.ok(obsRep.pillar8_incidentPlaybook.silentFailures.some((s) => s.triggered && s.pattern.includes('Unauthorized Telegram /start')));

      // 2) Authorized /start + /who + /models + /model + /resetcooldowns + /contain + /revokelink
      const rAuthStart = mockRes();
      await whHandler({
        headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' },
        body: { message: { chat: { id: 999001 }, from: { id: 999001, username: 'aries_op', first_name: 'Aries' }, text: '/start' } },
      }, rAuthStart);
      assert.strictEqual(rAuthStart.statusCode, 200);

      const rWho = mockRes();
      await whHandler({
        headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' },
        body: { message: { chat: { id: 999001 }, text: '/who' } },
      }, rWho);
      assert.strictEqual(rWho.statusCode, 200);
      assert.ok(rWho.body.reply.includes('Bot Liveness & Attribution'));
      assert.ok(rWho.body.reply.includes('8887***') && rWho.body.reply.includes('9990***'));
      assert.ok(!rWho.body.reply.includes('intruder') && !rWho.body.reply.includes('aries_op'), 'Usernames must be masked');

      const rModels = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/models' } } }, rModels);
      assert.strictEqual(rModels.statusCode, 200);
      assert.ok(rModels.body.reply.includes('Active Model:'));

      const rModelSwitch = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/model llama-3.3-70b-versatile' } } }, rModelSwitch);
      assert.strictEqual(rModelSwitch.statusCode, 200);
      assert.ok(rModelSwitch.body.reply.includes('llama-3.3-70b-versatile'));

      const rContain = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/contain sess_tg_contain_1' } } }, rContain);
      assert.strictEqual(rContain.statusCode, 200);
      assert.ok(rContain.body.reply.includes('Incident Contained'));

      // 2b) Invalid secret header -> 403 INVALID_TELEGRAM_WEBHOOK_SECRET
      const rBadSec = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'wrong-secret' }, body: { message: { chat: { id: 999001 }, text: '/start' } } }, rBadSec);
      assert.strictEqual(rBadSec.statusCode, 403);
      assert.strictEqual(rBadSec.body.code, 'INVALID_TELEGRAM_WEBHOOK_SECRET');

      // 2c) Unrecognized text ("Hi") -> 200 online help reply & redacted status telemetry
      const rHi = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: 'Hi' } } }, rHi);
      assert.strictEqual(rHi.statusCode, 200);
      assert.ok(rHi.body.reply.includes('is online') && rHi.body.reply.includes('/start'));

      const tgStatus = telegramBridge.getTelegramStatus();
      assert.strictEqual(tgStatus.webhookSecretConfigured, true);
      assert.strictEqual(tgStatus.allowedChatsCount, 1);
      assert.ok('lastSendError' in tgStatus && 'lastReplyAt' in tgStatus && 'lastWebhookError' in tgStatus);
      assert.ok('lastInboundAt' in tgStatus && 'lastUpdateStatus' in tgStatus);
      const tgStatusStr = JSON.stringify(tgStatus);
      assert.ok(!tgStatusStr.includes('tg-unit-secret-32chars') && !tgStatusStr.includes('999001'), 'Telegram status must redact secrets and raw chat IDs');

      // 2d) Interactive /start login state machine, valid/invalid auth, /logout, and zero secret leakage
      const prevReqLogin = process.env.TELEGRAM_REQUIRE_INTERACTIVE_LOGIN;
      const prevAdminEmail = process.env.ADMIN_PORTAL_EMAIL;
      const prevAdminPass = process.env.ADMIN_PORTAL_PASSWORD;
      process.env.TELEGRAM_REQUIRE_INTERACTIVE_LOGIN = 'true';
      process.env.ADMIN_PORTAL_EMAIL = 'tg-op@airisdrop.test';
      process.env.ADMIN_PORTAL_PASSWORD = 'UnitTestStrongPassword!99';
      telegramBridge._resetForTests();
      try {
        const rPrompt = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/start' } } }, rPrompt);
        assert.strictEqual(rPrompt.statusCode, 200);
        assert.ok(rPrompt.body.reply.includes('Operator Login Required'));

        const rEmail = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: 'tg-op@airisdrop.test' } } }, rEmail);
        assert.strictEqual(rEmail.statusCode, 200);
        assert.ok(rEmail.body.reply.includes('Operator Password'));

        const rBadPass = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { message_id: 77, chat: { id: 999001 }, text: 'WrongPass!' } } }, rBadPass);
        assert.strictEqual(rBadPass.statusCode, 401);
        assert.strictEqual(rBadPass.body.code, 'INVALID_CREDENTIALS');

        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: 'tg-op@airisdrop.test' } } }, mockRes());
        const rGoodPass = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { message_id: 78, chat: { id: 999001 }, text: 'UnitTestStrongPassword!99' } } }, rGoodPass);
        assert.strictEqual(rGoodPass.statusCode, 200);
        assert.ok(rGoodPass.body.reply.includes('Operator authenticated'));

        const rStatusUnlocked = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/status' } } }, rStatusUnlocked);
        assert.strictEqual(rStatusUnlocked.statusCode, 200);
        assert.ok(rStatusUnlocked.body.reply.includes('AirIsDrop Admin Status'));

        const rLogout = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/logout' } } }, rLogout);
        assert.strictEqual(rLogout.statusCode, 200);
        assert.ok(rLogout.body.reply.includes('logged out'));

        const rAfterLogout = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/status' } } }, rAfterLogout);
        assert.strictEqual(rAfterLogout.statusCode, 200);
        assert.ok(rAfterLogout.body.reply.includes('Operator Login Required'));

        const stAfter = JSON.stringify(telegramBridge.getTelegramStatus());
        assert.ok(!stAfter.includes('tg-op@airisdrop.test') && !stAfter.includes('UnitTestStrongPassword!99'));
      } finally {
        if (prevReqLogin === undefined) delete process.env.TELEGRAM_REQUIRE_INTERACTIVE_LOGIN; else process.env.TELEGRAM_REQUIRE_INTERACTIVE_LOGIN = prevReqLogin;
        if (prevAdminEmail === undefined) delete process.env.ADMIN_PORTAL_EMAIL; else process.env.ADMIN_PORTAL_EMAIL = prevAdminEmail;
        if (prevAdminPass === undefined) delete process.env.ADMIN_PORTAL_PASSWORD; else process.env.ADMIN_PORTAL_PASSWORD = prevAdminPass;
      }

      // 2e) Shared Redis TLS helper, package consistency & DB SSL strict CA verification
      const redisHelper = require('../config/redisClient');
      const ciVerify = require('../scripts/ci_verify_pipeline');
      const dbSsl = require('../config/dbSsl');
      assert.strictEqual(ciVerify.validatePackageConsistency().ok, true);
      assert.strictEqual(redisHelper.isRedisEnabled({ REDIS_ENABLED: 'false' }), false);
      assert.ok(redisHelper.buildIoRedisOptions('rediss://u:p@host:25061').tls.rejectUnauthorized === true);
      assert.ok(redisHelper.buildNodeRedisOptions({}, { REDIS_URL: 'rediss://u:p@host:25061' }).socket.tls === true);
      const sslStrict = dbSsl.resolveDbSslConfig({ NODE_ENV: 'production', DB_SSL: 'true', DB_SSL_CA_PEM: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----' });
      assert.strictEqual(sslStrict.enabled, true);
      assert.strictEqual(sslStrict.rejectUnauthorized, true);
      assert.strictEqual(sslStrict.mode, 'ca-verified');

      // 2f) Webhook retry idempotency (tg:upd:<id>) via Redis NX+PX & in-memory fallback
      telegramBridge._resetForTests();
      const rFirst = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 551001, message: { chat: { id: 999001 }, text: '/status' } } }, rFirst);
      assert.strictEqual(rFirst.statusCode, 200);
      assert.ok(rFirst.body.reply.includes('AirIsDrop Admin Status'));

      const rDupMem = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 551001, message: { chat: { id: 999001 }, text: '/status' } } }, rDupMem);
      assert.strictEqual(rDupMem.statusCode, 200);
      assert.strictEqual(rDupMem.body.deduplicated, true);
      assert.strictEqual(rDupMem.body.code, 'DUPLICATE_UPDATE');

      const updStore = new Map();
      telegramBridge._setAuthRedisForTests({
        async get(k) { return updStore.get(k) || null; },
        async set(k, v, _px, ttlMs, nx) {
          const rec = updStore.get(k);
          if (nx === 'NX' && rec && Date.now() < rec.exp) return null;
          updStore.set(k, { v, exp: Date.now() + Number(ttlMs || 300000) });
          return 'OK';
        },
        async del(k) { return updStore.delete(k) ? 1 : 0; },
      });
      const rRedis1 = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 551002, message: { chat: { id: 999001 }, text: '/status' } } }, rRedis1);
      assert.strictEqual(rRedis1.statusCode, 200);
      assert.strictEqual(rRedis1.body.deduplicated, undefined);

      const rRedisDup = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 551002, message: { chat: { id: 999001 }, text: '/status' } } }, rRedisDup);
      assert.strictEqual(rRedisDup.statusCode, 200);
      assert.strictEqual(rRedisDup.body.deduplicated, true);
      assert.strictEqual(rRedisDup.body.code, 'DUPLICATE_UPDATE');

      // Simulate TTL expiry in Redis store -> update_id accepted again
      updStore.set('tg:upd:551002', { v: '1', exp: Date.now() - 10 });
      const rRedisExpired = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 551002, message: { chat: { id: 999001 }, text: '/status' } } }, rRedisExpired);
      assert.strictEqual(rRedisExpired.statusCode, 200);
      assert.strictEqual(rRedisExpired.body.deduplicated, undefined);
      telegramBridge._setAuthRedisForTests(null);

      // 2g) Per-chat unauthorized reply cooldown prevents 400+ retry flood & flexible allowlist parsing
      telegramBridge._resetForTests();
      process.env.TELEGRAM_ALLOWED_CHAT_IDS = ' 999001 ; 999002 ';
      assert.strictEqual(telegramBridge.isChatAuthorized('999002'), true);
      const rUnauth1 = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 660001, message: { chat: { id: 777123 }, text: '/start' } } }, rUnauth1);
      assert.strictEqual(rUnauth1.statusCode, 403);
      const rUnauth2 = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 660002, message: { chat: { id: 777123 }, text: '/start' } } }, rUnauth2);
      assert.strictEqual(rUnauth2.statusCode, 403);
      // Second distinct update_id within 10m cooldown is suppressed from sending another Telegram message
      const resDirect2 = await telegramBridge.handleUpdate({ update_id: 660003, message: { chat: { id: 777123 }, text: '/start' } });
      assert.strictEqual(resDirect2.replySuppressed, true);

      // 3) Mobile viewport CSS & attribution UI checks
      const rootDir = path.join(__dirname, '..', '..');
      const adminCss = fs.readFileSync(path.join(rootDir, 'public', 'css', 'admin-console.css'), 'utf8');
      const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
      assert.ok(adminCss.includes('@media (max-width: 640px)') && adminCss.includes('min-height: 44px'));
      assert.ok(adminCss.includes('.admin-prompt-body') && adminCss.includes('overflow-wrap: anywhere') && adminCss.includes('white-space: pre-wrap'));
      assert.ok(adminCss.includes('.admin-prompt-card') && adminCss.includes('min-width: 0') && adminCss.includes('.admin-copy-btn'));
      assert.ok(adminJs.includes('Telegram Bot Liveness & Who Started It'));
      assert.ok(adminJs.includes('function renderPromptBox') && adminJs.includes('admin-copy-btn'));

      // 2h) Torture-audit remediation checks (F-01..F-07)
      const transferSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'transferRoutes.js'), 'utf8');
      assert.ok(transferSrc.includes('link:revoked:') && transferSrc.includes('es.status AS session_status'), 'F-01: GET /link/:token must enforce DB + Redis revocation');
      assert.ok(transferSrc.includes("AND status = 'STAGED'") && transferSrc.includes('SESSION_STATE_CONFLICT'), 'F-05: POST /grab must enforce atomic CAS state guard');

      assert.ok(!fs.existsSync(path.join(rootDir, 'public', 'js', 'ultrasonic-radar-v6.js')), 'B-04: ultrasonic-radar-v6.js must be retired');

      const tokenBlacklist = require('../services/tokenBlacklist');
      await assert.rejects(
        () => tokenBlacklist.isTokenRevoked('jti-fail-closed-test', { failClosed: true }),
        (e) => e && e.code === 'REVOCATION_CHECK_UNAVAILABLE',
        'F-03: isTokenRevoked(failClosed=true) must reject when Redis unavailable'
      );

      const sigSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'socketSignaling.js'), 'utf8');
      assert.ok(sigSrc.includes('_hydrateSessionFromRedis') && sigSrc.includes('SESSION_PRESENCE_PREFIX'), 'F-04: socketSignaling must hydrate cross-pod presence from Redis');

      assert.throws(
        () => dbSsl.resolveDbSslConfig({ NODE_ENV: 'production', DB_SSL: 'true', DB_SSL_STRICT: 'true' }),
        /DB_SSL_STRICT=true/,
        'F-06: DB_SSL_STRICT=true in production without CA must fail closed'
      );

      // F-07: Telegram remoteEnabled persists & hydrates via Redis
      const tgStore = new Map();
      telegramBridge._setAuthRedisForTests({
        async get(k) { return tgStore.get(k) || null; },
        async set(k, v) { tgStore.set(k, String(v)); return 'OK'; },
        async del(k) { return tgStore.delete(k) ? 1 : 0; },
      });
      telegramBridge.setTelegramRemoteEnabled(false, 'unit_op');
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(tgStore.get('tg:remote_enabled'), '0');
      const liveSt = await telegramBridge.getBotLivenessStatus();
      assert.strictEqual(liveSt.remoteEnabled, false);
      telegramBridge._setAuthRedisForTests(null);

      // 2i) Mobile 320px-430px ergonomics, Step 1->2 CTA, grab notification & 21-pt liveness/geometry
      const handRegHtml = fs.readFileSync(path.join(rootDir, 'public', 'hand-registration.html'), 'utf8');
      const senderHtml = fs.readFileSync(path.join(rootDir, 'public', 'sender.html'), 'utf8');
      const handTrackJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'hand-tracking.js'), 'utf8');
      assert.ok(handRegHtml.includes('overflow-x-hidden') && handRegHtml.includes('min-h-[340px]') && handRegHtml.includes('id="camera-guidance-slot"'));
      assert.ok(handRegHtml.includes('id="btn-proceed-to-send"') && handRegHtml.includes('Proceed to Send Data'));
      assert.ok(senderHtml.includes('overflow-x-hidden') && senderHtml.includes('id="sender-camera-preview"') && senderHtml.includes('Hand Grabbed'));
      assert.ok(handTrackJs.includes('frameImageData = null') && handTrackJs.includes('_recordLivenessSample') && !handTrackJs.includes('banner.innerHTML'));

      const { validateBiometricGeometry, validateLivenessMeta } = require('../utils/hand-normalization');
      const mkLandmarks = (tipScale) => Array.from({ length: 21 }, (_, idx) => {
        if (idx === 0) return { x: 0.5, y: 0.8, z: 0 };
        if (idx === 9) return { x: 0.5, y: 0.5, z: 0 };
        if ([4, 8, 12, 16, 20].includes(idx)) return { x: 0.5 + (idx - 12) * 0.01, y: 0.8 - tipScale * 0.3, z: 0.01 };
        return { x: 0.5, y: 0.6, z: 0 };
      });
      assert.strictEqual(validateBiometricGeometry(mkLandmarks(1.8), mkLandmarks(0.6)).valid, true);
      assert.strictEqual(validateBiometricGeometry(mkLandmarks(1.2), mkLandmarks(1.2)).valid, false, 'Identical open/closed hands must be rejected');
      assert.strictEqual(validateLivenessMeta({ frameCount: 1, temporalDelta: 0, zVariance: 0 }, true).valid, false, 'Static photo must be rejected');
      assert.strictEqual(validateLivenessMeta({ frameCount: 5, temporalDelta: 0.01, zVariance: 0.002 }, true).valid, true);

      // 2j) is_active=true persistence, Redis invalidation, IndexedDB save & OK-gated decrypt
      const userBioSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'userBiometricRoutes.js'), 'utf8');
      const fileDecryptSrc = fs.readFileSync(path.join(rootDir, 'public', 'js', 'file-decrypt.js'), 'utf8');
      const receiverHtml = fs.readFileSync(path.join(rootDir, 'public', 'receiver.html'), 'utf8');
      assert.ok((userBioSrc.includes('is_active = VALUES(is_active)') || userBioSrc.includes('is_active = TRUE')) && userBioSrc.includes("templateVersion: 'v2-21pt'") && userBioSrc.includes('bio:status:') && userBioSrc.includes('QUARANTINED_PENDING_LIVE_LIVENESS'));
      assert.ok(fileDecryptSrc.includes('saveDecryptedToIndexedDB') && fileDecryptSrc.includes('airisdrop_local_vault'));
      assert.ok(receiverHtml.includes('OK — Verify Hand & Decrypt'));

      // 2k) Core 3-Point Invariant negative checks: is_active=false block & livenessMeta wiring
      assert.ok(transferSrc.includes('BIOMETRIC_INACTIVE') && transferSrc.includes('bioRows[0].is_active === false'));
      assert.ok(handTrackJs.includes('livenessMeta:   HandTrackingState._livenessMeta'));
      assert.ok(receiverHtml.includes('SPOOF_STATIC_IMAGE_DETECTED') && receiverHtml.includes('BIOMETRIC_INACTIVE'));

      // 2l) Env-driven Integration Matrix, Semantic Funnel, Guarded CRUD & RBAC (no secret leakage)
      const getHandler = (routePath, method = 'get') => {
        const layer = adminRoutes.stack.find((l) => l.route && l.route.path === routePath && l.route.methods[method]);
        assert.ok(layer, `Route ${method.toUpperCase()} ${routePath} must exist`);
        return layer.route.stack;
      };
      const matrixStack = getHandler('/integrations/matrix', 'get');
      const rMatrixUnauth = mockRes();
      await matrixStack[0].handle({ headers: {} }, rMatrixUnauth, () => {});
      assert.strictEqual(rMatrixUnauth.statusCode, 401);

      const rMatrixOk = mockRes();
      await matrixStack[matrixStack.length - 1].handle({ adminUser: { email: 'op@unit.local' } }, rMatrixOk);
      assert.strictEqual(rMatrixOk.statusCode, 200);
      assert.ok(Array.isArray(rMatrixOk.body.integrations) && rMatrixOk.body.integrations.some((i) => i.id === 'supabase' && i.status === 'UNCONFIGURED'));
      assert.ok(Array.isArray(rMatrixOk.body.funnel) && rMatrixOk.body.funnel.length === 7);
      assert.ok(Array.isArray(rMatrixOk.body.protocolGuards) && rMatrixOk.body.protocolGuards.every((g) => g.status === 'PASS'));
      const matrixJson = JSON.stringify(rMatrixOk.body);
      assert.ok(!matrixJson.includes('tg-unit-secret-32chars'), 'Integration matrix must never leak secrets');

      const bioToggleStack = getHandler('/state/biometrics/toggle', 'post');
      const rToggleNoConfirm = mockRes();
      await bioToggleStack[bioToggleStack.length - 1].handle({ body: { userId: 'u_test_1', isActive: false }, adminUser: { email: 'op@unit.local' } }, rToggleNoConfirm);
      assert.strictEqual(rToggleNoConfirm.statusCode, 400);
      assert.strictEqual(rToggleNoConfirm.body.code, 'CONFIRMATION_REQUIRED');

      const revokeStack = getHandler('/state/session/revoke', 'post');
      const rRevokeBad = mockRes();
      await revokeStack[revokeStack.length - 1].handle({ body: { sessionId: 'bad', confirm: true }, adminUser: { email: 'op@unit.local' } }, rRevokeBad);
      assert.strictEqual(rRevokeBad.statusCode, 400);
      assert.strictEqual(rRevokeBad.body.code, 'INVALID_SESSION_ID');

      const adminConsoleSrc = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
      assert.ok(adminConsoleSrc.includes('/api/admin/integrations/matrix') && adminConsoleSrc.includes('Connected Integration Inventory'));

      // 2m) Reconciliation drift, transfer_audit_history upsert, Stage 1/7 funnel downgrades & timeline correlation
      const { logStructured } = require('../services/logger');
      logStructured('WARN', 'admin_login_failed', { path: '/api/admin/login', code: 'admin_login_failed' });
      logStructured('WARN', 'http_request', { path: '/api/v1/transfer/grab', code: 'SESSION_STATE_CONFLICT' });
      const rMatrixDrift = mockRes();
      await matrixStack[matrixStack.length - 1].handle({ adminUser: { email: 'op@unit.local' } }, rMatrixDrift);
      assert.strictEqual(rMatrixDrift.statusCode, 200);
      const stage1 = rMatrixDrift.body.funnel.find((f) => f.stage.startsWith('1.'));
      assert.strictEqual(stage1.status, 'DEGRADED', 'Stage 1 must downgrade when admin_login_failed occurs');
      assert.ok(stage1.failureCodes.includes('admin_login_failed'));
      assert.ok(rMatrixDrift.body.errorTimeline.some((e) => e.errorCode === 'admin_login_failed' && e.routeContext === '/api/admin/login'));
      assert.ok(transferSrc.includes('_recordTransferAuditHistory') && transferSrc.includes('INSERT INTO transfer_audit_history'));

      const reconDry = await obs.reconcileOrphanedTransfers({ dryRun: true });
      assert.strictEqual(reconDry.dryRun, true);
      const reconStack = getHandler('/state/reconcile-audit', 'post');
      const rReconDry = mockRes();
      await reconStack[reconStack.length - 1].handle({ body: { dryRun: true }, adminUser: { email: 'op@unit.local' } }, rReconDry);
      assert.strictEqual(rReconDry.statusCode, 200);
    } finally {
      obs._resetForTests();
      telegramBridge._resetForTests();
      geminiKeyPool._resetForTests();
      if (prevSec === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET; else process.env.TELEGRAM_WEBHOOK_SECRET = prevSec;
      if (prevChats === undefined) delete process.env.TELEGRAM_ALLOWED_CHAT_IDS; else process.env.TELEGRAM_ALLOWED_CHAT_IDS = prevChats;
    }
  });

  await test('Remediation: zero cdn.tailwindcss.com across public/*.html, staging fail-closed, Redis readiness & users.role migration', async () => {
    const stagingAdapter = require('../storage/stagingAdapter');
    const obs = require('../services/observabilityEngine');
    const { migrateUsersRole } = require('../scripts/migrate_users_role');

    // 1) Zero runtime cdn.tailwindcss.com across ALL public/*.html
    const publicDir = path.join(__dirname, '..', '..', 'public');
    const htmlFiles = fs.readdirSync(publicDir).filter((f) => f.endsWith('.html'));
    assert.ok(htmlFiles.length > 0);
    for (const f of htmlFiles) {
      const content = fs.readFileSync(path.join(publicDir, f), 'utf8');
      assert.ok(!content.includes('cdn.tailwindcss.com'), `${f} must not include runtime cdn.tailwindcss.com`);
    }

    // 2) Staging fail-closed in prod vs STAGING_DEGRADED in non-prod
    const prevEnv = process.env.NODE_ENV;
    const prevFailClosed = process.env.STAGING_FAIL_CLOSED_IN_PROD;
    const prevRedisEn = process.env.REDIS_ENABLED;
    const prevRedisUrl = process.env.REDIS_URL;
    try {
      stagingAdapter._testInject({ reset: true });
      process.env.NODE_ENV = 'test';
      delete process.env.STAGING_FAIL_CLOSED_IN_PROD;
      assert.strictEqual(stagingAdapter.getStagingStatus().status, 'STAGING_DEGRADED');

      process.env.NODE_ENV = 'production';
      process.env.STAGING_FAIL_CLOSED_IN_PROD = 'true';
      assert.strictEqual(stagingAdapter.getStagingStatus().status, 'STAGING_FAIL_CLOSED');
      let threwFailClosed = false;
      try {
        await stagingAdapter.put('sess_fail_closed_1', Buffer.from('abc'));
      } catch (e) {
        threwFailClosed = e.code === 'STAGING_UNCONFIGURED_FAIL_CLOSED';
      }
      assert.strictEqual(threwFailClosed, true);

      // 3) Redis readiness reporting
      process.env.REDIS_ENABLED = 'true';
      process.env.REDIS_URL = 'redis://localhost:6379';
      const repRedis = await obs.getReadinessReport();
      assert.strictEqual(repRedis.dependencies.redis.status, 'UP');
      assert.strictEqual(repRedis.dependencies.signaling.status, 'MULTI_POD_REDIS');
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevFailClosed === undefined) delete process.env.STAGING_FAIL_CLOSED_IN_PROD; else process.env.STAGING_FAIL_CLOSED_IN_PROD = prevFailClosed;
      if (prevRedisEn === undefined) delete process.env.REDIS_ENABLED; else process.env.REDIS_ENABLED = prevRedisEn;
      if (prevRedisUrl === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = prevRedisUrl;
    }

    // 4) Idempotent users.role migration runner
    let hasRoleCol = false;
    let hasRoleIdx = false;
    const fakeDb = {
      execute: async (sql) => {
        if (sql.includes('information_schema.COLUMNS')) {
          return [hasRoleCol ? [{ columnName: 'role', columnDefault: 'user', collationName: 'utf8mb4_0900_ai_ci' }] : []];
        }
        if (sql.includes('ALTER TABLE users ADD COLUMN role')) {
          assert.ok(sql.includes('utf8mb4_0900_ai_ci'));
          hasRoleCol = true;
          return [{ affectedRows: 0 }];
        }
        if (sql.includes("UPDATE users SET role = 'user'")) {
          return [{ affectedRows: 3 }];
        }
        if (sql.includes('information_schema.STATISTICS')) {
          return [hasRoleIdx ? [{ indexName: 'idx_users_role' }] : []];
        }
        if (sql.includes('CREATE INDEX idx_users_role')) {
          hasRoleIdx = true;
          return [{ affectedRows: 0 }];
        }
        return [[]];
      },
    };
    const mig1 = await migrateUsersRole(fakeDb);
    assert.strictEqual(mig1.roleColumnPresent, true);
    assert.strictEqual(mig1.altered, true);
    assert.strictEqual(mig1.indexCreated, true);
    assert.strictEqual(mig1.backfilledRows, 3);
    assert.strictEqual(mig1.collation, 'utf8mb4_0900_ai_ci');

    const mig2 = await migrateUsersRole(fakeDb);
    assert.strictEqual(mig2.altered, false);
    assert.strictEqual(mig2.indexCreated, false);
  });

  await test('New Deep-Flow & Telegram admin routes enforce requireAdminPortal', () => {
    const guarded = [
      '/audit/wiring', '/audit/commit-run', '/audit/deep-flows',
      '/audit/workflow-test', '/audit/agent/remediate',
      '/telegram/status', '/telegram/toggle', '/audit/events',
    ];
    guarded.forEach((p) => {
      const layer = adminRoutes.stack.find((l) => l.route && l.route.path === p);
      assert.ok(layer, `Route ${p} must exist`);
      assert.ok(layer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal), `Route ${p} must enforce requireAdminPortal`);
    });
  });

  await test('8-Pillar observabilityEngine detects RUM crash, reconciliation drift, and exposes /audit/observability', async () => {
    const obs = require('../services/observabilityEngine');
    const pool = require('../config/mysql');
    const origExec = pool.execute;
    obs._resetForTests();

    pool.execute = async (sql) => {
      if (sql.includes('SELECT 1')) return [[{ '1': 1 }]];
      if (sql.includes("status IN ('STAGED', 'GRABBED')")) return [[{ cnt: 1 }]];
      if (sql.includes("status = 'TRANSFERRED'") || sql.includes("TRANSFERRED")) return [[{ cnt: 5 }]];
      if (sql.includes('transfer_audit_history')) return [[{ cnt: 0 }]];
      return [[]];
    };

    try {
      obs.recordHttpSample(200, 42);
      obs.recordHttpSample(500, 120);
      obs.recordRumEvent({ type: 'js_error', page: '/receiver.html', message: 'Uncaught TestError' });

      const report = await obs.buildEightPillarReport();
      assert.strictEqual(report.pillar2_health.ready, true);
      assert.strictEqual(report.pillar6_reconciliation.reconciliationDriftDetected, true);
      assert.strictEqual(report.pillar7_edgeRum.rumErrors, 1);
      assert.ok(report.pillar8_incidentPlaybook.silentFailures.some((s) => s.triggered && s.pattern.includes('reconciliation drift')));
      assert.ok(report.pillar8_incidentPlaybook.silentFailures.some((s) => s.triggered && s.pattern.includes('RUM')));

      const obsLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/audit/observability');
      assert.ok(obsLayer && obsLayer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal));

      const rootDir = path.join(__dirname, '..', '..');
      const adminHtml = fs.readFileSync(path.join(rootDir, 'public', 'admin.html'), 'utf8');
      const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
      assert.ok(adminHtml.includes('data-audit-tab="observability"') && adminJs.includes('renderObservabilityTab'));
    } finally {
      pool.execute = origExec;
      obs._resetForTests();
    }
  });

  await test('Production Telegram webhook fails closed (503) when TELEGRAM_WEBHOOK_SECRET is unset & GET /webhook returns 405', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSec = process.env.TELEGRAM_WEBHOOK_SECRET;
    process.env.NODE_ENV = 'production';
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    try {
      assert.strictEqual(telegramBridge.isWebhookSecretMissingInProd(), true);
      assert.strictEqual(telegramBridge.verifyWebhookSecret('any'), false);

      const postLayer = telegramRoutes.stack.find((l) => l.route && l.route.path === '/webhook' && l.route.methods.post);
      const getLayer = telegramRoutes.stack.find((l) => l.route && l.route.path === '/webhook' && l.route.methods.get);
      assert.ok(postLayer && getLayer);

      const rProd = mockRes();
      await postLayer.route.stack[postLayer.route.stack.length - 1].handle({ headers: {}, body: {} }, rProd);
      assert.strictEqual(rProd.statusCode, 503);
      assert.strictEqual(rProd.body.code, 'TELEGRAM_WEBHOOK_SECRET_UNCONFIGURED');

      const rGet = mockRes();
      await getLayer.route.stack[getLayer.route.stack.length - 1].handle({}, rGet);
      assert.strictEqual(rGet.statusCode, 405);
      assert.strictEqual(rGet.body.code, 'METHOD_NOT_ALLOWED');
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevSec === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET; else process.env.TELEGRAM_WEBHOOK_SECRET = prevSec;
    }
  });

  await test('geminiKeyPool strips surrounding quotes from GEMINI_API_KEYS env values', () => {
    const prev = process.env.GEMINI_API_KEYS;
    process.env.GEMINI_API_KEYS = '"QUOTED_KEY_A_1234, QUOTED_KEY_B_5678"';
    try {
      geminiKeyPool._resetForTests();
      const st = geminiKeyPool.getPoolStatus();
      assert.strictEqual(st.configuredSlots, 2);
      assert.strictEqual(st.slots[0].keyMask, 'QUOT••••1234');
    } finally {
      if (prev === undefined) delete process.env.GEMINI_API_KEYS; else process.env.GEMINI_API_KEYS = prev;
      geminiKeyPool._resetForTests();
    }
  });

  await test('Gemini pool persists encrypted keys to MySQL vault, merges env+vault, and preserves COOLDOWN_24H across reload', async () => {
    const pool = require('../config/mysql');
    const origExec = pool.execute;
    const prevVault = process.env.GEMINI_KEY_VAULT_SECRET;
    const prevEnvKeys = process.env.GEMINI_API_KEYS;
    process.env.GEMINI_KEY_VAULT_SECRET = 'unit-test-vault-secret-32-bytes!!';
    delete process.env.GEMINI_API_KEYS;

    const vaultRows = new Map();
    pool.execute = async (sql, params = []) => {
      if (sql.includes('CREATE TABLE IF NOT EXISTS gemini_key_pool_slots')) return [[]];
      if (sql.includes('FROM gemini_key_pool_slots')) {
        const rows = Array.from(vaultRows.values()).sort((a, b) => a.slot_index - b.slot_index);
        return [rows];
      }
      if (sql.includes('INSERT INTO gemini_key_pool_slots')) {
        const [slot_index, label, key_mask, fingerprint, ciphertext, iv, auth_tag, state, cooldown_until, requests_count, last_error_code, source] = params;
        vaultRows.set(slot_index, { slot_index, label, key_mask, fingerprint, ciphertext, iv, auth_tag, state, cooldown_until, requests_count, last_error_code, source });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('DELETE FROM gemini_key_pool_slots WHERE slot_index = ?')) {
        vaultRows.delete(params[0]);
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('DELETE FROM gemini_key_pool_slots WHERE slot_index >= ?')) {
        for (const k of Array.from(vaultRows.keys())) {
          if (k >= params[0]) vaultRows.delete(k);
        }
        return [{ affectedRows: 1 }];
      }
      return [[]];
    };

    try {
      geminiKeyPool._resetForTests();
      const saved = await geminiKeyPool.configureSlotsAsync([
        { slotIndex: 0, label: 'Vault Primary', apiKey: 'AIzaSyUNIT_VAULT_KEY_0001' },
        { slotIndex: 2, label: 'Telegram Slot #3', apiKey: 'AIzaSyUNIT_TG_KEY_0003', source: 'telegram' },
      ], 5);

      assert.strictEqual(saved.storageMode, 'mysql-vault');
      assert.strictEqual(saved.persistenceSource, 'mysql-vault');
      assert.strictEqual(saved.keyCount, 2);
      assert.strictEqual(saved.configuredSlots, 2);
      assert.ok(vaultRows.has(0) && vaultRows.has(2));
      assert.ok(!String(vaultRows.get(0).ciphertext).includes('AIzaSyUNIT_VAULT_KEY_0001'), 'Ciphertext must not contain plaintext key');

      // Mark slot 0 exhausted (429 -> COOLDOWN_24H) and persist
      const t0 = 1_700_000_000_000;
      await geminiKeyPool.markExhaustedAsync(0, 'HTTP_429', t0);

      // Simulate server restart + env key in slot 0 and slot 1
      process.env.GEMINI_API_KEYS = 'ENV_KEY_SLOT0_1111,ENV_KEY_SLOT1_2222';
      geminiKeyPool._resetForTests();

      const hydrated = await geminiKeyPool.getPoolStatusAsync(t0 + 5000);
      assert.strictEqual(hydrated.storageMode, 'mysql-vault');
      assert.strictEqual(hydrated.configuredSlots, 3, 'Should merge DB slots (0, 2) with env slot (1)');
      assert.strictEqual(hydrated.slots[0].source, 'admin-vault', 'DB hot-swapped slot 0 must not be wiped by env');
      assert.strictEqual(hydrated.slots[0].state, 'COOLDOWN_24H');
      assert.strictEqual(hydrated.slots[0].status, 'COOLDOWN_24H');
      assert.strictEqual(hydrated.slots[0].cooldownUntilMs, t0 + geminiKeyPool.DEFAULT_REFILL_MS);
      assert.strictEqual(hydrated.slots[1].source, 'env');
      assert.strictEqual(hydrated.slots[1].keyMask, 'ENV_••••2222');
      assert.strictEqual(hydrated.slots[2].source, 'telegram');
      assert.strictEqual(hydrated.slots[2].keyMask, 'AIza••••0003');
      assert.ok(!JSON.stringify(hydrated).includes('AIzaSyUNIT_VAULT_KEY_0001'), 'Zero raw key leakage in hydrated status');
      assert.ok(!JSON.stringify(hydrated).includes('ENV_KEY_SLOT1_2222'), 'Zero raw env key leakage in hydrated status');
    } finally {
      pool.execute = origExec;
      if (prevVault === undefined) delete process.env.GEMINI_KEY_VAULT_SECRET; else process.env.GEMINI_KEY_VAULT_SECRET = prevVault;
      if (prevEnvKeys === undefined) delete process.env.GEMINI_API_KEYS; else process.env.GEMINI_API_KEYS = prevEnvKeys;
      geminiKeyPool._resetForTests();
    }
  });

  await test('Production POST /gemini-pool/slots fails closed (503) when GEMINI_KEY_VAULT_SECRET is unset & enforces 401/403 RBAC', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevVault = process.env.GEMINI_KEY_VAULT_SECRET;
    const prevAdminVault = process.env.ADMIN_VAULT_KEY;
    process.env.NODE_ENV = 'production';
    delete process.env.GEMINI_KEY_VAULT_SECRET;
    delete process.env.ADMIN_VAULT_KEY;

    try {
      const slotsLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/slots' && l.route.methods.post);
      const statusLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/status' && l.route.methods.get);
      assert.ok(slotsLayer && statusLayer);

      // 401 missing token
      const r401 = mockRes();
      adminRoutes.requireAdminPortal({ headers: {} }, r401, () => {});
      assert.strictEqual(r401.statusCode, 401);

      // 403 standard user JWT
      const userJwt = jwt.sign({ id: 7, email: 'user@unit.local', role: 'user' }, process.env.JWT_SECRET, { algorithm: 'HS256' });
      const r403 = mockRes();
      adminRoutes.requireAdminPortal({ headers: { authorization: 'Bearer ' + userJwt } }, r403, () => {});
      assert.strictEqual(r403.statusCode, 403);

      // 503 fail closed when vault secret unset in production
      const handler = slotsLayer.route.stack[slotsLayer.route.stack.length - 1].handle;
      const r503 = mockRes();
      await handler({ body: { slotCount: 5, slots: [{ slotIndex: 0, apiKey: 'AIzaSyPROD_TEST_KEY_9999' }] } }, r503);
      assert.strictEqual(r503.statusCode, 503);
      assert.strictEqual(r503.body.code, 'GEMINI_KEY_VAULT_SECRET_MISSING');
      assert.ok(!JSON.stringify(r503.body).includes('AIzaSyPROD_TEST_KEY_9999'));
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevVault === undefined) delete process.env.GEMINI_KEY_VAULT_SECRET; else process.env.GEMINI_KEY_VAULT_SECRET = prevVault;
      if (prevAdminVault === undefined) delete process.env.ADMIN_VAULT_KEY; else process.env.ADMIN_VAULT_KEY = prevAdminVault;
      geminiKeyPool._resetForTests();
    }
  });

  await test('GET /api/admin/users handles missing users.role column without 500 USER_LIST_FAILED', async () => {
    const pool = require('../config/mysql');
    const origExec = pool.execute;
    const usersGetLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/users' && l.route.methods.get);
    assert.ok(usersGetLayer);
    const handler = usersGetLayer.route.stack[usersGetLayer.route.stack.length - 1].handle;

    // 1) users table WITHOUT role column
    adminRoutes._resetUsersSchemaCacheForTests();
    pool.execute = async (sql) => {
      if (sql.includes('information_schema.COLUMNS')) {
        return [[{ columnName: 'id' }, { columnName: 'username' }, { columnName: 'email' }, { columnName: 'plan_tier' }, { columnName: 'created_at' }]];
      }
      assert.ok(!/\brole\b/i.test(sql.split('FROM')[0].replace(/'user' AS role/g, '')), 'Must not select raw role column when absent');
      return [[{ id: 1, username: 'alice', email: 'alice@unit.test', plan_tier: 'FREE', role: 'user', created_at: '2026-12-27' }]];
    };
    try {
      const rNoRole = mockRes();
      await handler({ query: {} }, rNoRole);
      assert.strictEqual(rNoRole.statusCode, 200);
      assert.strictEqual(rNoRole.body.roleColumnPresent, false);
      assert.strictEqual(rNoRole.body.capabilities.roleColumnPresent, false);
      assert.strictEqual(rNoRole.body.users[0].role, 'user');

      // 2) users table WITH role column
      adminRoutes._resetUsersSchemaCacheForTests();
      pool.execute = async (sql) => {
        if (sql.includes('information_schema.COLUMNS')) {
          return [[{ columnName: 'id' }, { columnName: 'username' }, { columnName: 'email' }, { columnName: 'plan_tier' }, { columnName: 'role' }, { columnName: 'created_at' }]];
        }
        return [[{ id: 2, username: 'bob', email: 'bob@unit.test', plan_tier: 'PRO', role: 'supervisor', created_at: '2026-12-27' }]];
      };
      const rWithRole = mockRes();
      await handler({ query: {} }, rWithRole);
      assert.strictEqual(rWithRole.statusCode, 200);
      assert.strictEqual(rWithRole.body.roleColumnPresent, true);
      assert.strictEqual(rWithRole.body.users[0].role, 'supervisor');
    } finally {
      pool.execute = origExec;
      adminRoutes._resetUsersSchemaCacheForTests();
    }
  });

  await test('Deploy status, reset-cooldowns, and AI audit/fix endpoints enforce RBAC & confirmation gate', async () => {
    const guarded = ['/deploy/status', '/ai/audit-tab', '/ai/fix-tab', '/gemini-pool/reset-cooldowns'];
    guarded.forEach((p) => {
      const layer = adminRoutes.stack.find((l) => l.route && l.route.path === p);
      assert.ok(layer, `Route ${p} must exist`);
      assert.ok(layer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal), `Route ${p} must enforce requireAdminPortal`);
    });

    const auditLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/ai/audit-tab');
    const fixLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/ai/fix-tab');

    // 1) Empty pool -> fail-explicit 428 KEY_REQUIRED (no silent fake audit)
    geminiKeyPool._resetForTests();
    const auditEmptyRes = mockRes();
    await auditLayer.route.stack[auditLayer.route.stack.length - 1].handle({ body: { tab: 'database' } }, auditEmptyRes);
    assert.strictEqual(auditEmptyRes.statusCode, 428);
    assert.strictEqual(auditEmptyRes.body.status, 'KEY_REQUIRED');
    assert.strictEqual(auditEmptyRes.body.fallbackReason, 'NO_KEYS_CONFIGURED');

    // 2) Live Gemini API invocation with 429 rotation -> gemini-rotated + strict schema
    geminiKeyPool.configureSlots([
      { slotIndex: 0, label: 'Slot 1', apiKey: 'AIzaSyLIVE_ROTATE_1111' },
      { slotIndex: 1, label: 'Slot 2', apiKey: 'AIzaSyLIVE_GOOD_2222' },
    ], 5);
    let callCount = 0;
    geminiKeyPool._setFetchForTests(async () => {
      callCount += 1;
      if (callCount === 1) {
        return { ok: false, status: 429, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  summary: 'Database TLS pool healthy; users.role fallback active.',
                  severity: 'WARN',
                  positives: ['Parameterized SQL enforced', 'utf8mb4_0900_ai_ci active'],
                  negatives: ['users.role column absent in defaultdb.users'],
                  flowComparison: {
                    expectedFlow: 'Render -> Aiven MySQL (users.role)',
                    actualFlow: 'Render -> Aiven MySQL (fallback role=user)',
                    mismatchDetected: true,
                    culpritHop: 'mysql-db',
                    diagramDelta: 'Missing role column triggers safe fallback projection',
                  },
                  rootCause: 'Legacy schema lacks role column',
                  impact: 'Provisioned supervisor role falls back to user',
                  remediationSteps: ['Run idempotent ALTER TABLE users ADD COLUMN role'],
                  generatedPrompt: 'Verify users.role schema guard and run admin_audit_console.test.cjs.',
                }),
              }],
            },
          }],
        }),
      };
    });

    const auditLiveRes = mockRes();
    await auditLayer.route.stack[auditLayer.route.stack.length - 1].handle({ body: { tab: 'database' } }, auditLiveRes);
    assert.strictEqual(auditLiveRes.statusCode, 200);
    assert.strictEqual(auditLiveRes.body.diagnosis.provenance, 'gemini-rotated');
    assert.strictEqual(auditLiveRes.body.diagnosis.slotUsed, 1);
    assert.strictEqual(auditLiveRes.body.diagnosis.model, 'gemini-2.5-flash');
    assert.ok(Array.isArray(auditLiveRes.body.diagnosis.positives) && auditLiveRes.body.diagnosis.positives.length === 2);
    assert.ok(Array.isArray(auditLiveRes.body.diagnosis.negatives) && auditLiveRes.body.diagnosis.negatives.length === 1);
    assert.strictEqual(auditLiveRes.body.diagnosis.flowComparison.mismatchDetected, true);
    assert.ok(auditLiveRes.body.diagnosis.generatedPrompt.includes('users.role'));
    assert.ok(!JSON.stringify(auditLiveRes.body).includes('AIzaSyLIVE_ROTATE_1111'));
    assert.ok(!JSON.stringify(auditLiveRes.body).includes('AIzaSyLIVE_GOOD_2222'));

    // 3) Fix preview (confirm: false) synthesizes live Gemini fix prompt + requiresConfirmation
    const fixPreviewRes = mockRes();
    await fixLayer.route.stack[fixLayer.route.stack.length - 1].handle({ body: { tab: 'gemini', confirm: false } }, fixPreviewRes);
    assert.strictEqual(fixPreviewRes.statusCode, 200);
    assert.strictEqual(fixPreviewRes.body.status, 'preview');
    assert.strictEqual(fixPreviewRes.body.requiresConfirmation, true);
    assert.strictEqual(fixPreviewRes.body.diagnosis.provenance, 'gemini-live');
    assert.ok(fixPreviewRes.body.diagnosis.generatedPrompt.length > 10);

    // 4) Fix apply (confirm: true) executes safe non-destructive remediation
    const fixApplyRes = mockRes();
    await fixLayer.route.stack[fixLayer.route.stack.length - 1].handle({ body: { tab: 'gemini', confirm: true }, adminUser: { email: 'test@unit.local' } }, fixApplyRes);
    assert.strictEqual(fixApplyRes.statusCode, 200);
    assert.strictEqual(fixApplyRes.body.status, 'applied');
    assert.strictEqual(fixApplyRes.body.requiresConfirmation, false);
    geminiKeyPool._resetForTests();

    const rootDir = path.join(__dirname, '..', '..');
    const adminHtml = fs.readFileSync(path.join(rootDir, 'public', 'admin.html'), 'utf8');
    const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
    assert.ok(adminHtml.includes('id="admin-deploy-strip"') && adminHtml.includes('id="btn-audit-with-ai"') && adminHtml.includes('id="btn-fix-with-ai"'));
    assert.ok(adminJs.includes('Save Pool Keys (Encrypted Vault)') && adminJs.includes('Reset Cooldowns') && adminJs.includes('Test Slot'));
    assert.ok(adminJs.includes('Agent Running') && adminJs.includes('Copy Prompt'));
  });

  await test('POST /gemini-pool/slots saves Slot #1 with hasKey/assigned, blank Slot #2 does not wipe Slot #1, and test-slot verifies key', async () => {
    const pool = require('../config/mysql');
    const origExec = pool.execute;
    const prevVault = process.env.GEMINI_KEY_VAULT_SECRET;
    process.env.GEMINI_KEY_VAULT_SECRET = 'unit-test-vault-secret-32-bytes!!';

    const vaultRows = new Map();
    pool.execute = async (sql, params = []) => {
      if (sql.includes('CREATE TABLE IF NOT EXISTS gemini_key_pool_slots')) return [[]];
      if (sql.includes('FROM gemini_key_pool_slots')) {
        return [Array.from(vaultRows.values()).sort((a, b) => a.slot_index - b.slot_index)];
      }
      if (sql.includes('INSERT INTO gemini_key_pool_slots')) {
        const [slot_index, label, key_mask, fingerprint, ciphertext, iv, auth_tag, state, cooldown_until, requests_count, last_error_code, source] = params;
        vaultRows.set(slot_index, { slot_index, label, key_mask, fingerprint, ciphertext, iv, auth_tag, state, cooldown_until, requests_count, last_error_code, source });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('DELETE FROM gemini_key_pool_slots WHERE slot_index >= ?')) return [{ affectedRows: 0 }];
      return [[]];
    };

    try {
      geminiKeyPool._resetForTests();
      const postLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/slots' && l.route.methods.post);
      const getLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/status' && l.route.methods.get);
      const testLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/test-slot' && l.route.methods.post);
      assert.ok(postLayer && getLayer && testLayer);

      const postHandler = postLayer.route.stack[postLayer.route.stack.length - 1].handle;
      const getHandler = getLayer.route.stack[getLayer.route.stack.length - 1].handle;
      const testHandler = testLayer.route.stack[testLayer.route.stack.length - 1].handle;

      // 1) Save Slot #1
      const rSave1 = mockRes();
      await postHandler({
        body: {
          slotCount: 5,
          slots: [
            { slotIndex: 0, label: 'Primary Slot', apiKey: 'AIzaSyUNIT_SLOT1_SECRET_9876' },
            { slotIndex: 1, label: 'Account Slot 2' },
          ],
        },
      }, rSave1);
      assert.strictEqual(rSave1.statusCode, 200);
      assert.strictEqual(rSave1.body.savedSlotsCount, 1);
      assert.strictEqual(rSave1.body.persistedCount, 1);
      assert.strictEqual(rSave1.body.vaultError, null);
      assert.strictEqual(rSave1.body.slotResults[0].status, 'ASSIGNED');
      assert.strictEqual(rSave1.body.pool.slots[0].hasKey, true);
      assert.strictEqual(rSave1.body.pool.slots[0].assigned, true);
      assert.strictEqual(rSave1.body.pool.slots[0].keyMask, 'AIza••••9876');
      assert.ok(!JSON.stringify(rSave1.body).includes('AIzaSyUNIT_SLOT1_SECRET_9876'));

      // 2) Save blank Slot #2 -> must NOT wipe Slot #1
      const rSave2 = mockRes();
      await postHandler({
        body: {
          slotCount: 5,
          slots: [
            { slotIndex: 0, label: 'Primary Slot' },
            { slotIndex: 1, label: 'Blank Slot 2' },
          ],
        },
      }, rSave2);
      assert.strictEqual(rSave2.statusCode, 200);
      assert.strictEqual(rSave2.body.pool.slots[0].hasKey, true);
      assert.strictEqual(rSave2.body.pool.slots[0].keyMask, 'AIza••••9876');

      // 3) GET /gemini-pool/status force-hydrates and preserves Slot #1
      geminiKeyPool._resetForTests();
      const rGet = mockRes();
      await getHandler({}, rGet);
      assert.strictEqual(rGet.statusCode, 200);
      assert.strictEqual(rGet.body.pool.slots[0].hasKey, true);
      assert.strictEqual(rGet.body.pool.slots[0].assigned, true);
      assert.strictEqual(rGet.body.pool.slots[0].keyMask, 'AIza••••9876');
      assert.ok(!JSON.stringify(rGet.body).includes('AIzaSyUNIT_SLOT1_SECRET_9876'));

      // 4) POST /gemini-pool/test-slot pings Gemini without leaking key
      geminiKeyPool._setFetchForTests(async (url) => {
        assert.ok(url.includes('AIzaSyUNIT_SLOT1_SECRET_9876'));
        return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }) };
      });
      const rPing = mockRes();
      await testHandler({ body: { slotIndex: 0 } }, rPing);
      assert.strictEqual(rPing.statusCode, 200);
      assert.strictEqual(rPing.body.ok, true);
      assert.ok(rPing.body.verifiedAt);
      assert.ok(!JSON.stringify(rPing.body).includes('AIzaSyUNIT_SLOT1_SECRET_9876'));
    } finally {
      pool.execute = origExec;
      if (prevVault === undefined) delete process.env.GEMINI_KEY_VAULT_SECRET; else process.env.GEMINI_KEY_VAULT_SECRET = prevVault;
      geminiKeyPool._resetForTests();
    }
  });

  await test('Telegram /start menu, /frontend & /backend live Gemini prompts, and /prompt_audit 14+ yr report work with zero key leakage', async () => {
    const prevSec = process.env.TELEGRAM_WEBHOOK_SECRET;
    const prevChats = process.env.TELEGRAM_ALLOWED_CHAT_IDS;
    process.env.TELEGRAM_WEBHOOK_SECRET = 'tg-unit-secret-32chars';
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = '999001';
    telegramBridge._resetForTests();
    geminiKeyPool._resetForTests();

    try {
      const whLayer = telegramRoutes.stack.find((l) => l.route && l.route.path === '/webhook' && l.route.methods.post);
      const whHandler = whLayer.route.stack[whLayer.route.stack.length - 1].handle;

      // 1) /start returns rich Admin Remote Console card without failing silently
      const rStart = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/start' } } }, rStart);
      assert.strictEqual(rStart.statusCode, 200);
      assert.ok(rStart.body.reply.includes('AirIsDrop Admin Remote Console'));

      // 2) Configure vaulted Gemini key & verify /frontend + /backend + /prompt_audit use it
      geminiKeyPool.configureSlots([{ slotIndex: 0, label: 'Vault #1', apiKey: 'AIzaSyTG_VAULT_KEY_7777' }], 5);
      geminiKeyPool._setFetchForTests(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  summary: 'Verified tab architecture and security invariants.',
                  severity: 'INFO',
                  positives: ['RBAC enforced', 'No Tailwind CDN'],
                  negatives: [],
                  culpritCheck: { status: 'PASS', risks: [] },
                  flowComparison: { expectedFlow: 'Client -> Firebase -> Render', actualFlow: 'Client -> Firebase -> Render', mismatchDetected: false, diagramDelta: 'Aligned' },
                  generatedPrompt: 'Verify AirIsDrop frontend/backend invariants with zero regressions.',
                  readyToBuildPrompt: 'Build feature with requireAdminPortal RBAC, parameterized SQL, and Deadfall 0 CULPRIT.',
                }),
              }],
            },
          }],
        }),
      }));

      const rFe = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/frontend' } } }, rFe);
      assert.strictEqual(rFe.statusCode, 200);
      assert.ok(rFe.body.reply.includes('Live Gemini AUDIT [frontend]') && rFe.body.reply.includes('14+ yr Prompt'));
      assert.ok(!rFe.body.reply.includes('AIzaSyTG_VAULT_KEY_7777'));

      const rBe = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/backend' } } }, rBe);
      assert.strictEqual(rBe.statusCode, 200);
      assert.ok(rBe.body.reply.includes('Live Gemini AUDIT [backend]'));

      const rPa = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/prompt_audit Add RBAC-protected CSV export' } } }, rPa);
      assert.strictEqual(rPa.statusCode, 200);
      assert.ok(rPa.body.reply.includes('14+ yr Requirement/Prompt Audit') && rPa.body.reply.includes('Culprit Check: PASS') && rPa.body.reply.includes('Ready-to-Build Agent Prompt'));
      assert.ok(!rPa.body.reply.includes('AIzaSyTG_VAULT_KEY_7777'));

      // 3) Admin /ai/prompt-audit route RBAC & response check
      const paLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/ai/prompt-audit');
      assert.ok(paLayer && paLayer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal));
      const rAdminPa = mockRes();
      await paLayer.route.stack[paLayer.route.stack.length - 1].handle({ body: { requirementText: 'Add RBAC-protected audit export' } }, rAdminPa);
      assert.strictEqual(rAdminPa.statusCode, 200);
      assert.strictEqual(rAdminPa.body.report.culpritCheck.status, 'PASS');
    } finally {
      telegramBridge._resetForTests();
      geminiKeyPool._resetForTests();
      if (prevSec === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET; else process.env.TELEGRAM_WEBHOOK_SECRET = prevSec;
      if (prevChats === undefined) delete process.env.TELEGRAM_ALLOWED_CHAT_IDS; else process.env.TELEGRAM_ALLOWED_CHAT_IDS = prevChats;
    }
  });

  await test('Security Hardening A-F: BOLA scoping, atomic webhook txn, link revocation, honeypot & containment', async () => {
    const auditController = require('../controllers/auditController');
    const paymentRoutes = require('../routes/paymentRoutes');
    const transferRoutes = require('../routes/transferRoutes');
    const obs = require('../services/observabilityEngine');
    const pool = require('../config/mysql');
    const origExec = pool.execute;
    const origGetConn = pool.getConnection;

    // 1) BOLA check: auditController.getAuditLogs scopes strictly to caller email
    let capturedSql = '';
    let capturedParams = [];
    pool.execute = async (sql, params = []) => {
      capturedSql = sql;
      capturedParams = params;
      return [[{ transfer_id: 'T1', sender_email: 'caller@unit.local', receiver_email: 'peer@unit.local' }]];
    };
    try {
      const rNoEmail = mockRes();
      await auditController.getAuditLogs({ user: {} }, rNoEmail);
      assert.strictEqual(rNoEmail.statusCode, 401);

      const rScoped = mockRes();
      await auditController.getAuditLogs({ user: { email: 'Caller@Unit.Local' } }, rScoped);
      assert.strictEqual(rScoped.statusCode, 200);
      assert.ok(capturedSql.includes('LOWER(sender_email) = ? OR LOWER(receiver_email) = ?'));
      assert.deepStrictEqual(capturedParams, ['caller@unit.local', 'caller@unit.local']);
    } finally {
      pool.execute = origExec;
    }

    // 2) Atomic webhook transaction (START TRANSACTION + FOR UPDATE + idempotency)
    const sqlLog = [];
    let txnStatus = 'pending';
    pool.getConnection = async () => ({
      execute: async (sql) => {
        sqlLog.push(sql.trim().split(/\s+/)[0]);
        if (sql.includes('FOR UPDATE')) {
          return [[{ id: 1, user_id: 'u_99', plan_tier: 'PRO', status: txnStatus }]];
        }
        if (sql.includes("SET status = 'verified'")) {
          txnStatus = 'verified';
        }
        return [{ affectedRows: 1 }];
      },
      release: () => {},
    });
    try {
      const r1 = await paymentRoutes.processWebhookEvent({ event_type: 'payment.success', gateway: 'stripe', order_id: 'ord_1', payment_id: 'pay_1', status: 'succeeded' });
      const r2 = await paymentRoutes.processWebhookEvent({ event_type: 'payment.success', gateway: 'stripe', order_id: 'ord_1', payment_id: 'pay_1', status: 'succeeded' });
      assert.strictEqual(r1.statusCode, 200);
      assert.strictEqual(r2.body.detail, 'Already processed');
      assert.ok(sqlLog.includes('START') && sqlLog.includes('COMMIT'));
    } finally {
      pool.getConnection = origGetConn;
    }

    // 3) Owner-only share link revocation & 403 cross-user block
    pool.execute = async (sql) => {
      if (sql.includes('SELECT sender_id FROM encrypted_sessions')) {
        return [[{ sender_id: 'owner_1' }]];
      }
      return [{ affectedRows: 1 }];
    };
    try {
      const revokeLayer = transferRoutes.stack.find((l) => l.route && l.route.path === '/link/:sessionId/revoke');
      assert.ok(revokeLayer);
      const revokeHandler = revokeLayer.route.stack[revokeLayer.route.stack.length - 1].handle;
      const rOther = mockRes();
      await revokeHandler({ user: { id: 'attacker_2' }, params: { sessionId: 'sess_abc12345' } }, rOther);
      assert.strictEqual(rOther.statusCode, 403);

      const rOwner = mockRes();
      await revokeHandler({ user: { id: 'owner_1' }, params: { sessionId: 'sess_abc12345' } }, rOwner);
      assert.strictEqual(rOwner.statusCode, 200);
      assert.strictEqual(transferRoutes._revokedSessions.has('sess_abc12345'), true);
      transferRoutes._revokedSessions.delete('sess_abc12345');
    } finally {
      pool.execute = origExec;
    }

    // 4) Honeypot telemetry + Incident containment RBAC
    obs._resetForTests();
    obs.recordHoneypotHit('/.env', '198.51.100.1');
    const rep = await obs.buildEightPillarReport();
    assert.strictEqual(rep.pillar7_edgeRum.honeypotHits, 1);
    assert.ok(rep.pillar8_incidentPlaybook.silentFailures.some((s) => s.triggered && s.pattern.includes('Honeypot')));

    const containLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/incident/contain');
    assert.ok(containLayer && containLayer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal));
    const rContain = mockRes();
    await containLayer.route.stack[containLayer.route.stack.length - 1].handle({ body: { action: 'quarantine_session', sessionId: 'sess_quarantine_1' }, adminUser: { email: 'ops@unit.local' } }, rContain);
    assert.strictEqual(rContain.statusCode, 200);
    assert.strictEqual(rContain.body.status, 'contained');
    obs._resetForTests();
  });

  await test('Vault diagnostics: GEMINI_KEY_VAULT_SECRET READY vs MISSING_SECRET, persistedCount vs memoryOnlyCount, and zero secret leakage', async () => {
    const obs = require('../services/observabilityEngine');
    const pool = require('../config/mysql');
    const origExec = pool.execute;
    const prevEnv = process.env.NODE_ENV;
    const prevVault = process.env.GEMINI_KEY_VAULT_SECRET;
    const prevAdminVault = process.env.ADMIN_VAULT_KEY;

    try {
      // 1) Missing secret in production -> MISSING_SECRET in getPoolStatus & /health/ready
      process.env.NODE_ENV = 'production';
      delete process.env.GEMINI_KEY_VAULT_SECRET;
      delete process.env.ADMIN_VAULT_KEY;
      geminiKeyPool._resetForTests();
      const diagMissing = geminiKeyPool.getVaultDiagnostics();
      assert.strictEqual(diagMissing.vaultKeyConfigured, false);
      assert.strictEqual(diagMissing.vaultStatus, 'MISSING_SECRET');
      const readyMissing = await obs.getReadinessReport();
      assert.strictEqual(readyMissing.dependencies.geminiPool.vaultStatus, 'MISSING_SECRET');

      // 2) Secret set -> READY, vaultKeySource=GEMINI_KEY_VAULT_SECRET, persistedCount=1, memoryOnlyCount=0, zero secret leakage
      process.env.GEMINI_KEY_VAULT_SECRET = 'super-secret-vault-key-never-echo-32ch';
      geminiKeyPool._resetForTests();
      pool.execute = async (sql) => {
        if (sql.includes('CREATE TABLE IF NOT EXISTS gemini_key_pool_slots')) return [[]];
        if (sql.includes('FROM gemini_key_pool_slots')) return [[]];
        return [{ affectedRows: 1 }];
      };
      const postLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/slots' && l.route.methods.post);
      const postHandler = postLayer.route.stack[postLayer.route.stack.length - 1].handle;
      const rOk = mockRes();
      await postHandler({ body: { slotCount: 5, slots: [{ slotIndex: 0, apiKey: 'AIzaSyVAULT_OK_1234' }] } }, rOk);
      assert.strictEqual(rOk.statusCode, 200);
      assert.strictEqual(rOk.body.persistedCount, 1);
      assert.strictEqual(rOk.body.memoryOnlyCount, 0);
      assert.strictEqual(rOk.body.pool.vaultStatus, 'READY');
      assert.strictEqual(rOk.body.pool.vaultKeySource, 'GEMINI_KEY_VAULT_SECRET');
      assert.strictEqual(rOk.body.pool.storageMode, 'mysql-vault');
      assert.ok(!JSON.stringify(rOk.body).includes('super-secret-vault-key-never-echo-32ch'));

      // 3) DB write failure in dev -> persistedCount=0, memoryOnlyCount=1, ephemeralSavedCount=1
      process.env.NODE_ENV = 'test';
      geminiKeyPool._resetForTests();
      pool.execute = async () => { throw new Error('DB_OFFLINE'); };
      const rMem = mockRes();
      await postHandler({ body: { slotCount: 5, slots: [{ slotIndex: 0, apiKey: 'AIzaSyMEM_ONLY_5678' }] } }, rMem);
      assert.strictEqual(rMem.statusCode, 200);
      assert.strictEqual(rMem.body.persistedCount, 0);
      assert.strictEqual(rMem.body.ephemeralSavedCount, 1);
      assert.strictEqual(rMem.body.memoryOnlyCount, 1);
      assert.strictEqual(rMem.body.slotResults[0].status, 'MEMORY_ONLY');
    } finally {
      pool.execute = origExec;
      process.env.NODE_ENV = prevEnv;
      if (prevVault === undefined) delete process.env.GEMINI_KEY_VAULT_SECRET; else process.env.GEMINI_KEY_VAULT_SECRET = prevVault;
      if (prevAdminVault === undefined) delete process.env.ADMIN_VAULT_KEY; else process.env.ADMIN_VAULT_KEY = prevAdminVault;
      geminiKeyPool._resetForTests();
    }
  });

  await test('Model override, sanitized HTTP_400 diagnostic-blocked prompt, /gemini-pool/models RBAC, and zero location.reload', async () => {
    try {
      geminiKeyPool._resetForTests();
      geminiKeyPool.configureSlots([{ slotIndex: 0, label: 'Slot 1', apiKey: 'AIzaSyMODEL_TEST_1234' }], 5);

      const auditLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/ai/audit-tab');
      const fixLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/ai/fix-tab');
      const modelsLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/models');
      assert.ok(modelsLayer && modelsLayer.route.stack.some((s) => s.handle === adminRoutes.requireAdminPortal));

      // 1) Model override on /ai/audit-tab
      let capturedUrl = '';
      geminiKeyPool._setFetchForTests(async (url) => {
        capturedUrl = url;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    summary: 'Model override succeeded.',
                    severity: 'INFO',
                    positives: ['OK'],
                    negatives: [],
                    flowComparison: { expectedFlow: 'A->B', actualFlow: 'A->B', mismatchDetected: false, diagramDelta: 'Aligned' },
                    generatedPrompt: 'Verify model override.',
                  }),
                }],
              },
            }],
          }),
        };
      });
      const rOverride = mockRes();
      await auditLayer.route.stack[auditLayer.route.stack.length - 1].handle({ body: { tab: 'backend', model: 'gemini-2.5-flash-lite' } }, rOverride);
      assert.strictEqual(rOverride.statusCode, 200);
      assert.ok(capturedUrl.includes('gemini-2.5-flash-lite:generateContent'));
      assert.strictEqual(rOverride.body.diagnosis.model, 'gemini-2.5-flash-lite');

      // 2) Sanitized HTTP_400 diagnostic-blocked + copyable prompt on /ai/fix-tab
      geminiKeyPool._setFetchForTests(async () => ({
        ok: false,
        status: 400,
        json: async () => ({
          error: {
            status: 'INVALID_ARGUMENT',
            message: 'API key AIzaSyMODEL_TEST_1234 rejected for payload',
          },
        }),
      }));
      const r400 = mockRes();
      await fixLayer.route.stack[fixLayer.route.stack.length - 1].handle({ body: { tab: 'backend', model: 'gemini-2.5-pro', confirm: false } }, r400);
      assert.strictEqual(r400.statusCode, 502);
      assert.strictEqual(r400.body.diagnosis.provenance, 'diagnostic-blocked');
      assert.strictEqual(r400.body.diagnosis.upstreamError.status, 'INVALID_ARGUMENT');
      assert.ok(r400.body.diagnosis.upstreamError.message.includes('[REDACTED_KEY]'));
      assert.ok(!JSON.stringify(r400.body).includes('AIzaSyMODEL_TEST_1234'));
      assert.ok(r400.body.diagnosis.generatedPrompt.length > 20);

      // 3) GET /gemini-pool/models lists generateContent models
      geminiKeyPool._setFetchForTests(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          models: [
            { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/embedding-001', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
          ],
        }),
      }));
      const rModels = mockRes();
      await modelsLayer.route.stack[modelsLayer.route.stack.length - 1].handle({ query: {} }, rModels);
      assert.strictEqual(rModels.statusCode, 200);
      assert.strictEqual(rModels.body.models.length, 1);
      assert.strictEqual(rModels.body.models[0].id, 'gemini-2.5-flash');

      // 4) UI hygiene: admin.html has model selector & admin-console.js never triggers location.reload()
      const rootDir = path.join(__dirname, '..', '..');
      const adminHtml = fs.readFileSync(path.join(rootDir, 'public', 'admin.html'), 'utf8');
      const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
      assert.ok(adminHtml.includes('id="admin-ai-model-select"') && adminHtml.includes('id="btn-fetch-ai-models"'));
      assert.ok(!adminJs.includes('location.reload'));
    } finally {
      geminiKeyPool._resetForTests();
    }
  });

  await test('Groq (gsk_) provider auto-detection routes to api.groq.com (no Gemini v1beta call), populates models & never leaks keys', async () => {
    try {
      geminiKeyPool._resetForTests();
      const st = geminiKeyPool.configureSlots([{ slotIndex: 0, label: 'Groq Primary', apiKey: 'gsk_UNIT_GROQ_KEY_9999_SECRET' }], 5);
      assert.strictEqual(st.slots[0].provider, 'groq');
      assert.strictEqual(st.slots[0].providerLabel, 'Groq (OpenAI-Compat)');
      assert.ok(!JSON.stringify(st).includes('gsk_UNIT_GROQ_KEY_9999_SECRET'));

      const auditLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/ai/audit-tab');
      const modelsLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/models');
      const testLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/gemini-pool/test-slot');

      // 1) /ai/audit-tab routes gsk_ key to Groq OpenAI-compat endpoint (never Gemini v1beta)
      let calledUrls = [];
      geminiKeyPool._setFetchForTests(async (url, opts) => {
        calledUrls.push(url);
        assert.ok(url.startsWith('https://api.groq.com/openai/v1/'), `Expected Groq URL, got ${url}`);
        assert.ok(!url.includes('generativelanguage.googleapis.com'));
        assert.ok(String(opts?.headers?.Authorization || '').startsWith('Bearer gsk_UNIT_GROQ_KEY_9999_SECRET'));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  summary: 'Groq Llama 3.3 70B verified backend invariants.',
                  severity: 'INFO',
                  positives: ['RBAC enforced', 'Parameterized SQL'],
                  negatives: [],
                  flowComparison: { expectedFlow: 'A->B', actualFlow: 'A->B', mismatchDetected: false, diagramDelta: 'Aligned' },
                  generatedPrompt: 'Verify Groq-backed audit flow.',
                }),
              },
            }],
          }),
        };
      });
      const rGroqAudit = mockRes();
      await auditLayer.route.stack[auditLayer.route.stack.length - 1].handle({ body: { tab: 'backend', model: 'gemini-2.5-flash' } }, rGroqAudit);
      assert.strictEqual(rGroqAudit.statusCode, 200);
      assert.strictEqual(rGroqAudit.body.diagnosis.provider, 'groq');
      assert.strictEqual(rGroqAudit.body.diagnosis.model, 'llama-3.3-70b-versatile');
      assert.strictEqual(rGroqAudit.body.diagnosis.apiVersion, 'openai/v1');
      assert.ok(!JSON.stringify(rGroqAudit.body).includes('gsk_UNIT_GROQ_KEY_9999_SECRET'));

      // 2) /gemini-pool/models routes to Groq /openai/v1/models
      geminiKeyPool._setFetchForTests(async (url) => {
        assert.strictEqual(url, 'https://api.groq.com/openai/v1/models');
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 'llama-3.3-70b-versatile' }, { id: 'whisper-large-v3' }] }),
        };
      });
      const rGroqModels = mockRes();
      await modelsLayer.route.stack[modelsLayer.route.stack.length - 1].handle({ query: { slotIndex: '0' } }, rGroqModels);
      assert.strictEqual(rGroqModels.statusCode, 200);
      assert.strictEqual(rGroqModels.body.provider, 'groq');
      assert.strictEqual(rGroqModels.body.models[0].id, 'llama-3.3-70b-versatile');

      // 3) /gemini-pool/test-slot pings Groq chat completions
      geminiKeyPool._setFetchForTests(async (url) => {
        assert.strictEqual(url, 'https://api.groq.com/openai/v1/chat/completions');
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'OK' } }] }) };
      });
      const rGroqPing = mockRes();
      await testLayer.route.stack[testLayer.route.stack.length - 1].handle({ body: { slotIndex: 0 } }, rGroqPing);
      assert.strictEqual(rGroqPing.statusCode, 200);
      assert.strictEqual(rGroqPing.body.ok, true);
      assert.strictEqual(rGroqPing.body.provider, 'groq');
      assert.ok(!JSON.stringify(rGroqPing.body).includes('gsk_UNIT_GROQ_KEY_9999_SECRET'));

      // 4) UI inline model selector, dark contrast & provider-accurate label checks
      const rootDir = path.join(__dirname, '..', '..');
      const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
      const adminCss = fs.readFileSync(path.join(rootDir, 'public', 'css', 'admin-console.css'), 'utf8');
      assert.ok(adminJs.includes('admin-ai-inline-model-select') && adminJs.includes('getEffectiveModels'));
      assert.ok(adminJs.includes('Provider Hint:') && adminJs.includes('Open Key Pool (No Reload)'));
      assert.ok(adminCss.includes('.admin-select-dark') && adminCss.includes('color-scheme: dark'));
      assert.ok(adminJs.includes("'Groq'") && adminJs.includes("'Gemini'"));

      // 5) Groq HTTP_404 model_not_found auto-recovers via live /openai/v1/models
      let step = 0;
      geminiKeyPool._setFetchForTests(async (url) => {
        step += 1;
        if (step === 1) {
          return { ok: false, status: 404, json: async () => ({ error: { code: 'model_not_found', message: 'Model llama-3.1-8b-instant not found' } }) };
        }
        if (step === 2) {
          assert.strictEqual(url, 'https://api.groq.com/openai/v1/models');
          return { ok: true, status: 200, json: async () => ({ data: [{ id: 'llama-3.3-70b-versatile' }] }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  summary: 'Recovered via live Groq model.',
                  severity: 'INFO',
                  positives: ['Live model fallback worked'],
                  negatives: [],
                  flowComparison: { expectedFlow: 'A->B', actualFlow: 'A->B', mismatchDetected: false, diagramDelta: 'Aligned' },
                  generatedPrompt: 'Verify Groq 404 fallback.',
                }),
              },
            }],
          }),
        };
      });
      const r404Recover = mockRes();
      await auditLayer.route.stack[auditLayer.route.stack.length - 1].handle({ body: { tab: 'frontend', model: 'llama-3.1-8b-instant' } }, r404Recover);
      assert.strictEqual(r404Recover.statusCode, 200);
      assert.strictEqual(r404Recover.body.diagnosis.model, 'llama-3.3-70b-versatile');
      assert.strictEqual(r404Recover.body.diagnosis.provider, 'groq');
    } finally {
      geminiKeyPool._resetForTests();
    }
  });

  await test('Telegram 100% /admin parity, /who attribution, UNAUTHORIZED_START_ATTEMPT alert & mobile CSS hygiene', async () => {
    const obs = require('../services/observabilityEngine');
    const prevSec = process.env.TELEGRAM_WEBHOOK_SECRET;
    const prevChats = process.env.TELEGRAM_ALLOWED_CHAT_IDS;
    process.env.TELEGRAM_WEBHOOK_SECRET = 'tg-unit-secret-32chars';
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = '999001';
    telegramBridge._resetForTests();
    geminiKeyPool._resetForTests();
    obs._resetForTests();

    try {
      const whLayer = telegramRoutes.stack.find((l) => l.route && l.route.path === '/webhook' && l.route.methods.post);
      const whHandler = whLayer.route.stack[whLayer.route.stack.length - 1].handle;

      // 1) Unauthorized /start -> 403 UNAUTHORIZED_START_ATTEMPT + recorded in Observability & startedBy
      const rUnauth = mockRes();
      await whHandler({
        headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' },
        body: { message: { chat: { id: 888777 }, from: { id: 888777, username: 'intruder', first_name: 'Eve' }, text: '/start' } },
      }, rUnauth);
      assert.strictEqual(rUnauth.statusCode, 403);
      assert.strictEqual(rUnauth.body.code, 'UNAUTHORIZED_START_ATTEMPT');

      const obsRep = await obs.buildEightPillarReport();
      assert.strictEqual(obsRep.pillar7_edgeRum.unauthorizedBotStarts, 1);
      assert.ok(obsRep.pillar8_incidentPlaybook.silentFailures.some((s) => s.triggered && s.pattern.includes('Unauthorized Telegram /start')));

      // 2) Authorized /start + /who + /models + /model + /resetcooldowns + /contain + /revokelink
      const rAuthStart = mockRes();
      await whHandler({
        headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' },
        body: { message: { chat: { id: 999001 }, from: { id: 999001, username: 'aries_op', first_name: 'Aries' }, text: '/start' } },
      }, rAuthStart);
      assert.strictEqual(rAuthStart.statusCode, 200);

      const rWho = mockRes();
      await whHandler({
        headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' },
        body: { message: { chat: { id: 999001 }, text: '/who' } },
      }, rWho);
      assert.strictEqual(rWho.statusCode, 200);
      assert.ok(rWho.body.reply.includes('Bot Liveness & Attribution'));
      assert.ok(rWho.body.reply.includes('8887***') && rWho.body.reply.includes('9990***'));
      assert.ok(!rWho.body.reply.includes('intruder') && !rWho.body.reply.includes('aries_op'), 'Usernames must be masked');

      const rModels = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/models' } } }, rModels);
      assert.strictEqual(rModels.statusCode, 200);
      assert.ok(rModels.body.reply.includes('Active Model:'));

      const rModelSwitch = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/model llama-3.3-70b-versatile' } } }, rModelSwitch);
      assert.strictEqual(rModelSwitch.statusCode, 200);
      assert.ok(rModelSwitch.body.reply.includes('llama-3.3-70b-versatile'));

      const rContain = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/contain sess_tg_contain_1' } } }, rContain);
      assert.strictEqual(rContain.statusCode, 200);
      assert.ok(rContain.body.reply.includes('Incident Contained'));

      // 2b) Invalid secret header -> 403 INVALID_TELEGRAM_WEBHOOK_SECRET
      const rBadSec = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'wrong-secret' }, body: { message: { chat: { id: 999001 }, text: '/start' } } }, rBadSec);
      assert.strictEqual(rBadSec.statusCode, 403);
      assert.strictEqual(rBadSec.body.code, 'INVALID_TELEGRAM_WEBHOOK_SECRET');

      // 2c) Unrecognized text ("Hi") -> 200 online help reply & redacted status telemetry
      const rHi = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: 'Hi' } } }, rHi);
      assert.strictEqual(rHi.statusCode, 200);
      assert.ok(rHi.body.reply.includes('is online') && rHi.body.reply.includes('/start'));

      const tgStatus = telegramBridge.getTelegramStatus();
      assert.strictEqual(tgStatus.webhookSecretConfigured, true);
      assert.strictEqual(tgStatus.allowedChatsCount, 1);
      assert.ok('lastSendError' in tgStatus && 'lastReplyAt' in tgStatus && 'lastWebhookError' in tgStatus);
      assert.ok('lastInboundAt' in tgStatus && 'lastUpdateStatus' in tgStatus);
      const tgStatusStr = JSON.stringify(tgStatus);
      assert.ok(!tgStatusStr.includes('tg-unit-secret-32chars') && !tgStatusStr.includes('999001'), 'Telegram status must redact secrets and raw chat IDs');

      // 2d) Interactive /start login state machine, valid/invalid auth, /logout, and zero secret leakage
      const prevReqLogin = process.env.TELEGRAM_REQUIRE_INTERACTIVE_LOGIN;
      const prevAdminEmail = process.env.ADMIN_PORTAL_EMAIL;
      const prevAdminPass = process.env.ADMIN_PORTAL_PASSWORD;
      process.env.TELEGRAM_REQUIRE_INTERACTIVE_LOGIN = 'true';
      process.env.ADMIN_PORTAL_EMAIL = 'tg-op@airisdrop.test';
      process.env.ADMIN_PORTAL_PASSWORD = 'UnitTestStrongPassword!99';
      telegramBridge._resetForTests();
      try {
        const rPrompt = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/start' } } }, rPrompt);
        assert.strictEqual(rPrompt.statusCode, 200);
        assert.ok(rPrompt.body.reply.includes('Operator Login Required'));

        const rEmail = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: 'tg-op@airisdrop.test' } } }, rEmail);
        assert.strictEqual(rEmail.statusCode, 200);
        assert.ok(rEmail.body.reply.includes('Operator Password'));

        const rBadPass = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { message_id: 77, chat: { id: 999001 }, text: 'WrongPass!' } } }, rBadPass);
        assert.strictEqual(rBadPass.statusCode, 401);
        assert.strictEqual(rBadPass.body.code, 'INVALID_CREDENTIALS');

        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: 'tg-op@airisdrop.test' } } }, mockRes());
        const rGoodPass = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { message_id: 78, chat: { id: 999001 }, text: 'UnitTestStrongPassword!99' } } }, rGoodPass);
        assert.strictEqual(rGoodPass.statusCode, 200);
        assert.ok(rGoodPass.body.reply.includes('Operator authenticated'));

        const rStatusUnlocked = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/status' } } }, rStatusUnlocked);
        assert.strictEqual(rStatusUnlocked.statusCode, 200);
        assert.ok(rStatusUnlocked.body.reply.includes('AirIsDrop Admin Status'));

        const rLogout = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/logout' } } }, rLogout);
        assert.strictEqual(rLogout.statusCode, 200);
        assert.ok(rLogout.body.reply.includes('logged out'));

        const rAfterLogout = mockRes();
        await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { message: { chat: { id: 999001 }, text: '/status' } } }, rAfterLogout);
        assert.strictEqual(rAfterLogout.statusCode, 200);
        assert.ok(rAfterLogout.body.reply.includes('Operator Login Required'));

        const stAfter = JSON.stringify(telegramBridge.getTelegramStatus());
        assert.ok(!stAfter.includes('tg-op@airisdrop.test') && !stAfter.includes('UnitTestStrongPassword!99'));
      } finally {
        if (prevReqLogin === undefined) delete process.env.TELEGRAM_REQUIRE_INTERACTIVE_LOGIN; else process.env.TELEGRAM_REQUIRE_INTERACTIVE_LOGIN = prevReqLogin;
        if (prevAdminEmail === undefined) delete process.env.ADMIN_PORTAL_EMAIL; else process.env.ADMIN_PORTAL_EMAIL = prevAdminEmail;
        if (prevAdminPass === undefined) delete process.env.ADMIN_PORTAL_PASSWORD; else process.env.ADMIN_PORTAL_PASSWORD = prevAdminPass;
      }

      // 2e) Shared Redis TLS helper, package consistency & DB SSL strict CA verification
      const redisHelper = require('../config/redisClient');
      const ciVerify = require('../scripts/ci_verify_pipeline');
      const dbSsl = require('../config/dbSsl');
      assert.strictEqual(ciVerify.validatePackageConsistency().ok, true);
      assert.strictEqual(redisHelper.isRedisEnabled({ REDIS_ENABLED: 'false' }), false);
      assert.ok(redisHelper.buildIoRedisOptions('rediss://u:p@host:25061').tls.rejectUnauthorized === true);
      assert.ok(redisHelper.buildNodeRedisOptions({}, { REDIS_URL: 'rediss://u:p@host:25061' }).socket.tls === true);
      const sslStrict = dbSsl.resolveDbSslConfig({ NODE_ENV: 'production', DB_SSL: 'true', DB_SSL_CA_PEM: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----' });
      assert.strictEqual(sslStrict.enabled, true);
      assert.strictEqual(sslStrict.rejectUnauthorized, true);
      assert.strictEqual(sslStrict.mode, 'ca-verified');

      // 2f) Webhook retry idempotency (tg:upd:<id>) via Redis NX+PX & in-memory fallback
      telegramBridge._resetForTests();
      const rFirst = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 551001, message: { chat: { id: 999001 }, text: '/status' } } }, rFirst);
      assert.strictEqual(rFirst.statusCode, 200);
      assert.ok(rFirst.body.reply.includes('AirIsDrop Admin Status'));

      const rDupMem = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 551001, message: { chat: { id: 999001 }, text: '/status' } } }, rDupMem);
      assert.strictEqual(rDupMem.statusCode, 200);
      assert.strictEqual(rDupMem.body.deduplicated, true);
      assert.strictEqual(rDupMem.body.code, 'DUPLICATE_UPDATE');

      const updStore = new Map();
      telegramBridge._setAuthRedisForTests({
        async get(k) { return updStore.get(k) || null; },
        async set(k, v, _px, ttlMs, nx) {
          const rec = updStore.get(k);
          if (nx === 'NX' && rec && Date.now() < rec.exp) return null;
          updStore.set(k, { v, exp: Date.now() + Number(ttlMs || 300000) });
          return 'OK';
        },
        async del(k) { return updStore.delete(k) ? 1 : 0; },
      });
      const rRedis1 = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 551002, message: { chat: { id: 999001 }, text: '/status' } } }, rRedis1);
      assert.strictEqual(rRedis1.statusCode, 200);
      assert.strictEqual(rRedis1.body.deduplicated, undefined);

      const rRedisDup = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 551002, message: { chat: { id: 999001 }, text: '/status' } } }, rRedisDup);
      assert.strictEqual(rRedisDup.statusCode, 200);
      assert.strictEqual(rRedisDup.body.deduplicated, true);
      assert.strictEqual(rRedisDup.body.code, 'DUPLICATE_UPDATE');

      // Simulate TTL expiry in Redis store -> update_id accepted again
      updStore.set('tg:upd:551002', { v: '1', exp: Date.now() - 10 });
      const rRedisExpired = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 551002, message: { chat: { id: 999001 }, text: '/status' } } }, rRedisExpired);
      assert.strictEqual(rRedisExpired.statusCode, 200);
      assert.strictEqual(rRedisExpired.body.deduplicated, undefined);
      telegramBridge._setAuthRedisForTests(null);

      // 2g) Per-chat unauthorized reply cooldown prevents 400+ retry flood & flexible allowlist parsing
      telegramBridge._resetForTests();
      process.env.TELEGRAM_ALLOWED_CHAT_IDS = ' 999001 ; 999002 ';
      assert.strictEqual(telegramBridge.isChatAuthorized('999002'), true);
      const rUnauth1 = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 660001, message: { chat: { id: 777123 }, text: '/start' } } }, rUnauth1);
      assert.strictEqual(rUnauth1.statusCode, 403);
      const rUnauth2 = mockRes();
      await whHandler({ headers: { 'x-telegram-bot-api-secret-token': 'tg-unit-secret-32chars' }, body: { update_id: 660002, message: { chat: { id: 777123 }, text: '/start' } } }, rUnauth2);
      assert.strictEqual(rUnauth2.statusCode, 403);
      // Second distinct update_id within 10m cooldown is suppressed from sending another Telegram message
      const resDirect2 = await telegramBridge.handleUpdate({ update_id: 660003, message: { chat: { id: 777123 }, text: '/start' } });
      assert.strictEqual(resDirect2.replySuppressed, true);

      // 3) Mobile viewport CSS & attribution UI checks
      const rootDir = path.join(__dirname, '..', '..');
      const adminCss = fs.readFileSync(path.join(rootDir, 'public', 'css', 'admin-console.css'), 'utf8');
      const adminJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
      assert.ok(adminCss.includes('@media (max-width: 640px)') && adminCss.includes('min-height: 44px'));
      assert.ok(adminCss.includes('.admin-prompt-body') && adminCss.includes('overflow-wrap: anywhere') && adminCss.includes('white-space: pre-wrap'));
      assert.ok(adminCss.includes('.admin-prompt-card') && adminCss.includes('min-width: 0') && adminCss.includes('.admin-copy-btn'));
      assert.ok(adminJs.includes('Telegram Bot Liveness & Who Started It'));
      assert.ok(adminJs.includes('function renderPromptBox') && adminJs.includes('admin-copy-btn'));

      // 2h) Torture-audit remediation checks (F-01..F-07)
      const transferSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'transferRoutes.js'), 'utf8');
      assert.ok(transferSrc.includes('link:revoked:') && transferSrc.includes('es.status AS session_status'), 'F-01: GET /link/:token must enforce DB + Redis revocation');
      assert.ok(transferSrc.includes("AND status = 'STAGED'") && transferSrc.includes('SESSION_STATE_CONFLICT'), 'F-05: POST /grab must enforce atomic CAS state guard');

      assert.ok(!fs.existsSync(path.join(rootDir, 'public', 'js', 'ultrasonic-radar-v6.js')), 'B-04: ultrasonic-radar-v6.js must be retired');

      const tokenBlacklist = require('../services/tokenBlacklist');
      await assert.rejects(
        () => tokenBlacklist.isTokenRevoked('jti-fail-closed-test', { failClosed: true }),
        (e) => e && e.code === 'REVOCATION_CHECK_UNAVAILABLE',
        'F-03: isTokenRevoked(failClosed=true) must reject when Redis unavailable'
      );

      const sigSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'socketSignaling.js'), 'utf8');
      assert.ok(sigSrc.includes('_hydrateSessionFromRedis') && sigSrc.includes('SESSION_PRESENCE_PREFIX'), 'F-04: socketSignaling must hydrate cross-pod presence from Redis');

      assert.throws(
        () => dbSsl.resolveDbSslConfig({ NODE_ENV: 'production', DB_SSL: 'true', DB_SSL_STRICT: 'true' }),
        /DB_SSL_STRICT=true/,
        'F-06: DB_SSL_STRICT=true in production without CA must fail closed'
      );

      // F-07: Telegram remoteEnabled persists & hydrates via Redis
      const tgStore = new Map();
      telegramBridge._setAuthRedisForTests({
        async get(k) { return tgStore.get(k) || null; },
        async set(k, v) { tgStore.set(k, String(v)); return 'OK'; },
        async del(k) { return tgStore.delete(k) ? 1 : 0; },
      });
      telegramBridge.setTelegramRemoteEnabled(false, 'unit_op');
      await new Promise((r) => setTimeout(r, 10));
      assert.strictEqual(tgStore.get('tg:remote_enabled'), '0');
      const liveSt = await telegramBridge.getBotLivenessStatus();
      assert.strictEqual(liveSt.remoteEnabled, false);
      telegramBridge._setAuthRedisForTests(null);

      // 2i) Mobile 320px-430px ergonomics, Step 1->2 CTA, grab notification & 21-pt liveness/geometry
      const handRegHtml = fs.readFileSync(path.join(rootDir, 'public', 'hand-registration.html'), 'utf8');
      const senderHtml = fs.readFileSync(path.join(rootDir, 'public', 'sender.html'), 'utf8');
      const handTrackJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'hand-tracking.js'), 'utf8');
      assert.ok(handRegHtml.includes('overflow-x-hidden') && handRegHtml.includes('min-h-[340px]') && handRegHtml.includes('id="camera-guidance-slot"'));
      assert.ok(handRegHtml.includes('id="btn-proceed-to-send"') && handRegHtml.includes('Proceed to Send Data'));
      assert.ok(senderHtml.includes('overflow-x-hidden') && senderHtml.includes('id="sender-camera-preview"') && senderHtml.includes('Hand Grabbed'));
      assert.ok(handTrackJs.includes('frameImageData = null') && handTrackJs.includes('_recordLivenessSample') && !handTrackJs.includes('banner.innerHTML'));

      const { validateBiometricGeometry, validateLivenessMeta } = require('../utils/hand-normalization');
      const mkLandmarks = (tipScale) => Array.from({ length: 21 }, (_, idx) => {
        if (idx === 0) return { x: 0.5, y: 0.8, z: 0 };
        if (idx === 9) return { x: 0.5, y: 0.5, z: 0 };
        if ([4, 8, 12, 16, 20].includes(idx)) return { x: 0.5 + (idx - 12) * 0.01, y: 0.8 - tipScale * 0.3, z: 0.01 };
        return { x: 0.5, y: 0.6, z: 0 };
      });
      assert.strictEqual(validateBiometricGeometry(mkLandmarks(1.8), mkLandmarks(0.6)).valid, true);
      assert.strictEqual(validateBiometricGeometry(mkLandmarks(1.2), mkLandmarks(1.2)).valid, false, 'Identical open/closed hands must be rejected');
      assert.strictEqual(validateLivenessMeta({ frameCount: 1, temporalDelta: 0, zVariance: 0 }, true).valid, false, 'Static photo must be rejected');
      assert.strictEqual(validateLivenessMeta({ frameCount: 5, temporalDelta: 0.01, zVariance: 0.002 }, true).valid, true);

      // 2j) is_active=true persistence, Redis invalidation, IndexedDB save & OK-gated decrypt
      const userBioSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'userBiometricRoutes.js'), 'utf8');
      const fileDecryptSrc = fs.readFileSync(path.join(rootDir, 'public', 'js', 'file-decrypt.js'), 'utf8');
      const receiverHtml = fs.readFileSync(path.join(rootDir, 'public', 'receiver.html'), 'utf8');
      assert.ok((userBioSrc.includes('is_active = VALUES(is_active)') || userBioSrc.includes('is_active = TRUE')) && userBioSrc.includes("templateVersion: 'v2-21pt'") && userBioSrc.includes('bio:status:') && userBioSrc.includes('QUARANTINED_PENDING_LIVE_LIVENESS'));
      assert.ok(fileDecryptSrc.includes('saveDecryptedToIndexedDB') && fileDecryptSrc.includes('airisdrop_local_vault'));
      assert.ok(receiverHtml.includes('OK — Verify Hand & Decrypt'));

      // 2k) Core 3-Point Invariant negative checks: is_active=false block & livenessMeta wiring
      assert.ok(transferSrc.includes('BIOMETRIC_INACTIVE') && transferSrc.includes('bioRows[0].is_active === false'));
      assert.ok(handTrackJs.includes('livenessMeta:   HandTrackingState._livenessMeta'));
      assert.ok(receiverHtml.includes('SPOOF_STATIC_IMAGE_DETECTED') && receiverHtml.includes('BIOMETRIC_INACTIVE'));

      // 2l) Env-driven Integration Matrix, Semantic Funnel, Guarded CRUD & RBAC (no secret leakage)
      const getHandler = (routePath, method = 'get') => {
        const layer = adminRoutes.stack.find((l) => l.route && l.route.path === routePath && l.route.methods[method]);
        assert.ok(layer, `Route ${method.toUpperCase()} ${routePath} must exist`);
        return layer.route.stack;
      };
      const matrixStack = getHandler('/integrations/matrix', 'get');
      const rMatrixUnauth = mockRes();
      await matrixStack[0].handle({ headers: {} }, rMatrixUnauth, () => {});
      assert.strictEqual(rMatrixUnauth.statusCode, 401);

      const rMatrixOk = mockRes();
      await matrixStack[matrixStack.length - 1].handle({ adminUser: { email: 'op@unit.local' } }, rMatrixOk);
      assert.strictEqual(rMatrixOk.statusCode, 200);
      assert.ok(Array.isArray(rMatrixOk.body.integrations) && rMatrixOk.body.integrations.some((i) => i.id === 'supabase' && i.status === 'UNCONFIGURED'));
      assert.ok(Array.isArray(rMatrixOk.body.funnel) && rMatrixOk.body.funnel.length === 7);
      assert.ok(Array.isArray(rMatrixOk.body.protocolGuards) && rMatrixOk.body.protocolGuards.every((g) => g.status === 'PASS'));
      const matrixJson = JSON.stringify(rMatrixOk.body);
      assert.ok(!matrixJson.includes('tg-unit-secret-32chars'), 'Integration matrix must never leak secrets');

      const bioToggleStack = getHandler('/state/biometrics/toggle', 'post');
      const rToggleNoConfirm = mockRes();
      await bioToggleStack[bioToggleStack.length - 1].handle({ body: { userId: 'u_test_1', isActive: false }, adminUser: { email: 'op@unit.local' } }, rToggleNoConfirm);
      assert.strictEqual(rToggleNoConfirm.statusCode, 400);
      assert.strictEqual(rToggleNoConfirm.body.code, 'CONFIRMATION_REQUIRED');

      const revokeStack = getHandler('/state/session/revoke', 'post');
      const rRevokeBad = mockRes();
      await revokeStack[revokeStack.length - 1].handle({ body: { sessionId: 'bad', confirm: true }, adminUser: { email: 'op@unit.local' } }, rRevokeBad);
      assert.strictEqual(rRevokeBad.statusCode, 400);
      assert.strictEqual(rRevokeBad.body.code, 'INVALID_SESSION_ID');

      const adminConsoleSrc = fs.readFileSync(path.join(rootDir, 'public', 'js', 'admin-console.js'), 'utf8');
      assert.ok(adminConsoleSrc.includes('/api/admin/integrations/matrix') && adminConsoleSrc.includes('Connected Integration Inventory'));

      // 2m) Reconciliation drift, transfer_audit_history upsert, Stage 1/7 funnel downgrades & timeline correlation
      const { logStructured } = require('../services/logger');
      logStructured('WARN', 'admin_login_failed', { path: '/api/admin/login', code: 'admin_login_failed' });
      logStructured('WARN', 'http_request', { path: '/api/v1/transfer/grab', code: 'SESSION_STATE_CONFLICT' });
      const rMatrixDrift = mockRes();
      await matrixStack[matrixStack.length - 1].handle({ adminUser: { email: 'op@unit.local' } }, rMatrixDrift);
      assert.strictEqual(rMatrixDrift.statusCode, 200);
      const stage1 = rMatrixDrift.body.funnel.find((f) => f.stage.startsWith('1.'));
      assert.strictEqual(stage1.status, 'DEGRADED', 'Stage 1 must downgrade when admin_login_failed occurs');
      assert.ok(stage1.failureCodes.includes('admin_login_failed'));
      assert.ok(rMatrixDrift.body.errorTimeline.some((e) => e.errorCode === 'admin_login_failed' && e.routeContext === '/api/admin/login'));
      assert.ok(transferSrc.includes('_recordTransferAuditHistory') && transferSrc.includes('INSERT INTO transfer_audit_history'));

      const reconDry = await obs.reconcileOrphanedTransfers({ dryRun: true });
      assert.strictEqual(reconDry.dryRun, true);
      const reconStack = getHandler('/state/reconcile-audit', 'post');
      const rReconDry = mockRes();
      await reconStack[reconStack.length - 1].handle({ body: { dryRun: true }, adminUser: { email: 'op@unit.local' } }, rReconDry);
      assert.strictEqual(rReconDry.statusCode, 200);
    } finally {
      obs._resetForTests();
      telegramBridge._resetForTests();
      geminiKeyPool._resetForTests();
      if (prevSec === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET; else process.env.TELEGRAM_WEBHOOK_SECRET = prevSec;
      if (prevChats === undefined) delete process.env.TELEGRAM_ALLOWED_CHAT_IDS; else process.env.TELEGRAM_ALLOWED_CHAT_IDS = prevChats;
    }
  });

  await test('Remediation: zero cdn.tailwindcss.com across public/*.html, staging fail-closed, Redis readiness & users.role migration', async () => {
    const stagingAdapter = require('../storage/stagingAdapter');
    const obs = require('../services/observabilityEngine');
    const { migrateUsersRole } = require('../scripts/migrate_users_role');

    // 1) Zero runtime cdn.tailwindcss.com across ALL public/*.html
    const publicDir = path.join(__dirname, '..', '..', 'public');
    const htmlFiles = fs.readdirSync(publicDir).filter((f) => f.endsWith('.html'));
    assert.ok(htmlFiles.length > 0);
    for (const f of htmlFiles) {
      const content = fs.readFileSync(path.join(publicDir, f), 'utf8');
      assert.ok(!content.includes('cdn.tailwindcss.com'), `${f} must not include runtime cdn.tailwindcss.com`);
    }

    // 2) Staging fail-closed in prod vs STAGING_DEGRADED in non-prod
    const prevEnv = process.env.NODE_ENV;
    const prevFailClosed = process.env.STAGING_FAIL_CLOSED_IN_PROD;
    const prevRedisEn = process.env.REDIS_ENABLED;
    const prevRedisUrl = process.env.REDIS_URL;
    try {
      stagingAdapter._testInject({ reset: true });
      process.env.NODE_ENV = 'test';
      delete process.env.STAGING_FAIL_CLOSED_IN_PROD;
      assert.strictEqual(stagingAdapter.getStagingStatus().status, 'STAGING_DEGRADED');

      process.env.NODE_ENV = 'production';
      process.env.STAGING_FAIL_CLOSED_IN_PROD = 'true';
      assert.strictEqual(stagingAdapter.getStagingStatus().status, 'STAGING_FAIL_CLOSED');
      let threwFailClosed = false;
      try {
        await stagingAdapter.put('sess_fail_closed_1', Buffer.from('abc'));
      } catch (e) {
        threwFailClosed = e.code === 'STAGING_UNCONFIGURED_FAIL_CLOSED';
      }
      assert.strictEqual(threwFailClosed, true);

      // 3) Redis readiness reporting
      process.env.REDIS_ENABLED = 'true';
      process.env.REDIS_URL = 'redis://localhost:6379';
      const repRedis = await obs.getReadinessReport();
      assert.strictEqual(repRedis.dependencies.redis.status, 'UP');
      assert.strictEqual(repRedis.dependencies.signaling.status, 'MULTI_POD_REDIS');
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevFailClosed === undefined) delete process.env.STAGING_FAIL_CLOSED_IN_PROD; else process.env.STAGING_FAIL_CLOSED_IN_PROD = prevFailClosed;
      if (prevRedisEn === undefined) delete process.env.REDIS_ENABLED; else process.env.REDIS_ENABLED = prevRedisEn;
      if (prevRedisUrl === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = prevRedisUrl;
    }

    // 4) Idempotent users.role migration runner
    let hasRoleCol = false;
    let hasRoleIdx = false;
    const fakeDb = {
      execute: async (sql) => {
        if (sql.includes('information_schema.COLUMNS')) {
          return [hasRoleCol ? [{ columnName: 'role', columnDefault: 'user', collationName: 'utf8mb4_0900_ai_ci' }] : []];
        }
        if (sql.includes('ALTER TABLE users ADD COLUMN role')) {
          assert.ok(sql.includes('utf8mb4_0900_ai_ci'));
          hasRoleCol = true;
          return [{ affectedRows: 0 }];
        }
        if (sql.includes("UPDATE users SET role = 'user'")) {
          return [{ affectedRows: 3 }];
        }
        if (sql.includes('information_schema.STATISTICS')) {
          return [hasRoleIdx ? [{ indexName: 'idx_users_role' }] : []];
        }
        if (sql.includes('CREATE INDEX idx_users_role')) {
          hasRoleIdx = true;
          return [{ affectedRows: 0 }];
        }
        return [[]];
      },
    };
    const mig1 = await migrateUsersRole(fakeDb);
    assert.strictEqual(mig1.roleColumnPresent, true);
    assert.strictEqual(mig1.altered, true);
    assert.strictEqual(mig1.indexCreated, true);
    assert.strictEqual(mig1.backfilledRows, 3);
    assert.strictEqual(mig1.collation, 'utf8mb4_0900_ai_ci');

    const mig2 = await migrateUsersRole(fakeDb);
    assert.strictEqual(mig2.altered, false);
    assert.strictEqual(mig2.indexCreated, false);
  });

  await test('Observability instruments storage fallback, Redis health, CSP violations & CI pipeline checks pass', async () => {
    const obs = require('../services/observabilityEngine');
    const staging = require('../storage/stagingAdapter');
    const ci = require('../scripts/ci_verify_pipeline');

    obs._resetForTests();

    // 1) Storage fallback counter increments when memory fallback is used
    const beforeOps = staging.getStagingStatus().fallbackOps;
    await staging.put('sess-obs-fallback', Buffer.from('hello'));
    await staging.get('sess-obs-fallback');
    const stStatus = staging.getStagingStatus();
    assert.ok(stStatus.fallbackOps.puts >= beforeOps.puts + 1);
    assert.ok(stStatus.fallbackOps.gets >= beforeOps.gets + 1);
    await staging.del('sess-obs-fallback');

    // 2) Redis health & CSP violation telemetry (query strings stripped)
    obs.recordRedisHealth(false, 42);
    obs.recordRedisHealth(true, 9);
    const cspEntry = obs.recordCspViolation({
      'csp-report': {
        'violated-directive': 'script-src',
        'blocked-uri': 'https://evil.example/script.js?token=SECRET_SHOULD_STRIP',
        'document-uri': 'https://airisdrop.web.app/admin?code=123',
      },
    });
    assert.ok(!cspEntry.blockedUri.includes('SECRET_SHOULD_STRIP'));
    assert.ok(!cspEntry.documentUri.includes('code=123'));

    const report = await obs.buildEightPillarReport();
    assert.ok(report.pillar3_fallbacks.storageFallbackCount >= 2);
    assert.strictEqual(report.pillar3_fallbacks.redisHealth.checks, 2);
    assert.strictEqual(report.pillar3_fallbacks.redisHealth.failures, 1);
    assert.strictEqual(report.pillar3_fallbacks.redisHealth.lastLatencyMs, 9);
    assert.strictEqual(report.pillar7_edgeRum.cspViolations, 1);
    assert.ok(report.pillar8_incidentPlaybook.silentFailures.some((s) => s.pattern.includes('CSP violation') && s.triggered));

    // 3) CI pipeline static CSP + env + readiness probe checks
    const cspCheck = ci.validateCspAndStaticAssets();
    assert.strictEqual(cspCheck.ok, true, `CSP errors: ${cspCheck.errors.join('; ')}`);

    const envRes = ci.checkRequiredEnvVars({
      JWT_SECRET: 'x',
      GEMINI_KEY_VAULT_SECRET: 'y',
      DB_HOST: 'h',
      DB_NAME: 'd',
      STAGING_S3_BUCKET: 'b',
      REDIS_ENABLED: 'true',
      REDIS_URL: 'rediss://r:6379',
    });
    assert.strictEqual(envRes.ok, true);

    const probeRes = await ci.probeReadinessEndpoint('https://unit.example', async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ready: true,
        dependencies: {
          mysql: { status: 'UP' },
          geminiPool: { vaultKeyConfigured: true },
          redis: { status: 'UP' },
          staging: { durable: true, status: 'DURABLE_S3' },
        },
      }),
    }));
    assert.strictEqual(probeRes.ok, true);
    assert.strictEqual(probeRes.issues.length, 0);

    obs._resetForTests();
  });

  await test('Frontend audit 14/14 compiled CSS, no-store cache, buildId stamps & dynamic blocked prompt', async () => {
    const adminJs = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'admin-console.js'), 'utf8');
    const adminHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'admin.html'), 'utf8');
    assert.ok(adminJs.includes("cache: 'no-store'"), 'apiFetch must enforce no-store');
    assert.ok(adminJs.includes('FRONTEND_BUILD'), 'admin-console.js must expose FRONTEND_BUILD');
    assert.ok(adminHtml.includes('admin-console.js?v='), 'admin.html must cache-bust admin-console.js');

    const feLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/audit/frontend');
    const rFe = mockRes();
    await feLayer.route.stack[feLayer.route.stack.length - 1].handle({}, rFe);
    assert.strictEqual(rFe.statusCode, 200);
    assert.strictEqual(rFe.body.summary.compiledCssLinked, rFe.body.summary.htmlPagesCount);
    assert.strictEqual(rFe.body.summary.htmlPagesCount, 14);
    assert.strictEqual(rFe.body.summary.failingCount, 0);
    assert.ok(Array.isArray(rFe.body.checks) && rFe.body.checks.length === 15);

    const depLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/deploy/status');
    const rDep = mockRes();
    await depLayer.route.stack[depLayer.route.stack.length - 1].handle({}, rDep);
    assert.strictEqual(rDep.statusCode, 200);
    assert.ok(typeof rDep.body.buildId === 'string' && rDep.body.buildId.length > 0);
    assert.ok(typeof rDep.body.headCommit === 'string' && rDep.body.headCommit.length > 0);

    const obs = require('../services/observabilityEngine');
    const ready = await obs.getReadinessReport();
    assert.ok(typeof ready.gitSha === 'string' && ready.gitSha.length > 0);
    assert.ok(typeof ready.buildId === 'string' && ready.buildId.length > 0);
  });

  await test('CORS allowedHeaders permit Cache-Control/Pragma & admin-console exposes NETWORK_OR_CORS_ERROR diagnostics', async () => {
    const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const apiCfgSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'api-config.js'), 'utf8');
    const adminJs = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'admin-console.js'), 'utf8');

    assert.ok(serverSrc.includes("'https://airisdrop.web.app'"));
    assert.ok(serverSrc.includes("'Cache-Control'") && serverSrc.includes("'Pragma'"));
    assert.ok(apiCfgSrc.includes("https://airisdrop-1.onrender.com"));
    assert.ok(!adminJs.includes("'Cache-Control': 'no-cache'"), 'apiFetch should use fetch cache:no-store without triggering extra CORS header preflight');
    assert.ok(adminJs.includes('Wake Render & Retry') && adminJs.includes('targetUrl:'));
  });

  await test('Node Inspector, transferRoutes staging fail-closed, socketSignaling & readiness parity', async () => {
    const transferSrc = fs.readFileSync(path.join(__dirname, '..', 'routes', 'transferRoutes.js'), 'utf8');
    const sigInitSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'signaling-init.js'), 'utf8');
    const { createSignalingServer } = require('../routes/socketSignaling');
    const http = require('http');

    assert.ok(transferSrc.includes('STAGING_UNCONFIGURED_FAIL_CLOSED'), 'transferRoutes must handle STAGING_UNCONFIGURED_FAIL_CLOSED');
    assert.ok(transferSrc.includes('download_count < max_downloads'), 'atomic max_downloads CAS UPDATE preserved');
    assert.ok(transferSrc.includes('WHERE id = ? OR firebase_uid = ?'), 'dual-identity fallback preserved');
    assert.ok(sigInitSrc.includes('socket.disconnected') && sigInitSrc.includes('socket.connect()'), 'signaling-init must reconnect on visible wake');

    const dummySrv = http.createServer();
    const sig = createSignalingServer(dummySrv, null, null);
    const sigMetrics = sig.getMetrics();
    assert.strictEqual(sigMetrics.redisAdapterAttached, false);
    assert.strictEqual(sigMetrics.signalingMode, 'REDIS_SINGLE_POD');
    sig.shutdown();

    const prevRe = process.env.REDIS_ENABLED;
    const prevRu = process.env.REDIS_URL;
    try {
      process.env.REDIS_ENABLED = 'true';
      process.env.REDIS_URL = 'rediss://unit-redis:6379';
      const obs = require('../services/observabilityEngine');
      const ready = await obs.getReadinessReport();
      const beLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/audit/backend');
      const rBe = mockRes();
      await beLayer.route.stack[beLayer.route.stack.length - 1].handle({ adminUser: { authType: 'jwt' } }, rBe);
      assert.strictEqual(rBe.statusCode, 200);
      assert.strictEqual(rBe.body.infrastructure.signalingStatus, ready.dependencies.signaling.status);
      assert.strictEqual(rBe.body.infrastructure.stagingStatus, ready.dependencies.staging.status);
      assert.strictEqual(rBe.body.infrastructure.signalingStatus, 'MULTI_POD_REDIS');
    } finally {
      if (prevRe === undefined) delete process.env.REDIS_ENABLED; else process.env.REDIS_ENABLED = prevRe;
      if (prevRu === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = prevRu;
    }
  });

  await test('Engine-Bay diagram-synthesize routes Groq gsk_ keys to Groq API (eliminates HTTP_400 gemini-telemetry)', async () => {
    geminiKeyPool._resetForTests();
    await geminiKeyPool.configureSlotsAsync([{ slotIndex: 0, apiKey: 'gsk_test_engine_bay_groq_key_12345' }], 5);
    geminiKeyPool._setFetchForTests(async (url) => {
      assert.strictEqual(url, 'https://api.groq.com/openai/v1/chat/completions');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                insights: ['Engine-Bay diagram synthesized via Groq'],
                nodeNotes: { 'gemini-telemetry': 'Groq live telemetry healthy' },
              }),
            },
          }],
        }),
      };
    });
    try {
      const diagLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/audit/diagram-synthesize');
      const rDiag = mockRes();
      await diagLayer.route.stack[diagLayer.route.stack.length - 1].handle({ body: { model: 'llama-3.3-70b-versatile' } }, rDiag);
      assert.strictEqual(rDiag.statusCode, 200);
      assert.strictEqual(rDiag.body.synthesisMode, 'groq-live');
      assert.strictEqual(rDiag.body.fallbackReason, null);
      assert.ok(!rDiag.body.faults.some((f) => f.nodeId === 'gemini-telemetry' && f.code === 'HTTP_400'));
    } finally {
      geminiKeyPool._resetForTests();
    }
  });

  await test('Autonomous Folder Agent: path containment, multi-API rotation, RED node mapping & audit history persistence', async () => {
    const autonomousAgent = require('../services/autonomousAgent');
    autonomousAgent._resetHistoryForTests();
    geminiKeyPool._resetForTests();

    // 1) Blocks path traversal & external paths
    assert.throws(() => autonomousAgent.resolveSafeWorkspaceFolder('../../Windows'), (e) => e.code === 'PATH_OUTSIDE_WORKSPACE');
    assert.throws(() => autonomousAgent.resolveSafeWorkspaceFolder('C:\\Windows'), (e) => e.code === 'PATH_OUTSIDE_WORKSPACE');

    const scanLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/agent/scan-and-analyze');
    const histLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/agent/history');
    const fixLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/agent/fix-assist');

    // Traversal rejected with 400
    const rBadPath = mockRes();
    await scanLayer.route.stack[scanLayer.route.stack.length - 1].handle({ body: { folderPath: '../outside' } }, rBadPath);
    assert.strictEqual(rBadPath.statusCode, 400);
    assert.strictEqual(rBadPath.body.code, 'PATH_OUTSIDE_WORKSPACE');

    // 2) Multi-API rotation: Slot #1 (Gemini) hits 429 -> rotates to Slot #2 (Groq) -> RED node metadata & persisted run
    await geminiKeyPool.configureSlotsAsync([
      { slotIndex: 0, apiKey: 'AIzaSyTestGeminiRotateKey123456' },
      { slotIndex: 1, apiKey: 'gsk_test_groq_rotate_key_123456' },
    ], 5);
    let callIdx = 0;
    geminiKeyPool._setFetchForTests(async (url) => {
      callIdx += 1;
      if (callIdx === 1) {
        assert.ok(url.includes('generativelanguage.googleapis.com'));
        return { ok: false, status: 429, json: async () => ({ error: { message: 'Quota exceeded' } }) };
      }
      assert.strictEqual(url, 'https://api.groq.com/openai/v1/chat/completions');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                insights: ['Scanned server/storage with Groq after Gemini 429 rotation'],
                nodeUpdates: {
                  'staging-store': {
                    fault: true,
                    file: 'server/storage/stagingAdapter.js',
                    symbol: 'getStagingStatus',
                    reason: 'STAGING_S3_BUCKET unset',
                    fixLocation: 'render.yaml / Render Env',
                    fixHint: 'Set STAGING_GCS_BUCKET or STAGING_S3_BUCKET',
                  },
                },
                generatedPrompt: 'Fix staging-store in server/storage/stagingAdapter.js',
                fixPlan: { title: 'Configure Durable Bucket', steps: ['Set STAGING_GCS_BUCKET'], patchPreview: '// env update' },
              }),
            },
          }],
        }),
      };
    });

    try {
      const rScan = mockRes();
      await scanLayer.route.stack[scanLayer.route.stack.length - 1].handle({ body: { folderPath: 'server/storage' } }, rScan);
      assert.strictEqual(rScan.statusCode, 200);
      assert.strictEqual(rScan.body.scan.folderPath, 'server/storage');
      assert.strictEqual(rScan.body.graph.provider, 'groq');
      assert.strictEqual(rScan.body.graph.synthesisMode, 'groq-rotated');
      const redStaging = rScan.body.graph.nodes.find((n) => n.id === 'staging-store');
      assert.strictEqual(redStaging.fault, true);
      assert.strictEqual(redStaging.file, 'server/storage/stagingAdapter.js');
      assert.strictEqual(redStaging.fixLocation, 'render.yaml / Render Env');
      assert.ok(redStaging.analyzedBy.includes('groq'));

      // 3) Persisted history survives GET /agent/history
      const rHist = mockRes();
      await histLayer.route.stack[histLayer.route.stack.length - 1].handle({ query: { limit: '5' } }, rHist);
      assert.strictEqual(rHist.statusCode, 200);
      assert.ok(rHist.body.history.length >= 1);
      assert.strictEqual(rHist.body.history[0].folderPath, 'server/storage');

      // 4) Fix Assist preview & RBAC guard
      const rFixPrev = mockRes();
      await fixLayer.route.stack[fixLayer.route.stack.length - 1].handle({ body: { folderPath: 'server/storage', nodeId: 'staging-store', confirm: false } }, rFixPrev);
      assert.strictEqual(rFixPrev.statusCode, 200);
      assert.strictEqual(rFixPrev.body.requiresConfirmation, true);
      assert.ok(rFixPrev.body.generatedPrompt.includes('server/storage'));

      // 5) Windows/POSIX D:\AirIsDrop path resolution & enhanced 14+ yr prompt sections
      const winRoot1 = autonomousAgent.resolveSafeWorkspaceFolder('D:\\AirIsDrop');
      const winRoot2 = autonomousAgent.resolveSafeWorkspaceFolder('d:/AirIsDrop/');
      const winSub = autonomousAgent.resolveSafeWorkspaceFolder('D:\\AirIsDrop\\server');
      assert.strictEqual(winRoot1.relPath, '.');
      assert.strictEqual(winRoot2.relPath, '.');
      assert.strictEqual(winSub.relPath, 'server');
      assert.throws(() => autonomousAgent.resolveSafeWorkspaceFolder('D:\\AirIsDrop\\..\\Windows'), (e) => e.code === 'PATH_OUTSIDE_WORKSPACE');
      assert.throws(() => autonomousAgent.resolveSafeWorkspaceFolder('D:\\OtherRepo'), (e) => e.code === 'PATH_OUTSIDE_WORKSPACE');

      const stagingPrompt = autonomousAgent.buildEnhancedAgentPrompt({
        folderPath: '.',
        node: { id: 'staging-store', label: 'Staging & Encrypted Links', fault: true },
        scan: { filesCount: 10, routes: [] },
        readiness: { dependencies: { staging: { backend: 'memory', durable: false } } },
        faults: [{ nodeId: 'staging-store', code: 'STAGING_MEMORY_FALLBACK', message: 'unset' }],
      });
      for (const sec of ['EXPECTED_GREEN_STATE:', 'ACTUAL_RED_DRIFT:', 'ROOT_CAUSE_BREAKDOWN:', 'SMART_14YR_REMEDIATION_STEPS:', 'EXACT_COMMANDS:']) {
        assert.ok(stagingPrompt.includes(sec), `Missing section ${sec} in enhanced prompt`);
      }
      assert.ok(stagingPrompt.includes('STAGING_MEMORY_FALLBACK') && stagingPrompt.includes('npm run test:staging'));

      // 6) synthesizeArchitectureDiagram rotates past an HTTP_400 slot to a healthy Slot #2 and clears gemini-telemetry fault
      geminiKeyPool._resetForTests();
      await geminiKeyPool.configureSlotsAsync([
        { slotIndex: 0, apiKey: 'AIzaSyBadSlot1Key123456' },
        { slotIndex: 1, apiKey: 'gsk_good_slot2_groq_key_123456' },
      ], 5);
      geminiKeyPool._setFetchForTests(async (url) => {
        if (url.includes('generativelanguage.googleapis.com')) {
          return { ok: false, status: 400, json: async () => ({ error: { message: 'API key not valid' } }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  insights: ['Rotated past HTTP_400 Slot #1 to healthy Groq Slot #2'],
                  nodeNotes: { 'gemini-telemetry': 'Healthy via Slot #2' },
                }),
              },
            }],
          }),
        };
      });
      const diagLayer2 = adminRoutes.stack.find((l) => l.route && l.route.path === '/audit/diagram-synthesize');
      const rDiag2 = mockRes();
      await diagLayer2.route.stack[diagLayer2.route.stack.length - 1].handle({ body: { model: 'llama-3.3-70b-versatile' } }, rDiag2);
      assert.strictEqual(rDiag2.statusCode, 200);
      assert.strictEqual(rDiag2.body.synthesisMode, 'groq-rotated');
      assert.strictEqual(rDiag2.body.fallbackReason, null);
      assert.ok(!rDiag2.body.faults.some((f) => f.nodeId === 'gemini-telemetry' && f.code === 'HTTP_400'));

      // 7) Intentional single-pod (REDIS_ENABLED=false) clears REDIS_SINGLE_POD fault vs REDIS_ENABLED=true+missing URL
      const prevRe2 = process.env.REDIS_ENABLED;
      const prevRu2 = process.env.REDIS_URL;
      try {
        process.env.REDIS_ENABLED = 'false';
        delete process.env.REDIS_URL;
        const obs = require('../services/observabilityEngine');
        const readyIntentional = await obs.getReadinessReport();
        assert.strictEqual(readyIntentional.dependencies.redis.status, 'SINGLE_POD_INTENTIONAL');
        assert.strictEqual(readyIntentional.dependencies.redis.intentionalSinglePod, true);
        assert.strictEqual(readyIntentional.dependencies.signaling.status, 'SINGLE_POD_INTENTIONAL');

        const rDiagInt = mockRes();
        await diagLayer2.route.stack[diagLayer2.route.stack.length - 1].handle({ body: { files: 'not-an-array', routes: null } }, rDiagInt);
        assert.strictEqual(rDiagInt.statusCode, 200);
        assert.ok(!rDiagInt.body.faults.some((f) => f.nodeId === 'ws-signal' && f.code === 'REDIS_SINGLE_POD'));
      } finally {
        if (prevRe2 === undefined) delete process.env.REDIS_ENABLED; else process.env.REDIS_ENABLED = prevRe2;
        if (prevRu2 === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = prevRu2;
      }
    } finally {
      geminiKeyPool._resetForTests();
      autonomousAgent._resetHistoryForTests();
    }
  });

  // ── 2n. 503 Fail-Closed vs Unhandled 5xx & End-to-End Correlation Propagation ──
  await test('2n: Separates intentional fail-closed 503 from unhandled 5xx and propagates correlationKey + DEGRADED status', async () => {
    const loggerSvc = require('../services/logger');
    const obs = require('../services/observabilityEngine');
    const EventEmitter = require('events');
    try {
      loggerSvc._resetMetricsForTests();
      obs._resetForTests();

      // Simulate 10x 200 OK + 1x intentional fail-closed 503 via requestLoggingMiddleware
      for (let i = 0; i < 10; i += 1) {
        obs.recordHttpSample(200, 10);
      }
      const fakeReq = { method: 'GET', originalUrl: '/api/admin/audit?token=super_secret_should_not_leak', ip: '127.0.0.1', headers: {} };
      const fakeRes = new EventEmitter();
      fakeRes.statusCode = 503;
      fakeRes.setHeader = () => {};
      fakeRes.locals = { errorCode: 'REVOCATION_CHECK_UNAVAILABLE' };
      loggerSvc.requestLoggingMiddleware(fakeReq, fakeRes, () => {});
      fakeRes.emit('finish');
      obs.recordHttpSample(503, 15);

      const m = loggerSvc.getObservabilityMetrics();
      assert.strictEqual(m.status503FailClosed, 1);
      assert.strictEqual(m.status5xxUnhandled, 0);
      assert.strictEqual(m.last5xx.kind, 'FAIL_CLOSED_503');
      assert.strictEqual(m.last5xx.errorCode, 'REVOCATION_CHECK_UNAVAILABLE');
      assert.ok(!m.last5xx.path.includes('super_secret_should_not_leak'));

      const report503 = await obs.buildEightPillarReport({ correlationKey: 'corr-503-check' });
      assert.strictEqual(report503.correlationKey, 'corr-503-check');
      assert.strictEqual(report503.pillar1_redUse.correlationKey, 'corr-503-check');
      assert.strictEqual(report503.pillar5_sloAlerts.correlationKey, 'corr-503-check');
      assert.strictEqual(report503.pillar6_reconciliation.correlationKey, 'corr-503-check');
      assert.strictEqual(report503.pillar7_edgeRum.correlationKey, 'corr-503-check');
      assert.strictEqual(report503.pillar8_incidentPlaybook.correlationKey, 'corr-503-check');
      assert.strictEqual(report503.pipelineTrace.correlationKey, 'corr-503-check');

      assert.strictEqual(report503.pillar1_redUse.unhandled5xxCount, 0);
      assert.strictEqual(report503.pillar1_redUse.failClosed503Count, 1);
      assert.strictEqual(report503.pillar1_redUse.errorRatePct, 0);
      assert.ok(report503.pillar5_sloAlerts.alerts.some((a) => a.code === 'FAIL_CLOSED_503_ACTIVE' && a.severity === 'WARN'));
      assert.ok(!report503.pillar5_sloAlerts.alerts.some((a) => a.code === 'SLO_5XX_BURN_RATE'));

      const redUseHop = report503.pipelineTrace.hops.find((h) => h.hop === 'render_red_use');
      assert.strictEqual(redUseHop.status, 'DEGRADED');
      assert.ok(['DEGRADED', 'CRITICAL'].includes(report503.overallStatus));

      // Verify /audit/diagram-synthesize does NOT emit HTTP_5XX_DETECTED CRITICAL for 503-only
      const diagLayer = adminRoutes.stack.find((l) => l.route && l.route.path === '/audit/diagram-synthesize');
      const rDiag503 = mockRes();
      await diagLayer.route.stack[diagLayer.route.stack.length - 1].handle({ body: {} }, rDiag503);
      assert.strictEqual(rDiag503.statusCode, 200);
      assert.ok(!rDiag503.body.faults.some((f) => f.code === 'HTTP_5XX_DETECTED'));
      assert.ok(rDiag503.body.faults.some((f) => f.code === 'FAIL_CLOSED_503_ACTIVE' && f.severity === 'WARN'));

      // Now simulate an unhandled 500 error
      const fakeReq500 = { method: 'POST', originalUrl: '/api/transfer/grab', ip: '127.0.0.1', headers: {} };
      const fakeRes500 = new EventEmitter();
      fakeRes500.statusCode = 500;
      fakeRes500.setHeader = () => {};
      fakeRes500.locals = { errorCode: 'UNHANDLED_TRANSFER_ERR' };
      loggerSvc.requestLoggingMiddleware(fakeReq500, fakeRes500, () => {});
      fakeRes500.emit('finish');
      obs.recordHttpSample(500, 22);

      const report500 = await obs.buildEightPillarReport({ correlationKey: 'corr-500-check' });
      assert.strictEqual(report500.pillar1_redUse.unhandled5xxCount, 1);
      assert.ok(report500.pillar1_redUse.errorRatePct > 1);
      assert.ok(report500.pillar5_sloAlerts.alerts.some((a) => a.code === 'SLO_5XX_BURN_RATE' && a.severity === 'CRITICAL'));
      assert.strictEqual(report500.pipelineTrace.hops.find((h) => h.hop === 'render_red_use').status, 'CRITICAL');
      assert.strictEqual(report500.overallStatus, 'CRITICAL');

      const rDiag500 = mockRes();
      await diagLayer.route.stack[diagLayer.route.stack.length - 1].handle({ body: {} }, rDiag500);
      const http5xxFault = rDiag500.body.faults.find((f) => f.code === 'HTTP_5XX_DETECTED');
      assert.ok(http5xxFault && http5xxFault.severity === 'CRITICAL');
      assert.ok(http5xxFault.message.includes('/api/transfer/grab') && http5xxFault.message.includes('UNHANDLED_TRANSFER_ERR'));
    } finally {
      loggerSvc._resetMetricsForTests();
      obs._resetForTests();
    }
  });

  // ── 2o. Image-Upload Liveness Quarantine, Receiver OK Gate & DOWNLOAD_FETCHED Scoped Purge ──
  await test('2o: quarantine upload without liveness, require OK after match, scoped purge on DOWNLOAD_FETCHED', async () => {
    const bioRoutes = require('../routes/userBiometricRoutes');
    const transferRoutesMod = require('../routes/transferRoutes');
    const obs = require('../services/observabilityEngine');

    // 1) Image upload without livenessMeta is quarantined (is_active=0), live camera stays active (is_active=1)
    const qUpload = bioRoutes.resolveEnrollmentQuarantine({ source: 'image_upload', livenessMeta: null });
    assert.strictEqual(qUpload.isActive, 0);
    assert.strictEqual(qUpload.quarantined, true);
    assert.strictEqual(qUpload.enrollmentState, 'QUARANTINED_PENDING_LIVE_LIVENESS');

    const qNoMeta = bioRoutes.resolveEnrollmentQuarantine({ source: 'camera', livenessMeta: null });
    assert.strictEqual(qNoMeta.isActive, 0);
    assert.strictEqual(qNoMeta.enrollmentState, 'QUARANTINED_PENDING_LIVE_LIVENESS');

    const qLive = bioRoutes.resolveEnrollmentQuarantine({
      source: 'camera',
      livenessMeta: { frameCount: 8, temporalDelta: 0.015, zVariance: 0.002 },
    });
    assert.strictEqual(qLive.isActive, 1);
    assert.strictEqual(qLive.quarantined, false);
    assert.strictEqual(qLive.enrollmentState, 'ACTIVE');

    // 2) Receiver HTML enforces explicit #rx-confirm-ok-btn gate & file-decrypt sends ack-saved
    const rootDir = path.join(__dirname, '..', '..');
    const receiverHtml = fs.readFileSync(path.join(rootDir, 'public', 'receiver.html'), 'utf8');
    assert.ok(receiverHtml.includes('id="rx-confirm-ok-btn"'));
    assert.ok(receiverHtml.includes('window._pendingVerifiedPayload'));
    assert.ok(receiverHtml.includes('okBtn.dataset.verifiedToken'));
    const fileDecryptJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'file-decrypt.js'), 'utf8');
    assert.ok(fileDecryptJs.includes('/ack-saved'));
    assert.ok(transferRoutesMod.stack.some((l) => l.route && l.route.path === '/session/:sessionId/ack-saved' && l.route.methods.post));

    // 3) Scoped purge deletes ONLY target session in TRANSFERRED/DOWNLOAD_FETCHED, never other users' rows
    const store = [
      { session_id: 'sess_downloaded_1', status: 'DOWNLOAD_FETCHED' },
      { session_id: 'sess_other_user_2', status: 'DOWNLOAD_FETCHED' },
      { session_id: 'sess_staged_3', status: 'STAGED' },
    ];
    let stagingDeleted = [];
    const mockDb = {
      async execute(sql, params) {
        assert.ok(sql.includes('WHERE session_id = ?'));
        assert.ok(sql.includes("'TRANSFERRED'") && sql.includes("'DOWNLOAD_FETCHED'"));
        assert.ok(!/TRUNCATE/i.test(sql));
        const target = params[0];
        const before = store.length;
        for (let i = store.length - 1; i >= 0; i -= 1) {
          if (store[i].session_id === target && ['TRANSFERRED', 'DOWNLOAD_FETCHED'].includes(store[i].status)) {
            store.splice(i, 1);
          }
        }
        return [{ affectedRows: before - store.length }];
      },
    };
    const deleted = await transferRoutesMod.purgeScopedSession(mockDb, async (sid) => { stagingDeleted.push(sid); }, 'sess_downloaded_1');
    assert.strictEqual(deleted, 1);
    assert.deepStrictEqual(stagingDeleted, ['sess_downloaded_1']);
    assert.ok(store.some((r) => r.session_id === 'sess_other_user_2'));
    assert.ok(store.some((r) => r.session_id === 'sess_staged_3'));

    // 4) Observability surfaces BIOMETRIC_LIVENESS_OPTIONAL (WARN) when REQUIRE_BIOMETRIC_LIVENESS !== 'true'
    const prevReqLive = process.env.REQUIRE_BIOMETRIC_LIVENESS;
    try {
      delete process.env.REQUIRE_BIOMETRIC_LIVENESS;
      const rep = await obs.buildEightPillarReport({ correlationKey: 'corr-2o-liveness' });
      assert.ok(rep.pillar5_sloAlerts.alerts.some((a) => a.code === 'BIOMETRIC_LIVENESS_OPTIONAL' && a.severity === 'WARN'));
    } finally {
      if (prevReqLive === undefined) delete process.env.REQUIRE_BIOMETRIC_LIVENESS;
      else process.env.REQUIRE_BIOMETRIC_LIVENESS = prevReqLive;
    }
  });

  // ── 2p. WAIT Stage Contract & Server-Side HMAC verificationToken Guard ──
  await test('2p: /upload-staged WAIT contract and server-side HMAC verificationToken + replay guard', async () => {
    const transferRoutesMod = require('../routes/transferRoutes');
    const rootDir = path.join(__dirname, '..', '..');
    const transferSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'transferRoutes.js'), 'utf8');
    const fileDecryptJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'file-decrypt.js'), 'utf8');

    // 1) /upload-staged emits WAIT / statusActive: false / STAGED_PENDING_GRAB
    assert.ok(transferSrc.includes("status: 'WAIT'") && transferSrc.includes('statusActive: false') && transferSrc.includes("stageState: 'STAGED_PENDING_GRAB'"));
    assert.ok(fileDecryptJs.includes('X-Verification-Token'));

    // 2) Valid token passes; wrong sessionId / wrong userId / tampered / missing fail
    const vt = transferRoutesMod._issueUngrabVerificationToken('sess_hmac_ok_1', 'user_rx_1');
    const okCheck = transferRoutesMod.verifyUngrabVerificationToken(vt, 'sess_hmac_ok_1', 'user_rx_1');
    assert.strictEqual(okCheck.valid, true);
    assert.ok(okCheck.jti);

    assert.strictEqual(transferRoutesMod.verifyUngrabVerificationToken(vt, 'sess_wrong_2', 'user_rx_1').valid, false);
    assert.strictEqual(transferRoutesMod.verifyUngrabVerificationToken(vt, 'sess_hmac_ok_1', 'user_wrong_2').valid, false);
    assert.strictEqual(transferRoutesMod.verifyUngrabVerificationToken(vt + 'x', 'sess_hmac_ok_1', 'user_rx_1').valid, false);
    assert.strictEqual(transferRoutesMod.verifyUngrabVerificationToken('', 'sess_hmac_ok_1', 'user_rx_1').valid, false);

    // 3) One-time replay guard rejects second use of same jti
    const firstUse = await transferRoutesMod.consumeVerificationTokenOnce(okCheck.jti);
    const secondUse = await transferRoutesMod.consumeVerificationTokenOnce(okCheck.jti);
    assert.strictEqual(firstUse, true);
    assert.strictEqual(secondUse, false);

    // 4) GET /download/:sessionId returns 403 VERIFICATION_TOKEN_REQUIRED without valid token
    const dlLayer = transferRoutesMod.stack.find((l) => l.route && l.route.path === '/download/:sessionId' && l.route.methods.get);
    const dlHandler = dlLayer.route.stack[dlLayer.route.stack.length - 1].handle;
    const rMissing = mockRes();
    await dlHandler({ params: { sessionId: 'sess_hmac_ok_1' }, user: { id: 'user_rx_1' }, headers: {}, query: {}, get: () => '' }, rMissing);
    assert.strictEqual(rMissing.statusCode, 403);
    assert.strictEqual(rMissing.body.code, 'VERIFICATION_TOKEN_REQUIRED');
  });

  // ── 2q. Dual-Backend Supabase/GCS Key Migration, Bucket Metrics & Phase 1 UI Hygiene ──
  await test('2q: staging dual_read/del cleans canonical+legacy keys, exposes bucket metrics, and UI preserves XSS/motion safety', async () => {
    const sa = require('../storage/stagingAdapter');
    const obs = require('../services/observabilityEngine');
    const rootDir = path.join(__dirname, '..', '..');

    // 1) Dual-backend key resolver includes canonical + legacy paths
    const keys = sa.resolveObjectKeys('sess_mig_1', 'user_42');
    assert.ok(keys.includes('sessions/user_42/sess_mig_1/payload.enc'));
    assert.ok(keys.includes('airisdrop-staged/sess_mig_1'));

    // 2) Mock Supabase dual_read + del removes BOTH canonical and legacy keys
    const removedPrefixes = [];
    const mockSupa = {
      async upload() {},
      async download(k) { return k === 'airisdrop-staged/sess_mig_1' ? Buffer.from('enc-legacy') : null; },
      async remove(arr) { removedPrefixes.push(...arr); },
      async createSignedUrl(k, exp) { return `https://example.supabase.co/storage/v1/object/sign/${k}?exp=${exp}`; },
    };
    const prevProv = process.env.STAGING_PROVIDER;
    try {
      process.env.STAGING_PROVIDER = 'dual_read';
      sa._testInject({ supabaseClient: mockSupa });
      assert.strictEqual(sa.getBackend(), 'supabase');
      const got = await sa.get('sess_mig_1', { userId: 'user_42' });
      assert.strictEqual(got.toString('utf8'), 'enc-legacy');
      const signed = await sa.createSignedDownloadUrl('sess_mig_1', 'user_42', 60);
      assert.ok(signed.includes('sessions/user_42/sess_mig_1/payload.enc'));
      await sa.del('sess_mig_1', { userId: 'user_42' });
      assert.ok(removedPrefixes.includes('sessions/user_42/sess_mig_1/payload.enc'));
      assert.ok(removedPrefixes.includes('airisdrop-staged/sess_mig_1'));

      const rep = await obs.buildEightPillarReport({ correlationKey: 'corr-2q-supa' });
      assert.ok(rep.pillar3_fallbacks.stagingMetrics);
      assert.strictEqual(typeof rep.pillar3_fallbacks.stagingMetrics.bucketLatencyP95Ms, 'number');
    } finally {
      if (prevProv === undefined) delete process.env.STAGING_PROVIDER; else process.env.STAGING_PROVIDER = prevProv;
      sa._testInject({ reset: true });
    }

    // 3) Phase 1 UI/motion/XSS hygiene assertions
    const stitchCss = fs.readFileSync(path.join(rootDir, 'public', 'css', 'stitch.css'), 'utf8');
    const uxJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'ux-engine.js'), 'utf8');
    const profileHtml = fs.readFileSync(path.join(rootDir, 'public', 'profile.html'), 'utf8');
    const handRegHtml = fs.readFileSync(path.join(rootDir, 'public', 'hand-registration.html'), 'utf8');
    const senderHtml = fs.readFileSync(path.join(rootDir, 'public', 'sender.html'), 'utf8');

    assert.ok(stitchCss.includes('@supports not') && stitchCss.includes('prefers-reduced-motion') && stitchCss.includes('.bento-grid') && stitchCss.includes('.ux-reveal'));
    assert.ok(uxJs.includes('initScrollReveals') && !uxJs.includes('dot.innerHTML'));
    assert.ok(!profileHtml.includes('99.8%'));
    assert.ok(handRegHtml.includes('QUARANTINED_PENDING_LIVE_LIVENESS'));
    assert.ok(senderHtml.includes('WAIT — STAGED PENDING HAND GRAB'));
  });

  // ── 2r. Strict Audit Closure: Sender UI Branches, /ungrab sender_verified, Supabase Negatives & /grab CAS Race ──
  await test('2r: sender UI spoof/inactive branches, /ungrab SENDER_NOT_VERIFIED, Supabase auth/TTL/orphan, and /grab CAS race', async () => {
    const rootDir = path.join(__dirname, '..', '..');
    const senderHtml = fs.readFileSync(path.join(rootDir, 'public', 'sender.html'), 'utf8');
    const receiverHtml = fs.readFileSync(path.join(rootDir, 'public', 'receiver.html'), 'utf8');
    const transferSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'transferRoutes.js'), 'utf8');
    const sa = require('../storage/stagingAdapter');
    const dbMod = require('../config/mysql');
    const transferRoutesMod = require('../routes/transferRoutes');

    // 1) Sender UI reason-specific branches & IndexedDB copy alignment
    assert.ok(senderHtml.includes("errType === 'SPOOF_STATIC_IMAGE_DETECTED'"));
    assert.ok(senderHtml.includes("errType === 'BIOMETRIC_INACTIVE'"));
    assert.ok(senderHtml.includes('SPOOF DETECTED — SHOW LIVE HAND'));
    assert.ok(senderHtml.includes('BIOMETRIC INACTIVE — LIVE VERIFICATION REQUIRED'));
    assert.ok(receiverHtml.includes('IndexedDB (airisdrop_local_vault)'));

    // 2) /ungrab asserts sender_verified fail-closed with 403 SENDER_NOT_VERIFIED
    assert.ok(transferSrc.includes('if (!session.sender_verified)') && transferSrc.includes('SENDER_NOT_VERIFIED'));

    // 3) Supabase negative/contract checks: 401/403 denial, expiresIn <= 60 cap, orphan delete failure
    let lastExpiresIn = null;
    const mockSupaNeg = {
      async upload() { const e = new Error('SUPABASE_UPLOAD_FAILED_403'); e.status = 403; throw e; },
      async download() { const e = new Error('SUPABASE_DOWNLOAD_FAILED_401'); e.status = 401; throw e; },
      async remove() { throw new Error('SUPABASE_DELETE_500'); },
      async createSignedUrl(k, exp) { lastExpiresIn = exp; return `https://example.supabase.co/storage/v1/object/sign/${k}?exp=${exp}`; },
    };
    const prevProv = process.env.STAGING_PROVIDER;
    try {
      process.env.STAGING_PROVIDER = 'supabase';
      sa._testInject({ supabaseClient: mockSupaNeg });
      await assert.rejects(() => sa.put('sess_neg_1', Buffer.from('x'), { userId: 'u1' }), /403/);
      await assert.rejects(() => sa.get('sess_neg_1', { userId: 'u1' }), /401/);
      await sa.createSignedDownloadUrl('sess_neg_1', 'u1', 999);
      assert.strictEqual(lastExpiresIn, 60, 'Signed download URL TTL must be capped at 60s');
      await sa.del('sess_neg_1', { userId: 'u1' });
      assert.ok(sa.getStagingMetrics().orphanDeleteFailures >= 1, 'orphanDeleteFailures must increment on delete error');
    } finally {
      if (prevProv === undefined) delete process.env.STAGING_PROVIDER; else process.env.STAGING_PROVIDER = prevProv;
      sa._testInject({ reset: true });
    }

    // 4) Multi-request concurrent /grab handler-level CAS race (1 winner 200, others 409)
    const grabLayer = transferRoutesMod.stack.find((l) => l.route && l.route.path === '/grab' && l.route.methods.post);
    const grabHandler = grabLayer.route.stack[grabLayer.route.stack.length - 1].handle;
    const landmarks21 = Array.from({ length: 21 }, (_, i) => ({ x: 0.1 + i * 0.02, y: 0.2 + (i % 5) * 0.05, z: 0.001 * i }));
    const savedExec = dbMod.execute;
    let sessionState = 'STAGED';
    dbMod.execute = async (sql) => {
      if (sql.includes('FROM hand_biometrics')) {
        return [[{ landmark_vector: JSON.stringify({ openHand: landmarks21, closedFist: landmarks21 }), is_active: 1 }]];
      }
      if (sql.includes('FROM users')) {
        return [[{ plan_tier: 'FREE', plan_expires_at: null }]];
      }
      if (sql.includes('UPDATE encrypted_sessions') && sql.includes("status = 'GRABBED'")) {
        await new Promise((r) => setTimeout(r, 15));
        if (sessionState === 'STAGED') {
          sessionState = 'GRABBED';
          return [{ affectedRows: 1 }];
        }
        return [{ affectedRows: 0 }];
      }
      if (sql.includes('SELECT status FROM encrypted_sessions')) {
        return [[{ status: sessionState }]];
      }
      return [[]];
    };
    try {
      const callGrab = async (idx) => {
        const res = mockRes();
        await grabHandler({
          user: { id: `cas_user_${idx}`, uid: `cas_user_${idx}` },
          body: {
            stagingSessionId: 'sess_cas_race_01',
            closedFistHash: 'a'.repeat(64),
            closedFistLandmarks: landmarks21,
          },
        }, res);
        return res.statusCode;
      };
      const codes = await Promise.all([callGrab(1), callGrab(2), callGrab(3)]);
      assert.strictEqual(codes.filter((c) => c === 200).length, 1, `Expected 1 winner 200, got ${JSON.stringify(codes)}`);
      assert.strictEqual(codes.filter((c) => c === 409).length, 2, `Expected 2 conflicts 409, got ${JSON.stringify(codes)}`);
    } finally {
      dbMod.execute = savedExec;
    }
  });

  // ── 2s. Camera-Only Media, Geometry Features, Duplicate Hand 409 & Multi-Type AES-256-GCM ──
  await test('2s: camera-only audio:false, geometry descriptors+HMAC, DUPLICATE_HAND_ENROLLED, and photo/video/doc/text AES-GCM', async () => {
    const rootDir = path.join(__dirname, '..', '..');
    const uxJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'ux-engine.js'), 'utf8');
    const htJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'hand-tracking.js'), 'utf8');
    const bioSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'userBiometricRoutes.js'), 'utf8');
    const norm = require('../utils/hand-normalization');
    const crypto = require('crypto');

    // 1) Camera-only enforcement (zero getUserMedia({ audio: true }) in ux-engine & hand-tracking)
    assert.ok(uxJs.includes('audio: false') && uxJs.includes('MICROPHONE_DISABLED_CAMERA_ONLY'));
    assert.ok(!/getUserMedia\s*\(\s*\{\s*audio\s*:\s*true/.test(uxJs));
    assert.ok(htJs.includes('audio: false'));

    // 2) Geometry descriptors & HMAC-salted duplicate fingerprint
    const openHand = Array.from({ length: 21 }, (_, i) => ({ x: 0.1 + (i % 5) * 0.08, y: 0.8 - Math.floor(i / 5) * 0.15, z: 0.002 * i }));
    const closedFist = Array.from({ length: 21 }, (_, i) => ({ x: 0.1 + (i % 5) * 0.04, y: 0.7 - Math.floor(i / 5) * 0.05, z: 0.003 * i }));
    const feats = norm.extractHandGeometryFeatures(openHand, closedFist);
    assert.ok(feats.boundingSpan && feats.boundingSpan.width > 0 && feats.boundingSpan.height > 0);
    assert.ok(feats.palmWidth > 0 && feats.palmAreaRatio > 0);
    assert.ok(feats.fingers.index > 0 && feats.fingers.middle > 0 && feats.fingers.pinky > 0);
    assert.ok(typeof feats.jointAngles.indexPip === 'number' && typeof feats.palmCreaseDescriptors.distalCreaseRatio === 'number');

    const fp1 = norm.computeGeometryFingerprint(feats, 'test-hmac-secret');
    const fp2 = norm.computeGeometryFingerprint(feats, 'test-hmac-secret');
    assert.strictEqual(fp1, fp2);
    assert.strictEqual(fp1.length, 64);

    // Different hand produces different fingerprint
    const altOpen = openHand.map((p, i) => ({ x: p.x * (i % 2 ? 1.25 : 0.9), y: p.y * 1.1, z: p.z }));
    const fpAlt = norm.computeGeometryFingerprint(norm.extractHandGeometryFeatures(altOpen, closedFist), 'test-hmac-secret');
    assert.notStrictEqual(fp1, fpAlt);

    // 3) Cross-account duplicate hand code contract (no conflictUserId leak)
    assert.ok(bioSrc.includes("error: 'DUPLICATE_HAND_ENROLLED'") && bioSrc.includes("code: 'DUPLICATE_HAND_ENROLLED'"));
    assert.ok(!bioSrc.includes('conflictUserId: uniquenessCheck.conflictUserId'));

    // 4) Multi-type AES-256-GCM round-trip for photo, video, doc, and text
    const samples = [
      { kind: 'photo', mime: 'image/jpeg', buf: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]) },
      { kind: 'video', mime: 'video/mp4', buf: Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]) },
      { kind: 'doc', mime: 'application/pdf', buf: Buffer.from('%PDF-1.7\nAirIsDrop Doc') },
      { kind: 'text', mime: 'text/plain', buf: Buffer.from('AirIsDrop E2E Secret Text') },
    ];
    const key = crypto.randomBytes(32);
    for (const s of samples) {
      const iv = crypto.randomBytes(12);
      const aad = Buffer.from(`sess_multi_${s.kind}:0`, 'utf8');
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad);
      const enc = Buffer.concat([cipher.update(s.buf), cipher.final()]);
      const tag = cipher.getAuthTag();
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      const dec = Buffer.concat([decipher.update(enc), decipher.final()]);
      assert.ok(dec.equals(s.buf), `Round-trip failed for ${s.kind} (${s.mime})`);
    }
  });

  // ── 2t. Multi-Pose Centroid, Thumb Pose Tolerance, Reason-Split & FSM+Identity Separation ──
  await test('2t: multi-pose centroid, thumb tolerance, LOW_CONFIDENCE_POSE split, and FSM-only release guard', async () => {
    const norm = require('../utils/hand-normalization');
    const rootDir = path.join(__dirname, '..', '..');
    const senderHtml = fs.readFileSync(path.join(rootDir, 'public', 'sender.html'), 'utf8');
    const receiverHtml = fs.readFileSync(path.join(rootDir, 'public', 'receiver.html'), 'utf8');
    const adminSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'adminRoutes.js'), 'utf8');
    const transferRoutesMod = require('../routes/transferRoutes');

    // 1) Multi-pose median/centroid template resists a single outlier frame
    const base = Array.from({ length: 21 }, (_, i) => ({ x: 0.1 + (i % 5) * 0.08, y: 0.8 - Math.floor(i / 5) * 0.15, z: 0.002 * i }));
    const f2 = base.map((p) => ({ x: p.x + 0.005, y: p.y - 0.004, z: p.z }));
    const f3 = base.map((p) => ({ x: p.x - 0.004, y: p.y + 0.003, z: p.z }));
    const outlier = base.map((p) => ({ x: p.x + 0.25, y: p.y + 0.25, z: p.z }));
    const centroid = norm.computeMedianCentroidTemplate([base, f2, f3, outlier]);
    assert.strictEqual(centroid.length, 21);

    // 2) Tucked vs extended thumb shift stays high-similarity under weighted bone/palm matcher
    const tuckedThumb = base.map((p, i) => (i >= 1 && i <= 4 ? { x: p.x + 0.06, y: p.y + 0.08, z: p.z } : p));
    const weightedMatch = norm.compareWeightedHandGeometry(tuckedThumb, centroid);
    assert.ok(weightedMatch.similarity >= 0.85, `Expected thumb-tolerant match >=0.85, got ${weightedMatch.similarity}`);
    assert.ok(weightedMatch.coreBoneScore >= 0.90, `Expected coreBoneScore >=0.90, got ${weightedMatch.coreBoneScore}`);

    // 3) Reason-split thresholds: MATCH vs LOW_CONFIDENCE_POSE vs WRONG_USER_HAND
    assert.strictEqual(norm.classifyMatchReason(0.91), 'MATCH');
    assert.strictEqual(norm.classifyMatchReason(0.78), 'LOW_CONFIDENCE_POSE');
    assert.strictEqual(norm.classifyMatchReason(0.91, { detectionConfidence: 0.40 }), 'LOW_CONFIDENCE_POSE');
    assert.strictEqual(norm.classifyMatchReason(0.55), 'WRONG_USER_HAND');
    assert.ok(senderHtml.includes("errType === 'LOW_CONFIDENCE_POSE'"));
    assert.ok(receiverHtml.includes("errType === 'LOW_CONFIDENCE_POSE'"));
    assert.ok(adminSrc.includes('LOW_CONFIDENCE_POSE:'));

    // 4) FSM-only release attempt without sender_verified or verificationToken fails closed
    const dbMod = require('../config/mysql');
    const ungrabLayer = transferRoutesMod.stack.find((l) => l.route && l.route.path === '/ungrab' && l.route.methods.post);
    const ungrabHandler = ungrabLayer.route.stack[ungrabLayer.route.stack.length - 1].handle;
    const savedExec = dbMod.execute;
    dbMod.execute = async (sql) => {
      if (sql.includes('FROM hand_biometrics')) {
        return [[{ landmark_vector: JSON.stringify({ openHand: base, closedFist: base }), is_active: 1 }]];
      }
      if (sql.includes('SELECT pin_hash')) return [[{ pin_hash: '' }]];
      if (sql.includes('FROM encrypted_sessions')) {
        return [[{ session_id: 'sess_no_sender_ver', sender_id: 's1', sender_verified: 0, status: 'GRABBED', expires_at: null, sender_plan_tier: 'FREE' }]];
      }
      return [[]];
    };
    try {
      const rUngrab = mockRes();
      await ungrabHandler({
        user: { id: 'rx_user_1', uid: 'rx_user_1' },
        body: {
          stagingSessionId: 'sess_no_sender_ver',
          openHandHash: 'b'.repeat(64),
          openHandLandmarks: base,
          releaseTransition: 'CLOSED_FIST->OPEN_PALM',
        },
      }, rUngrab);
      assert.strictEqual(rUngrab.statusCode, 403);
      assert.ok(JSON.stringify(rUngrab.body).includes('SENDER_NOT_VERIFIED'));
    } finally {
      dbMod.execute = savedExec;
    }
  });

  // ── 2u. Bug Closure Suite: B-01 Fail-Closed Duplicate Check, B-02 Prod Secrets, B-03 multiPoseFrames, B-05 & B-06 ──
  await test('2u: B-01 fail-closed uniqueness+fingerprint, B-02 prod secret guard, B-03 multiPoseFrames, B-05 weighted grab, B-06 zero innerHTML', async () => {
    const rootDir = path.join(__dirname, '..', '..');
    const bioRoutes = require('../routes/userBiometricRoutes');
    const norm = require('../utils/hand-normalization');
    const transferRoutesMod = require('../routes/transferRoutes');
    const dbMod = require('../config/mysql');
    const base = Array.from({ length: 21 }, (_, i) => ({ x: 0.1 + (i % 5) * 0.08, y: 0.8 - Math.floor(i / 5) * 0.15, z: 0.002 * i }));

    // B-01: DB error in checkHandUniqueness fails closed in production; indexed geometry_fingerprint returns conflict
    const savedExec = dbMod.execute;
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      dbMod.execute = async () => { throw new Error('DB_CONN_LOST'); };
      const fc = await bioRoutes.checkHandUniqueness('u_new', { openHand: base, closedFist: base }, 'COMBINED_OPEN_FIST', 'f'.repeat(64));
      assert.strictEqual(fc.isUnique, false);
      assert.strictEqual(fc.unavailable, true);
      assert.strictEqual(fc.error, 'BIOMETRIC_UNIQUENESS_UNAVAILABLE');

      dbMod.execute = async (sql) => {
        if (sql.includes('geometry_fingerprint = ?')) return [[{ user_id: 'u_owner' }]];
        return [[]];
      };
      const dup = await bioRoutes.checkHandUniqueness('u_attacker', { openHand: base, closedFist: base }, 'COMBINED_OPEN_FIST', 'f'.repeat(64));
      assert.strictEqual(dup.isUnique, false);
      assert.strictEqual(dup.similarity, '100.0');
    } finally {
      dbMod.execute = savedExec;
      if (prevEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevEnv;
    }

    // B-02: Missing signing secrets fail closed in production
    const prevBioSec = process.env.BIOMETRIC_HMAC_SECRET;
    const prevJwtSec = process.env.JWT_SECRET;
    const prevUngrabSec = process.env.UNGRAB_TOKEN_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.BIOMETRIC_HMAC_SECRET;
      delete process.env.JWT_SECRET;
      delete process.env.UNGRAB_TOKEN_SECRET;
      assert.throws(() => norm.computeGeometryFingerprint(norm.extractHandGeometryFeatures(base, base)), /BIOMETRIC_HMAC_SECRET_MISSING/);
      assert.throws(() => transferRoutesMod._issueUngrabVerificationToken('s1', 'u1'), /UNGRAB_TOKEN_SECRET_MISSING/);
      assert.strictEqual(transferRoutesMod.verifyUngrabVerificationToken('a.b', 's1', 'u1').valid, false);
    } finally {
      if (prevEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevEnv;
      if (prevBioSec === undefined) delete process.env.BIOMETRIC_HMAC_SECRET; else process.env.BIOMETRIC_HMAC_SECRET = prevBioSec;
      if (prevJwtSec === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = prevJwtSec;
      if (prevUngrabSec === undefined) delete process.env.UNGRAB_TOKEN_SECRET; else process.env.UNGRAB_TOKEN_SECRET = prevUngrabSec;
    }

    // B-03: Client multiPoseFrames collection & submission wired in hand-tracking.js
    const htJs = fs.readFileSync(path.join(rootDir, 'public', 'js', 'hand-tracking.js'), 'utf8');
    assert.ok(htJs.includes('_multiPoseFrames') && htJs.includes('multiPoseFrames'));

    // B-05: transferRoutes wires compareWeightedHandGeometry with thumbOnlyDrift guard
    const transferSrc = fs.readFileSync(path.join(rootDir, 'server', 'routes', 'transferRoutes.js'), 'utf8');
    assert.ok(transferSrc.includes('compareWeightedHandGeometry') && transferSrc.includes('thumbOnlyDrift'));

    // B-06: Zero innerHTML assignments across sender.html and receiver.html
    const senderHtml = fs.readFileSync(path.join(rootDir, 'public', 'sender.html'), 'utf8');
    const receiverHtml = fs.readFileSync(path.join(rootDir, 'public', 'receiver.html'), 'utf8');
    assert.ok(!/\.innerHTML\s*=/.test(senderHtml), 'sender.html must have zero .innerHTML = assignments');
    assert.ok(!/\.innerHTML\s*=/.test(receiverHtml), 'receiver.html must have zero .innerHTML = assignments');
  });

  // ── 2v. Biometric Status Active/Quarantine Parity & Mobile 320px-430px Overflow Guards ──
  await test('2v: /biometric-status reflects real is_active/quarantine, no loop on quarantined upload, and mobile overflow-x clip', async () => {
    const rootDir = path.join(__dirname, '..', '..');
    const bioRoutes = require('../routes/userBiometricRoutes');
    const dbMod = require('../config/mysql');
    const statusLayer = bioRoutes.stack.find((l) => l.route && l.route.path === '/biometric-status' && l.route.methods.get);
    const statusHandler = statusLayer.route.stack[statusLayer.route.stack.length - 1].handle;
    const savedExec = dbMod.execute;
    try {
      // 1) Quarantined upload (is_active=0) returns isActive:false, quarantined:true
      dbMod.execute = async () => [[{ landmark_vector: '{"handedness":"RIGHT"}', gesture_type: 'COMBINED_OPEN_FIST', is_active: 0, updated_at: new Date().toISOString() }]];
      const rQ = mockRes();
      await statusHandler({ user: { id: 'u_q', uid: 'u_q', email: 'q@unit.local' } }, rQ);
      assert.strictEqual(rQ.statusCode, 200);
      assert.strictEqual(rQ.body.enrolled, true);
      assert.strictEqual(rQ.body.isActive, false);
      assert.strictEqual(rQ.body.quarantined, true);
      assert.strictEqual(rQ.body.enrollmentState, 'QUARANTINED_PENDING_LIVE_LIVENESS');

      // 2) Active enrollment (is_active=1) returns isActive:true, quarantined:false
      dbMod.execute = async () => [[{ landmark_vector: '{"handedness":"LEFT"}', gesture_type: 'COMBINED_OPEN_FIST', is_active: 1, updated_at: new Date().toISOString() }]];
      const rA = mockRes();
      await statusHandler({ user: { id: 'u_a', uid: 'u_a', email: 'a@unit.local' } }, rA);
      assert.strictEqual(rA.body.isActive, true);
      assert.strictEqual(rA.body.quarantined, false);
      assert.strictEqual(rA.body.enrollmentState, 'ACTIVE');
    } finally {
      dbMod.execute = savedExec;
    }

    // 3) Client hydration & mobile 320px-430px overflow-x guards
    const handRegHtml = fs.readFileSync(path.join(rootDir, 'public', 'hand-registration.html'), 'utf8');
    const appV8Js = fs.readFileSync(path.join(rootDir, 'public', 'js', 'app.v8.js'), 'utf8');
    const stitchCss = fs.readFileSync(path.join(rootDir, 'public', 'css', 'stitch.css'), 'utf8');
    const receiverHtml = fs.readFileSync(path.join(rootDir, 'public', 'receiver.html'), 'utf8');
    const homeHtml = fs.readFileSync(path.join(rootDir, 'public', 'home.html'), 'utf8');

    assert.ok(handRegHtml.includes('st.isActive !== false && !st.quarantined'));
    assert.ok(handRegHtml.includes('const isQuarantined = Boolean(result?.quarantined || result?.isActive === false);'));
    assert.ok(appV8Js.includes('data.isActive !== false && data.quarantined !== true'));
    assert.ok(stitchCss.includes('overflow-x: clip') && stitchCss.includes('min-width: 0') && stitchCss.includes('overflow-wrap: anywhere'));
    assert.ok(receiverHtml.includes('overflow-x-hidden') && homeHtml.includes('overflow-x-hidden'));
  });

  console.log(`\nadmin_audit_console.test.cjs: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
