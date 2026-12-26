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

const DEFAULT_REFILL_MS = 24 * 60 * 60 * 1000;
const MIN_SLOTS = 5;
const MAX_SLOTS = 10;

// Ephemeral/env-derived 256-bit key for encrypting stored slot keys in memory
const _sealKey = crypto
  .createHash('sha256')
  .update(String(process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex')))
  .digest();

function _sealSecret(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', _sealKey, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv, enc, tag };
}

function _unsealSecret(sealed) {
  if (!sealed || !sealed.iv || !sealed.enc || !sealed.tag) return '';
  const decipher = crypto.createDecipheriv('aes-256-gcm', _sealKey, sealed.iv);
  decipher.setAuthTag(sealed.tag);
  return Buffer.concat([decipher.update(sealed.enc), decipher.final()]).toString('utf8');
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
};

function _makeEmptySlot(idx) {
  return {
    slotIndex: idx,
    label: `Account Slot ${idx + 1}`,
    sealedKey: null,
    keyMask: 'unassigned',
    state: 'ACTIVE', // ACTIVE | COOLDOWN_24H
    cooldownUntil: null,
    requestsCount: 0,
    lastErrorCode: null,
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

function _loadEnvKeys() {
  const keys = [];
  const csv = process.env.GEMINI_API_KEYS;
  if (csv) {
    try {
      const parsed = csv.trim().startsWith('[') ? JSON.parse(csv) : csv.split(',');
      if (Array.isArray(parsed)) {
        parsed.map((k) => String(k || '').trim()).filter(Boolean).forEach((k) => keys.push(k));
      }
    } catch (_) {
      csv.split(',').map((k) => k.trim()).filter(Boolean).forEach((k) => keys.push(k));
    }
  }
  for (let i = 1; i <= MAX_SLOTS; i++) {
    const k = (process.env[`GEMINI_API_KEY_${i}`] || '').trim();
    if (k && !keys.includes(k)) keys.push(k);
  }
  const initialCount = Math.max(MIN_SLOTS, Math.min(MAX_SLOTS, keys.length || MIN_SLOTS));
  _state.slots = [];
  _ensureSlotCount(initialCount);
  keys.slice(0, MAX_SLOTS).forEach((raw, idx) => {
    _state.slots[idx].sealedKey = _sealSecret(raw);
    _state.slots[idx].keyMask = _maskKey(raw);
    _state.slots[idx].updatedAt = new Date().toISOString();
  });
}

_loadEnvKeys();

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
  _ensureSlotCount(slotCount);
  for (const entry of slotEntries) {
    const idx = Number(entry?.slotIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= _state.slotCount) continue;
    const slot = _state.slots[idx];
    if (typeof entry.label === 'string' && entry.label.trim()) {
      slot.label = entry.label.trim().slice(0, 64);
    }
    if (typeof entry.apiKey === 'string' && entry.apiKey.trim()) {
      const clean = entry.apiKey.trim();
      slot.sealedKey = _sealSecret(clean);
      slot.keyMask = _maskKey(clean);
      slot.state = 'ACTIVE';
      slot.cooldownUntil = null;
      slot.lastErrorCode = null;
      slot.updatedAt = new Date().toISOString();
    } else if (entry.clearKey === true) {
      slot.sealedKey = null;
      slot.keyMask = 'unassigned';
      slot.state = 'ACTIVE';
      slot.cooldownUntil = null;
      slot.lastErrorCode = null;
      slot.updatedAt = new Date().toISOString();
    }
  }
  return getPoolStatus();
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
    return {
      slotIndex: s.slotIndex,
      label: s.label,
      configured,
      keyMask: s.keyMask,
      state: s.state,
      remainingCooldownSec,
      requestsCount: s.requestsCount,
      lastErrorCode: s.lastErrorCode,
      isCurrent: s.slotIndex === _state.activeIndex,
    };
  });

  return {
    totalSlots: _state.slotCount,
    configuredSlots,
    activeCount,
    cooldownCount,
    activeIndex: _state.activeIndex,
    refillWindowMs: _getRefillMs(),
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

async function synthesizeArchitectureDiagram(manifest = {}, diagnostics = {}) {
  const baseGraph = buildDeterministicDiagram(manifest, diagnostics);
  const slot = selectActiveSlot();
  if (!slot || process.env.NODE_ENV === 'test') {
    return baseGraph;
  }

  // Optional live Gemini enrichment when an active key slot is configured
  const apiKey = _unsealSecret(slot.sealedKey);
  if (!apiKey) return baseGraph;

  const safe = sanitizeManifest(manifest);
  const prompt = [
    'Summarize the provided redacted AirIsDrop architecture manifest into a JSON object with a single key "insights" (array of up to 4 concise strings).',
    `Files (${safe.files.length}): ${safe.files.slice(0, 40).map((f) => f.path).join(', ')}`,
  ].join('\n');

  try {
    slot.requestsCount += 1;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    });
    if (resp.status === 429 || resp.status === 403) {
      markExhausted(slot.slotIndex, `HTTP_${resp.status}`);
      return baseGraph;
    }
    if (!resp.ok) {
      slot.lastErrorCode = `HTTP_${resp.status}`;
      return baseGraph;
    }
    const data = await resp.json().catch(() => ({}));
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    baseGraph.source = 'gemini';
    baseGraph.geminiSlotUsed = slot.slotIndex;
    baseGraph.geminiSummary = text.slice(0, 600);
    return baseGraph;
  } catch (err) {
    slot.lastErrorCode = 'NETWORK_ERR';
    return baseGraph;
  }
}

function _resetForTests() {
  _state.activeIndex = 0;
  _loadEnvKeys();
}

module.exports = {
  MIN_SLOTS,
  MAX_SLOTS,
  DEFAULT_REFILL_MS,
  configureSlots,
  selectActiveSlot,
  rotateToNextKey,
  markExhausted,
  getPoolStatus,
  summarizeContextWindow,
  sanitizeManifest,
  buildDeterministicDiagram,
  synthesizeArchitectureDiagram,
  _resetForTests,
};
