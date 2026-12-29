'use strict';

/**
 * ============================================================
 * AirIsDrop — Unified Redis / Valkey Client Helper
 * ============================================================
 * Centralizes REDIS_ENABLED checks, rediss:// TLS options,
 * AggregateError-safe error formatting, and client creation
 * for both ioredis and node-redis (redis) consumers.
 *
 * Never logs connection URLs, passwords, or TLS secrets.
 * ============================================================
 */

/**
 * Format Redis/Valkey errors safely (handles Node 20+ AggregateError where err.message is "").
 * Never includes connection strings, URLs, or credentials.
 */
function formatRedisError(err) {
  if (!err) return 'UNKNOWN_REDIS_ERROR';
  if (typeof err === 'string') return err.trim() || 'UNKNOWN_REDIS_ERROR';
  const nested = Array.isArray(err.errors) && err.errors.length > 0 ? err.errors[0] : null;
  const code = err.code || nested?.code || '';
  const msg = (err.message && String(err.message).trim()) || (nested?.message && String(nested.message).trim()) || '';
  const name = err.name || 'RedisError';
  if (code && msg && !msg.includes(code)) return `${code}: ${msg}`;
  return code || msg || name || String(err);
}

/**
 * Determine whether Redis should be used in the current environment.
 */
function isRedisEnabled(env = process.env) {
  if (String(env.REDIS_ENABLED || '').trim().toLowerCase() === 'false') {
    return false;
  }
  const redisUrl = String(env.REDIS_URL || '').trim();
  const redisHost = String(env.REDIS_HOST || '').trim();
  const hasTarget = Boolean(redisUrl || redisHost);
  if ((env.NODE_ENV === 'production' || env.NODE_ENV === 'test') && !hasTarget) {
    return false;
  }
  return true;
}

/**
 * Build ioredis connection options with rediss:// TLS support.
 */
function buildIoRedisOptions(redisUrl = '', overrides = {}, env = process.env) {
  const url = String(redisUrl || '').trim();
  const baseOpts = {
    retryStrategy: (times) => Math.min(times * 200, 5000),
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    connectTimeout: 5000,
    ...overrides,
  };
  if (url.startsWith('rediss://')) {
    baseOpts.tls = {
      rejectUnauthorized: env.REDIS_TLS_REJECT_UNAUTHORIZED !== 'false',
      ...(overrides.tls || {}),
    };
  }
  return baseOpts;
}

/**
 * Create an ioredis client using REDIS_URL (preferred) or REDIS_HOST/REDIS_PORT.
 * Returns null when Redis is disabled or unconfigured in prod/test.
 */
function createIoRedisClient(overrides = {}, env = process.env) {
  if (!isRedisEnabled(env)) {
    return null;
  }
  const Redis = require('ioredis');
  const redisUrl = String(env.REDIS_URL || '').trim();
  const opts = buildIoRedisOptions(redisUrl, overrides, env);
  if (redisUrl) {
    return new Redis(redisUrl, opts);
  }
  return new Redis({
    ...opts,
    host: String(env.REDIS_HOST || 'localhost').trim(),
    port: parseInt(env.REDIS_PORT || '6379', 10) || 6379,
    ...(overrides.db !== undefined ? { db: overrides.db } : {}),
  });
}

/**
 * Build node-redis (redis@4+/6+) createClient options with rediss:// TLS support.
 */
function buildNodeRedisOptions(overrides = {}, env = process.env) {
  const redisUrl = String(env.REDIS_URL || '').trim();
  const host = String(env.REDIS_HOST || '127.0.0.1').trim();
  const port = parseInt(env.REDIS_PORT || '6379', 10) || 6379;
  const fallbackUrl = `redis://${host}:${port}`;
  const url = redisUrl || fallbackUrl;
  const isTls = url.startsWith('rediss://');

  return {
    url,
    socket: {
      connectTimeout: 5000,
      ...(isTls ? { tls: true, rejectUnauthorized: env.REDIS_TLS_REJECT_UNAUTHORIZED !== 'false' } : {}),
      ...(overrides.socket || {}),
    },
    ...(overrides.database !== undefined ? { database: overrides.database } : {}),
  };
}

module.exports = {
  formatRedisError,
  isRedisEnabled,
  buildIoRedisOptions,
  createIoRedisClient,
  buildNodeRedisOptions,
};
