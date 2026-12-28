'use strict';

/**
 * ============================================================
 * AirIsDrop — Biometric Challenge Nonces, Lockout & Masked Telemetry
 * ============================================================
 * Security properties:
 *   - Single-use per-session challenge nonces (60s TTL, replay-blocked)
 *   - Progressive per-user lockout on consecutive biometric failures
 *   - Masked telemetry ONLY (match-band histogram, spoof blocks, avg latency)
 *     — NEVER stores or exposes raw landmarks, embeddings, or cipher keys.
 * ============================================================
 */

const crypto = require('crypto');

const CHALLENGE_TTL_MS = 60 * 1000;
const LOCKOUT_BASE_MS = 30 * 1000;
const LOCKOUT_MAX_MS = 5 * 60 * 1000;
const LOCKOUT_THRESHOLD = 5;

const _challenges = new Map(); // nonce -> { userId, sessionId, expiresAt }
const _lockouts = new Map();   // userId -> { failures, lockedUntil }

let _overrideRedisClient = null;
let _warnedMemoryFallback = false;

function _getRedisClient() {
  if (_overrideRedisClient) return _overrideRedisClient;
  if (process.env.REDIS_ENABLED !== 'true') {
    if (!_warnedMemoryFallback && process.env.NODE_ENV !== 'test') {
      _warnedMemoryFallback = true;
      console.warn('[BiometricTelemetry] REDIS_ENABLED != true — using process-local Map fallback for nonces, lockouts, and telemetry.');
    }
    return null;
  }
  try {
    const srv = require('../server');
    if (srv && srv._redisPub && srv._redisPub.status === 'ready') {
      return srv._redisPub;
    }
  } catch (_) {}
  return null;
}

function _setRedisClientForTests(client) {
  _overrideRedisClient = client || null;
}

const _telemetry = {
  totalVerifications: 0,
  spoofBlocked: 0,
  lockoutTriggered: 0,
  replayBlocked: 0,
  latencySumMs: 0,
  matchBands: {
    lt_0_70: 0,
    '0_70_to_0_85': 0,
    '0_85_to_0_95': 0,
    gte_0_95: 0,
  },
  pipelineTransitions: {
    hibernate_waits: 0,
    gesture_releases: 0,
    identity_mismatches: 0,
    expired_status_blocks: 0,
  },
};

function issueBiometricChallenge(userId, sessionId = 'global') {
  const nonce = crypto.randomBytes(16).toString('hex');
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;
  const payload = {
    userId: String(userId || ''),
    sessionId: String(sessionId || 'global'),
    expiresAt,
  };
  const redis = _getRedisClient();
  if (redis) {
    redis.set(`bio:nonce:${nonce}`, JSON.stringify(payload), 'PX', CHALLENGE_TTL_MS)
      .catch((e) => console.warn('[BiometricTelemetry] Redis nonce write failed:', e.message));
  } else {
    _challenges.set(nonce, payload);
  }
  return { nonce, expiresAt: new Date(expiresAt).toISOString(), ttlSeconds: 60 };
}

function _validateChallengeEntry(entry, userId, sessionId) {
  if (Date.now() > entry.expiresAt) {
    return { valid: false, reason: 'NONCE_EXPIRED' };
  }
  if (entry.userId !== String(userId || '')) {
    return { valid: false, reason: 'NONCE_USER_MISMATCH' };
  }
  if (entry.sessionId !== 'global' && String(sessionId || 'global') !== entry.sessionId) {
    return { valid: false, reason: 'NONCE_SESSION_MISMATCH' };
  }
  return { valid: true };
}

function consumeBiometricChallenge(nonce, userId, sessionId = 'global') {
  if (!nonce || typeof nonce !== 'string') {
    return { valid: false, reason: 'MISSING_NONCE' };
  }
  const entry = _challenges.get(nonce);
  if (!entry) {
    _telemetry.replayBlocked += 1;
    return { valid: false, reason: 'NONCE_NOT_FOUND_OR_REPLAYED' };
  }
  _challenges.delete(nonce); // single-use
  const redis = _getRedisClient();
  if (redis) {
    redis.del(`bio:nonce:${nonce}`).catch(() => {});
  }
  return _validateChallengeEntry(entry, userId, sessionId);
}

async function consumeBiometricChallengeAsync(nonce, userId, sessionId = 'global') {
  if (!nonce || typeof nonce !== 'string') {
    return { valid: false, reason: 'MISSING_NONCE' };
  }
  const redis = _getRedisClient();
  if (redis) {
    try {
      const key = `bio:nonce:${nonce}`;
      const usedKey = `bio:nonce:uses:${nonce}`;
      // Atomic single-use claim via Redis INCR (distributed replay/race defense)
      const useCount = await redis.incr(usedKey);
      if (useCount === 1 && typeof redis.pexpire === 'function') {
        await redis.pexpire(usedKey, CHALLENGE_TTL_MS);
      }
      if (useCount !== 1) {
        _telemetry.replayBlocked += 1;
        return { valid: false, reason: 'NONCE_NOT_FOUND_OR_REPLAYED' };
      }
      const raw = await redis.get(key);
      if (raw) {
        await redis.del(key);
        const entry = JSON.parse(raw);
        return _validateChallengeEntry(entry, userId, sessionId);
      }
    } catch (e) {
      console.warn('[BiometricTelemetry] Redis nonce read failed:', e.message);
    }
  }
  const local = _challenges.get(nonce);
  if (local) {
    return consumeBiometricChallenge(nonce, userId, sessionId);
  }
  _telemetry.replayBlocked += 1;
  return { valid: false, reason: 'NONCE_NOT_FOUND_OR_REPLAYED' };
}

