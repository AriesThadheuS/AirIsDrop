'use strict';

/**
 * AirIsDrop — Distributed Redis Nonce (INCR/SETNX) & Multi-Pod State Test
 * Verifies:
 *   1. Biometric challenge nonces are stored in Redis when REDIS_ENABLED=true.
 *   2. consumeBiometricChallengeAsync uses atomic Redis INCR (not process-local Map).
 *   3. Concurrent multi-pod race on the same nonce allows exactly 1 winner and blocks replays.
 */

const assert = require('assert');
const bio = require('../services/biometricTelemetry');

function createAtomicMockRedis() {
  const store = new Map();
  const counters = new Map();
  const incrCalls = [];

  return {
    status: 'ready',
    incrCalls,
    async set(key, val) {
      store.set(key, String(val));
      return 'OK';
    },
    async setnx(key, val) {
      if (store.has(key)) return 0;
      store.set(key, String(val));
      return 1;
    },
    async incr(key) {
      incrCalls.push(key);
      const next = (counters.get(key) || 0) + 1;
      counters.set(key, next);
      return next;
    },
    async pexpire() {
      return 1;
    },
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async del(key) {
      return store.delete(key) ? 1 : 0;
    },
  };
}

async function run() {
  const prevRedis = process.env.REDIS_ENABLED;
  process.env.REDIS_ENABLED = 'true';
  const redis = createAtomicMockRedis();
  bio._setRedisClientForTests(redis);

  try {
    // 1) Issue challenge on Pod A (stored in Redis, not reliant on local Map)
    const issued = bio.issueBiometricChallenge('user-redis-1', 'sess-redis-1');
    assert.ok(issued && typeof issued.nonce === 'string' && issued.nonce.length === 32);

    // Wait one tick for fire-and-forget redis.set promise
    await new Promise((r) => setTimeout(r, 15));
    const storedRaw = await redis.get(`bio:nonce:${issued.nonce}`);
    assert.ok(storedRaw, 'Challenge nonce must be persisted in Redis');

    // 2) Concurrent two-pod race: only ONE pod can win atomic INCR == 1
    const [r1, r2] = await Promise.all([
      bio.consumeBiometricChallengeAsync(issued.nonce, 'user-redis-1', 'sess-redis-1'),
      bio.consumeBiometricChallengeAsync(issued.nonce, 'user-redis-1', 'sess-redis-1'),
    ]);

    const winners = [r1, r2].filter((r) => r.valid === true);
    const losers = [r1, r2].filter((r) => r.valid === false);
    assert.strictEqual(winners.length, 1, 'Exactly one concurrent consumer may succeed');
    assert.strictEqual(losers.length, 1, 'Concurrent replay must be rejected');
    assert.strictEqual(losers[0].reason, 'NONCE_NOT_FOUND_OR_REPLAYED');
    assert.ok(
      redis.incrCalls.includes(`bio:nonce:uses:${issued.nonce}`),
      'Nonce validation must use atomic Redis INCR'
    );
    console.log('  ✅  Redis atomic INCR prevented concurrent multi-pod nonce replay');

    // 3) Third sequential replay is also blocked
    const r3 = await bio.consumeBiometricChallengeAsync(issued.nonce, 'user-redis-1', 'sess-redis-1');
    assert.strictEqual(r3.valid, false);
    assert.strictEqual(r3.reason, 'NONCE_NOT_FOUND_OR_REPLAYED');
    console.log('  ✅  Sequential replay blocked via Redis INCR counter');

    // 4) RateLimiter formatRedisError (handles AggregateError with empty message) & rediss:// TLS opts
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    const rl = require('../middleware/rateLimiter');
    try {
      const aggErr = new AggregateError([Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), { code: 'ECONNREFUSED' })], '');
      const fmtAgg = rl.formatRedisError(aggErr);
      assert.ok(fmtAgg.includes('ECONNREFUSED'), `Expected non-empty ECONNREFUSED diagnostic, got "${fmtAgg}"`);
      assert.strictEqual(rl.formatRedisError(new Error('')), 'Error');
      assert.strictEqual(rl.formatRedisError(null), 'UNKNOWN_REDIS_ERROR');

      const tlsOpts = rl._buildRedisClientOptions('rediss://default:secret@valkey.example:25061');
      assert.ok(tlsOpts.tls && tlsOpts.tls.rejectUnauthorized === true, 'rediss:// must enable TLS verification by default');
      assert.strictEqual(tlsOpts.maxRetriesPerRequest, 2);
      assert.strictEqual(tlsOpts.enableOfflineQueue, false);

      const plainOpts = rl._buildRedisClientOptions('redis://localhost:6379');
      assert.strictEqual(plainOpts.tls, undefined, 'redis:// must not attach tls options');

      // 5) Rate-limiter middlewares fail-open (call next) instead of returning 429 when Redis is unavailable
      for (const [name, mw] of [
        ['authLimiterMiddleware', rl.authLimiterMiddleware],
        ['apiLimiterMiddleware', rl.apiLimiterMiddleware],
        ['healthLimiterMiddleware', rl.healthLimiterMiddleware],
        ['biometricLimiter', rl.biometricLimiter],
      ]) {
        let nextCalled = false;
        await mw({ ip: '198.51.100.42', path: '/api/auth/login', headers: {} }, {
          setHeader() {},
          status() { throw new Error(`${name} should not return 429 when Redis is not rate-limiting`); },
        }, () => { nextCalled = true; });
        assert.strictEqual(nextCalled, true, `${name} must allow request in-memory or fail-open`);
      }
      console.log('  ✅  RateLimiter AggregateError formatting, rediss:// TLS opts, and fallback verified');
    } finally {
      rl.closeRateLimiters();
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }

    console.log('\nredis_nonce_distributed.test.cjs: 4 passed, 0 failed\n');
  } finally {
    try { require('../middleware/rateLimiter').closeRateLimiters(); } catch (_) {}
    bio._setRedisClientForTests(null);
    if (prevRedis === undefined) delete process.env.REDIS_ENABLED;
    else process.env.REDIS_ENABLED = prevRedis;
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
