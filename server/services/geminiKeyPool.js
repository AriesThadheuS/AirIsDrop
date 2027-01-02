'use strict';

/**
 * ============================================================
 * AirIsDrop — Multi-Key Gemini API Pool & 24h Refill Rotator
 * ============================================================
 * Security & Reliability Guarantees:
 *   - Supports 5-10 keys via GEMINI_API_KEYS, GEMINI_API_KEY_1..10,
 *     or runtime admin slot assignment.
 *   - Keys are encrypted at rest in memory (AES-256-GCM) and NEVER
 *     returned in plaintext in status/audit responses or logs.
 *   - Never permanently disables a key: quota/429 transitions a slot
 *     to COOLDOWN_24H (`cooldownUntil = now + GEMINI_REFILL_MS`),
 *     rotates to the next ACTIVE slot, and auto-recovers to ACTIVE
 *     after the 24h refill window elapses.
 * ============================================================
 */

const crypto = require('crypto');
const pool = require('../config/mysql');

const DEFAULT_REFILL_MS = 24 * 60 * 60 * 1000;
const MIN_SLOTS = 5;
const MAX_SLOTS = 10;

// Ephemeral fallback key used ONLY when no env vault/JWT secret is set (dev/test)
const _ephemeralFallback = crypto.randomBytes(32).toString('hex');

function _resolveVaultEnv() {
  const candidates = [
    { key: 'GEMINI_KEY_VAULT_SECRET', val: _cleanEnvValue(process.env.GEMINI_KEY_VAULT_SECRET || '') },
    { key: 'ADMIN_VAULT_KEY', val: _cleanEnvValue(process.env.ADMIN_VAULT_KEY || '') },
    { key: 'GEMINI_VAULT_KEY', val: _cleanEnvValue(process.env.GEMINI_VAULT_KEY || '') },
  ];
  for (const c of candidates) {
    if (c.val) return { configured: true, source: c.key, raw: c.val };
  }
  const devJwt = process.env.NODE_ENV !== 'production' ? _cleanEnvValue(process.env.JWT_SECRET || '') : '';
  if (devJwt) return { configured: false, source: 'dev-jwt-fallback', raw: devJwt };
  return { configured: false, source: 'ephemeral-ram', raw: '' };
}

function _getVaultSecretRaw() {
  return _resolveVaultEnv().raw;
}

function isVaultKeyConfigured() {
  return _resolveVaultEnv().configured;
}

function getVaultDiagnostics() {
  const info = _resolveVaultEnv();
  const fp = info.raw ? crypto.createHash('sha256').update(String(info.raw)).digest('hex').slice(0, 8) : null;
  let vaultStatus = 'READY';
  if (!info.configured) {
    vaultStatus = 'MISSING_SECRET';
  } else if (_state.dbAvailable === false) {
    vaultStatus = 'DB_UNAVAILABLE';
  } else if ((_state.unsealFailures || 0) > 0) {
    vaultStatus = 'DEGRADED';
  }
  return {
    vaultKeyConfigured: info.configured,
    vaultKeySource: info.source,
    vaultKeyFingerprint: fp,
    vaultStatus,
  };
}

function _getSealKey() {
  const raw = _getVaultSecretRaw() || _ephemeralFallback;
  return crypto.createHash('sha256').update(String(raw)).digest();
}

function _sealSecret(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', _getSealKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv, enc, tag };
}

function _unsealSecret(sealed) {
  if (!sealed || !sealed.iv || !sealed.enc || !sealed.tag) return '';
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', _getSealKey(), sealed.iv);
    decipher.setAuthTag(sealed.tag);
    return Buffer.concat([decipher.update(sealed.enc), decipher.final()]).toString('utf8');
  } catch (_) {
    return '';
  }
}

function _fingerprintKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);
}

function _maskKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'unassigned';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function _getRefillMs() {
  const parsed = Number(process.env.GEMINI_REFILL_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_REFILL_MS;
}

const _state = {
  slotCount: MIN_SLOTS,
  activeIndex: 0,
  slots: [],
  hydratedFromDb: false,
  dbAvailable: null,
  persistedSlotIndices: new Set(),
  persistedCount: 0,
  storageMode: 'memory-ephemeral',
};

function _detectKeyProvider(rawKey, explicitProvider = null) {
  const exp = String(explicitProvider || '').trim().toLowerCase();
  if (exp === 'groq' || exp === 'gemini') return exp;
  const k = String(rawKey || '').trim();
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('AIza')) return 'gemini';
  return 'gemini';
}

function _providerLabel(provider) {
  return provider === 'groq' ? 'Groq (OpenAI-Compat)' : 'Gemini (Google AI)';
}

function _makeEmptySlot(idx) {
  return {
    slotIndex: idx,
    label: `Account Slot ${idx + 1}`,
    sealedKey: null,
    keyMask: 'unassigned',
    fingerprint: null,
    provider: 'gemini',
    source: 'unassigned',
    state: 'ACTIVE', // ACTIVE | COOLDOWN_24H
    cooldownUntil: null,
    requestsCount: 0,
    lastErrorCode: null,
    verifiedAt: null,
    updatedAt: null,
  };
}

function _ensureSlotCount(count) {
  const target = Math.max(MIN_SLOTS, Math.min(MAX_SLOTS, Number(count) || MIN_SLOTS));
  _state.slotCount = target;
  while (_state.slots.length < target) {
    _state.slots.push(_makeEmptySlot(_state.slots.length));
  }
  if (_state.slots.length > target) {
    _state.slots.length = target;
  }
  if (_state.activeIndex >= _state.slotCount) {
    _state.activeIndex = 0;
  }
}

