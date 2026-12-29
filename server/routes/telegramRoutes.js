'use strict';

const express = require('express');
const telegramAdminBridge = require('../services/telegramAdminBridge');

const router = express.Router();

/**
 * POST /api/telegram/webhook
 * Verified via X-Telegram-Bot-Api-Secret-Token (timing-safe) and
 * TELEGRAM_ALLOWED_CHAT_IDS allowlist inside telegramAdminBridge.
 */
router.get('/webhook', (_req, res) => {
  return res.status(405).json({
    ok: false,
    code: 'METHOD_NOT_ALLOWED',
    message: 'Telegram webhook endpoint is active; send POST requests with X-Telegram-Bot-Api-Secret-Token.',
  });
});

router.post('/webhook', async (req, res) => {
  if (telegramAdminBridge.isWebhookSecretMissingInProd()) {
    return res.status(503).json({
      ok: false,
      code: 'TELEGRAM_WEBHOOK_SECRET_UNCONFIGURED',
      error: 'Service Unavailable',
    });
  }
  const secretHeader = req.headers['x-telegram-bot-api-secret-token'];
  if (!telegramAdminBridge.verifyWebhookSecret(secretHeader)) {
    return res.status(403).json({
      ok: false,
      code: 'INVALID_TELEGRAM_WEBHOOK_SECRET',
      error: 'Forbidden',
    });
  }

  const result = await telegramAdminBridge.handleUpdate(req.body || {});
  return res.status(result.status || 200).json({
    ok: result.ok,
    ...(result.deduplicated ? { deduplicated: true } : {}),
    code: result.code || null,
    reply: result.reply,
  });
});

module.exports = router;
