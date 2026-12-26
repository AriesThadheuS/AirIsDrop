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
  _challenges.set(nonce, {
    userId: String(userId || ''),
    sessionId: String(sessionId || 'global'),
    expiresAt,
  });
  return { nonce, expiresAt: new Date(expiresAt).toISOString(), ttlSeconds: 60 };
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
    return { locked: false, failures: 0 };
  }

  const prev = _lockouts.get(key) || { failures: 0, lockedUntil: 0 };
  const failures = prev.failures + 1;
  let lockedUntil = 0;
  if (failures >= LOCKOUT_THRESHOLD) {
    const exponent = Math.min(4, failures - LOCKOUT_THRESHOLD);
    const duration = Math.min(LOCKOUT_MAX_MS, LOCKOUT_BASE_MS * Math.pow(2, exponent));
    lockedUntil = Date.now() + duration;
    _telemetry.lockoutTriggered += 1;
  }
  _lockouts.set(key, { failures, lockedUntil });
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
  checkBiometricLockout,
  recordBiometricAttempt,
  recordPipelineEvent,
  getBiometricSummary,
  _resetForTests,
};