function _cleanEnvValue(val) {
  if (typeof val !== 'string') return '';
  let s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function _loadEnvKeys() {
  const keys = [];
  const csv = _cleanEnvValue(process.env.GEMINI_API_KEYS || '');
  if (csv) {
    try {
      const parsed = csv.startsWith('[') ? JSON.parse(csv) : csv.split(',');
      if (Array.isArray(parsed)) {
        parsed.map((k) => _cleanEnvValue(String(k || ''))).filter(Boolean).forEach((k) => keys.push(k));
      }
    } catch (_) {
      csv.split(',').map((k) => _cleanEnvValue(k)).filter(Boolean).forEach((k) => keys.push(k));
    }
  }
  for (let i = 1; i <= MAX_SLOTS; i++) {
    const k = _cleanEnvValue(process.env[`GEMINI_API_KEY_${i}`] || '');
    if (k && !keys.includes(k)) keys.push(k);
  }
  const initialCount = Math.max(MIN_SLOTS, Math.min(MAX_SLOTS, keys.length || MIN_SLOTS));
  _state.slots = [];
  _ensureSlotCount(initialCount);
  keys.slice(0, MAX_SLOTS).forEach((raw, idx) => {
    _state.slots[idx].sealedKey = _sealSecret(raw);
    _state.slots[idx].keyMask = _maskKey(raw);
    _state.slots[idx].fingerprint = _fingerprintKey(raw);
    _state.slots[idx].source = 'env';
    _state.slots[idx].updatedAt = new Date().toISOString();
  });
  _state.unsealFailures = 0;
  _state.storageMode = keys.length > 0 ? 'env-only' : 'memory-ephemeral';
}

_loadEnvKeys();

async function _ensureVaultTable() {
  // PHASE 2 FIX: Skip schema creation for PostgreSQL (uses different syntax)
  if (process.env.USE_POSTGRES === 'true' || (process.env.DATABASE_URL || '').trim().startsWith('postgres')) {
    return;
  }
  
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS gemini_key_pool_slots (
      slot_index INT PRIMARY KEY,
      label VARCHAR(100) NOT NULL,
      key_mask VARCHAR(32) NOT NULL,
      fingerprint VARCHAR(16) NULL,
      ciphertext TEXT NOT NULL,
      iv VARCHAR(32) NOT NULL,
      auth_tag VARCHAR(32) NOT NULL,
      state VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
      cooldown_until BIGINT NULL,
      requests_count INT NOT NULL DEFAULT 0,
      last_error_code VARCHAR(48) NULL,
      source VARCHAR(24) NOT NULL DEFAULT 'mysql-vault',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci
  `);
}

async function _persistSlotToVault(slot) {
  if (process.env.NODE_ENV === 'production' && !isVaultKeyConfigured()) {
    throw new Error('GEMINI_KEY_VAULT_SECRET_MISSING');
  }
  await _ensureVaultTable();
  if (!slot.sealedKey) {
    await pool.execute(`DELETE FROM gemini_key_pool_slots WHERE slot_index = ?`, [slot.slotIndex]);
    return;
  }
  await pool.execute(
    `INSERT INTO gemini_key_pool_slots
       (slot_index, label, key_mask, fingerprint, ciphertext, iv, auth_tag, state, cooldown_until, requests_count, last_error_code, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       label = VALUES(label),
       key_mask = VALUES(key_mask),
       fingerprint = VALUES(fingerprint),
       ciphertext = VALUES(ciphertext),
       iv = VALUES(iv),
       auth_tag = VALUES(auth_tag),
       state = VALUES(state),
       cooldown_until = VALUES(cooldown_until),
       requests_count = VALUES(requests_count),
       last_error_code = VALUES(last_error_code),
       source = VALUES(source),
       updated_at = NOW()`,
    [
      slot.slotIndex,
      slot.label,
      slot.keyMask,
      slot.fingerprint || null,
      slot.sealedKey.enc.toString('base64'),
      slot.sealedKey.iv.toString('base64'),
      slot.sealedKey.tag.toString('base64'),
      slot.state,
      slot.cooldownUntil || null,
      slot.requestsCount || 0,
      slot.lastErrorCode || null,
      slot.source || 'postgres-vault',
    ]
  );
  _state.storageMode = (process.env.DATABASE_URL || '').trim().startsWith('postgres')
    ? 'postgres-vault'
    : 'mysql-vault';
}

async function ensureHydratedFromVault(force = false, now = Date.now()) {
  if (_state.hydratedFromDb && !force) return getPoolStatus(now);
  try {
    await _ensureVaultTable();
    const [rows] = await pool.execute(
      `SELECT slot_index, label, key_mask, fingerprint, ciphertext, iv, auth_tag, state, cooldown_until, requests_count, last_error_code, source
       FROM gemini_key_pool_slots
       ORDER BY slot_index ASC`
    );
    if (Array.isArray(rows) && rows.length > 0) {
      const maxIdx = Math.max(...rows.map((r) => Number(r.slot_index) || 0));
      _ensureSlotCount(Math.max(_state.slotCount, Math.min(MAX_SLOTS, maxIdx + 1)));
      let unsealedCount = 0;
      let unsealFailures = 0;
      for (const r of rows) {
        const idx = Number(r.slot_index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_SLOTS) continue;
        const sealed = {
          enc: Buffer.from(String(r.ciphertext || ''), 'base64'),
          iv: Buffer.from(String(r.iv || ''), 'base64'),
          tag: Buffer.from(String(r.auth_tag || ''), 'base64'),
        };
        const plain = _unsealSecret(sealed);
        if (!plain) {
          unsealFailures += 1;
          continue;
        }
        unsealedCount += 1;
        const slot = _state.slots[idx];
        const dbSource = r.source || 'mysql-vault';
        // Preserve env key if DB only cached an old env key whose fingerprint no longer matches current env
        if (dbSource === 'env' && slot.source === 'env' && slot.fingerprint && r.fingerprint && slot.fingerprint !== r.fingerprint) {
          continue;
        }
        slot.label = r.label || slot.label;
        slot.sealedKey = sealed;
        slot.keyMask = r.key_mask || _maskKey(plain);
        slot.fingerprint = r.fingerprint || _fingerprintKey(plain);
        slot.provider = _detectKeyProvider(plain);
        slot.state = r.state === 'COOLDOWN_24H' ? 'COOLDOWN_24H' : 'ACTIVE';
        slot.cooldownUntil = r.cooldown_until ? Number(r.cooldown_until) : null;
        slot.requestsCount = Number(r.requests_count || 0);
        slot.lastErrorCode = r.last_error_code || null;
        slot.source = dbSource;
        _state.persistedSlotIndices.add(idx);
      }
      _state.unsealFailures = unsealFailures;
      if (unsealedCount > 0) {
        _state.storageMode = (process.env.DATABASE_URL || '').trim().startsWith('postgres')
          ? 'postgres-vault'
          : 'mysql-vault';
      }
    }
    _state.dbAvailable = true;
    _state.hydratedFromDb = true;
  } catch (_) {
    _state.dbAvailable = false;
    // DB unavailable in offline unit tests or startup race; keep env/memory mode
  }
  return getPoolStatus(now);
}

function _recoverExpiredCooldowns(now = Date.now()) {
  for (const slot of _state.slots) {
    if (slot.state === 'COOLDOWN_24H' && slot.cooldownUntil && now >= slot.cooldownUntil) {
      slot.state = 'ACTIVE';
      slot.cooldownUntil = null;
      slot.lastErrorCode = null;
    }
  }
}

function configureSlots(slotEntries = [], slotCount = MIN_SLOTS) {
  const maxRequested = Array.isArray(slotEntries)
    ? Math.max(0, ...slotEntries.map((e) => (Number.isInteger(Number(e?.slotIndex)) ? Number(e.slotIndex) + 1 : 0)))
    : 0;
  _ensureSlotCount(Math.max(Number(slotCount) || MIN_SLOTS, maxRequested));
  for (const entry of slotEntries) {
    const rawIdx = entry?.slotIndex !== undefined ? entry.slotIndex : (entry?.slot !== undefined ? Number(entry.slot) - 1 : NaN);
    const idx = Number(rawIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= _state.slotCount) continue;
    const slot = _state.slots[idx];
    if (typeof entry.label === 'string' && entry.label.trim()) {
      slot.label = entry.label.trim().slice(0, 64);
    }
    const clean = typeof entry.apiKey === 'string' ? _cleanEnvValue(entry.apiKey) : '';
    if (clean) {
      slot.sealedKey = _sealSecret(clean);
      slot.keyMask = _maskKey(clean);
      slot.fingerprint = _fingerprintKey(clean);
      slot.provider = _detectKeyProvider(clean, entry.provider);
      slot.source = entry.source || 'admin-vault';
      slot.state = 'ACTIVE';
      slot.cooldownUntil = null;
      slot.lastErrorCode = null;
      slot.verifiedAt = null;
      slot.updatedAt = new Date().toISOString();
    } else if (entry.clearKey === true) {
      slot.sealedKey = null;
      slot.keyMask = 'unassigned';
      slot.fingerprint = null;
      slot.source = 'unassigned';
      slot.state = 'ACTIVE';
      slot.cooldownUntil = null;
      slot.lastErrorCode = null;
      slot.verifiedAt = null;
      slot.updatedAt = new Date().toISOString();
    }
  }
  return getPoolStatus();
}

async function configureSlotsAsync(slotEntries = [], slotCount = MIN_SLOTS) {
  await ensureHydratedFromVault();
  const hasNewKey = Array.isArray(slotEntries) && slotEntries.some((e) => typeof e?.apiKey === 'string' && _cleanEnvValue(e.apiKey).length > 0);
  if (process.env.NODE_ENV === 'production' && hasNewKey && !isVaultKeyConfigured()) {
    throw new Error('GEMINI_KEY_VAULT_SECRET_MISSING');
  }
  configureSlots(slotEntries, slotCount);

  let savedSlotsCount = 0;
  let persistedCount = 0;
  let ephemeralSavedCount = 0;
  let vaultError = null;
  const slotResults = [];

  for (const entry of slotEntries) {
    const rawIdx = entry?.slotIndex !== undefined ? entry.slotIndex : (entry?.slot !== undefined ? Number(entry.slot) - 1 : NaN);
    const idx = Number(rawIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= _state.slotCount) continue;
    const slot = _state.slots[idx];
    const hasKeyInput = typeof entry?.apiKey === 'string' && _cleanEnvValue(entry.apiKey).length > 0;
    if (slot && (slot.sealedKey || entry.clearKey === true)) {
      if (hasKeyInput) savedSlotsCount += 1;
      try {
        await _persistSlotToVault(slot);
        if (slot.sealedKey) {
          _state.persistedSlotIndices.add(idx);
          persistedCount += 1;
        } else {
          _state.persistedSlotIndices.delete(idx);
        }
        _state.dbAvailable = true;
        slotResults.push({
          slotIndex: idx,
          status: slot.sealedKey ? 'ASSIGNED' : 'CLEARED',
          keyMask: slot.keyMask,
          fingerprint: slot.fingerprint,
          persisted: Boolean(slot.sealedKey),
        });
      } catch (err) {
        if (err.message === 'GEMINI_KEY_VAULT_SECRET_MISSING') {
          throw err;
        }
        _state.dbAvailable = false;
        _state.persistedSlotIndices.delete(idx);
        if (slot.sealedKey) ephemeralSavedCount += 1;
        vaultError = vaultError || (err?.code || err?.message || 'MYSQL_VAULT_WRITE_FAILED');
        slotResults.push({
          slotIndex: idx,
          status: slot.sealedKey ? 'MEMORY_ONLY' : 'FAILED',
          keyMask: slot.keyMask,
          fingerprint: slot.fingerprint,
          persisted: false,
          reason: err?.code || err?.message || 'MYSQL_VAULT_WRITE_FAILED',
        });
      }
    }
  }
  try {
    await pool.execute(`DELETE FROM gemini_key_pool_slots WHERE slot_index >= ?`, [_state.slotCount]);
    for (const k of Array.from(_state.persistedSlotIndices)) {
      if (k >= _state.slotCount) _state.persistedSlotIndices.delete(k);
    }
  } catch (_) {
    // Ignore when DB is offline in unit tests
  }
  const status = getPoolStatus();
  return {
    ...status,
    savedSlotsCount,
    persistedCount,
    ephemeralSavedCount,
    memoryOnlyCount: status.memoryOnlyCount,
    vaultError,
    slotResults,
  };
}

async function getPoolStatusAsync(now = Date.now(), opts = {}) {
  await ensureHydratedFromVault(Boolean(opts?.forceHydrate), now);
  return getPoolStatus(now);
}

function selectActiveSlot(now = Date.now()) {
  _recoverExpiredCooldowns(now);
  const total = _state.slots.length;
  for (let offset = 0; offset < total; offset++) {
    const idx = (_state.activeIndex + offset) % total;
    const slot = _state.slots[idx];
    if (slot && slot.sealedKey && slot.state === 'ACTIVE') {
      _state.activeIndex = idx;
      return slot;
    }
  }
  return null;
}

function rotateToNextKey(now = Date.now()) {
  _recoverExpiredCooldowns(now);
  const total = _state.slots.length;
  for (let offset = 1; offset <= total; offset++) {
    const idx = (_state.activeIndex + offset) % total;
    const slot = _state.slots[idx];
    if (slot && slot.sealedKey && slot.state === 'ACTIVE') {
      _state.activeIndex = idx;
      return { rotated: true, activeIndex: idx, status: getPoolStatus(now) };
    }
  }
  return { rotated: false, activeIndex: _state.activeIndex, status: getPoolStatus(now) };
}

function markExhausted(slotIndex, errorCode = '429_QUOTA', now = Date.now()) {
  const slot = _state.slots[slotIndex];
  if (!slot) return getPoolStatus(now);
  const refillMs = _getRefillMs();
  slot.state = 'COOLDOWN_24H';
  slot.cooldownUntil = now + refillMs;
  slot.lastErrorCode = String(errorCode || '429_QUOTA').slice(0, 48);
  rotateToNextKey(now);
  return getPoolStatus(now);
}

async function markExhaustedAsync(slotIndex, errorCode = '429_QUOTA', now = Date.now()) {
  const status = markExhausted(slotIndex, errorCode, now);
  const slot = _state.slots[slotIndex];
  if (slot && slot.sealedKey) {
    try {
      await _persistSlotToVault(slot);
    } catch (_) {
      // Non-fatal if DB unavailable or vault secret unset in dev/test
    }
  }
  return status;
}

async function resetCooldownsAsync() {
  await ensureHydratedFromVault();
  let resetCount = 0;
  for (const slot of _state.slots) {
    if (slot.sealedKey && slot.state === 'COOLDOWN_24H') {
      slot.state = 'ACTIVE';
      slot.cooldownUntil = null;
      slot.lastErrorCode = null;
      slot.updatedAt = new Date().toISOString();
      resetCount += 1;
      try {
        await _persistSlotToVault(slot);
      } catch (_) {
        // Non-fatal in offline/test mode
      }
    }
  }
  return { resetCount, status: getPoolStatus() };
}

function getPoolStatus(now = Date.now()) {
  _recoverExpiredCooldowns(now);
  let configuredSlots = 0;
  let activeCount = 0;
  let cooldownCount = 0;

  const slots = _state.slots.map((s) => {
    const configured = Boolean(s.sealedKey);
    if (configured) {
      configuredSlots += 1;
      if (s.state === 'ACTIVE') activeCount += 1;
      else cooldownCount += 1;
    }
    const remainingCooldownSec = (s.state === 'COOLDOWN_24H' && s.cooldownUntil)
      ? Math.max(0, Math.ceil((s.cooldownUntil - now) / 1000))
      : 0;
    const persisted = _state.persistedSlotIndices.has(s.slotIndex);
    return {
      slotIndex: s.slotIndex,
      label: s.label,
      configured,
      hasKey: configured,
      assigned: configured,
      persistedInVault: persisted,
      provider: s.provider || 'gemini',
      providerLabel: _providerLabel(s.provider || 'gemini'),
      keyMask: s.keyMask,
      fingerprint: s.fingerprint || null,
      source: s.source || (configured ? 'env' : 'unassigned'),
      state: s.state,
      status: s.state,
      cooldownUntilMs: s.cooldownUntil || null,
      remainingCooldownSec,
      requestsCount: s.requestsCount,
      lastErrorCode: s.lastErrorCode,
      verifiedAt: s.verifiedAt || null,
      isCurrent: s.slotIndex === _state.activeIndex,
    };
  });

  const persistedCount = slots.filter((s) => s.hasKey && s.persistedInVault).length;
  const memoryOnlyCount = slots.filter((s) => s.hasKey && !s.persistedInVault && s.source !== 'env').length;
  const vaultDiag = getVaultDiagnostics();

  return {
    totalSlots: _state.slotCount,
    slotCount: _state.slotCount,
    configuredSlots,
    keyCount: configuredSlots,
    activeCount,
    cooldownCount,
    activeIndex: _state.activeIndex,
    refillWindowMs: _getRefillMs(),
    storageMode: _state.storageMode,
    persistenceSource: _state.storageMode,
    vaultKeyConfigured: vaultDiag.vaultKeyConfigured,
    vaultKeySource: vaultDiag.vaultKeySource,
    vaultKeyFingerprint: vaultDiag.vaultKeyFingerprint,
    vaultStatus: vaultDiag.vaultStatus,
    hydratedFromVault: Boolean(_state.hydratedFromDb),
    persistedCount,
    memoryOnlyCount,
    unsealFailures: _state.unsealFailures || 0,
    slots,
  };
}

function summarizeContextWindow(messages = [], maxChars = 4000) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { compacted: false, totalMessages: 0, summary: '' };
  }
  const joined = messages
    .map((m) => `${String(m?.role || 'user')}: ${String(m?.content || '').slice(0, 400)}`)
    .join('\n');
  if (joined.length <= maxChars) {
    return { compacted: false, totalMessages: messages.length, summary: joined };
  }
  const head = joined.slice(0, Math.floor(maxChars * 0.4));
  const tail = joined.slice(-Math.floor(maxChars * 0.55));
  return {
    compacted: true,
    totalMessages: messages.length,
    summary: `${head}\n...[compacted ${messages.length} turns]...\n${tail}`,
  };
}

const SECRET_PATH_RE = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|.*tfstate.*|terraform\.tfvars|.*service-account.*\.json|node_modules\/)/i;

function sanitizeManifest(manifest = {}) {
  const rawFiles = Array.isArray(manifest.files) ? manifest.files : [];
  const safeFiles = rawFiles
    .map((f) => (typeof f === 'string' ? { path: f } : f))
    .filter((f) => f && typeof f.path === 'string' && !SECRET_PATH_RE.test(f.path))
    .slice(0, 250)
    .map((f) => ({
      path: String(f.path).slice(0, 160),
      ext: String(f.ext || '').slice(0, 16),
      role: String(f.role || '').slice(0, 48),
    }));

  const safeRoutes = (Array.isArray(manifest.routes) ? manifest.routes : [])
    .map((r) => String(r || '').slice(0, 120))
    .filter(Boolean)
    .slice(0, 100);

  return { files: safeFiles, routes: safeRoutes };
}

function buildDeterministicDiagram(manifest = {}, diagnostics = {}) {
  const safe = sanitizeManifest(manifest);
  const faults = Array.isArray(diagnostics.faults) ? diagnostics.faults : [];
  const faultSet = new Set(faults.map((f) => f.nodeId));

  const lanes = [
    { id: 'client', title: '1. Client & Computer Vision', x: 24 },
    { id: 'gateway', title: '2. Auth, RBAC & Signaling', x: 300 },
    { id: 'crypto', title: '3. Transfer, Crypto & Staging', x: 576 },
    { id: 'data', title: '4. Persistence & Telemetry', x: 852 },
  ];

  const nodes = [
    {
      id: 'cv-sender',
      lane: 'client',
      label: 'Sender CV + FSM',
      sublabel: 'CLOSED_FIST -> OPEN_PALM',
      x: 46, y: 84,
      fault: faultSet.has('cv-sender'),
      purpose: 'Captures 21-point MediaPipe landmarks on sender, enforces hysteresis + hold frames, and latches DB status before release.',
      routes: ['public/sender.html', 'public/js/hand-fsm.js', 'public/js/hand-tracking.js'],
      formulas: [
        'Wrist-origin [0], Palm scale ||p[9] - p[0]|| >= 0.001',
        'Hysteresis: closedEnter < 0.28, closedExit <= 0.32, openEnter > 0.45',
      ],
    },
    {
      id: 'cv-receiver',
      lane: 'client',
      label: 'Receiver Wake + Decrypt',
      sublabel: 'HIBERNATING -> DECRYPT_READY',
      x: 46, y: 224,
      fault: faultSet.has('cv-receiver'),
      purpose: 'Visibility-aware polling (15s hidden / 2.5s active), Socket.IO grabActive wake, and client-side AES-256-GCM decrypt.',
      routes: ['public/receiver.html', 'public/js/file-decrypt.js', 'public/js/p2p-encrypted.js'],
      formulas: [
        'AES-256-GCM AAD = `${sessionId}:${chunkIndex}`',
        '#dek= fragment extracted & scrubbed via history.replaceState',
      ],
    },
    {
      id: 'auth-rbac',
      lane: 'gateway',
      label: 'Auth + Admin RBAC',
      sublabel: 'Firebase + JWT + timingSafe',
      x: 322, y: 84,
      fault: faultSet.has('auth-rbac'),
      purpose: 'Resolves normal/super-user Firebase+MySQL dual identity and isolates env-driven admin_auditor sessions.',
      routes: ['/api/auth/login', '/api/admin/login', 'server/middleware/superUser.js'],
      formulas: [
        'WHERE id = ? OR firebase_uid = ?',
        'crypto.timingSafeEqual(sha256(candidate), sha256(expected))',
      ],
    },
    {
      id: 'ws-signal',
      lane: 'gateway',
      label: 'Socket.IO /ws/signaling',
      sublabel: 'WebRTC Offer / ICE / Wake',
      x: 322, y: 224,
      fault: faultSet.has('ws-signal'),
      purpose: 'Delivers WebRTC SDP/ICE and grabActive wake events across pods when Redis Pub/Sub is enabled.',
      routes: ['/ws/signaling', 'server/routes/socketSignaling.js', 'public/js/signaling-init.js'],
      formulas: [
        'REDIS_ENABLED=true -> @socket.io/redis-adapter (pub/sub)',
      ],
    },
    {
      id: 'transfer-api',
      lane: 'crypto',
      label: 'Transfer & Biometric Gate',
      sublabel: '/stage -> /grab -> /ungrab',
      x: 598, y: 84,
      fault: faultSet.has('transfer-api'),
      purpose: 'Enforces single-use challengeNonce, cosine similarity >= 0.85, 5-failure exponential lockout, and 410 SESSION_EXPIRED.',
      routes: ['/api/v1/transfer/biometric-challenge', '/api/v1/transfer/grab', '/api/v1/transfer/ungrab'],
      formulas: [
        'Similarity >= 0.85; 5 failures -> 30s..300s lockout',
        'Nonce TTL = 60s single-use (Redis bio:nonce:* or Map)',
      ],
    },
    {
      id: 'staging-store',
      lane: 'crypto',
      label: 'Staging & Encrypted Links',
      sublabel: 'S3 / GCS / Memory + /download',
      x: 598, y: 224,
      fault: faultSet.has('staging-store'),
      purpose: 'Stores encrypted staged blobs and serves fallback chunks when WebRTC DataChannel is unavailable.',
      routes: ['/api/v1/transfer/upload-staged', '/api/v1/transfer/download/:sessionId', 'server/storage/stagingAdapter.js'],
      formulas: [
        'Atomic max_downloads CAS UPDATE',
        'Dual-identity fallback on encrypted_sessions',
      ],
    },
    {
      id: 'mysql-db',
      lane: 'data',
      label: 'Aiven MySQL (defaultdb)',
      sublabel: 'TLS SSL + utf8mb4_0900_ai_ci',
      x: 874, y: 84,
      fault: faultSet.has('mysql-db'),
      purpose: 'Persists users, hand_biometrics, encrypted_sessions, encrypted_file_links, and transfer_audit_history.',
      routes: ['server/config/db.js', 'server/config/dbSsl.js'],
      formulas: [
        'Pool min=20 max=200; SSL strict CA verification',
      ],
    },
    {
      id: 'gemini-telemetry',
      lane: 'data',
      label: 'Telemetry + 24h Gemini Pool',
      sublabel: 'Masked Audit + 5..10 Key Slots',
      x: 874, y: 224,
      fault: faultSet.has('gemini-telemetry'),
      purpose: 'Tracks redacted pipeline counters and manages 5-10 Gemini API keys with 24h cooldown auto-refill.',
      routes: ['/api/admin/audit/backend', '/api/admin/gemini-pool/status', 'server/services/geminiKeyPool.js'],
      formulas: [
        'cooldownUntil = Date.now() + 24 * 60 * 60 * 1000',
        'Auto-recovery: now >= cooldownUntil -> ACTIVE',
      ],
    },
  ];

  const edges = [
    { id: 'e1', from: 'cv-sender', to: 'auth-rbac', label: 'Bearer JWT', fault: faultSet.has('auth-rbac') },
    { id: 'e2', from: 'auth-rbac', to: 'transfer-api', label: 'challengeNonce + /grab', fault: faultSet.has('transfer-api') },
    { id: 'e3', from: 'transfer-api', to: 'mysql-db', label: 'status=GRABBED', fault: faultSet.has('mysql-db') },
    { id: 'e4', from: 'transfer-api', to: 'staging-store', label: 'encrypted chunks', fault: faultSet.has('staging-store') },
    { id: 'e5', from: 'ws-signal', to: 'cv-receiver', label: 'grabActive + #dek', fault: faultSet.has('ws-signal') },
    { id: 'e6', from: 'staging-store', to: 'cv-receiver', label: '/download AES-GCM', fault: faultSet.has('cv-receiver') || faultSet.has('staging-store') },
    { id: 'e7', from: 'transfer-api', to: 'gemini-telemetry', label: 'masked events', fault: faultSet.has('gemini-telemetry') },
  ];

  return {
    source: 'deterministic',
    scannedFilesCount: safe.files.length,
    lanes,
    nodes,
    edges,
    faults,
  };
}

let _overrideFetch = null;
function _setFetchForTests(fn) {
  _overrideFetch = typeof fn === 'function' ? fn : null;
}

function _extractJsonObject(rawText) {
  const txt = String(rawText || '').trim();
  if (!txt) return null;
  const cleaned = txt.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(cleaned.slice(start, end + 1)); } catch (_) { return null; }
    }
    return null;
  }
}

async function synthesizeArchitectureDiagram(manifest = {}, diagnostics = {}) {
  await ensureHydratedFromVault();
  const baseGraph = buildDeterministicDiagram(manifest, diagnostics);
  const attemptedSlots = [];
  const poolBefore = getPoolStatus();
  const contextCompaction = summarizeContextWindow(manifest.history || []);

  if (manifest.offlinePreview === true) {
    return {
      ...baseGraph,
      source: 'deterministic',
      synthesisMode: 'deterministic-fallback',
      attemptedSlots,
      fallbackReason: 'OFFLINE_PREVIEW_REQUESTED',
      contextCompaction,
    };
  }

  if (poolBefore.configuredSlots === 0) {
    return {
      ...baseGraph,
      source: 'deterministic',
      synthesisMode: 'deterministic-fallback',
      attemptedSlots,
      fallbackReason: 'NO_KEYS_CONFIGURED',
      contextCompaction,
    };
  }

  if (poolBefore.activeCount === 0) {
    return {
      ...baseGraph,
      source: 'deterministic',
      synthesisMode: 'deterministic-fallback',
      attemptedSlots,
      fallbackReason: 'ALL_SLOTS_IN_COOLDOWN_24H',
      contextCompaction,
    };
  }

  const fetchFn = _overrideFetch || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn || (process.env.NODE_ENV === 'test' && !_overrideFetch)) {
    return {
      ...baseGraph,
      source: 'deterministic',
      synthesisMode: 'deterministic-fallback',
      attemptedSlots,
      fallbackReason: 'TEST_SANDBOX_OFFLINE',
      contextCompaction,
    };
  }

  const safe = sanitizeManifest(manifest);
  const faultSummary = (diagnostics.faults || []).map((f) => `${f.nodeId}:${f.code}`).join(', ') || 'none';
  const prompt = [
    'Analyze this redacted AirIsDrop architecture manifest and live runtime faults.',
    'Return ONLY valid JSON with keys: "insights" (array of 3-5 concise architectural/fault strings) and "nodeNotes" (object mapping nodeId -> short note).',
    `Active Faults: ${faultSummary}`,
    `Routes (${safe.routes.length}): ${safe.routes.slice(0, 25).join(', ')}`,
    `Files (${safe.files.length}): ${safe.files.slice(0, 60).map((f) => f.path).join(', ')}`,
    contextCompaction.summary ? `Context: ${contextCompaction.summary}` : '',
  ].filter(Boolean).join('\n');

  let lastReason = 'UPSTREAM_ERROR';
  const maxAttempts = _state.slots.length;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const slot = selectActiveSlot();
    if (!slot) {
      lastReason = 'ALL_SLOTS_IN_COOLDOWN_24H';
      break;
    }
    const apiKey = _unsealSecret(slot.sealedKey);
    if (!apiKey) {
      attemptedSlots.push(`Slot #${slot.slotIndex + 1} (UNSEAL_ERR)`);
      continue;
    }

    const slotProvider = _detectKeyProvider(apiKey, slot.provider);
    slot.provider = slotProvider;
    slot.requestsCount += 1;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      let modelUsed = _resolveModelName(manifest.model, slotProvider);
      const _callDiagramProvider = async (mName, useJsonMime = true) => {
        if (slotProvider === 'groq') {
          return fetchFn('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            signal: ctrl.signal,
            body: JSON.stringify({
              model: mName,
              messages: [{ role: 'user', content: prompt }],
              temperature: 0.2,
              ...(useJsonMime ? { response_format: { type: 'json_object' } } : {}),
            }),
          });
        }
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        return fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: useJsonMime ? { responseMimeType: 'application/json' } : {},
          }),
        });
      };

      let resp = await _callDiagramProvider(modelUsed, true);
      if (resp.status === 400) {
        // Retry once without strict JSON mime mode in case the model/provider rejects response_format/responseMimeType
        resp = await _callDiagramProvider(modelUsed, false);
      }
      if ((resp.status === 404 || resp.status === 400) && slotProvider === 'groq') {
        const liveList = await listAvailableModelsAsync(slot.slotIndex);
        const alt = (liveList.models || [])
          .map((m) => m.id)
          .find((id) => id !== modelUsed && !/whisper|tts|guard/i.test(id));
        if (alt) {
          modelUsed = alt;
          resp = await _callDiagramProvider(modelUsed, false);
        }
      }
      clearTimeout(timer);

      if (resp.status === 429 || resp.status === 403) {
        markExhausted(slot.slotIndex, `HTTP_${resp.status}`);
        _persistSlotToVault(_state.slots[slot.slotIndex]).catch(() => {});
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${resp.status} -> COOLDOWN_24H)`);
        lastReason = 'ALL_SLOTS_IN_COOLDOWN_24H';
        continue;
      }
      if (!resp.ok) {
        slot.lastErrorCode = `HTTP_${resp.status}`;
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${slotProvider} HTTP_${resp.status})`);
        lastReason = `HTTP_${resp.status}`;
        rotateToNextKey();
        continue;
      }

      const data = await resp.json().catch(() => ({}));
      const rawText = slotProvider === 'groq'
        ? (data?.choices?.[0]?.message?.content || '')
        : (data?.candidates?.[0]?.content?.parts?.[0]?.text || '');
      const parsed = _extractJsonObject(rawText);
      if (!parsed || !Array.isArray(parsed.insights)) {
        slot.lastErrorCode = 'INVALID_JSON_SCHEMA';
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (INVALID_JSON_SCHEMA)`);
        lastReason = 'INVALID_JSON_SCHEMA';
        break;
      }

      if (slot.lastErrorCode) {
        slot.lastErrorCode = null;
        _persistSlotToVault(slot).catch(() => {});
      }
      attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${slotProvider} ACTIVE)`);
      const nodeNotes = parsed.nodeNotes && typeof parsed.nodeNotes === 'object' ? parsed.nodeNotes : {};
      const enrichedNodes = baseGraph.nodes.map((n) => (
        typeof nodeNotes[n.id] === 'string' && nodeNotes[n.id].trim()
          ? { ...n, geminiNote: nodeNotes[n.id].trim().slice(0, 240) }
          : n
      ));

      return {
        ...baseGraph,
        nodes: enrichedNodes,
        provider: slotProvider,
        modelUsed,
        source: slotProvider,
        synthesisMode: attempt > 0 ? `${slotProvider}-rotated` : `${slotProvider}-live`,
        geminiSlotUsed: slot.slotIndex,
        attemptedSlots,
        fallbackReason: null,
        geminiInsights: parsed.insights.slice(0, 5).map((s) => String(s).slice(0, 280)),
        contextCompaction,
      };
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err && err.name === 'AbortError';
      slot.lastErrorCode = isAbort ? 'UPSTREAM_TIMEOUT' : 'NETWORK_ERR';
      attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${slot.lastErrorCode})`);
      lastReason = slot.lastErrorCode;
      break;
    }
  }

  return {
    ...baseGraph,
    source: 'deterministic',
    synthesisMode: 'deterministic-fallback',
    attemptedSlots,
    fallbackReason: lastReason,
    contextCompaction,
  };
}

/**
 * Autonomous Folder-Path Multi-API Agent (rotates across Gemini & Groq slots).
 * Synthesizes nodes, edges, RED fault diagnostics (exact file/symbol/why/fix),
 * and a copy-ready 14+ yr prompt from real scanned folder telemetry + /health/ready.
 */
async function runAutonomousFolderAgent({ scan = {}, readiness = {}, diagnostics = {}, model = '' } = {}) {
  await ensureHydratedFromVault();
  const baseGraph = buildDeterministicDiagram({ files: scan.files || [], routes: (scan.routes || []).map((r) => `${r.method} ${r.path}`) }, diagnostics);
  const poolBefore = getPoolStatus();
  const attemptedSlots = [];
  const folderPath = String(scan.folderPath || '.');

  const enrichNodeWithDefaults = (node) => {
    const faultObj = (diagnostics.faults || []).find((f) => f.nodeId === node.id) || null;
    return {
      ...node,
      file: node.file || (Array.isArray(node.routes) ? node.routes.find((r) => /\.(js|html|sql|css)$/i.test(r)) : null) || `${folderPath}/...`,
      symbol: node.symbol || node.id,
      reason: faultObj ? faultObj.message : (node.purpose || 'Verified healthy'),
      fixLocation: node.fixLocation || (faultObj ? `${node.routes?.[0] || folderPath}` : null),
      fixHint: faultObj ? `Resolve ${faultObj.code}: ${faultObj.message}` : null,
      analyzedBy: 'deterministic-scanner',
    };
  };

  const { buildEnhancedAgentPrompt } = require('./autonomousAgent');
  const primaryRedNode = baseGraph.nodes.find((n) => n.fault) || baseGraph.nodes[0] || null;
  const defaultPrompt = buildEnhancedAgentPrompt({
    folderPath,
    node: primaryRedNode,
    scan,
    readiness,
    faults: diagnostics.faults || [],
  });

  const fetchFn = _overrideFetch || (typeof fetch === 'function' ? fetch : null);
  if (poolBefore.activeCount === 0 || !fetchFn || (process.env.NODE_ENV === 'test' && !_overrideFetch)) {
    const nodes = baseGraph.nodes.map(enrichNodeWithDefaults);
    return {
      ...baseGraph,
      nodes,
      provider: 'deterministic',
      providerLabel: 'Deterministic Folder Scanner',
      modelUsed: 'deterministic',
      slotUsed: null,
      synthesisMode: 'deterministic-fallback',
      fallbackReason: poolBefore.configuredSlots === 0 ? 'NO_KEYS_CONFIGURED' : (poolBefore.activeCount === 0 ? 'ALL_SLOTS_IN_COOLDOWN_24H' : 'TEST_SANDBOX_OFFLINE'),
      attemptedSlots,
      redNodeCount: nodes.filter((n) => n.fault).length,
      geminiInsights: [
        `Scanned '${folderPath}': ${scan.filesCount || 0} files, ${(scan.routes || []).length} routes, ${(scan.tables || []).length} SQL tables.`,
        `Guards detected: ${(scan.guards || []).join(', ') || 'none in scanned slice'}.`,
      ],
      generatedPrompt: defaultPrompt,
      fixPlan: {
        title: `Remediation Plan for '${folderPath}'`,
        steps: (diagnostics.faults || []).map((f) => `[${f.nodeId}] Fix ${f.code}: ${f.message}`),
        patchPreview: '// Configure an active Gemini or Groq key in Key Pool for AI-synthesized patch diffs.',
        safeToApply: true,
      },
    };
  }

  const prompt = [
    `You are a Principal Full-Stack Security & Distributed Systems Architect (14+ yrs) analyzing AirIsDrop.`,
    `Scanned Folder: ${folderPath} | Files: ${scan.filesCount || 0} | Routes: ${(scan.routes || []).slice(0, 20).map((r) => `${r.method} ${r.path} (${r.file})`).join(', ') || 'none'}`,
    `Guards: ${(scan.guards || []).join(', ') || 'none'} | SQL Tables: ${(scan.tables || []).slice(0, 15).join(', ') || 'none'}`,
    `Live /health/ready: ${JSON.stringify(readiness?.dependencies || {}).slice(0, 600)}`,
    `Detected Diagnostics: ${JSON.stringify((diagnostics.faults || []).slice(0, 8))}`,
    `Never include raw secrets, API keys, passwords, or .env values.`,
    `Return ONLY valid JSON with exact keys:`,
    `- "insights": array of 3-5 concise architectural/security findings`,
    `- "nodeUpdates": object mapping nodeId -> { "fault": boolean, "file": string, "symbol": string, "reason": string, "fixLocation": string, "fixHint": string }`,
    `- "generatedPrompt": copy-ready 14+ yr engineer prompt bound to '${folderPath}' and any RED faults`,
    `- "fixPlan": { "title": string, "steps": array of strings, "patchPreview": string }`,
  ].join('\n');

  let lastReason = 'UPSTREAM_ERROR';
  const maxAttempts = _state.slots.length;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const slot = selectActiveSlot();
    if (!slot) {
      lastReason = 'ALL_SLOTS_IN_COOLDOWN_24H';
      break;
    }
    const apiKey = _unsealSecret(slot.sealedKey);
    if (!apiKey) continue;

    const slotProvider = _detectKeyProvider(apiKey, slot.provider);
    slot.provider = slotProvider;
    slot.requestsCount += 1;
    let modelUsed = _resolveModelName(model, slotProvider);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const callProv = async (mName) => {
        if (slotProvider === 'groq') {
          return fetchFn('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
            signal: ctrl.signal,
            body: JSON.stringify({
              model: mName,
              messages: [{ role: 'user', content: prompt }],
              temperature: 0.2,
              response_format: { type: 'json_object' },
            }),
          });
        }
        return fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mName)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
          }),
        });
      };

      let resp = await callProv(modelUsed);
      if ((resp.status === 404 || resp.status === 400) && slotProvider === 'groq') {
        const liveList = await listAvailableModelsAsync(slot.slotIndex);
        const alt = (liveList.models || []).map((m) => m.id).find((id) => id !== modelUsed);
        if (alt) {
          modelUsed = alt;
          resp = await callProv(modelUsed);
        }
      }
      clearTimeout(timer);

      if (resp.status === 429 || resp.status === 403) {
        await markExhaustedAsync(slot.slotIndex, `HTTP_${resp.status}`);
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${slotProvider} ${resp.status} -> COOLDOWN_24H)`);
        lastReason = 'ALL_SLOTS_IN_COOLDOWN_24H';
        continue;
      }
      if (!resp.ok) {
        slot.lastErrorCode = `HTTP_${resp.status}`;
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${slotProvider} HTTP_${resp.status})`);
        lastReason = `HTTP_${resp.status}`;
        rotateToNextKey();
        continue;
      }

      const data = await resp.json().catch(() => ({}));
      const rawText = slotProvider === 'groq'
        ? (data?.choices?.[0]?.message?.content || '')
        : (data?.candidates?.[0]?.content?.parts?.[0]?.text || '');
      const parsed = _extractJsonObject(rawText);
      if (!parsed || !Array.isArray(parsed.insights)) {
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (INVALID_JSON)`);
        lastReason = 'INVALID_JSON_SCHEMA';
        continue;
      }

      slot.lastErrorCode = null;
      const analyzedBy = `${slotProvider} · Slot #${slot.slotIndex + 1} · ${modelUsed}`;
      attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${slotProvider} ACTIVE)`);
      const updates = parsed.nodeUpdates && typeof parsed.nodeUpdates === 'object' ? parsed.nodeUpdates : {};
      const nodes = baseGraph.nodes.map((n) => {
        const def = enrichNodeWithDefaults(n);
        const upd = updates[n.id];
        if (!upd || typeof upd !== 'object') return { ...def, analyzedBy };
        return {
          ...def,
          fault: typeof upd.fault === 'boolean' ? upd.fault : def.fault,
          file: typeof upd.file === 'string' && upd.file.trim() ? upd.file.trim().slice(0, 140) : def.file,
          symbol: typeof upd.symbol === 'string' && upd.symbol.trim() ? upd.symbol.trim().slice(0, 100) : def.symbol,
          reason: typeof upd.reason === 'string' && upd.reason.trim() ? upd.reason.trim().slice(0, 260) : def.reason,
          fixLocation: typeof upd.fixLocation === 'string' && upd.fixLocation.trim() ? upd.fixLocation.trim().slice(0, 140) : def.fixLocation,
          fixHint: typeof upd.fixHint === 'string' && upd.fixHint.trim() ? upd.fixHint.trim().slice(0, 260) : def.fixHint,
          geminiNote: typeof upd.reason === 'string' ? upd.reason.trim().slice(0, 240) : def.geminiNote,
          analyzedBy,
        };
      });
      const faultNodeSet = new Set(nodes.filter((n) => n.fault).map((n) => n.id));
      const edges = baseGraph.edges.map((e) => ({
        ...e,
        fault: e.fault || faultNodeSet.has(e.from) || faultNodeSet.has(e.to),
      }));

      return {
        ...baseGraph,
        nodes,
        edges,
        provider: slotProvider,
        providerLabel: _providerLabel(slotProvider),
        modelUsed,
        slotUsed: slot.slotIndex,
        source: slotProvider,
        synthesisMode: attempt > 0 ? `${slotProvider}-rotated` : `${slotProvider}-live`,
        fallbackReason: null,
        attemptedSlots,
        redNodeCount: faultNodeSet.size,
        geminiInsights: parsed.insights.slice(0, 5).map((s) => String(s).slice(0, 280)),
        generatedPrompt: String(parsed.generatedPrompt || defaultPrompt).slice(0, 2400),
        fixPlan: parsed.fixPlan && typeof parsed.fixPlan === 'object'
          ? {
              title: String(parsed.fixPlan.title || `Fix Plan (${folderPath})`).slice(0, 140),
              steps: Array.isArray(parsed.fixPlan.steps) ? parsed.fixPlan.steps.slice(0, 6).map((s) => String(s).slice(0, 220)) : [],
              patchPreview: String(parsed.fixPlan.patchPreview || '').slice(0, 1600),
              safeToApply: true,
            }
          : { title: `Fix Plan (${folderPath})`, steps: [], patchPreview: '', safeToApply: true },
      };
    } catch (err) {
      clearTimeout(timer);
      attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${err?.name === 'AbortError' ? 'TIMEOUT' : 'NET_ERR'})`);
      lastReason = err?.name === 'AbortError' ? 'UPSTREAM_TIMEOUT' : 'NETWORK_ERR';
      continue;
    }
  }

  const nodes = baseGraph.nodes.map(enrichNodeWithDefaults);
  return {
    ...baseGraph,
    nodes,
    provider: 'deterministic',
    providerLabel: 'Deterministic Fallback',
    modelUsed: 'deterministic',
    slotUsed: null,
    synthesisMode: 'deterministic-fallback',
    fallbackReason: lastReason,
    attemptedSlots,
    redNodeCount: nodes.filter((n) => n.fault).length,
    geminiInsights: [`Multi-API rotation exhausted (${lastReason}). Showing live scanner topology.`],
    generatedPrompt: defaultPrompt,
    fixPlan: {
      title: `Fallback Fix Plan (${folderPath})`,
      steps: (diagnostics.faults || []).map((f) => `[${f.nodeId}] ${f.code}: ${f.message}`),
      patchPreview: '// Retry after verifying slot provider/model in Key Pool.',
      safeToApply: true,
    },
  };
}

