'use strict';

/**
 * ============================================================
 * AirIsDrop — sessionStore.js
 * Phase 2 HA: Redis Sentinel & Ephemeral Session Store
 * ============================================================
 *
 * Features:
 * - Sentinel support: automatic failover to replica on master failure
 * - Standalone fallback: if no Sentinel configured, use direct Redis connection
 * - Graceful degradation: on complete Redis failure, session ops no-op
 * - MySQL fallback: caller (p2pRoutes.js) detects Redis unavailability
 *
 * Configuration:
 * - Sentinel mode: REDIS_SENTINELS="host1:port1,host2:port2,host3:port3"
 *                  REDIS_MASTER_NAME="mymaster" (default)
 * - Standalone mode: REDIS_HOST, REDIS_PORT, REDIS_PASSWORD (Phase 1 config)
 * ============================================================
 */

const Redis = require('ioredis');

const SESSION_TTL_SECONDS = parseInt(process.env.REDIS_SESSION_TTL, 10) || 600;
const REDIS_KEY_PREFIX    = 'p2p:session:';

// ── Redis Client Initialization ────────────────────────────────────────────

let _redis   = null;
let _healthy = false;

function _parseRedisUrl(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return {
      host: parsed.hostname,
      port: parseInt(parsed.port || '6379', 10),
      password: parsed.password,
      db: parseInt((parsed.pathname || '/0').slice(1), 10) || 0,
    };
  } catch {
    return null;
  }
}

function _parseSentinels(sentinelString) {
  if (!sentinelString) return null;
  try {
    return sentinelString.split(',').map(s => {
      const [host, port] = s.trim().split(':');
      return { host, port: parseInt(port, 10) };
    });
  } catch {
    return null;
  }
}

function _getClient() {
  if (_redis) return _redis;

  const sentinelString = process.env.REDIS_SENTINELS || null;
  const masterName = process.env.REDIS_MASTER_NAME || 'mymaster';
  const redisUrl = process.env.REDIS_URL || null;

  const commonOpts = {
    password:       process.env.REDIS_PASSWORD || undefined,
    db:             parseInt(process.env.REDIS_DB || process.env.REDIS_DB_SESSIONS || '0', 10),
    connectTimeout: 2000,
    commandTimeout: 1500,
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: true,
  };

  // ── Mode 1: Sentinel-based High Availability ────────────────────────────
  if (sentinelString) {
    const sentinels = _parseSentinels(sentinelString);
    if (sentinels && sentinels.length > 0) {
      console.log(`[SessionStore] Initializing Redis Sentinel mode (${sentinels.length} sentinels, master: ${masterName})`);
      _redis = new Redis({
        ...commonOpts,
        sentinels,
        name: masterName,
        retryStrategy: (times) => {
          if (times > 3) return null;
          return Math.min(times * 500, 2000);
        },
      });
    }
  }

  // ── Mode 2: Standalone Redis (Phase 1 config) ────────────────────────────
  if (!_redis) {
    const urlParsed = _parseRedisUrl(redisUrl);
    const host = urlParsed?.host || process.env.REDIS_HOST || '127.0.0.1';
    const port = urlParsed?.port || parseInt(process.env.REDIS_PORT || '6379', 10);

    console.log(`[SessionStore] Initializing Redis Standalone mode (${host}:${port})`);
    _redis = new Redis({
      ...commonOpts,
      host,
      port,
      retryStrategy: (times) => {
        if (times > 3) return null;
        return Math.min(times * 300, 1000);
      },
    });
  }

  // ── Event Handlers ────────────────────────────────────────────────────────
  _redis.on('connect', () => {
    _healthy = true;
    console.log('[SessionStore] Redis connected');
  });

  _redis.on('ready', () => {
    _healthy = true;
    console.log('[SessionStore] Redis ready');
  });

  _redis.on('error', (err) => {
    _healthy = false;
    console.warn('[SessionStore] Redis error (falling back to MySQL-only mode):', err.message);
  });

  _redis.on('close', () => {
    _healthy = false;
    console.warn('[SessionStore] Redis connection closed');
  });

  return _redis;
}

