'use strict';

/**
 * ============================================================
 * Phase 1: Redis-Backed Distributed Rate Limiting
 * ============================================================
 * 
 * Implements distributed rate limiting using rate-limiter-flexible
 * connected to Redis for shared state across PM2 cluster processes.
 *
 * Features:
 * - Shared rate limit state across all Node.js workers
 * - Prevents per-process circumvention of limits
 * - Standard RateLimit-* headers (RFC draft)
 * - Automatic Redis fallback to in-memory if Redis unavailable
 * 
 * Tiered Limits:
 *   - Auth endpoints: 5 req/15 min per IP
 *   - Session creation: 10 req/min per authenticated user
 *   - General API: 100 req/min per IP
 *   - Health checks: 200 req/min per IP
 * ============================================================
 */

const Redis = require('ioredis');
const { timingSafeTokenEqual } = require('./authMiddleware');
const { RateLimiterRedis, RateLimiterMemory } = require('rate-limiter-flexible');

const redisHost = process.env.REDIS_HOST || 'localhost';
const redisPort = parseInt(process.env.REDIS_PORT, 10) || 6379;
const redisDB = 1; // Use separate DB when connecting via host/port

let redisClient = null;
let rateLimiterAuth = null;
let rateLimiterApi = null;
let rateLimiterHealth = null;
let rateLimiterSession = null;
// SEC-P2C: Dedicated biometric grab/ungrab limiter — prevents brute-force similarity attacks
let rateLimiterBiometric = null;

let _lastErrorLogAt = 0;
let _lastErrorKey = '';

/**
 * Format Redis/Valkey errors safely (handles Node 20+ AggregateError where err.message is "").
 * Never includes connection strings, URLs, or credentials.
 */
function formatRedisError(err) {
  if (!err) return 'UNKNOWN_REDIS_ERROR';
  const nested = Array.isArray(err.errors) && err.errors.length > 0 ? err.errors[0] : null;
  const code = err.code || nested?.code || '';
  const msg = (err.message && String(err.message).trim()) || (nested?.message && String(nested.message).trim()) || '';
  const name = err.name || 'RedisError';
  if (code && msg && !msg.includes(code)) return `${code}: ${msg}`;
  return code || msg || name || String(err);
}

function _buildRedisClientOptions(redisUrl) {
  const baseOpts = {
    retryStrategy: (times) => Math.min(times * 200, 5000),
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    connectTimeout: 5000,
    connectionName: 'airisdrop-ratelimiter',
  };
  if (redisUrl && redisUrl.startsWith('rediss://')) {
    baseOpts.tls = {
      rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED !== 'false',
    };
  }
  return baseOpts;
}

/**
 * Initialize Redis connection and rate limiters.
 * Falls back to in-memory if Redis unavailable or disabled.
 */