const CURATED_GEMINI_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
  'gemini-2.0-flash',
];

const CURATED_GROQ_MODELS = [
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'qwen/qwen3-32b',
  'mixtral-8x7b-32768',
];

function _resolveModelName(rawModel, provider = 'gemini') {
  let clean = String(rawModel || '').trim().replace(/^models\//i, '');
  if (provider === 'groq') {
    if (!clean || /^gemini/i.test(clean)) return 'llama-3.3-70b-versatile';
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._\/-]{2,63}$/.test(clean)) return 'llama-3.3-70b-versatile';
    return clean;
  }
  if (!clean || /^(llama|qwen|mixtral)/i.test(clean)) return 'gemini-2.5-flash';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(clean)) return 'gemini-2.5-flash';
  return clean;
}

function _sanitizeUpstreamMessage(msg) {
  return String(msg || '')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED_KEY]')
    .replace(/gsk_[0-9A-Za-z_-]{10,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[0-9A-Za-z._-]{10,}/gi, 'Bearer [REDACTED]')
    .replace(/key=[^&\s]+/gi, 'key=[REDACTED]')
    .slice(0, 260);
}

function _normalizeDiagnosisPayload(parsed, { tab, mode, model, flowContext, slot, attempt, latencyMs, attemptedSlots }) {
  const fc = parsed.flowComparison && typeof parsed.flowComparison === 'object' ? parsed.flowComparison : {};
  const expectedFlow = String(fc.expectedFlow || flowContext?.expectedFlow || 'Client -> Firebase -> Render -> Aiven MySQL').slice(0, 240);
  const actualFlow = String(fc.actualFlow || flowContext?.actualFlow || expectedFlow).slice(0, 240);
  const mismatchDetected = typeof fc.mismatchDetected === 'boolean'
    ? fc.mismatchDetected
    : Boolean(flowContext?.mismatchDetected || expectedFlow !== actualFlow);
  const culpritHop = fc.culpritHop ? String(fc.culpritHop).slice(0, 120) : (flowContext?.culpritHop || null);
  const diagramDelta = String(fc.diagramDelta || (mismatchDetected ? `Expected [${expectedFlow}] vs Actual [${actualFlow}]` : 'All hops aligned with expected architecture.')).slice(0, 320);

  const positives = (Array.isArray(parsed.positives) ? parsed.positives : [])
    .map((s) => String(s || '').trim().slice(0, 240))
    .filter(Boolean)
    .slice(0, 6);
  const negatives = (Array.isArray(parsed.negatives) ? parsed.negatives : [])
    .map((s) => String(s || '').trim().slice(0, 240))
    .filter(Boolean)
    .slice(0, 6);
  const remediationSteps = (Array.isArray(parsed.remediationSteps) ? parsed.remediationSteps : [])
    .map((s) => String(s || '').trim().slice(0, 260))
    .filter(Boolean)
    .slice(0, 6);

  const defaultPrompt = mode === 'fix'
    ? `Act as a Principal Security & Reliability Engineer (14+ yrs) on AirIsDrop. Fix the '${tab}' defects (${negatives[0] || 'see negatives'}) while preserving requireAdminPortal RBAC, parameterized SQL, utf8mb4_0900_ai_ci, and Deadfall 0 CULPRIT.`
    : `Act as a Principal SRE & Security Auditor (14+ yrs) on AirIsDrop. Verify '${tab}' invariants, Expected vs Actual flow (${expectedFlow} vs ${actualFlow}), and confirm zero regressions across admin_audit_console.test.cjs and Deadfall.`;

  return {
    ok: true,
    status: 'OK',
    tab,
    mode,
    provenance: attempt > 0 ? 'gemini-rotated' : 'gemini-live',
    fallbackReason: null,
    slotUsed: slot.slotIndex,
    slotNumber: slot.slotIndex + 1,
    provider: slot.provider || 'gemini',
    providerLabel: _providerLabel(slot.provider || 'gemini'),
    model: model || 'gemini-2.5-flash',
    apiVersion: (slot.provider === 'groq') ? 'openai/v1' : 'v1beta',
    latencyMs,
    attemptedSlots,
    severity: ['INFO', 'WARN', 'CRITICAL'].includes(parsed.severity) ? parsed.severity : (negatives.length > 0 ? 'WARN' : 'INFO'),
    summary: String(parsed.summary || `Live Gemini ${mode} completed for '${tab}'.`).slice(0, 400),
    positives,
    negatives,
    flowComparison: {
      expectedFlow,
      actualFlow,
      mismatchDetected,
      culpritHop,
      diagramDelta,
    },
    rootCause: String(parsed.rootCause || (negatives[0] || 'No critical root cause detected.')).slice(0, 320),
    impact: String(parsed.impact || (mismatchDetected ? 'Flow mismatch or degraded observability detected.' : 'Nominal operation.')).slice(0, 280),
    remediationSteps,
    generatedPrompt: String(parsed.generatedPrompt || defaultPrompt).slice(0, 1800),
  };
}