/** Returns true if Redis is reachable */
async function isRedisAvailable() {
  try {
    const client = _getClient();
    await client.ping();
    return true;
  } catch {
    return false;
  }
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Store a P2P session including its encryption_key in Redis.
 * The key auto-expires after SESSION_TTL_SECONDS.
 *
 * @param {string} sessionId
 * @param {object} metadata  — { sender_uid, encryption_key, file_metadata, ... }
 * @param {number} [ttlSeconds] — override default TTL
 * @returns {Promise<boolean>} true on success, false if Redis unavailable
 */
async function storeEphemeralSession(sessionId, metadata, ttlSeconds) {
  const ttl    = ttlSeconds || SESSION_TTL_SECONDS;
  const key    = REDIS_KEY_PREFIX + sessionId;
  const payload = JSON.stringify({
    session_id:      sessionId,
    sender_uid:      metadata.sender_uid      || null,
    encryption_key:  metadata.encryption_key  || null,
    file_metadata:   metadata.file_metadata   || null,
    signal_type:     metadata.signal_type     || 'ULTRASONIC_FSK',
    created_at:      new Date().toISOString(),
    expires_at:      new Date(Date.now() + ttl * 1000).toISOString(),
  });

  try {
    const client = _getClient();
    await client.set(key, payload, 'EX', ttl);
    console.log(`[SessionStore] Stored session ${sessionId} in Redis (TTL: ${ttl}s)`);
    return true;
  } catch (err) {
    console.warn(`[SessionStore] Failed to write session ${sessionId} to Redis:`, err.message);
    return false;
  }
}

/**
 * Retrieve a session from Redis by session ID.
 *
 * @param {string} sessionId
 * @returns {Promise<object|null>}  parsed metadata or null if not found / expired
 */
async function getEphemeralSession(sessionId) {
  const key = REDIS_KEY_PREFIX + sessionId;
  try {
    const client = _getClient();
    const raw    = await client.get(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (err) {
    console.warn(`[SessionStore] Failed to read session ${sessionId} from Redis:`, err.message);
    return null;
  }
}

/**
 * Delete a session key immediately (e.g., on transfer complete / fail).
 *
 * @param {string} sessionId
 * @returns {Promise<boolean>}
 */
async function removeSession(sessionId) {
  const key = REDIS_KEY_PREFIX + sessionId;
  try {
    const client = _getClient();
    await client.del(key);
    console.log(`[SessionStore] Removed session ${sessionId} from Redis`);
    return true;
  } catch (err) {
    console.warn(`[SessionStore] Failed to remove session ${sessionId} from Redis:`, err.message);
    return false;
  }
}

/**
 * Update just the encryption_key for an existing session.
 * Preserves remaining TTL (re-fetches and rewrites with GET+SET).
 *
 * @param {string} sessionId
 * @param {string} encryptionKey
 * @returns {Promise<boolean>}
 */
async function updateEncryptionKey(sessionId, encryptionKey) {
  try {
    const existing = await getEphemeralSession(sessionId);
    if (!existing) return false;
    const client = _getClient();
    const ttl    = await client.ttl(REDIS_KEY_PREFIX + sessionId);
    existing.encryption_key = encryptionKey;
    await client.set(
      REDIS_KEY_PREFIX + sessionId,
      JSON.stringify(existing),
      'EX',
      ttl > 0 ? ttl : SESSION_TTL_SECONDS
    );
    return true;
  } catch (err) {
    console.warn(`[SessionStore] Failed to update key for ${sessionId}:`, err.message);
    return false;
  }
}

/**
 * Gracefully shut down the Redis connection (call on process exit).
 */
async function closeConnection() {
  if (_redis) {
    try { await _redis.quit(); } catch { /* silent */ }
    _redis   = null;
    _healthy = false;
  }
}

// ── Graceful shutdown hook ────────────────────────────────────────────────
process.once('SIGTERM', closeConnection);
process.once('SIGINT',  closeConnection);

module.exports = {
  storeEphemeralSession,
  getEphemeralSession,
  removeSession,
  updateEncryptionKey,
  isRedisAvailable,
  closeConnection,
  get isHealthy() { return _healthy; },
  SESSION_TTL_SECONDS,
};