function initializeRateLimiters() {
  if (redisClient) {
    closeRateLimiters();
  }
  const redisUrl = (process.env.REDIS_URL || '').trim();
  const hasRedisTarget = Boolean(redisUrl || (process.env.REDIS_HOST || '').trim());

  if (process.env.REDIS_ENABLED === 'false') {
    console.info('[RateLimiter] REDIS_ENABLED=false — using in-memory rate limiters');
    initializeInMemoryLimiters();
    return;
  }

  if (process.env.NODE_ENV === 'production' && !hasRedisTarget) {
    console.info('[RateLimiter] REDIS_URL/REDIS_HOST not configured in production — using in-memory rate limiters');
    initializeInMemoryLimiters();
    return;
  }

  if (process.env.NODE_ENV === 'test' && !hasRedisTarget) {
    initializeInMemoryLimiters();
    return;
  }

  try {
    const opts = _buildRedisClientOptions(redisUrl);
    redisClient = redisUrl
      ? new Redis(redisUrl, opts)
      : new Redis({
          ...opts,
          host: redisHost,
          port: redisPort,
          db: redisDB,
        });

    redisClient.on('error', (err) => {
      const formatted = formatRedisError(err);
      const now = Date.now();
      // Deduplicate noisy reconnect logs (30s window per distinct error)
      if (formatted !== _lastErrorKey || now - _lastErrorLogAt > 30000) {
        _lastErrorKey = formatted;
        _lastErrorLogAt = now;
        console.warn(`[RateLimiter] Redis error: ${formatted} — using in-memory insurance fallback`);
      }
    });

    redisClient.on('connect', () => {
      _lastErrorKey = '';
      console.log('[RateLimiter] Redis/Valkey connected successfully');
    });

    // In-memory insurance limiters ensure automatic seamless fallback on transient Redis blips
    const insAuth = new RateLimiterMemory({ points: 5, duration: 15 * 60 });
    const insSession = new RateLimiterMemory({ points: 10, duration: 60 });
    const insApi = new RateLimiterMemory({ points: 100, duration: 60 });
    const insHealth = new RateLimiterMemory({ points: 200, duration: 60 });
    const insBiometric = new RateLimiterMemory({ points: 10, duration: 60 });

    // Auth limiter: 5 requests per 15 minutes per IP
    rateLimiterAuth = new RateLimiterRedis({
      storeClient: redisClient,
      insuranceLimiter: insAuth,
      points: 5,
      duration: 15 * 60, // 15 minutes
      blockDurationMs: 15 * 60 * 1000, // Block for 15 minutes if exceeded
      keyPrefix: 'rate_limit:auth:', // Redis key prefix
      inmemoryBlockOnConsumed: 5, // Block in-memory cache too
      inmemoryBlockDurationMs: 60 * 1000,
    });

    // Session limiter: 10 requests per minute per authenticated user
    rateLimiterSession = new RateLimiterRedis({
      storeClient: redisClient,
      insuranceLimiter: insSession,
      points: 10,
      duration: 60, // 1 minute
      keyPrefix: 'rate_limit:session:',
      inmemoryBlockOnConsumed: 10,
      inmemoryBlockDurationMs: 30 * 1000,
    });

    // API limiter: 100 requests per minute per IP
    rateLimiterApi = new RateLimiterRedis({
      storeClient: redisClient,
      insuranceLimiter: insApi,
      points: 100,
      duration: 60, // 1 minute
      keyPrefix: 'rate_limit:api:',
      inmemoryBlockOnConsumed: 100,
      inmemoryBlockDurationMs: 30 * 1000,
    });

    // Health limiter: 200 requests per minute per IP
    rateLimiterHealth = new RateLimiterRedis({
      storeClient: redisClient,
      insuranceLimiter: insHealth,
      points: 200,
      duration: 60,
      keyPrefix: 'rate_limit:health:',
      inmemoryBlockOnConsumed: 200,
      inmemoryBlockDurationMs: 30 * 1000,
    });

    // SEC-P2C: Biometric grab/ungrab limiter — 10 req/min per authenticated user.
    // Prevents brute-force similarity attacks against the 0.85 biometric threshold.
    // Keyed by userId (not just IP) so a user rotating IPs/proxies is still rate-limited.
    rateLimiterBiometric = new RateLimiterRedis({
      storeClient: redisClient,
      insuranceLimiter: insBiometric,
      points: 10,
      duration: 60,
      keyPrefix: 'rate_limit:biometric:',
      inmemoryBlockOnConsumed: 10,
      inmemoryBlockDurationMs: 60 * 1000,
    });

    console.log('[RateLimiter] Redis/Valkey-backed distributed rate limiters initialized');
  } catch (err) {
    console.warn(`[RateLimiter] Redis init failed: ${formatRedisError(err)} — using in-memory limiters`);
    initializeInMemoryLimiters();
  }
}

/**
 * Fallback: In-memory rate limiters (if Redis unavailable).
 */
function initializeInMemoryLimiters() {
  rateLimiterAuth = new RateLimiterMemory({
    points: 5,
    duration: 15 * 60,
  });

  rateLimiterSession = new RateLimiterMemory({
    points: 10,
    duration: 60,
  });

  rateLimiterApi = new RateLimiterMemory({
    points: 100,
    duration: 60,
  });

  rateLimiterHealth = new RateLimiterMemory({
    points: 200,
    duration: 60,
  });

  // SEC-P2C: Biometric limiter fallback
  rateLimiterBiometric = new RateLimiterMemory({
    points: 10,
    duration: 60,
  });

  console.warn('[RateLimiter] Using in-memory rate limiters (Redis unavailable)');
}

/**
 * Initialize on first require
 */
initializeRateLimiters();

/**
 v * Check if request should bypass rate limiting.
 *
 * BUG-031 FIX: Removed entire private IP range bypass (10.x, 172.16.x, 192.168.x).
 * In Kubernetes all pods are 10.x.x.x — the old code disabled ALL rate limiting
 * for every cloud pod, allowing unlimited brute-force from any cluster machine.
 *
 * BUG-031 Policy: Only loopback (127.0.0.1 / ::1) is exempt in non-production,
 * plus monitoring paths and a validated secret token for Prometheus scrapers.
 * Private CIDRs are NEVER exempt — they must pass rate limiting like any other caller.
 */