function checkBiometricLockout(userId) {
  const key = String(userId || '');
  const state = _lockouts.get(key);
  if (!state || !state.lockedUntil) return { locked: false, retryAfterSeconds: 0 };
  const remainingMs = state.lockedUntil - Date.now();
  if (remainingMs <= 0) {
    return { locked: false, retryAfterSeconds: 0 };
  }
  return { locked: true, retryAfterSeconds: Math.ceil(remainingMs / 1000) };
}

async function checkBiometricLockoutAsync(userId) {
  const local = checkBiometricLockout(userId);
  if (local.locked) return local;
  const redis = _getRedisClient();
  if (!redis) return local;
  try {
    const raw = await redis.get(`bio:lock:${String(userId || '')}`);
    if (!raw) return { locked: false, retryAfterSeconds: 0 };
    const state = JSON.parse(raw);
    const remainingMs = (state.lockedUntil || 0) - Date.now();
    if (remainingMs <= 0) return { locked: false, retryAfterSeconds: 0 };
    _lockouts.set(String(userId || ''), state);
    return { locked: true, retryAfterSeconds: Math.ceil(remainingMs / 1000) };
  } catch (e) {
    console.warn('[BiometricTelemetry] Redis lockout read failed:', e.message);
    return local;
  }
}

function recordBiometricAttempt(userId, success, similarity = 0, latencyMs = 0, isSpoof = false) {
  const key = String(userId || '');
  _telemetry.totalVerifications += 1;
  if (Number.isFinite(latencyMs) && latencyMs >= 0) {
    _telemetry.latencySumMs += latencyMs;
  }
  if (isSpoof) {
    _telemetry.spoofBlocked += 1;
  }
  if (Number.isFinite(similarity)) {
    if (similarity < 0.70) _telemetry.matchBands.lt_0_70 += 1;
    else if (similarity < 0.85) _telemetry.matchBands['0_70_to_0_85'] += 1;
    else if (similarity < 0.95) _telemetry.matchBands['0_85_to_0_95'] += 1;
    else _telemetry.matchBands.gte_0_95 += 1;
  }

  if (success) {
    _lockouts.delete(key);
    const redis = _getRedisClient();
    if (redis) redis.del(`bio:lock:${key}`).catch(() => {});
    return { locked: false, failures: 0 };
  }

  const prev = _lockouts.get(key) || { failures: 0, lockedUntil: 0 };
  const failures = prev.failures + 1;
  let lockedUntil = 0;
  let duration = LOCKOUT_BASE_MS;
  if (failures >= LOCKOUT_THRESHOLD) {
    const exponent = Math.min(4, failures - LOCKOUT_THRESHOLD);
    duration = Math.min(LOCKOUT_MAX_MS, LOCKOUT_BASE_MS * Math.pow(2, exponent));
    lockedUntil = Date.now() + duration;
    _telemetry.lockoutTriggered += 1;
  }
  const nextState = { failures, lockedUntil };
  _lockouts.set(key, nextState);
  const redis = _getRedisClient();
  if (redis) {
    redis.set(`bio:lock:${key}`, JSON.stringify(nextState), 'PX', Math.max(duration, LOCKOUT_BASE_MS)).catch(() => {});
  }
  return { locked: lockedUntil > 0, failures, lockedUntil };
}

const PIPELINE_EVENT_MAP = {
  hibernate_wait: 'hibernate_waits',
  gesture_release: 'gesture_releases',
  identity_mismatch: 'identity_mismatches',
  expired_status_block: 'expired_status_blocks',
};

function recordPipelineEvent(eventType) {
  const key = PIPELINE_EVENT_MAP[String(eventType || '')];
  if (!key) return false;
  _telemetry.pipelineTransitions[key] += 1;
  return true;
}

function getBiometricSummary() {
  const avgLatencyMs = _telemetry.totalVerifications > 0
    ? Math.round(_telemetry.latencySumMs / _telemetry.totalVerifications)
    : 0;
  return {
    totalVerifications: _telemetry.totalVerifications,
    spoofBlocked: _telemetry.spoofBlocked,
    lockoutTriggered: _telemetry.lockoutTriggered,
    replayBlocked: _telemetry.replayBlocked,
    avgLatencyMs,
    matchBands: { ..._telemetry.matchBands },
    pipelineTransitions: { ..._telemetry.pipelineTransitions },
  };
}

function _resetForTests() {
  _challenges.clear();
  _lockouts.clear();
  _overrideRedisClient = null;
  _telemetry.totalVerifications = 0;
  _telemetry.spoofBlocked = 0;
  _telemetry.lockoutTriggered = 0;
  _telemetry.replayBlocked = 0;
  _telemetry.latencySumMs = 0;
  _telemetry.matchBands.lt_0_70 = 0;
  _telemetry.matchBands['0_70_to_0_85'] = 0;
  _telemetry.matchBands['0_85_to_0_95'] = 0;
  _telemetry.matchBands.gte_0_95 = 0;
  _telemetry.pipelineTransitions.hibernate_waits = 0;
  _telemetry.pipelineTransitions.gesture_releases = 0;
  _telemetry.pipelineTransitions.identity_mismatches = 0;
  _telemetry.pipelineTransitions.expired_status_blocks = 0;
}

module.exports = {
  issueBiometricChallenge,
  consumeBiometricChallenge,
  consumeBiometricChallengeAsync,
  checkBiometricLockout,
  checkBiometricLockoutAsync,
  recordBiometricAttempt,
  recordPipelineEvent,
  getBiometricSummary,
  _setRedisClientForTests,
  _resetForTests,
};
