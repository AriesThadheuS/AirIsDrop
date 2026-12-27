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

const { timingSafeTokenEqual } = require('../middleware/authMiddleware');
const geminiKeyPool = require('./geminiKeyPool');
const deepFlowAgent = require('./deepFlowAgent');
const observabilityEngine = require('./observabilityEngine');
const { logStructured } = require('./logger');

const _state = {
  remoteEnabled: true,
  lastUpdatedAt: new Date().toISOString(),
  lastUpdatedBy: 'system',
  awaitingKeyChats: new Set(),
};

function _cleanEnvStr(val) {
  if (typeof val !== 'string') return '';
  let s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function _getAllowedChatIds() {
  return new Set(
    _cleanEnvStr(process.env.TELEGRAM_ALLOWED_CHAT_IDS || '')
      .split(',')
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
  return {
    botHandle: '@AirIsDrop_Admin_bot',
    remoteEnabled: _state.remoteEnabled,
    modeLabel: _state.remoteEnabled ? 'ON (Remote Control Active)' : 'OFF (Desktop Monitor Only)',
    botTokenConfigured: Boolean((process.env.TELEGRAM_BOT_TOKEN || '').trim()),
    webhookSecretConfigured: Boolean((process.env.TELEGRAM_WEBHOOK_SECRET || '').trim()),
    allowedChatsCount: allowed.size,
    lastUpdatedAt: _state.lastUpdatedAt,
    lastUpdatedBy: _state.lastUpdatedBy,
  };
}

function setTelegramRemoteEnabled(enabled, actor = 'admin_auditor') {
  _state.remoteEnabled = Boolean(enabled);
  _state.lastUpdatedAt = new Date().toISOString();
  _state.lastUpdatedBy = String(actor || 'admin_auditor');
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
        { text: '📡 Status', callback_data: '/status' },
        { text: '✅ Checks', callback_data: '/checks' },
        { text: '🔑 Pool', callback_data: '/pool' },
      ],
      [
        { text: '🚀 Commit Audit', callback_data: '/commit' },
        { text: '🧅 Workflow Probe', callback_data: '/workflow' },
      ],
    ],
  };
}

async function sendTelegramMessage(chatId, text, replyMarkup = null) {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token || !chatId || process.env.NODE_ENV === 'test') return { sent: false, reason: 'SKIPPED_TEST_OR_NO_TOKEN' };
  try {
    const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: String(text || '').slice(0, 3900),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    });
    return { sent: resp.ok, status: resp.status };
  } catch (err) {
    return { sent: false, reason: err.message };
  }
}

async function handleUpdate(update = {}) {
  const msg = update.message || update.callback_query?.message || {};
  const chatId = msg.chat?.id ?? update.callback_query?.from?.id;
  const rawText = (update.callback_query?.data || update.message?.text || '').trim();

  if (!chatId) {
    return { ok: false, status: 400, reply: 'Missing chat_id' };
  }
  if (!isChatAuthorized(chatId)) {
    logStructured('WARN', 'telegram_unauthorized_chat', { chatId: String(chatId).slice(0, 4) + '***' });
    return { ok: false, status: 403, reply: 'Unauthorized Telegram chat ID.' };
  }

  // Allow "/toggle on" even when remoteEnabled is false? No — per security policy,
  // when OFF, remote control commands are rejected with explicit Desktop Monitor Only message.
  if (!_state.remoteEnabled) {
    const offReply = '🔒 Telegram Remote Access: OFF (Desktop Monitor Only). Enable it from /admin to resume remote commands.';
    await sendTelegramMessage(chatId, offReply);
    return { ok: false, status: 403, code: 'TELEGRAM_REMOTE_OFF', reply: offReply };
  }

  const chatKey = String(chatId);
  if (_state.awaitingKeyChats.has(chatKey) && rawText && !rawText.startsWith('/')) {
    _state.awaitingKeyChats.delete(chatKey);
    try {
      const currentPool = await geminiKeyPool.getPoolStatusAsync();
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

  const parts = rawText.split(/\s+/);
  const cmd = (parts[0] || '/help').toLowerCase().split('@')[0];
  let reply = '';

  if (cmd === '/status') {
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
      `#${s.slotIndex + 1} [${s.state}] ${s.keyMask}${s.remainingCooldownSec ? ` (${s.remainingCooldownSec}s)` : ''}`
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
        reply = `✅ Slot #${slotIdx + 1} activated (${poolRes.activeCount}/${poolRes.totalSlots} ACTIVE, store=${poolRes.storageMode}).`;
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
      '🤖 @AirIsDrop_Admin_bot Commands:',
      '/status — Wiring & pool summary',
      '/pipeline | /commit [sha] — Gemini pipeline audit',
      '/checks — GitHub-style Deep-Flow checks',
      '/pool — Masked 5–10 key slot states',
      '/addkey [slot] <key> — Hot-swap Gemini key',
      '/workflow [image|pdf|video] — E2E Onion probe',
      '/autofix <flowId> — Policy-gated remediation',
      '/toggle off — Disable remote bot control',
    ].join('\n');
  }

  await sendTelegramMessage(chatId, reply, buildInlineKeyboard());
  return { ok: true, status: 200, reply };
}

function _resetForTests() {
  _state.remoteEnabled = true;
  _state.awaitingKeyChats.clear();
}

module.exports = {
  isChatAuthorized,
  isWebhookSecretMissingInProd,
  verifyWebhookSecret,
  getTelegramStatus,
  setTelegramRemoteEnabled,
  handleUpdate,
  _resetForTests,
};
