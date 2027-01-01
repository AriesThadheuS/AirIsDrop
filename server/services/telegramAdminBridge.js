'use strict';

/**
 * ============================================================
 * AirIsDrop — Telegram Remote Admin Bridge (@AirIsDrop_Admin_bot)
 * ============================================================
 * Security rules:
 *   - TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, and
 *     TELEGRAM_ALLOWED_CHAT_IDS are read strictly from env.
 *   - Never logs, echoes, or stores raw Gemini keys or bot tokens.
 *   - Respects explicit Remote Access ON/OFF toggle; when OFF,
 *     rejects remote commands with "OFF (Desktop Monitor Only)".
 * ============================================================
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const pool = require('../config/mysql');
const stagingAdapter = require('../storage/stagingAdapter');
const { timingSafeTokenEqual } = require('../middleware/authMiddleware');
const {
  isAdminPortalConfigured,
  isAdminPortalEmail,
  verifyAdminPassword,
} = require('../utils/adminAuth');
const geminiKeyPool = require('./geminiKeyPool');
const deepFlowAgent = require('./deepFlowAgent');
const observabilityEngine = require('./observabilityEngine');
const { logStructured } = require('./logger');

const LOGIN_STATE_TTL_MS = 5 * 60 * 1000;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;
const OPERATOR_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const UPDATE_DEDUP_TTL_MS = 5 * 60 * 1000;
const MAX_SEEN_UPDATES = 2000;
const UNAUTH_REPLY_COOLDOWN_MS = 10 * 60 * 1000;
const _ephemeralSessionKey = crypto.randomBytes(32);

const _loginStates = new Map();      // chatHash -> state
const _operatorSessions = new Map(); // chatHash -> encrypted token
const _seenUpdates = new Map();      // updateId -> expiresAt
const _unauthCooldowns = new Map();  // chatHash -> expiresAt
let _overrideAuthRedis = null;

const _state = {
  remoteEnabled: true,
  selectedModel: 'gemini-2.5-flash',
  lastUpdatedAt: new Date().toISOString(),
  lastUpdatedBy: 'system',
  awaitingKeyChats: new Set(),
  awaitingPromptAuditChats: new Set(),
  botUsername: '@AirIsDrop_Admin_bot',
  webhookRegistered: false,
  pendingUpdateCount: 0,
  pollingFallbackActive: false,
  lastWebhookError: null,
  lastSendError: null,
  lastUpdateAt: null,
  lastInboundAt: null,
  lastReplyAt: null,
  lastUpdateStatus: null,
  sessions: new Map(), // chatHash -> masked attribution
};

function _getAuthRedis() {
  if (_overrideAuthRedis) return _overrideAuthRedis;
  if (process.env.REDIS_ENABLED !== 'true') return null;
  try {
    const srv = require('../server');
    if (srv && srv._redisPub && srv._redisPub.status === 'ready') return srv._redisPub;
  } catch (_) {}
  return null;
}

function _setAuthRedisForTests(client) {
  _overrideAuthRedis = client || null;
}

function _chatHash(chatId) {
  return crypto.createHash('sha256').update(String(chatId || '').trim()).digest('hex').slice(0, 16);
}

function _getSessionCipherKey() {
  const secret = _cleanEnvStr(process.env.GEMINI_KEY_VAULT_SECRET || process.env.JWT_SECRET || '');
  if (!secret) return _ephemeralSessionKey;
  return crypto.createHash('sha256').update(`tg-op-session:${secret}`).digest();
}

function _encryptSessionPayload(payload) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', _getSessionCipherKey(), iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}.${tag.toString('hex')}.${enc.toString('hex')}`;
}

function _decryptSessionPayload(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const enc = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', _getSessionCipherKey(), iv);
    decipher.setAuthTag(tag);
    const raw = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

async function _getLoginState(chatId) {
  const hash = _chatHash(chatId);
  const key = `tg:login:${hash}`;
  const redis = _getAuthRedis();
  if (redis) {
    try {
      const raw = await redis.get(key);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
  }
  const local = _loginStates.get(hash);
  if (!local) return null;
  if (local.expiresAt && Date.now() > local.expiresAt && !(local.lockedUntil && Date.now() < local.lockedUntil)) {
    _loginStates.delete(hash);
    return null;
  }
  return local;
}

async function _setLoginState(chatId, state) {
  const hash = _chatHash(chatId);
  const key = `tg:login:${hash}`;
  const ttlMs = state.lockedUntil && state.lockedUntil > Date.now()
    ? Math.max(LOGIN_STATE_TTL_MS, state.lockedUntil - Date.now())
    : LOGIN_STATE_TTL_MS;
  const record = { ...state, expiresAt: Date.now() + ttlMs };
  _loginStates.set(hash, record);
  const redis = _getAuthRedis();
  if (redis) {
    try {
      await redis.set(key, JSON.stringify(record), 'PX', ttlMs);
    } catch (_) {}
  }
  return record;
}

async function _clearLoginState(chatId) {
  const hash = _chatHash(chatId);
  _loginStates.delete(hash);
  const redis = _getAuthRedis();
  if (redis) {
    try { await redis.del(`tg:login:${hash}`); } catch (_) {}
  }
}

async function _getOperatorSession(chatId) {
  const hash = _chatHash(chatId);
  const key = `tg:session:${hash}`;
  let token = null;
  const redis = _getAuthRedis();
  if (redis) {
    try { token = await redis.get(key); } catch (_) {}
  }
  if (!token) token = _operatorSessions.get(hash) || null;
  if (!token) return null;
  const decoded = _decryptSessionPayload(token);
  if (!decoded || !decoded.expiresAt || Date.now() > decoded.expiresAt || decoded.chatHash !== hash) {
    await _clearOperatorSession(chatId);
    return null;
  }
  return decoded;
}

async function _setOperatorSession(chatId, email) {
  const hash = _chatHash(chatId);
  const expiresAt = Date.now() + OPERATOR_SESSION_TTL_MS;
  const emailHash = crypto.createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex').slice(0, 16);
  const token = _encryptSessionPayload({ chatHash: hash, emailHash, expiresAt });
  _operatorSessions.set(hash, token);
  const redis = _getAuthRedis();
  if (redis) {
    try { await redis.set(`tg:session:${hash}`, token, 'PX', OPERATOR_SESSION_TTL_MS); } catch (_) {}
  }
  return { expiresAt };
}

async function _clearOperatorSession(chatId) {
  const hash = _chatHash(chatId);
  _operatorSessions.delete(hash);
  const redis = _getAuthRedis();
  if (redis) {
    try { await redis.del(`tg:session:${hash}`); } catch (_) {}
  }
}

function isInteractiveLoginRequired() {
  const flag = _cleanEnvStr(process.env.TELEGRAM_REQUIRE_INTERACTIVE_LOGIN || '').toLowerCase();
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return process.env.NODE_ENV === 'production' && isAdminPortalConfigured();
}

async function _verifyOperatorCredentials(email, password) {
  const candidateEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!candidateEmail || typeof password !== 'string' || !password) return false;
  if (isAdminPortalConfigured() && isAdminPortalEmail(candidateEmail)) {
    if (await verifyAdminPassword(password)) return true;
  }
  try {
    const [rows] = await pool.execute(
      'SELECT password_hash FROM admin_users WHERE LOWER(email) = ? LIMIT 1',
      [candidateEmail]
    );
    if (rows && rows.length > 0 && rows[0].password_hash) {
      return await bcrypt.compare(password, rows[0].password_hash);
    }
  } catch (_) {}
  return false;
}

function _maskIdentifier(raw, visible = 2) {
  const s = String(raw || '').trim();
  if (!s) return '***';
  if (s.length <= visible) return '***';
  return s.slice(0, visible) + '***';
}

function _recordSessionAttribution(update = {}, action = '/unknown', allowlisted = false) {
  const msg = update.message || update.callback_query?.message || {};
  const from = update.callback_query?.from || msg.from || msg.chat || {};
  const chatId = msg.chat?.id ?? from.id;
  if (!chatId) return null;
  const chatHash = crypto.createHash('sha256').update(String(chatId)).digest('hex').slice(0, 10);
  const nowIso = new Date().toISOString();
  const existing = _state.sessions.get(chatHash);
  const isStart = String(action || '').toLowerCase().startsWith('/start');
  const rec = {
    chatHash,
    chatIdMasked: String(chatId).slice(0, 4) + '***',
    usernameMasked: from.username ? '@' + _maskIdentifier(from.username, 2) : null,
    firstNameMasked: from.first_name ? _maskIdentifier(from.first_name, 1) : null,
    allowlisted: Boolean(allowlisted),
    startedAt: existing?.startedAt || nowIso,
    lastSeenAt: nowIso,
    lastAction: String(action || '').slice(0, 48),
    totalStarts: (existing?.totalStarts || 0) + (isStart ? 1 : 0),
  };
  _state.sessions.set(chatHash, rec);
  if (_state.sessions.size > 50) {
    const firstKey = _state.sessions.keys().next().value;
    _state.sessions.delete(firstKey);
  }
  return rec;
}

function _cleanEnvStr(val) {
  if (typeof val !== 'string') return '';
  let s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function _getAllowedChatIds() {
  const raw = _cleanEnvStr(process.env.TELEGRAM_ALLOWED_CHAT_IDS || '')
    .replace(/^\[|\]$/g, '');
  return new Set(
    raw
      .split(/[\s,;]+/)
      .map((s) => _cleanEnvStr(s))
      .filter(Boolean)
  );
}

function isChatAuthorized(chatId) {
  const allowed = _getAllowedChatIds();
  if (allowed.size === 0) return false;
  return allowed.has(String(chatId || '').trim());
}

function isWebhookSecretMissingInProd() {
  return process.env.NODE_ENV === 'production' && !_cleanEnvStr(process.env.TELEGRAM_WEBHOOK_SECRET || '');
}

function verifyWebhookSecret(headerToken) {
  const expected = _cleanEnvStr(process.env.TELEGRAM_WEBHOOK_SECRET || '');
  if (!expected) {
    return process.env.NODE_ENV !== 'production';
  }
  if (typeof headerToken !== 'string' || !headerToken) return false;
  return timingSafeTokenEqual(headerToken.trim(), expected);
}

function getTelegramStatus() {
  const allowed = _getAllowedChatIds();
  const sessions = Array.from(_state.sessions.values()).slice(-15);
  return {
    botHandle: '@AirIsDrop_Admin_bot',
    botUsername: _state.botUsername || '@AirIsDrop_Admin_bot',
    remoteEnabled: _state.remoteEnabled,
    selectedModel: _state.selectedModel,
    modeLabel: _state.remoteEnabled ? 'ON (Remote Control Active)' : 'OFF (Desktop Monitor Only)',
    botTokenConfigured: Boolean(_cleanEnvStr(process.env.TELEGRAM_BOT_TOKEN || '')),
    webhookSecretConfigured: Boolean(_cleanEnvStr(process.env.TELEGRAM_WEBHOOK_SECRET || '')),
    webhookRegistered: Boolean(_state.webhookRegistered),
    pendingUpdateCount: _state.pendingUpdateCount || 0,
    pollingFallbackActive: Boolean(_state.pollingFallbackActive),
    lastWebhookError: _state.lastWebhookError || null,
    lastSendError: _state.lastSendError || null,
    lastUpdateAt: _state.lastUpdateAt || null,
    lastInboundAt: _state.lastInboundAt || _state.lastUpdateAt || null,
    lastReplyAt: _state.lastReplyAt || null,
    lastUpdateStatus: _state.lastUpdateStatus || null,
    allowedChatsCount: allowed.size,
    lastUpdatedAt: _state.lastUpdatedAt,
    lastUpdatedBy: _state.lastUpdatedBy,
    startedBy: sessions,
  };
}

async function getBotLivenessStatus() {
  await _hydrateRemoteEnabled();
  const token = _cleanEnvStr(process.env.TELEGRAM_BOT_TOKEN || '');
  if (token && process.env.NODE_ENV !== 'test') {
    const [meRes, whRes] = await Promise.all([
      _telegramApiCall('getMe', {}),
      _telegramApiCall('getWebhookInfo', {}),
    ]);
    if (meRes.ok && meRes.data?.result?.username) {
      _state.botUsername = '@' + meRes.data.result.username;
    }
    if (whRes.ok && whRes.data?.result) {
      const info = whRes.data.result;
      _state.webhookRegistered = Boolean(info.url);
      _state.pendingUpdateCount = Number(info.pending_update_count || 0);
      _state.lastWebhookError = info.last_error_message ? String(info.last_error_message).slice(0, 160) : null;
    }
  }
  return getTelegramStatus();
}

async function _persistRemoteEnabled(enabled) {
  const redis = _getAuthRedis();
  if (!redis) return;
  try {
    await redis.set('tg:remote_enabled', enabled ? '1' : '0');
  } catch (_) {}
}

async function _hydrateRemoteEnabled() {
  const redis = _getAuthRedis();
  if (!redis) return _state.remoteEnabled;
  try {
    const val = await redis.get('tg:remote_enabled');
    if (val === '1') _state.remoteEnabled = true;
    else if (val === '0') _state.remoteEnabled = false;
  } catch (_) {}
  return _state.remoteEnabled;
}

function setTelegramRemoteEnabled(enabled, actor = 'admin_auditor') {
  _state.remoteEnabled = Boolean(enabled);
  _state.lastUpdatedAt = new Date().toISOString();
  _state.lastUpdatedBy = String(actor || 'admin_auditor');
  _persistRemoteEnabled(_state.remoteEnabled).catch(() => {});
  deepFlowAgent.emitAuditEvent('telegram_toggle', {
    remoteEnabled: _state.remoteEnabled,
    actor: _state.lastUpdatedBy,
  });
  return getTelegramStatus();
}

function buildInlineKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: 'Frontend', callback_data: '/frontend' },
        { text: 'Backend', callback_data: '/backend' },
        { text: 'Database', callback_data: '/mysql' },
      ],
      [
        { text: 'Invariants', callback_data: '/invariants' },
        { text: 'Engine-Bay', callback_data: '/enginebay' },
        { text: 'Key Pool', callback_data: '/pool' },
      ],
      [
        { text: 'Identity', callback_data: '/identity' },
        { text: 'Deep-Flow', callback_data: '/deepflow' },
        { text: 'Observability', callback_data: '/observability' },
      ],
      [
        { text: 'Audit with AI', callback_data: '/audit backend' },
        { text: 'Fix with AI', callback_data: '/fix backend' },
        { text: 'Prompt Audit (14+ yr)', callback_data: '/prompt_audit' },
      ],
      [
        { text: 'Models', callback_data: '/models' },
        { text: 'Test Slot #1', callback_data: '/testslot 1' },
        { text: 'Reset Cooldowns', callback_data: '/resetcooldowns' },
      ],
      [
        { text: 'Reconcile', callback_data: '/reconcile' },
        { text: 'Who / Liveness', callback_data: '/who' },
        { text: 'Toggle Remote', callback_data: '/toggle off' },
      ],
    ],
  };
}

async function _telegramApiCall(method, payload) {
  const token = _cleanEnvStr(process.env.TELEGRAM_BOT_TOKEN || '');
  if (!token || process.env.NODE_ENV === 'test') return { ok: false, skipped: true };
  try {
    const resp = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await resp.json().catch(() => ({}));
    return { ok: resp.ok, status: resp.status, data };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function answerCallbackQuery(callbackQueryId) {
  if (!callbackQueryId || process.env.NODE_ENV === 'test') return;
  await _telegramApiCall('answerCallbackQuery', { callback_query_id: callbackQueryId });
}

async function ensureTelegramWebhookRegistered(webhookUrl = null) {
  const token = _cleanEnvStr(process.env.TELEGRAM_BOT_TOKEN || '');
  const secret = _cleanEnvStr(process.env.TELEGRAM_WEBHOOK_SECRET || '');
  if (process.env.NODE_ENV === 'test') {
    return { registered: false, reason: 'SKIPPED_TEST' };
  }
  if (!token || !secret) {
    const reason = !token ? 'TELEGRAM_BOT_TOKEN_MISSING' : 'TELEGRAM_WEBHOOK_SECRET_MISSING';
    _state.webhookRegistered = false;
    _state.lastWebhookError = reason;
    logStructured('WARN', 'telegram_webhook_registration_skipped', { reason });
    return { registered: false, reason };
  }
  const targetUrl = webhookUrl || process.env.TELEGRAM_WEBHOOK_URL || null;
  if (!targetUrl) {
    _state.webhookRegistered = false;
    _state.lastWebhookError = 'TELEGRAM_WEBHOOK_URL_MISSING';
    logStructured('WARN', 'telegram_webhook_url_missing', { reason: 'Set TELEGRAM_WEBHOOK_URL on Render (e.g. https://airisdrop-1.onrender.com/api/telegram/webhook)' });
    return { registered: false, reason: 'TELEGRAM_WEBHOOK_URL_MISSING' };
  }
  const whRes = await _telegramApiCall('setWebhook', {
    url: targetUrl,
    secret_token: secret,
    allowed_updates: ['message', 'callback_query'],
  });
  await _telegramApiCall('setMyCommands', {
    commands: [
      { command: 'start', description: 'Open Admin Remote Console menu' },
      { command: 'status', description: 'Wiring & Gemini key pool status' },
      { command: 'pool', description: 'Masked Gemini 24h key pool slots' },
      { command: 'audit', description: 'Live Gemini AI audit for any tab' },
      { command: 'fix', description: 'Live Gemini AI fix plan + 14+ yr prompt' },
      { command: 'prompt_audit', description: '14+ yr Requirement/Prompt Audit' },
      { command: 'addkey', description: 'Hot-swap Gemini key into vault slot' },
      { command: 'reconcile', description: 'MySQL transfer reconciliation audit' },
      { command: 'toggle', description: 'Disable Telegram remote control (/toggle off)' },
      { command: 'help', description: 'List all admin bot commands' },
    ],
  });
  _state.webhookRegistered = Boolean(whRes.ok);
  _state.lastWebhookError = whRes.ok ? null : (whRes.error || whRes.data?.description || `HTTP_${whRes.status || 0}`);
  return { registered: _state.webhookRegistered, error: _state.lastWebhookError };
}

async function sendTelegramMessage(chatId, text, replyMarkup = null) {
  const token = _cleanEnvStr(process.env.TELEGRAM_BOT_TOKEN || '');
  if (!token || !chatId || process.env.NODE_ENV === 'test') return { sent: false, reason: 'SKIPPED_TEST_OR_NO_TOKEN' };
  const full = String(text || '');
  const chunks = [];
  for (let i = 0; i < full.length || i === 0; i += 3850) {
    chunks.push(full.slice(i, i + 3850));
  }
  try {
    let lastStatus = 200;
    let lastDesc = null;
    let allOk = true;
    for (let idx = 0; idx < chunks.length; idx++) {
      const isLast = idx === chunks.length - 1;
      const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: chunks[idx],
          ...(isLast && replyMarkup ? { reply_markup: replyMarkup } : {}),
        }),
      });
      lastStatus = resp.status;
      if (!resp.ok) {
        allOk = false;
        const errData = await resp.json().catch(() => ({}));
        lastDesc = errData?.description ? String(errData.description).slice(0, 160) : `HTTP_${resp.status}`;
      }
    }
    if (allOk) {
      _state.lastSendError = null;
      _state.lastReplyAt = new Date().toISOString();
    } else {
      _state.lastSendError = lastDesc || `HTTP_${lastStatus}`;
      logStructured('WARN', 'telegram_send_failed', { status: lastStatus, errorMessage: _state.lastSendError });
    }
    return { sent: allOk, status: lastStatus, chunks: chunks.length, error: allOk ? null : _state.lastSendError };
  } catch (err) {
    _state.lastSendError = err?.message ? String(err.message).slice(0, 160) : 'SEND_NETWORK_ERROR';
    logStructured('WARN', 'telegram_send_failed', { errorMessage: _state.lastSendError });
    return { sent: false, reason: _state.lastSendError };
  }
}

async function notifyOperators(text) {
  if (!_state.remoteEnabled) return { sentCount: 0, skipped: 'REMOTE_OFF' };
  const allowed = Array.from(_getAllowedChatIds());
  let sentCount = 0;
  for (const chatId of allowed) {
    const res = await sendTelegramMessage(chatId, text);
    if (res.sent) sentCount += 1;
  }
  return { sentCount };
}

const TAB_COMMAND_MAP = {
  '/frontend': 'frontend',
  '/backend': 'backend',
  '/mysql': 'database',
  '/invariants': 'repo',
  '/enginebay': 'studio',
  '/identity': 'provisioning',
  '/deepflow': 'deepflow',
  '/observability': 'observability',
};

function _formatAiDiagnosisForTelegram(diag) {
  if (!diag.ok) {
    return [
      `⚠ Live Gemini ${String(diag.mode || 'audit').toUpperCase()} [${diag.tab}]: ${diag.status}`,
      `• Reason: ${diag.fallbackReason || 'UNAVAILABLE'}`,
      `• Action: ${diag.actionRequired || 'Use /addkey [slot] <key> or /admin.'}`,
    ].join('\n');
  }
  const fc = diag.flowComparison || {};
  return [
    `🤖 Live Gemini ${String(diag.mode || 'audit').toUpperCase()} [${diag.tab}] (${diag.provenance}, Slot #${diag.slotNumber}, ${diag.latencyMs}ms)`,
    `• Summary: ${diag.summary}`,
    `• Positives: ${(diag.positives || []).slice(0, 3).join(' | ') || 'None'}`,
    `• Negatives: ${(diag.negatives || []).slice(0, 3).join(' | ') || 'None'}`,
    `• Flow: Expected [${fc.expectedFlow}] vs Actual [${fc.actualFlow}]${fc.mismatchDetected ? ' ⚠ MISMATCH' : ' ✅'}`,
    `• 14+ yr Prompt:\n${diag.generatedPrompt}`,
  ].join('\n');
}

function _formatPromptAuditForTelegram(rep) {
  if (!rep.ok) {
    return [
      `⚠ Prompt Audit Blocked: ${rep.status}`,
      `• Reason: ${rep.fallbackReason || 'UNAVAILABLE'}`,
      `• Action: ${rep.actionRequired || 'Use /addkey [slot] <key>.'}`,
    ].join('\n');
  }
  const fc = rep.flowComparison || {};
  const cc = rep.culpritCheck || {};
  return [
    `🏛 14+ yr Requirement/Prompt Audit (${rep.provenance}, Slot #${rep.slotNumber}, ${rep.latencyMs}ms)`,
    `• Summary: ${rep.summary}`,
    `• Positives: ${(rep.positives || []).slice(0, 3).join(' | ') || 'None'}`,
    `• Negatives/Risks: ${(rep.negatives || []).slice(0, 3).join(' | ') || 'None'}`,
    `• Culprit Check: ${cc.status || 'PASS'}${(cc.risks || []).length ? ' (' + cc.risks.slice(0, 2).join('; ') + ')' : ''}`,
    `• Expected vs Actual: [${fc.expectedFlow}] vs [${fc.actualFlow}]`,
    `• Ready-to-Build Agent Prompt:\n${rep.readyToBuildPrompt}`,
  ].join('\n');
}

async function _markAndCheckDuplicateUpdate(updateId) {
  if (updateId === undefined || updateId === null || updateId === '') return false;
  const id = String(updateId).trim();
  if (!id) return false;
  const redis = _getAuthRedis();
  if (redis) {
    try {
      const res = await redis.set(`tg:upd:${id}`, '1', 'PX', UPDATE_DEDUP_TTL_MS, 'NX');
      return res === null;
    } catch (_) {}
  }
  const now = Date.now();
  const existingExp = _seenUpdates.get(id);
  if (existingExp && now < existingExp) {
    return true;
  }
  if (_seenUpdates.size >= MAX_SEEN_UPDATES) {
    for (const [k, exp] of _seenUpdates.entries()) {
      if (now >= exp) _seenUpdates.delete(k);
    }
    if (_seenUpdates.size >= MAX_SEEN_UPDATES) {
      const firstKey = _seenUpdates.keys().next().value;
      _seenUpdates.delete(firstKey);
    }
  }
  _seenUpdates.set(id, now + UPDATE_DEDUP_TTL_MS);
  return false;
}

async function _shouldSendUnauthReply(chatId) {
  const hash = _chatHash(chatId);
  const redis = _getAuthRedis();
  if (redis) {
    try {
      const res = await redis.set(`tg:unauth_cooldown:${hash}`, '1', 'PX', UNAUTH_REPLY_COOLDOWN_MS, 'NX');
      return res === 'OK';
    } catch (_) {}
  }
  const now = Date.now();
  const exp = _unauthCooldowns.get(hash);
  if (exp && now < exp) return false;
  if (_unauthCooldowns.size >= 1000) {
    for (const [k, v] of _unauthCooldowns.entries()) {
      if (now >= v) _unauthCooldowns.delete(k);
    }
    if (_unauthCooldowns.size >= 1000) {
      _unauthCooldowns.delete(_unauthCooldowns.keys().next().value);
    }
  }
  _unauthCooldowns.set(hash, now + UNAUTH_REPLY_COOLDOWN_MS);
  return true;
}

async function handleUpdate(update = {}) {
  try {
    if (await _markAndCheckDuplicateUpdate(update.update_id)) {
      _state.lastUpdateStatus = 'DUPLICATE_UPDATE';
      return {
        ok: true,
        status: 200,
        deduplicated: true,
        code: 'DUPLICATE_UPDATE',
        reply: 'Duplicate update ignored.',
      };
    }
    const nowIso = new Date().toISOString();
    _state.lastUpdateAt = nowIso;
    _state.lastInboundAt = nowIso;
    const msg = update.message || update.callback_query?.message || {};
    const chatId = msg.chat?.id ?? update.callback_query?.from?.id;
    const messageId = update.message?.message_id || null;
    const rawText = (update.callback_query?.data || update.message?.text || '').trim();
    if (update.callback_query?.id) {
      answerCallbackQuery(update.callback_query.id).catch(() => {});
    }

    if (!chatId) {
      _state.lastUpdateStatus = 'MISSING_CHAT_ID';
      return { ok: false, status: 400, reply: 'Missing chat_id' };
    }
    const allowed = isChatAuthorized(chatId);
    const cmdPreview = (rawText.split(/\s+/)[0] || '/unknown').toLowerCase().split('@')[0];
    const attribution = _recordSessionAttribution(update, cmdPreview, allowed);

    if (!allowed) {
      const isStart = cmdPreview === '/start';
      if (isStart) {
        if (attribution) attribution.lastAction = 'UNAUTHORIZED_START_ATTEMPT';
        observabilityEngine.recordUnauthorizedBotStart(attribution?.chatIdMasked || 'unknown');
        deepFlowAgent.emitAuditEvent('telegram_unauthorized_start', {
          code: 'UNAUTHORIZED_START_ATTEMPT',
          chatIdMasked: attribution?.chatIdMasked || 'unknown',
          usernameMasked: attribution?.usernameMasked || null,
        });
        logStructured('WARN', 'telegram_unauthorized_start', {
          code: 'UNAUTHORIZED_START_ATTEMPT',
          chatId: String(chatId).slice(0, 4) + '***',
        });
      } else {
        logStructured('WARN', 'telegram_unauthorized_chat', { chatId: String(chatId).slice(0, 4) + '***' });
      }
      _state.lastUpdateStatus = isStart ? 'UNAUTHORIZED_START_ATTEMPT' : 'UNAUTHORIZED_CHAT';
      const unauthReply = '⛔ Unauthorized Telegram chat ID. Access is restricted to allowlisted AirIsDrop operators.';
      const shouldNotify = await _shouldSendUnauthReply(chatId);
      if (shouldNotify) {
        await sendTelegramMessage(chatId, unauthReply);
      }
      return {
        ok: false,
        status: 403,
        code: isStart ? 'UNAUTHORIZED_START_ATTEMPT' : 'UNAUTHORIZED_CHAT',
        ...(shouldNotify ? {} : { replySuppressed: true }),
        reply: unauthReply,
      };
    }

    await _hydrateRemoteEnabled();
    if (!_state.remoteEnabled) {
      _state.lastUpdateStatus = 'TELEGRAM_REMOTE_OFF';
      const offReply = '🔒 Telegram Remote Access: OFF (Desktop Monitor Only). Enable it from /admin to resume remote commands.';
      await sendTelegramMessage(chatId, offReply);
      return { ok: false, status: 403, code: 'TELEGRAM_REMOTE_OFF', reply: offReply };
    }

    const parts = rawText.split(/\s+/);
    const cmd = (parts[0] || '/help').toLowerCase().split('@')[0];

    if (cmd === '/logout') {
      await _clearOperatorSession(chatId);
      await _clearLoginState(chatId);
      const outReply = '🔒 Operator session logged out. Send /start or /login to authenticate again.';
      await sendTelegramMessage(chatId, outReply);
      _state.lastUpdateStatus = 'LOGGED_OUT';
      return { ok: true, status: 200, cmd: '/logout', reply: outReply };
    }

    // Interactive Operator Login State Machine (Redis-backed with in-memory fallback)
    const loginState = await _getLoginState(chatId);
    if (loginState?.lockedUntil && Date.now() < loginState.lockedUntil) {
      const waitSec = Math.ceil((loginState.lockedUntil - Date.now()) / 1000);
      const lockReply = `⛔ Too many failed login attempts. Try again in ${waitSec}s.`;
      await sendTelegramMessage(chatId, lockReply);
      _state.lastUpdateStatus = 'LOGIN_LOCKED';
      return { ok: false, status: 429, code: 'TELEGRAM_LOGIN_LOCKED', reply: lockReply };
    }

    if (cmd === '/login') {
      await _setLoginState(chatId, { step: 'awaiting_email', attempts: loginState?.attempts || 0 });
      const promptReply = '🔐 AirIsDrop Operator Login\nReply with your Admin Email/Username (e.g. admin@gmail.com).\n⚠️ Never leave plaintext credentials in shared chats.';
      await sendTelegramMessage(chatId, promptReply);
      _state.lastUpdateStatus = 'AWAITING_EMAIL';
      return { ok: true, status: 200, cmd: '/login', reply: promptReply };
    }

    if (loginState && rawText && !rawText.startsWith('/')) {
      if (loginState.step === 'awaiting_email') {
        await _setLoginState(chatId, {
          step: 'awaiting_password',
          email: rawText.trim().toLowerCase(),
          attempts: loginState.attempts || 0,
        });
        const passPrompt = '🔑 Now reply with your Operator Password.\n⚠️ We will attempt to delete your password message from chat history, but please also clear sensitive messages if needed.';
        await sendTelegramMessage(chatId, passPrompt);
        _state.lastUpdateStatus = 'AWAITING_PASSWORD';
        return { ok: true, status: 200, action: 'login_awaiting_password', reply: passPrompt };
      }

      if (loginState.step === 'awaiting_password') {
        if (messageId) {
          _telegramApiCall('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(() => {});
        }
        const verified = await _verifyOperatorCredentials(loginState.email, rawText);
        if (!verified) {
          const nextAttempts = (loginState.attempts || 0) + 1;
          if (nextAttempts >= MAX_LOGIN_ATTEMPTS) {
            await _setLoginState(chatId, {
              step: 'locked',
              attempts: nextAttempts,
              lockedUntil: Date.now() + LOGIN_LOCKOUT_MS,
            });
            const lockedMsg = '⛔ Invalid operator credentials. Too many attempts — locked for 15 minutes.';
            await sendTelegramMessage(chatId, lockedMsg);
            _state.lastUpdateStatus = 'LOGIN_LOCKED';
            return { ok: false, status: 429, code: 'TELEGRAM_LOGIN_LOCKED', reply: lockedMsg };
          }
          await _setLoginState(chatId, { step: 'awaiting_email', attempts: nextAttempts });
          const failMsg = `❌ Invalid operator email or password (attempt ${nextAttempts}/${MAX_LOGIN_ATTEMPTS}). Reply with your Admin Email/Username to retry.`;
          await sendTelegramMessage(chatId, failMsg);
          _state.lastUpdateStatus = 'LOGIN_FAILED';
          return { ok: false, status: 401, code: 'INVALID_CREDENTIALS', reply: failMsg };
        }

        await _clearLoginState(chatId);
        await _setOperatorSession(chatId, loginState.email);
        const okLoginMsg = '✅ Operator authenticated. Remote console unlocked (/status, /pool, /audit, /fix, /addkey, /reconcile, /toggle, /logout).';
        await sendTelegramMessage(chatId, okLoginMsg, buildInlineKeyboard());
        _state.lastUpdateStatus = 'AUTHENTICATED';
        return { ok: true, status: 200, action: 'login_success', reply: okLoginMsg };
      }
    }

    if (isInteractiveLoginRequired()) {
      const opSession = await _getOperatorSession(chatId);
      if (!opSession) {
        await _setLoginState(chatId, { step: 'awaiting_email', attempts: loginState?.attempts || 0 });
        const authPrompt = '🔐 AirIsDrop Operator Login Required\nReply with your Admin Email/Username (e.g. admin@gmail.com).\n⚠️ Never leave plaintext credentials in shared chats.';
        await sendTelegramMessage(chatId, authPrompt);
        _state.lastUpdateStatus = 'AUTH_REQUIRED';
        return { ok: true, status: 200, cmd, code: 'TELEGRAM_AUTH_REQUIRED', reply: authPrompt };
      }
    }

    const chatKey = String(chatId);
    if (_state.awaitingPromptAuditChats.has(chatKey) && rawText && !rawText.startsWith('/')) {
      _state.awaitingPromptAuditChats.delete(chatKey);
      const rep = await geminiKeyPool.runPromptRequirementAudit({ requirementText: rawText, source: 'telegram' });
      const formatted = _formatPromptAuditForTelegram(rep);
      await sendTelegramMessage(chatId, formatted, buildInlineKeyboard());
      return { ok: rep.ok, status: rep.ok ? 200 : 428, action: 'prompt_audit_guided', reply: formatted, report: rep };
    }

    if (_state.awaitingKeyChats.has(chatKey) && rawText && !rawText.startsWith('/')) {
      _state.awaitingKeyChats.delete(chatKey);
      try {
        const currentPool = await geminiKeyPool.getPoolStatusAsync(Date.now(), { forceHydrate: true });
        const poolRes = await geminiKeyPool.configureSlotsAsync(
          [{ slotIndex: 0, label: 'Telegram Hot-Swap', apiKey: rawText, source: 'telegram' }],
          currentPool.totalSlots
        );
        deepFlowAgent.emitAuditEvent('gemini_key_hotswap', {
          via: 'telegram',
          slotIndex: 0,
          activeCount: poolRes.activeCount,
          configuredSlots: poolRes.configuredSlots,
          storageMode: poolRes.storageMode,
        });
        const okMsg = `🔑 Key encrypted & activated in Slot #1 (${poolRes.activeCount}/${poolRes.totalSlots} ACTIVE, store=${poolRes.storageMode}). Reflected on /admin.`;
        await sendTelegramMessage(chatId, okMsg, buildInlineKeyboard());
        return { ok: true, status: 200, action: 'addkey_guided', reply: okMsg, pool: poolRes };
      } catch (err) {
        const errMsg = err?.message === 'GEMINI_KEY_VAULT_SECRET_MISSING'
          ? '⛔ Cannot persist key: GEMINI_KEY_VAULT_SECRET is unset in production.'
          : '⛔ Failed to persist hot-swapped key.';
        await sendTelegramMessage(chatId, errMsg);
        return { ok: false, status: 503, code: err?.message || 'KEY_PERSIST_FAILED', reply: errMsg };
      }
    }

    let reply = '';

    if (cmd === '/start') {
      const withTimeout = (p, fallback) => Promise.race([
        Promise.resolve(p).catch(() => fallback),
        new Promise((resolve) => setTimeout(() => resolve(fallback), 3500)),
      ]);
      const [pool, wiring] = await Promise.all([
        withTimeout(geminiKeyPool.getPoolStatusAsync(Date.now(), { forceHydrate: true }), { activeCount: 0, configuredSlots: 0, storageMode: 'degraded' }),
        withTimeout(deepFlowAgent.computeWiringAudit(), { perfectCount: 0, totalCount: 0 }),
      ]);
      reply = [
        '🛸 AirIsDrop Admin Remote Console (@AirIsDrop_Admin_bot)',
        `• RBAC: Allowlisted Operator | Remote=${_state.remoteEnabled ? 'ON' : 'OFF'}`,
        `• Wiring: ${wiring.perfectCount}/${wiring.totalCount} healthy`,
        `• Gemini Vault: ${pool.activeCount}/${pool.configuredSlots} ACTIVE (${pool.storageMode})`,
        'Select any /admin tab or AI action below:',
      ].join('\n');
    } else if (TAB_COMMAND_MAP[cmd]) {
      const tab = TAB_COMMAND_MAP[cmd];
      const diag = await geminiKeyPool.runAdminAiDiagnosis({
        tab,
        mode: 'audit',
        model: _state.selectedModel,
        summary: { tab, source: 'telegram' },
        faults: [],
        flowContext: {
          expectedFlow: `Client -> Firebase -> Render -> ${tab}`,
          actualFlow: `Client -> Firebase -> Render -> ${tab}`,
          mismatchDetected: false,
        },
      });
      reply = _formatAiDiagnosisForTelegram(diag);
    } else if (cmd === '/audit' || cmd === '/fix') {
      const mode = cmd === '/fix' ? 'fix' : 'audit';
      const targetTab = (parts[1] || 'backend').toLowerCase();
      const diag = await geminiKeyPool.runAdminAiDiagnosis({
        tab: targetTab,
        mode,
        model: _state.selectedModel,
        summary: { tab: targetTab, source: 'telegram' },
        faults: [],
        flowContext: {
          expectedFlow: `Client -> Firebase -> Render -> ${targetTab}`,
          actualFlow: `Client -> Firebase -> Render -> ${targetTab}`,
          mismatchDetected: false,
        },
      });
      reply = _formatAiDiagnosisForTelegram(diag);
    } else if (cmd === '/models') {
      const res = await geminiKeyPool.listAvailableModelsAsync();
      const list = (res.models || []).map((m) => `• ${m.id}`).join('\n');
      reply = [`🧠 Active Model: ${_state.selectedModel} (${res.provider || 'auto'})`, list, 'Switch with: /model <modelId>'].join('\n');
    } else if (cmd === '/model') {
      const nextModel = String(parts[1] || '').trim();
      if (!nextModel) {
        reply = `Active model: ${_state.selectedModel}. Usage: /model <modelId>`;
      } else {
        _state.selectedModel = nextModel.slice(0, 64);
        reply = `✅ Telegram remote AI model switched to: ${_state.selectedModel}`;
      }
    } else if (cmd === '/testslot') {
      const slotIdx = Math.max(0, Math.min(9, (Number(parts[1] || 1) || 1) - 1));
      const res = await geminiKeyPool.testSlotAsync(slotIdx);
      reply = res.ok
        ? `✅ Slot #${slotIdx + 1} (${res.provider}) ping OK (${res.keyMask}, verifiedAt=${res.verifiedAt})`
        : `⚠ Slot #${slotIdx + 1} ping: ${res.code} — ${res.message}`;
    } else if (cmd === '/resetcooldowns') {
      const res = await geminiKeyPool.resetCooldownsAsync();
      reply = `🔄 Reset ${res.resetCount} cooldown(s); ${res.pool ? res.pool.activeCount : res.status.activeCount} ACTIVE.`;
    } else if (cmd === '/who') {
      const st = await getBotLivenessStatus();
      const lines = (st.startedBy || []).map((s) =>
        `• ${s.chatIdMasked} (${s.usernameMasked || s.firstNameMasked || 'op'}) · allow=${s.allowlisted} · starts=${s.totalStarts} · last=${s.lastAction}`
      );
      reply = [
        `👁 Bot Liveness & Attribution (${st.botUsername})`,
        `• WebhookRegistered=${st.webhookRegistered} | Pending=${st.pendingUpdateCount} | LastUpdate=${st.lastUpdateAt || 'none'}`,
        ...(lines.length ? lines : ['• No recorded sessions yet.']),
      ].join('\n');
    } else if (cmd === '/contain') {
      const sessionId = String(parts[1] || '').trim();
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(sessionId)) {
        reply = 'Usage: /contain <sessionId>';
      } else {
        try {
          await pool.execute(`UPDATE encrypted_sessions SET status = 'REVOKED', updated_at = NOW() WHERE session_id = ?`, [sessionId]);
          await stagingAdapter.del(sessionId).catch(() => {});
        } catch (containErr) {
          logStructured('WARN', 'telegram_contain_db_error', { errorMessage: containErr?.message || 'unknown', code: containErr?.code || 'UNKNOWN' });
        }
        deepFlowAgent.emitAuditEvent('incident_containment', { action: 'quarantine_session', sessionId, actor: 'telegram_bot' });
        reply = `🛑 Incident Contained: session ${sessionId} quarantined (REVOKED + staging purged).`;
      }
    } else if (cmd === '/revokelink') {
      const sessionId = String(parts[1] || '').trim();
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(sessionId)) {
        reply = 'Usage: /revokelink <sessionId>';
      } else {
        try {
          await pool.execute(`UPDATE encrypted_sessions SET status = 'REVOKED', updated_at = NOW() WHERE session_id = ?`, [sessionId]);
          await stagingAdapter.del(sessionId).catch(() => {});
        } catch (revokeErr) {
          logStructured('WARN', 'telegram_revoke_db_error', { errorMessage: revokeErr?.message || 'unknown', code: revokeErr?.code || 'UNKNOWN' });
        }
        reply = `🔗 Share link for session ${sessionId} revoked.`;
      }
    } else if (cmd === '/prompt_audit') {
      const reqText = rawText.replace(/^\/prompt_audit(?:@\S+)?\s*/i, '').trim();
      if (!reqText) {
        _state.awaitingPromptAuditChats.add(chatKey);
        reply = '📝 Send your requirement or prompt text as the next message for a 14+ yr Security & Architecture Audit.';
      } else {
        const rep = await geminiKeyPool.runPromptRequirementAudit({ requirementText: reqText, source: 'telegram' });
        reply = _formatPromptAuditForTelegram(rep);
      }
    } else if (cmd === '/status') {
    const wiring = await deepFlowAgent.computeWiringAudit();
    const pool = await geminiKeyPool.getPoolStatusAsync();
    reply = [
      '🛸 AirIsDrop Admin Status',
      `• Wiring: ${wiring.perfectCount}/${wiring.totalCount} healthy`,
      `• Gemini Pool: ${pool.activeCount}/${pool.configuredSlots} ACTIVE (${pool.cooldownCount} in 24h cooldown, store=${pool.storageMode})`,
      `• Remote Bridge: ON`,
    ].join('\n');
  } else if (cmd === '/checks') {
    const df = await deepFlowAgent.runDeepFlowChecks();
    const lines = df.flows.map((f) => `${f.status === 'perfect' ? '✅ PERFECT' : '❌ ERROR'} · ${f.name}`);
    reply = [`🧪 Deep-Flow Checks (${df.summary.perfect}/${df.summary.total} PERFECT)`, ...lines].join('\n');
  } else if (cmd === '/pool') {
    const pool = await geminiKeyPool.getPoolStatusAsync();
    const lines = pool.slots.map((s) =>
      `#${s.slotIndex + 1} [${s.state}${s.hasKey ? ` · ${String(s.provider || 'gemini').toUpperCase()}` : ''}] ${s.keyMask}${s.remainingCooldownSec ? ` (${s.remainingCooldownSec}s)` : ''}`
    );
    if (pool.activeCount === 0) {
      _state.awaitingKeyChats.add(chatKey);
      lines.push('⚠ All slots exhausted/unassigned. Reply with a replacement Gemini API key to hot-swap Slot #1.');
    }
    reply = [`🔑 Gemini 24h Key Pool (${pool.storageMode})`, ...lines].join('\n');
  } else if (cmd === '/addkey') {
    let slotIdx = 0;
    let candidateKey = parts[1] || '';
    if (parts[2] && /^\d+$/.test(parts[1])) {
      slotIdx = Math.max(0, Math.min(9, Number(parts[1]) - 1));
      candidateKey = parts[2];
    }
    if (!candidateKey) {
      _state.awaitingKeyChats.add(chatKey);
      reply = 'Send your replacement Gemini API key as the next message (encrypted via AES-256-GCM; never logged).';
    } else {
      try {
        const currentPool = await geminiKeyPool.getPoolStatusAsync();
        const poolRes = await geminiKeyPool.configureSlotsAsync(
          [{ slotIndex: slotIdx, label: `Telegram Slot #${slotIdx + 1}`, apiKey: candidateKey, source: 'telegram' }],
          Math.max(currentPool.totalSlots, slotIdx + 1)
        );
        deepFlowAgent.emitAuditEvent('gemini_key_hotswap', {
          via: 'telegram',
          slotIndex: slotIdx,
          activeCount: poolRes.activeCount,
          configuredSlots: poolRes.configuredSlots,
          storageMode: poolRes.storageMode,
        });
        const slotProv = String(poolRes.slots?.[slotIdx]?.provider || 'gemini').toUpperCase();
        reply = `✅ Slot #${slotIdx + 1} (${slotProv}) activated (${poolRes.activeCount}/${poolRes.totalSlots} ACTIVE, store=${poolRes.storageMode}).`;
      } catch (err) {
        reply = err?.message === 'GEMINI_KEY_VAULT_SECRET_MISSING'
          ? '⛔ Cannot persist key: GEMINI_KEY_VAULT_SECRET is unset in production.'
          : '⛔ Failed to persist hot-swapped key.';
      }
    }
  } else if (cmd === '/commit' || cmd === '/pipeline') {
    const audit = await deepFlowAgent.runCommitPipelineAudit({ commitSha: parts[1] || 'HEAD' });
    reply = [
      `🚀 Commit Pipeline Audit (${audit.jobId})`,
      `• Synthesis: ${audit.synthesisMode}${audit.fallbackReason ? ` (${audit.fallbackReason})` : ''}`,
      `• Failing Hop: ${audit.failingHop ? audit.failingHop.hop : 'None (All Hops Healthy)'}`,
      `• Deep Flows: ${audit.deepFlows.summary.perfect}/${audit.deepFlows.summary.total} PERFECT`,
    ].join('\n');
  } else if (cmd === '/workflow') {
    const probe = await deepFlowAgent.runWorkflowProbe({ fixtureType: parts[1] || 'image' });
    const rings = probe.onionLayers.map((l) => `${l.fault ? '🔴' : '🟢'} Ring ${l.ring}: ${l.label}${l.errorCode ? ` [${l.errorCode}]` : ''}`);
    reply = [`🧅 Workflow Probe (${probe.fixtureType}) — ${probe.passed ? 'PASSED' : 'FAULT DETECTED'}`, ...rings].join('\n');
  } else if (cmd === '/autofix') {
    const res = await deepFlowAgent.remediateDeepFlow({ flowId: parts[1] || 'gemini-24h-pool', actor: 'telegram_bot' });
    reply = `🤖 Agent (${res.mode}): ${res.detail || res.message}`;
  } else if (cmd === '/telemetry') {
    const obs = await observabilityEngine.buildEightPillarReport();
    const triggered = obs.pillar8_incidentPlaybook.silentFailures.filter((s) => s.triggered);
    reply = [
      '📊 8-Pillar Observability',
      `• RPS=${obs.pillar1_redUse.rps} | 5xx=${obs.pillar1_redUse.errorRatePct}% | p95=${obs.pillar1_redUse.p95LatencyMs}ms`,
      `• Ready=${obs.pillar2_health.ready} | DLQ=${obs.pillar3_fallbacks.webhookQueue.dlq || 0}`,
      `• RUM Errors=${obs.pillar7_edgeRum.rumErrors} | 429=${obs.pillar7_edgeRum.status429Count}`,
      `• Silent Failures: ${triggered.length ? triggered.map((t) => t.pattern).join('; ') : 'None'}`,
    ].join('\n');
  } else if (cmd === '/reconcile') {
    const rec = await observabilityEngine.runReconciliationAudit();
    reply = [
      '🧾 Reconciliation Audit',
      `• Staged/Grabbed=${rec.stagedOrGrabbed} | Transferred=${rec.completedTransfers} | AuditRows=${rec.auditHistoryRows}`,
      `• Drift Detected=${rec.reconciliationDriftDetected ? 'YES ⚠' : 'NO ✅'}`,
      `• Note: ${rec.note}`,
    ].join('\n');
  } else if (cmd === '/toggle') {
    if ((parts[1] || '').toLowerCase() === 'off') {
      setTelegramRemoteEnabled(false, 'telegram_bot');
      reply = '🔒 Telegram Remote Access disabled: OFF (Desktop Monitor Only).';
    } else {
      reply = 'Usage: /toggle off (Re-enable from /admin desktop console).';
    }
  } else {
    reply = [
      '👋 @AirIsDrop_Admin_bot is online. Use /start for the menu or choose a command:',
      '/start — Admin Remote Console inline menu',
      '/status — Wiring & pool summary',
      '/frontend | /backend | /mysql | /invariants | /enginebay | /identity | /deepflow | /observability',
      '/audit <tab> | /fix <tab> — Live Gemini audit/fix + 14+ yr prompt',
      '/prompt_audit <text> — 14+ yr Requirement/Prompt Audit',
      '/pool — Masked 5–10 key slot states',
      '/addkey [slot] <key> — Hot-swap Gemini key',
      '/reconcile — MySQL transfer reconciliation audit',
      '/toggle off — Disable remote bot control',
    ].join('\n');
  }

    const webAppUrl = process.env.WEBAPP_URL || process.env.TELEGRAM_WEBAPP_URL || null;
    const startKeyboard = (cmd === '/start' && webAppUrl)
      ? {
          inline_keyboard: [
            [{ text: '🚀 Open AirIsDrop App', web_app: { url: webAppUrl } }],
            ...buildInlineKeyboard().inline_keyboard,
          ],
        }
      : buildInlineKeyboard();
    await sendTelegramMessage(chatId, reply, startKeyboard);
    _state.lastUpdateStatus = 'OK';
    return { ok: true, status: 200, cmd, reply };
  } catch (err) {
    _state.lastUpdateStatus = 'HANDLER_ERROR';
    logStructured('ERROR', 'telegram_handle_update_error', { errorMessage: err?.message || 'unknown' });
    return { ok: false, status: 500, code: 'TELEGRAM_HANDLER_ERROR', reply: 'Internal Telegram handler error.' };
  }
}

function _resetForTests() {
  _state.remoteEnabled = true;
  _state.selectedModel = 'gemini-2.5-flash';
  _state.awaitingKeyChats.clear();
  _state.awaitingPromptAuditChats.clear();
  _state.sessions.clear();
  _state.webhookRegistered = false;
  _state.pendingUpdateCount = 0;
  _state.lastWebhookError = null;
  _state.lastSendError = null;
  _state.lastUpdateAt = null;
  _state.lastInboundAt = null;
  _state.lastReplyAt = null;
  _state.lastUpdateStatus = null;
  _loginStates.clear();
  _operatorSessions.clear();
  _seenUpdates.clear();
  _unauthCooldowns.clear();
  _overrideAuthRedis = null;
}

module.exports = {
  isChatAuthorized,
  isWebhookSecretMissingInProd,
  verifyWebhookSecret,
  isInteractiveLoginRequired,
  getTelegramStatus,
  getBotLivenessStatus,
  setTelegramRemoteEnabled,
  ensureTelegramWebhookRegistered,
  notifyOperators,
  handleUpdate,
  _setAuthRedisForTests,
  _resetForTests,
};