function shouldBypassRateLimit(req) {
  // Bypass only monitoring paths (Prometheus scrape, K8s probes)
  const bypassPaths = ['/metrics', '/health', '/health/ready', '/api/health'];
  if (bypassPaths.includes(req.path)) return true;

  // Bypass for Prometheus scraper validated via a strong secret token (≥32 chars)
  const telemetryToken = req.headers['x-internal-telemetry-token'];
  const expectedToken  = process.env.INTERNAL_TELEMETRY_TOKEN;
  if (expectedToken && expectedToken.length >= 32 && timingSafeTokenEqual(telemetryToken, expectedToken)) {
    return true;
  }

  // Bypass loopback addresses ONLY in non-production (dev/test convenience)
  if (process.env.NODE_ENV !== 'production') {
    const clientIp = req.ip || req.socket?.remoteAddress || '';
    if (clientIp === '127.0.0.1' || clientIp === '::1' || clientIp === '::ffff:127.0.0.1') {
      return true;
    }
  }

  // ✅ BUG-031 FIX: Private IP ranges (10.x, 172.16.x, 192.168.x) are NO LONGER bypassed.
  // All Kubernetes pods, VMs, and home-network clients must pass rate limiting.
  return false;
}

/**
 * BUG-032 FIX: Always pass radix 10 to parseInt() to prevent octal parsing
 * of octets like '08' or '010' in edge-case IP addresses.
 * BUG-031 NOTE: This helper is kept for future use but is no longer called
 * from shouldBypassRateLimit() — private IP ranges are no longer exempted.
 */
function ipInRange(ip, start, end) {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  // BUG-032 FIX: radix 10 on all parseInt calls
  const ipNum    = parseInt(parts[0], 10) * 16777216 + parseInt(parts[1], 10) * 65536 + parseInt(parts[2], 10) * 256 + parseInt(parts[3], 10);
  const sParts   = start.split('.');
  const startNum = parseInt(sParts[0], 10) * 16777216 + parseInt(sParts[1], 10) * 65536 + parseInt(sParts[2], 10) * 256 + parseInt(sParts[3], 10);
  const eParts   = end.split('.');
  const endNum   = parseInt(eParts[0], 10) * 16777216 + parseInt(eParts[1], 10) * 65536 + parseInt(eParts[2], 10) * 256 + parseInt(eParts[3], 10);
  return ipNum >= startNum && ipNum <= endNum;
}

/**
 * Middleware: Rate limit authentication endpoints.
 * Call with auth endpoints: app.post('/api/auth/login', authLimiter, controller);
 */
