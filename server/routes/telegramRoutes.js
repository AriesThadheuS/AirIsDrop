'use strict';

const express = require('express');
const telegramAdminBridge = require('../services/telegramAdminBridge');

const router = express.Router();

/**
 * POST /api/telegram/webhook
 * Verified via X-Telegram-Bot-Api-Secret-Token (timing-safe) and
 * TELEGRAM_ALLOWED_CHAT_IDS allowlist inside telegramAdminBridge.
 */
router.post('/webhook', async (req, res) => {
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
    code: result.code || null,
    reply: result.reply,
  });
});

module.exports = router;
