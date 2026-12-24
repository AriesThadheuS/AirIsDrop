'use strict';

/**
 * AirIsDrop — Scope 3: Trusted-Sender Memory & Received Transfer Metadata Store
 * Scoped per receiver user (uid/id/email) in localStorage.
 * Stores ONLY non-secret metadata (senderId, senderName, fileName, fileSizeBytes, status, timestamp).
 * NEVER stores passwords, tokens, biometric_cipher_key, or plaintext #dek=.
 */
(function (global) {
  const TRUST_PREFIX = 'airisdrop_trusted_senders_v1:';
  const HISTORY_PREFIX = 'airisdrop_rx_history_v1:';

  function _userScope() {
    try {
      const raw = sessionStorage.getItem('airisdrop_user') || localStorage.getItem('airisdrop_user') || '{}';
      const u = JSON.parse(raw);
      return String(u.uid || u.id || u.email || 'anon').toLowerCase();
    } catch (_) {
      return 'anon';
    }
  }

  function _readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function _writeJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch (_) {
      return false;
    }
  }

  function getTrustedSenders() {
    return _readJson(TRUST_PREFIX + _userScope(), {});
  }

  function isTrustedSender(senderId) {
    if (!senderId) return false;
    const map = getTrustedSenders();
    return Boolean(map[String(senderId)]);
  }

  function trustSender(senderId, senderName) {
    if (!senderId) return false;
    const map = getTrustedSenders();
    map[String(senderId)] = {
      senderId: String(senderId),
      senderName: String(senderName || senderId),
      trustedAt: new Date().toISOString(),
    };
    return _writeJson(TRUST_PREFIX + _userScope(), map);
  }

  function revokeTrustedSender(senderId) {
    if (!senderId) return false;
    const map = getTrustedSenders();
    delete map[String(senderId)];
    return _writeJson(TRUST_PREFIX + _userScope(), map);
  }

  function recordReceivedTransfer(meta) {
    if (!meta || !meta.sessionId) return [];
    const key = HISTORY_PREFIX + _userScope();
    const list = _readJson(key, []);
    const sanitized = {
      sessionId: String(meta.sessionId),
      senderId: String(meta.senderId || 'unknown'),
      senderName: String(meta.senderName || meta.senderId || 'Sender'),
      fileName: String(meta.fileName || 'payload'),
      fileSizeBytes: Number(meta.fileSizeBytes || 0),
      status: String(meta.status || 'VERIFIED'),
      receivedAt: meta.receivedAt || new Date().toISOString(),
    };
    const filtered = list.filter((x) => x.sessionId !== sanitized.sessionId);
    filtered.unshift(sanitized);
    const trimmed = filtered.slice(0, 50);
    _writeJson(key, trimmed);
    return trimmed;
  }

  function getReceivedHistory() {
    return _readJson(HISTORY_PREFIX + _userScope(), []);
  }

  global.AirIsDropTrustStore = {
    getTrustedSenders,
    isTrustedSender,
    trustSender,
    revokeTrustedSender,
    recordReceivedTransfer,
    getReceivedHistory,
  };
})(typeof window !== 'undefined' ? window : globalThis);
