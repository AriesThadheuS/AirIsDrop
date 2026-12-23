'use strict';

/**
 * ============================================================
 * AirIsDrop — Phase 4 P1-A1..P1-A5 Reliability & Security Tests
 * ============================================================
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Provide deterministic test-only env defaults so unit tests run in CI without .env
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'unit-test-only-db-pass';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-only-jwt-secret-placeholder-32ch';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'unit-test-only-refresh-secret-32chars';

const { resolveDbSslConfig, decodeCaPem } = require('../config/dbSsl');
const { redactSensitiveData, logStructured, requestLoggingMiddleware } = require('../services/logger');
const { WebhookRetryQueue } = require('../utils/webhookRetryQueue');
const stagingAdapter = require('../storage/stagingAdapter');
const paymentRoutes = require('../routes/paymentRoutes');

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
  const headers = {};
  const listeners = {};
  return {
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; this.headersSent = true; return this; },
    on(evt, cb) { listeners[evt] = listeners[evt] || []; listeners[evt].push(cb); },
    emit(evt) { (listeners[evt] || []).forEach((cb) => cb()); },
  };
}

async function run() {
  console.log('\n── P1-A1: Webhook Payload Size Limit & Schema Validation ──');

  await test('webhookPayloadGuard rejects oversized Content-Length with 413', () => {
    const req = { headers: { 'content-length': String(paymentRoutes.WEBHOOK_MAX_BYTES + 1) }, body: {} };
    const res = mockRes();
    let nextCalled = false;
    paymentRoutes.webhookPayloadGuard(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 413);
    assert.strictEqual(res.body.error_type, 'PAYLOAD_TOO_LARGE');
  });

  await test('webhookPayloadGuard rejects oversized raw Buffer with 413', () => {
    const req = { headers: {}, body: Buffer.alloc(paymentRoutes.WEBHOOK_MAX_BYTES + 10, 'a') };
    const res = mockRes();
    let nextCalled = false;
    paymentRoutes.webhookPayloadGuard(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 413);
  });

  await test('webhookPayloadGuard rejects malformed JSON Buffer with 400', () => {
    const req = { headers: {}, body: Buffer.from('{bad-json', 'utf8') };
    const res = mockRes();
    let nextCalled = false;
    paymentRoutes.webhookPayloadGuard(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.error_type, 'INVALID_JSON');
  });

  await test('webhookPayloadGuard parses valid JSON Buffer and calls next()', () => {
    const payload = { event_type: 'payment.success', gateway: 'razorpay', order_id: 'ord_123', payment_id: 'pay_456' };
    const req = { headers: {}, body: Buffer.from(JSON.stringify(payload), 'utf8') };
    const res = mockRes();
    let nextCalled = false;
    paymentRoutes.webhookPayloadGuard(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true);
    assert.deepStrictEqual(req.body, payload);
  });

  await test('validateWebhookPayload accepts valid payload and rejects invalid fields', () => {
    assert.strictEqual(paymentRoutes.validateWebhookPayload({
      event_type: 'payment.success',
      gateway: 'stripe',
      order_id: 'cs_test_123',
      payment_id: 'pi_test_456',
      amount: 499,
      currency: 'INR',
      status: 'succeeded',
    }).valid, true);

    assert.strictEqual(paymentRoutes.validateWebhookPayload(null).valid, false);
    assert.strictEqual(paymentRoutes.validateWebhookPayload({ event_type: 'payment.success', gateway: 'paypal', order_id: 'ord_123', payment_id: 'pay_123' }).valid, false);
    assert.strictEqual(paymentRoutes.validateWebhookPayload({ event_type: 'payment.success', gateway: 'stripe', order_id: 'x', payment_id: 'pay_123' }).valid, false);
    assert.strictEqual(paymentRoutes.validateWebhookPayload({ event_type: 'payment.success', gateway: 'stripe', order_id: 'ord_123', payment_id: 'pay_123', amount: -5 }).valid, false);
    assert.strictEqual(paymentRoutes.validateWebhookPayload({ event_type: 'payment.success', gateway: 'stripe', order_id: 'ord_123', payment_id: 'pay_123', currency: 'RUPEE' }).valid, false);
  });

  console.log('\n── P1-A2: Aiven MySQL TLS & CA Bundle Resolution ──');

  await test('resolveDbSslConfig disables SSL when DB_SOCKET_PATH is set', () => {
    const cfg = resolveDbSslConfig({ DB_SOCKET_PATH: '/cloudsql/inst', DB_SSL: 'true', NODE_ENV: 'production' });
    assert.strictEqual(cfg.enabled, false);
    assert.strictEqual(cfg.mode, 'unix-socket');
    assert.strictEqual(cfg.ssl, undefined);
  });

  await test('resolveDbSslConfig enables strict verification when DB_SSL_CA_PEM is provided', () => {
    const samplePem = '-----BEGIN CERTIFICATE-----\\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\\n-----END CERTIFICATE-----';
    const cfg = resolveDbSslConfig({ NODE_ENV: 'production', DB_SSL: 'true', DB_SSL_CA_PEM: samplePem });
    assert.strictEqual(cfg.enabled, true);
    assert.strictEqual(cfg.hasCa, true);
    assert.strictEqual(cfg.rejectUnauthorized, true);
    assert.strictEqual(cfg.mode, 'ca-verified');
    assert.ok(cfg.ssl.ca.includes('\n-----END CERTIFICATE-----'));
  });

  await test('decodeCaPem supports base64-encoded PEM bundles', () => {
    const raw = '-----BEGIN CERTIFICATE-----\nABC123\n-----END CERTIFICATE-----';
    const b64 = Buffer.from(raw, 'utf8').toString('base64');
    assert.strictEqual(decodeCaPem(b64), raw);
  });

  await test('resolveDbSslConfig loads CA from DB_SSL_CA_PATH and throws if missing', () => {
    const tmpFile = path.join(os.tmpdir(), `airisdrop-ca-${Date.now()}.pem`);
    fs.writeFileSync(tmpFile, '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----', 'utf8');
    try {
      const cfg = resolveDbSslConfig({ NODE_ENV: 'production', DB_SSL: 'true', DB_SSL_CA_PATH: tmpFile });
      assert.strictEqual(cfg.enabled, true);
      assert.strictEqual(cfg.rejectUnauthorized, true);
      assert.ok(cfg.ssl.ca.includes('TEST'));
    } finally {
      fs.unlinkSync(tmpFile);
    }

    assert.throws(() => {
      resolveDbSslConfig({ NODE_ENV: 'production', DB_SSL: 'true', DB_SSL_CA_PATH: '/nonexistent/ca.pem' });
    }, /DB_SSL_CA_PATH file not found/);
  });

  console.log('\n── P1-A3: Staging Object Lifecycle TTL & Reconciliation ──');

  await test('getLifecyclePolicy produces S3 and GCS TTL rules', () => {
    const policy = stagingAdapter.getLifecyclePolicy(3);
    assert.strictEqual(policy.lifecycleDays, 3);
    assert.strictEqual(policy.s3.Rules[0].Expiration.Days, 3);
    assert.strictEqual(policy.gcs.rule.length, 2);
    assert.strictEqual(policy.gcs.rule[1].action.type, 'Delete');
    assert.strictEqual(policy.gcs.rule[1].condition.age, 3);
  });

  await test('reconcileExpiredSessions deletes only expired sessions and preserves active ones', async () => {
    await stagingAdapter.put('sess-active-1', Buffer.from('active-data'));
    await stagingAdapter.put('sess-expired-1', Buffer.from('expired-data'));
    const res = await stagingAdapter.reconcileExpiredSessions(['sess-expired-1']);
    assert.strictEqual(res.deleted, 1);
    assert.strictEqual(res.errors, 0);
    assert.strictEqual(await stagingAdapter.get('sess-expired-1'), null);
    assert.ok(Buffer.isBuffer(await stagingAdapter.get('sess-active-1')));
    await stagingAdapter.del('sess-active-1');
  });

  console.log('\n── P1-A4: Structured JSON Logging & Redaction ──');

  await test('redactSensitiveData masks secret keys, Bearer tokens, and JWTs', () => {
    const out = redactSensitiveData({
      password: 'secret-value',
      api_key: 'ak_123',
      nested: { header: 'Bearer abc.def.ghi', jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.signature123456' },
      safeField: 'hello',
    });
    assert.strictEqual(out.password, '[REDACTED]');
    assert.strictEqual(out.api_key, '[REDACTED]');
    assert.strictEqual(out.nested.header, 'Bearer [REDACTED]');
    assert.strictEqual(out.nested.jwt, '[REDACTED]');
    assert.strictEqual(out.safeField, 'hello');
  });

  await test('logStructured returns redacted JSON structure and requestLoggingMiddleware sets X-Request-ID', () => {
    const entry = logStructured('INFO', 'unit_test_log', { requestId: 'req-1', token: 'secret-tok' });
    assert.strictEqual(entry.service, 'airisdrop-api');
    assert.strictEqual(entry.requestId, 'req-1');
    assert.strictEqual(entry.token, '[REDACTED]');

    const req = { correlationId: 'corr-42', headers: {}, method: 'GET', originalUrl: '/api/health', path: '/api/health' };
    const res = mockRes();
    let nextCalled = false;
    requestLoggingMiddleware(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true);
    assert.strictEqual(req.requestId, 'corr-42');
    assert.strictEqual(res.getHeader('x-request-id'), 'corr-42');
    res.emit('finish');
  });

  console.log('\n── P1-A5: Bounded Webhook Retry Queue & DLQ ──');

  await test('WebhookRetryQueue computes exponential backoff with jitter and deduplicates keys', () => {
    const q = new WebhookRetryQueue({ baseDelayMs: 100, maxDelayMs: 1000, maxQueueSize: 2, randomFn: () => 0.5 });
    assert.strictEqual(q.computeDelayMs(1), 100);
    assert.strictEqual(q.computeDelayMs(2), 200);
    assert.strictEqual(q.computeDelayMs(5), 1000);

    const payload = { gateway: 'stripe', order_id: 'ord_1', payment_id: 'pay_1', event_type: 'payment.success' };
    const first = q.enqueue(payload, async () => {});
    const dup = q.enqueue(payload, async () => {});
    assert.strictEqual(first.accepted, true);
    assert.strictEqual(first.deduped, false);
    assert.strictEqual(dup.accepted, true);
    assert.strictEqual(dup.deduped, true);
    q.stop();
  });

  await test('WebhookRetryQueue retries transient failure and moves exhausted jobs to DLQ', async () => {
    const q = new WebhookRetryQueue({ maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 20, randomFn: () => 0.5 });
    let calls = 0;
    const payload = { gateway: 'razorpay', order_id: 'ord_dlq', payment_id: 'pay_dlq', event_type: 'payment.success' };
    q.enqueue(payload, async () => {
      calls += 1;
      throw new Error('db timeout');
    }, 'initial');

    await new Promise((r) => setTimeout(r, 120));
    assert.strictEqual(calls, 2);
    const dlq = q.getDeadLetters();
    assert.strictEqual(dlq.length, 1);
    assert.strictEqual(dlq[0].order_id, 'ord_dlq');
    assert.strictEqual(dlq[0].attempts, 2);
    q.stop();
  });

  console.log(`\np1_a_reliability.test.cjs: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