async function runAdminAiDiagnosis({ tab = 'backend', mode = 'audit', model = 'gemini-2.5-flash', summary = {}, faults = [], flowContext = {} } = {}) {
  await ensureHydratedFromVault(true);
  const poolBefore = getPoolStatus();
  const cleanTab = String(tab || 'backend').slice(0, 32);
  const cleanMode = mode === 'fix' ? 'fix' : 'audit';
  const selectedModel = _resolveModelName(model);
  const _buildBlockedPrompt = ({ provider = 'gemini', modelName = selectedModel, reason = 'KEY_REQUIRED', upstreamMsg = '' } = {}) => {
    const prov = provider === 'groq' ? 'Groq' : 'Gemini';
    const apiVer = provider === 'groq' ? 'openai/v1' : 'v1beta';
    const telemetrySlice = `db=${summary.dbConnected ?? 'unknown'}, roleCol=${summary.roleColumnPresent ?? 'unknown'}, staging=${summary.stagingBackend || 'unknown'}, redis=${summary.redisEnabled ?? 'unknown'}, css=${summary.compiledCssLinked ?? '?'}/${summary.htmlPagesCount ?? '?'}`;
    return [
      `Act as a Principal Full-Stack Security & Reliability Engineer (14+ yrs) on AirIsDrop.`,
      `Live ${prov} ${cleanMode.toUpperCase()} for tab '${cleanTab}' (model=${modelName}, api=${apiVer}, reason=${reason}${upstreamMsg ? ', detail=' + upstreamMsg : ''}) was blocked.`,
      `Live telemetry: [${telemetrySlice}].`,
      `Inspect Expected vs Actual flow (${flowContext?.expectedFlow || 'Client -> Firebase -> Render -> Aiven MySQL'} vs ${flowContext?.actualFlow || 'check live'}),`,
      `active faults (${(faults || []).map((f) => f.code).join(', ') || 'none'}), and verify requireAdminPortal RBAC, parameterized SQL, utf8mb4_0900_ai_ci, and Deadfall 0 CULPRIT.`,
    ].join(' ');
  };
  const blockedPrompt = _buildBlockedPrompt();

  if (poolBefore.configuredSlots === 0) {
    return {
      ok: false,
      status: 'KEY_REQUIRED',
      tab: cleanTab,
      mode: cleanMode,
      modelUsed: selectedModel,
      apiVersion: 'v1beta',
      provenance: 'key-required',
      fallbackReason: 'NO_KEYS_CONFIGURED',
      actionRequired: 'Assign at least one Gemini API key in /admin -> Gemini 24h Key Pool or via Telegram /addkey.',
      generatedPrompt: blockedPrompt,
      attemptedSlots: [],
    };
  }
  if (poolBefore.activeCount === 0) {
    return {
      ok: false,
      status: 'ALL_SLOTS_COOLDOWN',
      tab: cleanTab,
      mode: cleanMode,
      modelUsed: selectedModel,
      apiVersion: 'v1beta',
      provenance: 'cooldown-exhausted',
      fallbackReason: 'ALL_SLOTS_IN_COOLDOWN_24H',
      actionRequired: 'All configured Gemini slots are in COOLDOWN_24H. Click Reset Cooldowns in /admin -> Gemini 24h Key Pool or hot-swap a key via Telegram /addkey.',
      generatedPrompt: blockedPrompt,
      attemptedSlots: [],
    };
  }

  const fetchFn = _overrideFetch || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn || (process.env.NODE_ENV === 'test' && !_overrideFetch)) {
    return {
      ok: false,
      status: 'KEY_REQUIRED',
      tab: cleanTab,
      mode: cleanMode,
      modelUsed: selectedModel,
      apiVersion: 'v1beta',
      provenance: 'offline-blocked',
      fallbackReason: 'TEST_SANDBOX_OFFLINE',
      actionRequired: 'Live Gemini API calls require network access or an active Gemini slot key.',
      generatedPrompt: blockedPrompt,
      attemptedSlots: [],
    };
  }

  const prompt = [
    `You are a Principal Full-Stack Security Architect, Distributed Systems Engineer, and Motion UX Lead (14+ years production experience) auditing AirIsDrop.`,
    `Mode: ${cleanMode.toUpperCase()} | Active Tab: ${cleanTab}`,
    `Never include or request raw secrets, API keys, passwords, hashes, JWTs, or .env values.`,
    `Return ONLY valid JSON with exact keys:`,
    `- "summary": concise 1-2 sentence executive finding`,
    `- "severity": "INFO" | "WARN" | "CRITICAL"`,
    `- "positives": array of 2-4 verified working controls/metrics`,
    `- "negatives": array of 0-4 concrete defects, drift, or risks`,
    `- "flowComparison": { "expectedFlow": string, "actualFlow": string, "mismatchDetected": boolean, "culpritHop": string|null, "diagramDelta": string }`,
    `- "rootCause": string`,
    `- "impact": string`,
    `- "remediationSteps": array of 1-4 non-destructive steps`,
    `- "generatedPrompt": crisp 14+ year-grade architect prompt tailored to this tab & mode (${cleanMode === 'fix' ? 'zero-regression patch prompt with exact files, invariants, and verification commands' : 'verification, hardening, and observability prompt'})`,
    `Expected vs Actual Flow Context: ${JSON.stringify(flowContext).slice(0, 600)}`,
    `Active Faults: ${JSON.stringify(faults.slice(0, 8))}`,
    `Redacted Tab Telemetry: ${JSON.stringify(summary).slice(0, 1600)}`,
  ].join('\n');

  const attemptedSlots = [];
  let lastReason = 'UPSTREAM_ERROR';
  let lastUpstreamError = null;
  let lastProvider = poolBefore.slots?.find((s) => s.hasKey && s.state === 'ACTIVE')?.provider || 'gemini';
  let effectiveModel = _resolveModelName(model, lastProvider);
  let fetchedFallbackModels = null;
  const maxAttempts = _state.slots.length;

  async function _callProvider(apiKey, provider, modelName, useJsonMime = true) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      if (provider === 'groq') {
        const resp = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          signal: ctrl.signal,
          body: JSON.stringify({
            model: modelName,
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.2,
            ...(useJsonMime ? { response_format: { type: 'json_object' } } : {}),
          }),
        });
        clearTimeout(timer);
        return resp;
      }
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const generationConfig = useJsonMime
        ? { responseMimeType: 'application/json', temperature: 0.2 }
        : { temperature: 0.2 };
      const resp = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig,
        }),
      });
      clearTimeout(timer);
      return resp;
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const slot = selectActiveSlot();
    if (!slot) {
      lastReason = 'ALL_SLOTS_IN_COOLDOWN_24H';
      break;
    }
    const apiKey = _unsealSecret(slot.sealedKey);
    if (!apiKey) {
      attemptedSlots.push(`Slot #${slot.slotIndex + 1} (UNSEAL_ERR)`);
      continue;
    }

    const slotProvider = _detectKeyProvider(apiKey, slot.provider);
    slot.provider = slotProvider;
    lastProvider = slotProvider;
    slot.requestsCount += 1;
    const startedAt = Date.now();
    try {
      let modelUsed = _resolveModelName(model, slotProvider);
      effectiveModel = modelUsed;
      let resp = await _callProvider(apiKey, slotProvider, modelUsed, true);

      // Safe retry-once fallback ONLY on model-not-found (404) or unsupported JSON mime (400)
      if (resp.status === 404 || resp.status === 400) {
        const errBody = await resp.json().catch(() => ({}));
        const errStatus = String(errBody?.error?.status || errBody?.error?.code || '');
        const errMsg = _sanitizeUpstreamMessage(errBody?.error?.message || '');
        const isModelMissing = resp.status === 404 || errStatus === 'NOT_FOUND' || /not found|model_not_found|does not exist|unsupported.*model/i.test(errMsg);
        const isMimeUnsupported = resp.status === 400 && /response_mime_type|responseMimeType|response_format|JSON mode/i.test(errMsg);

        if (isModelMissing) {
          let candidateFallback = slotProvider === 'groq' ? 'llama-3.3-70b-versatile' : 'gemini-2.5-flash-lite';
          if (slotProvider === 'groq') {
            const liveList = await listAvailableModelsAsync(slot.slotIndex);
            if (Array.isArray(liveList.models) && liveList.models.length > 0) {
              fetchedFallbackModels = liveList.models.map((m) => m.id);
              const alt = fetchedFallbackModels.find((id) => id !== modelUsed);
              if (alt) candidateFallback = alt;
            }
          }
          if (modelUsed !== candidateFallback) {
            modelUsed = candidateFallback;
            effectiveModel = modelUsed;
            resp = await _callProvider(apiKey, slotProvider, modelUsed, true);
          } else {
            lastReason = `HTTP_${resp.status}`;
            lastUpstreamError = {
              httpStatus: resp.status,
              status: errStatus || 'NOT_FOUND',
              message: errMsg || `${_providerLabel(slotProvider)} returned HTTP ${resp.status}`,
              provider: slotProvider,
              modelUsed,
              apiVersion: slotProvider === 'groq' ? 'openai/v1' : 'v1beta',
            };
            slot.lastErrorCode = lastReason;
            attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${slotProvider} ${lastReason}: ${lastUpstreamError.status})`);
            break;
          }
        } else if (isMimeUnsupported) {
          resp = await _callProvider(apiKey, slotProvider, modelUsed, false);
        } else {
          lastReason = `HTTP_${resp.status}`;
          lastUpstreamError = {
            httpStatus: resp.status,
            status: errStatus || 'INVALID_ARGUMENT',
            message: errMsg || `${_providerLabel(slotProvider)} returned HTTP ${resp.status}`,
            provider: slotProvider,
            modelUsed,
            apiVersion: slotProvider === 'groq' ? 'openai/v1' : 'v1beta',
          };
          slot.lastErrorCode = lastReason;
          attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${slotProvider} ${lastReason}: ${lastUpstreamError.status})`);
          break;
        }
      }

      const latencyMs = Date.now() - startedAt;

      if (resp.status === 429 || resp.status === 403) {
        await markExhaustedAsync(slot.slotIndex, `HTTP_${resp.status}`);
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${resp.status} -> COOLDOWN_24H)`);
        lastReason = 'ALL_SLOTS_IN_COOLDOWN_24H';
        continue;
      }
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        lastReason = `HTTP_${resp.status}`;
        lastUpstreamError = {
          httpStatus: resp.status,
          status: String(errBody?.error?.status || errBody?.error?.code || lastReason),
          message: _sanitizeUpstreamMessage(errBody?.error?.message || `${_providerLabel(slotProvider)} returned HTTP ${resp.status}`),
          provider: slotProvider,
          modelUsed,
          apiVersion: slotProvider === 'groq' ? 'openai/v1' : 'v1beta',
        };
        slot.lastErrorCode = lastReason;
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${lastReason})`);
        break;
      }

      const data = await resp.json().catch(() => ({}));
      const rawContent = slotProvider === 'groq'
        ? (data?.choices?.[0]?.message?.content || '')
        : (data?.candidates?.[0]?.content?.parts?.[0]?.text || '');
      const parsed = _extractJsonObject(rawContent);
      if (!parsed || typeof parsed.summary !== 'string') {
        lastReason = 'INVALID_JSON_SCHEMA';
        lastUpstreamError = {
          httpStatus: 200,
          status: 'INVALID_JSON_SCHEMA',
          message: 'Model returned non-JSON or missing summary field.',
          provider: slotProvider,
          modelUsed,
          apiVersion: slotProvider === 'groq' ? 'openai/v1' : 'v1beta',
        };
        slot.lastErrorCode = lastReason;
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${lastReason})`);
        break;
      }

      effectiveModel = modelUsed;
      attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${slotProvider} ACTIVE, ${modelUsed}, ${latencyMs}ms)`);
      return _normalizeDiagnosisPayload(parsed, {
        tab: cleanTab,
        mode: cleanMode,
        model: modelUsed,
        flowContext,
        slot,
        attempt,
        latencyMs,
        attemptedSlots,
      });
    } catch (err) {
      lastReason = err?.name === 'AbortError' ? 'UPSTREAM_TIMEOUT' : 'NETWORK_ERR';
      lastUpstreamError = {
        httpStatus: 0,
        status: lastReason,
        message: _sanitizeUpstreamMessage(err?.message || lastReason),
        provider: slotProvider,
        modelUsed: effectiveModel,
        apiVersion: slotProvider === 'groq' ? 'openai/v1' : 'v1beta',
      };
      slot.lastErrorCode = lastReason;
      attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${lastReason})`);
      break;
    }
  }

  const isCooldown = lastReason === 'ALL_SLOTS_IN_COOLDOWN_24H';
  const provName = lastProvider === 'groq' ? 'Groq' : 'Gemini';
  return {
    ok: false,
    status: isCooldown ? 'ALL_SLOTS_COOLDOWN' : 'UPSTREAM_ERROR',
    tab: cleanTab,
    mode: cleanMode,
    provider: lastProvider,
    providerLabel: _providerLabel(lastProvider),
    modelUsed: effectiveModel,
    apiVersion: lastProvider === 'groq' ? 'openai/v1' : 'v1beta',
    provenance: isCooldown ? 'cooldown-exhausted' : 'diagnostic-blocked',
    fallbackReason: lastReason,
    upstreamError: lastUpstreamError,
    availableModels: fetchedFallbackModels || (lastProvider === 'groq' ? CURATED_GROQ_MODELS : CURATED_GEMINI_MODELS),
    actionRequired: isCooldown
      ? `All active ${provName} slots hit 429/403 and rotated to COOLDOWN_24H. Reset Cooldowns or hot-swap a key via /admin or Telegram /addkey.`
      : `Live ${provName} call failed (${lastReason}${lastUpstreamError?.message ? ': ' + lastUpstreamError.message : ''}). Switch model in-place or check key with Test Slot.`,
    generatedPrompt: _buildBlockedPrompt({
      provider: lastProvider,
      modelName: effectiveModel,
      reason: lastReason,
      upstreamMsg: lastUpstreamError?.message || '',
    }),
    attemptedSlots,
  };
}

async function listAvailableModelsAsync(slotIndex = null) {
  await ensureHydratedFromVault(true);
  const idx = slotIndex !== null && slotIndex !== undefined && slotIndex !== '' ? Number(slotIndex) : null;
  const slot = (idx !== null && Number.isInteger(idx) && idx >= 0 && idx < _state.slots.length && _state.slots[idx]?.sealedKey)
    ? _state.slots[idx]
    : selectActiveSlot();
  if (!slot || !slot.sealedKey) {
    return {
      ok: false,
      code: 'KEY_REQUIRED',
      provider: 'gemini',
      models: CURATED_GEMINI_MODELS.map((id) => ({ id, displayName: id, provider: 'gemini' })),
    };
  }
  const apiKey = _unsealSecret(slot.sealedKey);
  const provider = _detectKeyProvider(apiKey, slot.provider);
  slot.provider = provider;
  const curated = (provider === 'groq' ? CURATED_GROQ_MODELS : CURATED_GEMINI_MODELS)
    .map((id) => ({ id, displayName: id, provider }));

  const fetchFn = _overrideFetch || (typeof fetch === 'function' ? fetch : null);
  if (!apiKey || !fetchFn || (process.env.NODE_ENV === 'test' && !_overrideFetch)) {
    return { ok: true, source: 'curated', provider, slotIndex: slot.slotIndex, models: curated };
  }
  try {
    if (provider === 'groq') {
      const resp = await fetchFn('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (!resp.ok) {
        return { ok: false, code: `HTTP_${resp.status}`, provider, slotIndex: slot.slotIndex, models: curated };
      }
      const data = await resp.json().catch(() => ({}));
      const fetched = (Array.isArray(data.data) ? data.data : [])
        .filter((m) => m && m.id && !/whisper|guard|tts/i.test(m.id))
        .map((m) => ({ id: String(m.id), displayName: String(m.id), provider: 'groq' }))
        .slice(0, 25);
      return { ok: true, source: 'groq-v1', provider, slotIndex: slot.slotIndex, models: fetched.length > 0 ? fetched : curated };
    }

    const resp = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    if (!resp.ok) {
      return { ok: false, code: `HTTP_${resp.status}`, provider, slotIndex: slot.slotIndex, models: curated };
    }
    const data = await resp.json().catch(() => ({}));
    const fetched = (Array.isArray(data.models) ? data.models : [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => ({
        id: String(m.name || '').replace(/^models\//, ''),
        displayName: String(m.displayName || m.name || '').slice(0, 80),
        provider: 'gemini',
      }))
      .filter((m) => m.id && /gemini/i.test(m.id))
      .slice(0, 25);
    return {
      ok: true,
      source: 'gemini-v1beta',
      provider,
      slotIndex: slot.slotIndex,
      models: fetched.length > 0 ? fetched : curated,
    };
  } catch (_) {
    return { ok: false, code: 'NETWORK_ERR', provider, slotIndex: slot.slotIndex, models: curated };
  }
}

async function testSlotAsync(slotIndex) {
  await ensureHydratedFromVault(true);
  const idx = Number(slotIndex);
  const slot = Number.isInteger(idx) && idx >= 0 && idx < _state.slots.length ? _state.slots[idx] : null;
  if (!slot || !slot.sealedKey) {
    return { ok: false, slotIndex: idx, code: 'SLOT_UNASSIGNED', message: 'No key assigned to this slot.' };
  }
  const apiKey = _unsealSecret(slot.sealedKey);
  if (!apiKey) {
    return { ok: false, slotIndex: idx, code: 'UNSEAL_FAILED', message: 'Failed to unseal slot key with current vault secret.' };
  }
  const provider = _detectKeyProvider(apiKey, slot.provider);
  slot.provider = provider;
  const fetchFn = _overrideFetch || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn || (process.env.NODE_ENV === 'test' && !_overrideFetch)) {
    return { ok: false, slotIndex: idx, provider, providerLabel: _providerLabel(provider), code: 'TEST_SANDBOX_OFFLINE', keyMask: slot.keyMask, fingerprint: slot.fingerprint, message: 'Live ping skipped in offline test mode.' };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const resp = provider === 'groq'
      ? await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          signal: ctrl.signal,
          body: JSON.stringify({ model: 'llama-3.1-8b-instant', messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 8 }),
        })
      : await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({ contents: [{ parts: [{ text: 'Reply with OK' }] }], generationConfig: { maxOutputTokens: 8 } }),
        });
    clearTimeout(timer);
    if (resp.status === 429 || resp.status === 403) {
      await markExhaustedAsync(idx, `HTTP_${resp.status}`);
      return { ok: false, slotIndex: idx, provider, providerLabel: _providerLabel(provider), code: `HTTP_${resp.status}`, state: 'COOLDOWN_24H', keyMask: slot.keyMask, fingerprint: slot.fingerprint, message: `${_providerLabel(provider)} returned HTTP ${resp.status}; slot moved to COOLDOWN_24H.` };
    }
    if (!resp.ok) {
      slot.lastErrorCode = `HTTP_${resp.status}`;
      return { ok: false, slotIndex: idx, provider, providerLabel: _providerLabel(provider), code: `HTTP_${resp.status}`, keyMask: slot.keyMask, fingerprint: slot.fingerprint, message: `${_providerLabel(provider)} ping failed with HTTP ${resp.status}.` };
    }
    slot.verifiedAt = new Date().toISOString();
    slot.lastErrorCode = null;
    slot.state = 'ACTIVE';
    slot.cooldownUntil = null;
    return { ok: true, slotIndex: idx, provider, providerLabel: _providerLabel(provider), code: 'OK', verifiedAt: slot.verifiedAt, keyMask: slot.keyMask, fingerprint: slot.fingerprint, status: getPoolStatus() };
  } catch (err) {
    clearTimeout(timer);
    const code = err?.name === 'AbortError' ? 'UPSTREAM_TIMEOUT' : 'NETWORK_ERR';
    slot.lastErrorCode = code;
    return { ok: false, slotIndex: idx, provider, providerLabel: _providerLabel(provider), code, keyMask: slot.keyMask, fingerprint: slot.fingerprint, message: `${_providerLabel(provider)} ping error: ${code}` };
  }
}

async function runPromptRequirementAudit({ requirementText = '', source = 'admin' } = {}) {
  const cleanReq = String(requirementText || '').trim().slice(0, 3000);
  if (!cleanReq) {
    return {
      ok: false,
      status: 'INVALID_INPUT',
      fallbackReason: 'EMPTY_REQUIREMENT_TEXT',
      actionRequired: 'Provide a requirement or prompt text to audit.',
    };
  }
  await ensureHydratedFromVault(true);
  const poolBefore = getPoolStatus();
  if (poolBefore.configuredSlots === 0) {
    return {
      ok: false,
      status: 'KEY_REQUIRED',
      provenance: 'key-required',
      fallbackReason: 'NO_KEYS_CONFIGURED',
      actionRequired: 'Assign a Gemini API key in /admin -> Gemini 24h Key Pool or via Telegram /addkey.',
    };
  }
  if (poolBefore.activeCount === 0) {
    return {
      ok: false,
      status: 'ALL_SLOTS_COOLDOWN',
      provenance: 'cooldown-exhausted',
      fallbackReason: 'ALL_SLOTS_IN_COOLDOWN_24H',
      actionRequired: 'All Gemini slots are in COOLDOWN_24H. Reset Cooldowns or hot-swap via /addkey.',
    };
  }
  const fetchFn = _overrideFetch || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn || (process.env.NODE_ENV === 'test' && !_overrideFetch)) {
    return {
      ok: false,
      status: 'KEY_REQUIRED',
      provenance: 'offline-blocked',
      fallbackReason: 'TEST_SANDBOX_OFFLINE',
      actionRequired: 'Live Gemini API calls require network access or an active Gemini slot key.',
    };
  }

  const prompt = [
    'You are a Principal Full-Stack Security Architect (14+ years production experience) auditing a proposed requirement/prompt for AirIsDrop.',
    'Check against AirIsDrop invariants: requireAdminPortal RBAC (401/403), parameterized SQL (WHERE id = ? OR firebase_uid = ?), utf8mb4_0900_ai_ci, createElement+textContent XSS hygiene (zero innerHTML, zero inline handlers, zero Tailwind CDN), Deadfall 0 CULPRIT, and zero raw secret exposure.',
    'Return ONLY valid JSON with exact keys:',
    '- "summary": concise 1-2 sentence assessment',
    '- "positives": array of 2-4 strengths/aligned invariants',
    '- "negatives": array of 0-4 risks, missing edge cases, or security gaps',
    '- "culpritCheck": { "status": "PASS" | "RISK_DETECTED", "risks": array of strings }',
    '- "flowComparison": { "expectedFlow": string, "actualFlow": string, "mismatchDetected": boolean, "diagramDelta": string }',
    '- "readyToBuildPrompt": formatted 14+ year-grade execution agent prompt with exact security rules, files, and verification commands',
    `Source: ${source}`,
    `Requirement / Prompt:\n${cleanReq}`,
  ].join('\n');

  let lastReason = 'UPSTREAM_ERROR';
  const attemptedSlots = [];
  for (let attempt = 0; attempt < _state.slots.length; attempt++) {
    const slot = selectActiveSlot();
    if (!slot) {
      lastReason = 'ALL_SLOTS_IN_COOLDOWN_24H';
      break;
    }
    const apiKey = _unsealSecret(slot.sealedKey);
    if (!apiKey) continue;
    const slotProvider = _detectKeyProvider(apiKey, slot.provider);
    slot.provider = slotProvider;
    const modelUsed = slotProvider === 'groq' ? 'llama-3.3-70b-versatile' : 'gemini-2.5-flash';
    slot.requestsCount += 1;
    const startedAt = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const resp = slotProvider === 'groq'
        ? await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
            signal: ctrl.signal,
            body: JSON.stringify({
              model: modelUsed,
              messages: [{ role: 'user', content: prompt }],
              temperature: 0.2,
              response_format: { type: 'json_object' },
            }),
          })
        : await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${modelUsed}:generateContent?key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ctrl.signal,
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: 'application/json' },
            }),
          });
      clearTimeout(timer);
      const latencyMs = Date.now() - startedAt;
      if (resp.status === 429 || resp.status === 403) {
        await markExhaustedAsync(slot.slotIndex, `HTTP_${resp.status}`);
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${resp.status} -> COOLDOWN_24H)`);
        lastReason = 'ALL_SLOTS_IN_COOLDOWN_24H';
        continue;
      }
      if (!resp.ok) {
        lastReason = `HTTP_${resp.status}`;
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${lastReason})`);
        break;
      }
      const data = await resp.json().catch(() => ({}));
      const rawText = slotProvider === 'groq'
        ? (data?.choices?.[0]?.message?.content || '')
        : (data?.candidates?.[0]?.content?.parts?.[0]?.text || '');
      const parsed = _extractJsonObject(rawText);
      if (!parsed || typeof parsed.summary !== 'string') {
        lastReason = 'INVALID_JSON_SCHEMA';
        attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${lastReason})`);
        break;
      }
      const cc = parsed.culpritCheck && typeof parsed.culpritCheck === 'object' ? parsed.culpritCheck : {};
      const fc = parsed.flowComparison && typeof parsed.flowComparison === 'object' ? parsed.flowComparison : {};
      return {
        ok: true,
        status: 'OK',
        provenance: attempt > 0 ? 'gemini-rotated' : 'gemini-live',
        provider: slotProvider,
        slotUsed: slot.slotIndex,
        slotNumber: slot.slotIndex + 1,
        model: modelUsed,
        latencyMs,
        attemptedSlots,
        summary: String(parsed.summary).slice(0, 400),
        positives: (Array.isArray(parsed.positives) ? parsed.positives : []).map((s) => String(s).slice(0, 240)).slice(0, 6),
        negatives: (Array.isArray(parsed.negatives) ? parsed.negatives : []).map((s) => String(s).slice(0, 240)).slice(0, 6),
        culpritCheck: {
          status: cc.status === 'RISK_DETECTED' ? 'RISK_DETECTED' : 'PASS',
          risks: (Array.isArray(cc.risks) ? cc.risks : []).map((s) => String(s).slice(0, 220)).slice(0, 5),
        },
        flowComparison: {
          expectedFlow: String(fc.expectedFlow || 'Client -> Firebase -> Render -> Aiven MySQL').slice(0, 240),
          actualFlow: String(fc.actualFlow || 'Client -> Firebase -> Render -> Aiven MySQL').slice(0, 240),
          mismatchDetected: Boolean(fc.mismatchDetected),
          diagramDelta: String(fc.diagramDelta || 'Aligned with AirIsDrop invariants.').slice(0, 320),
        },
        readyToBuildPrompt: String(parsed.readyToBuildPrompt || cleanReq).slice(0, 2400),
      };
    } catch (err) {
      clearTimeout(timer);
      lastReason = err?.name === 'AbortError' ? 'UPSTREAM_TIMEOUT' : 'NETWORK_ERR';
      attemptedSlots.push(`Slot #${slot.slotIndex + 1} (${lastReason})`);
      break;
    }
  }
  const isCooldown = lastReason === 'ALL_SLOTS_IN_COOLDOWN_24H';
  return {
    ok: false,
    status: isCooldown ? 'ALL_SLOTS_COOLDOWN' : 'UPSTREAM_ERROR',
    provenance: isCooldown ? 'cooldown-exhausted' : 'upstream-error',
    fallbackReason: lastReason,
    actionRequired: isCooldown
      ? 'All Gemini slots hit 429/403. Reset Cooldowns or hot-swap via /addkey.'
      : `Prompt audit failed (${lastReason}).`,
    attemptedSlots,
  };
}

function _resetForTests() {
  _state.activeIndex = 0;
  _state.hydratedFromDb = false;
  _state.dbAvailable = null;
  _state.persistedSlotIndices.clear();
  _overrideFetch = null;
  _loadEnvKeys();
}

module.exports = {
  MIN_SLOTS,
  MAX_SLOTS,
  DEFAULT_REFILL_MS,
  isVaultKeyConfigured,
  getVaultDiagnostics,
  ensureHydratedFromVault,
  configureSlots,
  configureSlotsAsync,
  selectActiveSlot,
  rotateToNextKey,
  markExhausted,
  markExhaustedAsync,
  resetCooldownsAsync,
  getPoolStatus,
  getPoolStatusAsync,
  testSlotAsync,
  listAvailableModelsAsync,
  CURATED_GEMINI_MODELS,
  CURATED_GROQ_MODELS,
  summarizeContextWindow,
  sanitizeManifest,
  buildDeterministicDiagram,
  synthesizeArchitectureDiagram,
  runAutonomousFolderAgent,
  runAdminAiDiagnosis,
  runPromptRequirementAudit,
  _setFetchForTests,
  _resetForTests,
};