async function authLimiterMiddleware(req, res, next) {
  try {
    // P2-3 Fix: Bypass rate limiting for internal telemetry
    if (shouldBypassRateLimit(req)) {
      console.log('[RateLimiter] Bypassing rate limit for internal request:', {
        ip: req.ip,
        path: req.path,
        userAgent: req.headers['user-agent']?.slice(0, 50),
      });
      return next();
    }

    const key = req.ip || req.connection.remoteAddress;
    const res_rl = await rateLimiterAuth.consume(key);

    // Set rate limit headers
    res.setHeader('RateLimit-Limit', 5);
    res.setHeader('RateLimit-Remaining', res_rl.remainingPoints);
    res.setHeader('RateLimit-Reset', new Date(Date.now() + res_rl.msBeforeNext));

    next();
  } catch (err) {
    if (typeof err?.msBeforeNext === 'number') {
      // BUG-033 FIX: Consolidated single response (old code had two identical branches)
      const retryAfter = Math.ceil(err.msBeforeNext / 1000);
      res.setHeader('Retry-After', retryAfter);
      console.warn(`[RateLimiter] Auth limit exceeded IP=${req.ip} retryAfter=${retryAfter}s`);
      return res.status(429).json({
        error: 'Too many authentication attempts. Please try again later.',
        retryAfter,
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }
    console.warn(`[RateLimiter] authLimiter backend error (fail-open): ${formatRedisError(err)}`);
    next();
  }
}

/**
 * Middleware: Rate limit session creation (per authenticated user).
 */
async function sessionLimiterMiddleware(req, res, next) {
  try {
    if (!req.user?.uid) {
      // Not authenticated; skip
      return next();
    }

    const key = `${req.user.uid}:${req.ip}`;
    const res_rl = await rateLimiterSession.consume(key);

    res.setHeader('RateLimit-Limit', 10);
    res.setHeader('RateLimit-Remaining', res_rl.remainingPoints);
    res.setHeader('RateLimit-Reset', new Date(Date.now() + res_rl.msBeforeNext));

    next();
  } catch (err) {
    if (typeof err?.msBeforeNext === 'number') {
      console.warn(`[RateLimiter] Session limit exceeded for user: ${req.user?.uid}`);
      return res.status(429).json({
        error: 'Too many session creation requests. Please try again later.',
        retryAfter: Math.ceil(err.msBeforeNext / 1000),
      });
    }
    console.warn(`[RateLimiter] sessionLimiter backend error (fail-open): ${formatRedisError(err)}`);
    next();
  }
}

/**
 * Middleware: Rate limit general API endpoints.
 */
async function apiLimiterMiddleware(req, res, next) {
  try {
    if (shouldBypassRateLimit(req)) {
      return next();
    }

    const key = req.ip || req.connection.remoteAddress;
    const res_rl = await rateLimiterApi.consume(key);

    res.setHeader('RateLimit-Limit', 100);
    res.setHeader('RateLimit-Remaining', res_rl.remainingPoints);
    res.setHeader('RateLimit-Reset', new Date(Date.now() + res_rl.msBeforeNext));

    next();
  } catch (err) {
    // Only treat as 429 if it's an actual RateLimiterRes (has numeric msBeforeNext).
    // If Redis connection failed (Error instance), fail-open rather than blocking all APIs with 429!
    if (typeof err?.msBeforeNext === 'number') {
      return res.status(429).json({
        error: 'Too many API requests. Please slow down.',
        retryAfter: Math.ceil(err.msBeforeNext / 1000),
      });
    }
    console.warn(`[RateLimiter] apiLimiter backend error (fail-open): ${formatRedisError(err)}`);
    next();
  }
}

/**
 * Middleware: Rate limit health check endpoints.
 */
async function healthLimiterMiddleware(req, res, next) {
  try {
    // P2-3 Fix: Bypass rate limiting for internal telemetry
    if (shouldBypassRateLimit(req)) {
      console.log('[RateLimiter] Bypassing rate limit for health check:', {
        ip: req.ip,
        path: req.path,
      });
      return next();
    }

    const key = req.ip || req.connection.remoteAddress;
    const res_rl = await rateLimiterHealth.consume(key);

    res.setHeader('RateLimit-Limit', 200);
    res.setHeader('RateLimit-Remaining', res_rl.remainingPoints);
    res.setHeader('RateLimit-Reset', new Date(Date.now() + res_rl.msBeforeNext));

    next();
  } catch (err) {
    if (typeof err?.msBeforeNext === 'number') {
      return res.status(429).json({
        error: 'Health check rate limit exceeded.',
        retryAfter: Math.ceil(err.msBeforeNext / 1000),
      });
    }
    console.warn(`[RateLimiter] healthLimiter backend error (fail-open): ${formatRedisError(err)}`);
    next();
  }
}

/**
 * SEC-P2C Middleware: Rate limit biometric grab/ungrab endpoints.
 *
 * Keyed on the authenticated user's DB id (req.user.id) so a user rotating
 * IPs or proxies is still counted against the same bucket.  Falls back to IP
 * if the token was verified but the id field is absent (defensive coding).
 *
 * Limit: 10 requests per 60 seconds per user.
 * On exceeded: 429 with Retry-After header; no internal detail leaked.
 */
async function biometricLimiterMiddleware(req, res, next) {
  try {
    if (shouldBypassRateLimit(req)) {
      return next();
    }

    // Key on userId (not IP) so proxy rotation doesn't defeat the limit
    const key = req.user?.id || req.user?.uid || req.ip || req.connection?.remoteAddress || 'unknown';

    const res_rl = await rateLimiterBiometric.consume(key);

    res.setHeader('RateLimit-Limit', 10);
    res.setHeader('RateLimit-Remaining', res_rl.remainingPoints);
    res.setHeader('RateLimit-Reset', new Date(Date.now() + res_rl.msBeforeNext));

    next();
  } catch (err) {
    if (typeof err?.msBeforeNext === 'number') {
      const retryAfter = Math.ceil(err.msBeforeNext / 1000);
      res.setHeader('Retry-After', retryAfter);
      console.warn(`[RateLimiter] Biometric limit exceeded user=${req.user?.id || req.user?.uid} ip=${req.ip} retryAfter=${retryAfter}s`);
      return res.status(429).json({
        status: 'error',
        code: 429,
        error_type: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests. Please wait before retrying.',
        retryAfter,
      });
    }
    // Redis/store backend error — fail-open to avoid blocking legitimate users
    console.warn(`[RateLimiter] biometricLimiter backend error (fail-open): ${formatRedisError(err)}`);
    next();
  }
}

/**
 * Cleanup: Close Redis connection on shutdown.
 */
function closeRateLimiters() {
  if (redisClient) {
    redisClient.disconnect();
    redisClient = null;
    console.log('[RateLimiter] Redis connection closed');
  }
}

module.exports = {
  authLimiterMiddleware,
  sessionLimiterMiddleware,
  apiLimiterMiddleware,
  healthLimiterMiddleware,
  closeRateLimiters,
  initializeRateLimiters,
  formatRedisError,
  _buildRedisClientOptions,
  // BUG-043 FIX: Alias exports matching the destructuring in server.js
  authLimiter:    authLimiterMiddleware,
  apiLimiter:     apiLimiterMiddleware,
  healthLimiter:  healthLimiterMiddleware,
  sessionLimiter: sessionLimiterMiddleware,
  // SEC-P2C: Dedicated biometric grab/ungrab limiter
  biometricLimiter: biometricLimiterMiddleware,
};

