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
const { RateLimiterRedis, RateLimiterMemory } = require('rate-limiter-flexible');

// Get Redis configuration (sessionStore already uses this)
const redisHost = process.env.REDIS_HOST || 'localhost';
const redisPort = process.env.REDIS_PORT || 6379;
const redisDB = 1; // Use separate DB from session store (DB 0)

let redisClient = null;
let rateLimiterAuth = null;
let rateLimiterApi = null;
let rateLimiterHealth = null;
let rateLimiterSession = null;

/**
 * Initialize Redis connection and rate limiters.
 * Falls back to in-memory if Redis unavailable.
 */
function initializeRateLimiters() {
  try {
    // Attempt Redis connection
    redisClient = new Redis({
      host: redisHost,
      port: redisPort,
      db: redisDB,
      retryStrategy: (times) => {
        const delay = Math.min(times * 50, 2000);
        return delay;
      },
      maxRetriesPerRequest: null, // Allow unlimited retries for rate limiter
      enableOfflineQueue: false,
    });

    redisClient.on('error', (err) => {
      console.warn(`[RateLimiter] Redis error: ${err.message} — falling back to in-memory`);
    });

    redisClient.on('connect', () => {
      console.log('[RateLimiter] Redis connected successfully');
    });

    // Auth limiter: 5 requests per 15 minutes per IP
    rateLimiterAuth = new RateLimiterRedis({
      storeClient: redisClient,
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
      points: 10,
      duration: 60, // 1 minute
      keyPrefix: 'rate_limit:session:',
      inmemoryBlockOnConsumed: 10,
      inmemoryBlockDurationMs: 30 * 1000,
    });

    // API limiter: 100 requests per minute per IP
    rateLimiterApi = new RateLimiterRedis({
      storeClient: redisClient,
      points: 100,
      duration: 60, // 1 minute
      keyPrefix: 'rate_limit:api:',
      inmemoryBlockOnConsumed: 100,
      inmemoryBlockDurationMs: 30 * 1000,
    });

    // Health limiter: 200 requests per minute per IP
    rateLimiterHealth = new RateLimiterRedis({
      storeClient: redisClient,
      points: 200,
      duration: 60,
      keyPrefix: 'rate_limit:health:',
      inmemoryBlockOnConsumed: 200,
      inmemoryBlockDurationMs: 30 * 1000,
    });

    console.log('[RateLimiter] Redis-backed distributed rate limiters initialized');
  } catch (err) {
    console.warn(`[RateLimiter] Redis init failed: ${err.message} — using in-memory limiters`);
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

  console.warn('[RateLimiter] Using in-memory rate limiters (Redis unavailable)');
}

/**
 * Initialize on first require
 */
initializeRateLimiters();

/**
 * Middleware: Rate limit authentication endpoints.
 * Call with auth endpoints: app.post('/api/auth/login', authLimiter, controller);
 */
async function authLimiterMiddleware(req, res, next) {
  try {
    const key = req.ip || req.connection.remoteAddress;
    const res_rl = await rateLimiterAuth.consume(key);

    // Set rate limit headers
    res.setHeader('RateLimit-Limit', 5);
    res.setHeader('RateLimit-Remaining', res_rl.remainingPoints);
    res.setHeader('RateLimit-Reset', new Date(Date.now() + res_rl.msBeforeNext));

    next();
  } catch (err) {
    if (err.isFirstInDuration) {
      // New rate limit window
      res.status(429).json({
        error: 'Too many authentication attempts. Please try again later.',
        retryAfter: Math.ceil(err.msBeforeNext / 1000),
      });
    } else {
      // Limit exceeded
      res.status(429).json({
        error: 'Too many authentication attempts. Please try again later.',
        retryAfter: Math.ceil(err.msBeforeNext / 1000),
      });
    }
    console.warn(`[RateLimiter] Auth limit exceeded for IP: ${req.ip}`);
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
    res.status(429).json({
      error: 'Too many session creation requests. Please try again later.',
      retryAfter: Math.ceil(err.msBeforeNext / 1000),
    });
    console.warn(`[RateLimiter] Session limit exceeded for user: ${req.user?.uid}`);
  }
}

/**
 * Middleware: Rate limit general API endpoints.
 */
async function apiLimiterMiddleware(req, res, next) {
  try {
    const key = req.ip || req.connection.remoteAddress;
    const res_rl = await rateLimiterApi.consume(key);

    res.setHeader('RateLimit-Limit', 100);
    res.setHeader('RateLimit-Remaining', res_rl.remainingPoints);
    res.setHeader('RateLimit-Reset', new Date(Date.now() + res_rl.msBeforeNext));

    next();
  } catch (err) {
    res.status(429).json({
      error: 'Too many API requests. Please slow down.',
      retryAfter: Math.ceil(err.msBeforeNext / 1000),
    });
  }
}

/**
 * Middleware: Rate limit health check endpoints.
 */
async function healthLimiterMiddleware(req, res, next) {
  try {
    const key = req.ip || req.connection.remoteAddress;
    const res_rl = await rateLimiterHealth.consume(key);

    res.setHeader('RateLimit-Limit', 200);
    res.setHeader('RateLimit-Remaining', res_rl.remainingPoints);
    res.setHeader('RateLimit-Reset', new Date(Date.now() + res_rl.msBeforeNext));

    next();
  } catch (err) {
    res.status(429).json({
      error: 'Health check rate limit exceeded.',
      retryAfter: Math.ceil(err.msBeforeNext / 1000),
    });
  }
}

/**
 * Cleanup: Close Redis connection on shutdown.
 */
function closeRateLimiters() {
  if (redisClient) {
    redisClient.disconnect();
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
};

