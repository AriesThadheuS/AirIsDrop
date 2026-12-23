'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { timingSafeTokenEqual, requireAdminToken } = require('../middleware/authMiddleware');

let passed = 0;
let failed = 0;

function check(name, cond) {
  if (cond) {
    console.log(`  ✅  ${name}`);
    passed++;
  } else {
    console.error(`  ❌  ${name}`);
    failed++;
  }
}

console.log('\n── P0-A1: Constant-time token & admin guard ──');
check('timingSafeTokenEqual matches identical secrets', timingSafeTokenEqual('secret-token-abc-123', 'secret-token-abc-123') === true);
check('timingSafeTokenEqual rejects different-length secrets without throwing', timingSafeTokenEqual('short', 'much-longer-secret-value') === false);
check('timingSafeTokenEqual rejects null/empty/non-string', !timingSafeTokenEqual('', '') && !timingSafeTokenEqual(null, 'abc') && !timingSafeTokenEqual(123, '123'));

{
  const prev = process.env.ADMIN_API_TOKEN;
  process.env.ADMIN_API_TOKEN = 'test-admin-token-000111222333';

  const makeRes = () => {
    const out = { statusCode: 200, body: null };
    out.status = (c) => { out.statusCode = c; return out; };
    out.json = (b) => { out.body = b; return out; };
    return out;
  };

  const r1 = makeRes();
  requireAdminToken({ headers: {} }, r1, () => { throw new Error('should not call next'); });
  check('requireAdminToken returns 401 when header missing', r1.statusCode === 401);

  const r2 = makeRes();
  requireAdminToken({ headers: { 'x-admin-token': 'wrong' } }, r2, () => { throw new Error('should not call next'); });
  check('requireAdminToken returns 403 on mismatched token', r2.statusCode === 403);

  let nextCalled = false;
  const r3 = makeRes();
  requireAdminToken({ headers: { 'x-admin-token': 'test-admin-token-000111222333' } }, r3, () => { nextCalled = true; });
  check('requireAdminToken calls next() on valid token', nextCalled === true && r3.statusCode === 200);

  if (prev === undefined) delete process.env.ADMIN_API_TOKEN;
  else process.env.ADMIN_API_TOKEN = prev;
}

console.log('\n── P0-A2..A5: Static & CSP hardening assertions ──');
const paymentSrc = fs.readFileSync(path.join(__dirname, '../routes/paymentRoutes.js'), 'utf8');
check('P0-A2: paymentRoutes webhook uses timingSafeTokenEqual', paymentSrc.includes('timingSafeTokenEqual(webhookSecret'));
check('P0-A2: paymentRoutes webhook no longer uses !== PAYMENT_WEBHOOK_SECRET', !paymentSrc.includes('webhookSecret !== PAYMENT_WEBHOOK_SECRET'));

const rateSrc = fs.readFileSync(path.join(__dirname, '../middleware/rateLimiter.js'), 'utf8');
check('P0-A1: rateLimiter bypass uses timingSafeTokenEqual', rateSrc.includes('timingSafeTokenEqual(telemetryToken, expectedToken)'));

const serverSrc = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
check('P0-A3: server.js registers unhandledRejection -> gracefulShutdown', serverSrc.includes("process.on('unhandledRejection'") && serverSrc.includes("gracefulShutdown('unhandledRejection'"));
check('P0-A4: server.js uses single-flight isShuttingDown drain on SIGTERM/SIGINT', serverSrc.includes('let isShuttingDown = false;') && serverSrc.includes("gracefulShutdown('SIGTERM'") && serverSrc.includes("gracefulShutdown('SIGINT'"));
check('P0-A5: Helmet CSP includes wasm-unsafe-eval and sets scriptSrcAttr none', serverSrc.includes("'wasm-unsafe-eval'") && serverSrc.includes(`scriptSrcAttr: ["'none'"]`));

console.log(`\np0_a_hardening.test.cjs: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
