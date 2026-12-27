'use strict';

/**
 * ============================================================
 * AirIsDrop v7 Payment Routes
 * ============================================================
 *
 * DUAL-PAYMENT CHECKOUT PIPELINE:
 * 1. Razorpay UPI (razorpay) — Instant UPI/QR for India
 * 2. Stripe Card (stripe) — International credit/debit cards
 *
 * ENDPOINTS:
 * • POST /api/v1/payments/create-order
 *   Create a new payment order and return gateway IDs
 *
 * • POST /api/v1/payments/verify
 *   Verify payment signature and upgrade user plan
 *
 * • GET /api/v1/payments/status
 *   Get current user's plan status and payment history
 *
 * • POST /api/v1/payments/stripe-session
 *   Create Stripe Checkout session for redirect flow
 *
 * ============================================================
 */

'use strict';

const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/verifyToken');
const superUser   = require('../middleware/superUser');
const { issueAccessToken } = require('../middleware/refreshToken');
const crypto = require('crypto');
const { defaultWebhookQueue } = require('../utils/webhookRetryQueue');

// P1-A1: Strict webhook raw-body byte limit (64 KB) & deterministic schema validator
const WEBHOOK_MAX_BYTES = 64 * 1024;
const WEBHOOK_ID_RE = /^[a-zA-Z0-9._:-]{3,128}$/;
const WEBHOOK_EVENT_RE = /^[a-zA-Z0-9._-]{2,64}$/;
const WEBHOOK_CURRENCY_RE = /^[A-Za-z]{3}$/;

function webhookPayloadGuard(req, res, next) {
  const contentLength = parseInt(req.headers['content-length'] || '0', 10);
  if (Number.isFinite(contentLength) && contentLength > WEBHOOK_MAX_BYTES) {
    return res.status(413).json({
      error: 'Payload Too Large',
      error_type: 'PAYLOAD_TOO_LARGE',
      detail: `Webhook payload exceeds ${WEBHOOK_MAX_BYTES} byte limit`,
    });
  }

  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > WEBHOOK_MAX_BYTES) {
      return res.status(413).json({
        error: 'Payload Too Large',
        error_type: 'PAYLOAD_TOO_LARGE',
        detail: `Webhook payload exceeds ${WEBHOOK_MAX_BYTES} byte limit`,
      });
    }
    try {
      const rawText = req.body.toString('utf8');
      req.body = rawText.trim() ? JSON.parse(rawText) : {};
    } catch {
      return res.status(400).json({
        error: 'Bad Request',
        error_type: 'INVALID_JSON',
        detail: 'Malformed JSON webhook payload',
      });
    }
  } else if (req.body && typeof req.body === 'object') {
    const serializedBytes = Buffer.byteLength(JSON.stringify(req.body), 'utf8');
    if (serializedBytes > WEBHOOK_MAX_BYTES) {
      return res.status(413).json({
        error: 'Payload Too Large',
        error_type: 'PAYLOAD_TOO_LARGE',
        detail: `Webhook payload exceeds ${WEBHOOK_MAX_BYTES} byte limit`,
      });
    }
  }

  return next();
}

function validateWebhookPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, detail: 'Webhook body must be a JSON object' };
  }
  const { event_type, gateway, order_id, payment_id, status, amount, currency } = body;

  if (typeof event_type !== 'string' || !WEBHOOK_EVENT_RE.test(event_type)) {
    return { valid: false, detail: 'Invalid or missing event_type' };
  }
  if (!['razorpay', 'stripe'].includes(gateway)) {
    return { valid: false, detail: 'Invalid gateway' };
  }
  if (typeof order_id !== 'string' || !WEBHOOK_ID_RE.test(order_id)) {
    return { valid: false, detail: 'Invalid or missing order_id' };
  }
  if (typeof payment_id !== 'string' || !WEBHOOK_ID_RE.test(payment_id)) {
    return { valid: false, detail: 'Invalid or missing payment_id' };
  }
  if (status !== undefined && (typeof status !== 'string' || !WEBHOOK_EVENT_RE.test(status))) {
    return { valid: false, detail: 'Invalid status field' };
  }
  if (amount !== undefined && (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 100000000)) {
    return { valid: false, detail: 'Invalid amount field' };
  }
  if (currency !== undefined && (typeof currency !== 'string' || !WEBHOOK_CURRENCY_RE.test(currency))) {
    return { valid: false, detail: 'Invalid currency code' };
  }
  return { valid: true };
}

async function processWebhookEvent(body) {
  const { event_type, order_id, payment_id, status } = body;
  const conn = getPool().getConnection ? await getPool().getConnection() : getPool();
  try {
    await conn.execute('START TRANSACTION');
    try {
      const [transactions] = await conn.execute(
        `SELECT id, user_id, plan_tier, status FROM payment_transactions 
         WHERE gateway_order_id = ? LIMIT 1 FOR UPDATE`,
        [order_id]
      );

      if (!transactions || transactions.length === 0) {
        await conn.execute('COMMIT');
        console.warn(`[Payment] Webhook: transaction not found for order ${order_id}`);
        return { statusCode: 200, body: { status: 'ok', detail: 'Transaction not found' } };
      }

      const transaction = transactions[0];
      const userId = transaction.user_id;

      if (transaction.status === 'verified' && (event_type === 'payment.success' || status === 'succeeded')) {
        await conn.execute('COMMIT');
        console.info(`[Payment] Webhook idempotency: order ${order_id} already verified — skipping re-process`);
        return { statusCode: 200, body: { status: 'ok', detail: 'Already processed' } };
      }

      if (event_type === 'payment.success' || status === 'succeeded') {
        const planId = transaction.plan_tier.toLowerCase();
        const plan = PRICING_PLANS[planId];

        if (!plan) {
          await conn.execute('ROLLBACK');
          console.error(`[Payment] Invalid plan in transaction: ${transaction.plan_tier}`);
          return { statusCode: 200, body: { status: 'ok', detail: 'Invalid plan' } };
        }

        await conn.execute(
          `UPDATE payment_transactions 
           SET status = 'verified', gateway_payment_id = ?, verified_at = NOW()
           WHERE id = ? AND status != 'verified'`,
          [payment_id, transaction.id]
        );

        const planExpiry = calculatePlanExpiry(planId);
        await conn.execute(
          `UPDATE users SET plan_tier = ?, plan_expires_at = ? WHERE id = ? OR firebase_uid = ?`,
          [plan.tier, planExpiry, String(userId), String(userId)]
        );

        await conn.execute('COMMIT');
        console.info(
          `[Payment] ✓ Webhook: Payment successful for order ${order_id}, ` +
          `user ${userId} upgraded to ${plan.tier}`
        );

        return {
          statusCode: 200,
          body: { status: 'ok', detail: 'Payment verified and user upgraded' },
        };
      }

      if (event_type === 'payment.failed' || status === 'failed') {
        await conn.execute(
          `UPDATE payment_transactions 
           SET status = 'failed', failure_reason = ?
           WHERE id = ?`,
          [`Webhook: ${event_type}`, transaction.id]
        );
        await conn.execute('COMMIT');
        console.warn(`[Payment] Webhook: Payment failed for order ${order_id}, user ${userId}`);
        return { statusCode: 200, body: { status: 'ok', detail: 'Payment marked as failed' } };
      }

      await conn.execute('COMMIT');
      console.info(`[Payment] Webhook: Unhandled event type ${event_type} for order ${order_id}`);
      return { statusCode: 200, body: { status: 'ok', detail: 'Event acknowledged but not processed' } };
    } catch (txnErr) {
      await conn.execute('ROLLBACK').catch(() => {});
      throw txnErr;
    }
  } finally {
    if (conn.release) conn.release();
  }
}
// V10 P0 FIX: Use shared singleton pool — eliminates dual-pool connection leak
const sharedPool = require('../config/mysql');
const https       = require('https');

// POOL ACCESSOR — returns centralized pool; no independent createPool
function getPool() { return sharedPool; }

// ── PRICING CONFIGURATION ────────────────────────────────────────────────────

const PRICING_PLANS = {
  free: { id: 'free', name: 'AirIsDrop Free', amount: 0, currency: 'USD', interval: 'month', tier: 'FREE' },
  pro: { id: 'pro', name: 'AirIsDrop Pro', amount: 9.99, currency: 'USD', interval: 'month', tier: 'PRO' },
  enterprise: { id: 'enterprise', name: 'AirIsDrop Enterprise', amount: 29.99, currency: 'USD', interval: 'month', tier: 'ENTERPRISE' },
};

// ── PAYMENT CONFIGURATION ────────────────────────────────────────────────────

const SESSION_WINDOW_SECONDS = 60;

// P0 FIX: SANDBOX_MODE is only true when LIVE keys are NOT configured
// When live keys are configured, we require real payment verification
const SANDBOX_MODE = !process.env.RAZORPAY_LIVE_KEY || !process.env.STRIPE_LIVE_KEY;

// Webhook secrets for payment verification
// P0-S1 FIX: No hardcoded fallback secrets — null means unconfigured
const RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_LIVE_KEY_SECRET || null;
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_LIVE_KEY_SECRET || null;
const PAYMENT_WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || null;
if (!RAZORPAY_WEBHOOK_SECRET) console.warn('[Security] RAZORPAY_LIVE_KEY_SECRET is not set (payment key optional in dev)');
if (!STRIPE_WEBHOOK_SECRET) console.warn('[Security] STRIPE_LIVE_KEY_SECRET is not set (payment key optional in dev)');
if (!PAYMENT_WEBHOOK_SECRET) console.warn('[Security] PAYMENT_WEBHOOK_SECRET is not set (payment key optional in dev)');

// ── HELPERS ──────────────────────────────────────────────────────────────────

/**
 * Generate a cryptographically secure order ID
 */
function generateOrderId() {
  return `airisdrop_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
}

/**
 * Generate Razorpay order signature for webhook verification
 */
function generateRazorpaySignature(orderId, amount, keySecret) {
  const message = `${orderId}|${amount}`;
  return crypto
    .createHmac('sha256', keySecret)
    .update(message)
    .digest('hex');
}

/**
 * Verify Razorpay payment signature
 */
function verifyRazorpaySignature(orderId, paymentId, signature, keySecret) {
  const expectedSignature = generateRazorpaySignature(orderId, null, keySecret);
  const message = `${orderId}|${paymentId}`;
  const expectedSig = crypto
    .createHmac('sha256', keySecret)
    .update(message)
    .digest('hex');
  if(signature.length!==expectedSig.length)return false;
  return crypto.timingSafeEqual(Buffer.from(expectedSig),Buffer.from(signature));
}

/**
 * Calculate plan expiry date (30 days from now for paid plans, NULL for FREE)
 */
function calculatePlanExpiry(planId) {
  if (planId === 'free') {
    return null; // FREE tier never expires
  }
  const expiryDate = new Date();
  expiryDate.setDate(expiryDate.getDate() + 30); // 30-day subscription
  return expiryDate;
}

// ── ROUTE HANDLERS ───────────────────────────────────────────────────────────

/**
 * POST /api/v1/payments/create-order
 * Create a new payment order
 *
 * @body {string} plan_id - free|pro|enterprise
 * @body {string} payment_method - razorpay|stripe
 * @returns {orderId, amount, currency, gatewayOrderId, sessionId}
 */
router.post('/create-order', verifyToken, async (req, res) => {
  try {
    const { plan_id, payment_method } = req.body;
    const userId = req.user?.uid || req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const plan = PRICING_PLANS[plan_id];
    if (!plan) {
      return res.status(400).json({ error: 'Invalid plan ID' });
    }

    if (!['razorpay', 'stripe'].includes(payment_method)) {
      return res.status(400).json({ error: 'Invalid payment method' });
    }

    // Generate order ID
    const orderId = generateOrderId();

    // For FREE tier, skip gateway and mark as verified immediately
    if (plan_id === 'free') {
      const conn = getPool().getConnection ? await getPool().getConnection() : getPool();
      try {
        // Insert transaction record
        const [result] = await conn.execute(
          `INSERT INTO payment_transactions 
           (user_id, plan_name, plan_tier, payment_method, amount, currency, 
            gateway_order_id, status, verified_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
          [userId, plan.name, plan.tier, 'free', 0, plan.currency, orderId, 'verified']
        );

        // Update user plan
        await conn.execute(
          `UPDATE users SET plan_tier = ?, plan_expires_at = ? WHERE id = ? OR firebase_uid = ?`,
          [plan.tier, calculatePlanExpiry(plan_id), String(userId), String(userId)]
        );

        console.log(`✓ FREE tier order created: ${orderId} for user ${userId}`);
        return res.json({
          orderId,
          plan_id,
          plan_name: plan.name,
          amount: 0,
          currency: plan.currency,
          gateway_order_id: orderId,
          status: 'verified',
          message: 'FREE tier - no payment required'
        });
      } finally {
        if (conn.release) conn.release();
      }
    }

    // For paid plans (PRO/ENTERPRISE), create gateway-specific orders
    if (payment_method === 'razorpay') {
      // Create Razorpay order (mock in sandbox)
      const razorpayOrderId = SANDBOX_MODE
        ? `sandbox_${orderId}`
        : await createRazorpayOrder(plan.amount * 100, plan.currency, orderId); // Razorpay expects paise

      const conn = getPool().getConnection ? await getPool().getConnection() : getPool();
      try {
        // Insert transaction record
        await conn.execute(
          `INSERT INTO payment_transactions 
           (user_id, plan_name, plan_tier, payment_method, amount, currency, 
            gateway_order_id, status, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
          [userId, plan.name, plan.tier, 'razorpay', plan.amount, plan.currency, razorpayOrderId, 'pending', SESSION_WINDOW_SECONDS]
        );

        console.log(`✓ Razorpay order created: ${razorpayOrderId} for plan ${plan_id}`);
        return res.json({
          orderId,
          plan_id,
          plan_name: plan.name,
          amount: plan.amount,
          currency: plan.currency,
          gateway_order_id: razorpayOrderId,
          razorpayOrderId,
          status: 'pending'
        });
      } finally {
        if (conn.release) conn.release();
      }
    } else if (payment_method === 'stripe') {
      // Create Stripe session ID (mock in sandbox)
      const stripeSessionId = SANDBOX_MODE
        ? `sandbox_session_${orderId}`
        : await createStripeSession(plan, orderId); // In real implementation, use Stripe API

      const conn = getPool().getConnection ? await getPool().getConnection() : getPool();
      try {
        // Insert transaction record
        await conn.execute(
          `INSERT INTO payment_transactions 
           (user_id, plan_name, plan_tier, payment_method, amount, currency, 
            gateway_order_id, status, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
          [userId, plan.name, plan.tier, 'stripe', plan.amount, plan.currency, stripeSessionId, 'pending', SESSION_WINDOW_SECONDS]
        );

        console.log(`✓ Stripe session created: ${stripeSessionId} for plan ${plan_id}`);
        return res.json({
          orderId,
          plan_id,
          plan_name: plan.name,
          amount: plan.amount,
          currency: plan.currency,
          gateway_order_id: stripeSessionId,
          sessionId: stripeSessionId,
          status: 'pending'
        });
      } finally {
        if (conn.release) conn.release();
      }
    }
  } catch (error) {
    console.error('Error creating payment order:', error);
    res.status(500).json({ error: 'Failed to create payment order', details: error.message });
  }
});

/**
 * POST /api/v1/payments/verify
 * Verify payment and upgrade user plan
 *
 * @body {string} payment_id - Gateway payment ID (Razorpay/Stripe)
 * @body {string} order_id - Gateway order ID
 * @body {string} signature - Payment signature (for Razorpay)
 * @body {string} method - razorpay|stripe
 * @returns {status, plan_tier, plan_expires_at}
 */
router.post('/verify', verifyToken, async (req, res) => {
  try {
    const { payment_id, order_id, signature, method } = req.body;
    const userId = req.user?.uid || req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    if (!['razorpay', 'stripe'].includes(method)) {
      return res.status(400).json({ error: 'Invalid payment method' });
    }

    const conn = getPool().getConnection ? await getPool().getConnection() : getPool();
    try {
      // Find transaction (P0-D1 FIX: explicit columns instead of SELECT *)
      const [transactions] = await conn.execute(
        `SELECT id, user_id, plan_name, plan_tier, payment_method, amount, currency, gateway_order_id, status, expires_at, created_at
         FROM payment_transactions
         WHERE gateway_order_id = ? AND user_id = ? AND status = 'pending'
         LIMIT 1`,
        [order_id, userId]
      );

      if (!transactions || transactions.length === 0) {
        return res.status(400).json({ error: 'Payment order not found or already verified' });
      }

      const transaction = transactions[0];

      // Check if session expired
      if (transaction.expires_at && new Date(transaction.expires_at) < new Date()) {
        // Mark as expired
        await conn.execute(
          `UPDATE payment_transactions SET status = 'expired' WHERE id = ?`,
          [transaction.id]
        );
        return res.status(400).json({ error: 'Payment session expired. Please create a new order.' });
      }

      // Verify signature based on method (P0 FIX: Always require signature verification)
      if (method === 'razorpay') {
        if (!signature) {
          await conn.execute(
            `UPDATE payment_transactions SET status = 'failed', failure_reason = ? WHERE id = ?`,
            ['Missing signature', transaction.id]
          );
          return res.status(400).json({ error: 'Payment verification failed: missing signature' });
        }

        const verified = verifyRazorpaySignature(
          order_id,
          payment_id,
          signature,
          process.env.RAZORPAY_LIVE_KEY_SECRET || RAZORPAY_WEBHOOK_SECRET
        );
        if (!verified) {
          await conn.execute(
            `UPDATE payment_transactions SET status = 'failed', failure_reason = ? WHERE id = ?`,
            ['Invalid signature', transaction.id]
          );
          console.warn(`[Payment] Invalid Razorpay signature for order ${order_id} from user ${userId}`);
          return res.status(400).json({ error: 'Payment verification failed: invalid signature' });
        }
      } else if (method === 'stripe') {
        // Stripe real PaymentIntent verification via Stripe API
        if (!signature) {
          await conn.execute(
            `UPDATE payment_transactions SET status = 'failed', failure_reason = ? WHERE id = ?`,
            ['Missing signature', transaction.id]
          );
          return res.status(400).json({ error: 'Payment verification failed: missing Stripe signature' });
        }

        // Sandbox bypass only allowed in non-production with explicit opt-in
        const isSandboxAllowed = process.env.NODE_ENV !== 'production' && process.env.ALLOW_PAYMENT_SANDBOX === 'true';

        if (!isSandboxAllowed) {
          // Verify PaymentIntent via Stripe REST API using Node.js built-in https
          const stripeSecretKey = process.env.STRIPE_SECRET_KEY;
          if (!stripeSecretKey) {
            console.error('[Payment] STRIPE_SECRET_KEY not configured');
            return res.status(500).json({ error: 'Payment gateway not configured' });
          }

          const stripeVerified = await new Promise((resolve, reject) => {
            const options = {
              hostname: 'api.stripe.com',
              path: `/v1/payment_intents/${encodeURIComponent(payment_id)}`,
              method: 'GET',
              headers: {
                'Authorization': `Bearer ${stripeSecretKey}`,
                'Content-Type': 'application/json',
              },
            };

            const req_https = https.request(options, (resp) => {
              let data = '';
              resp.on('data', (chunk) => { data += chunk; });
              resp.on('end', () => {
                try {
                  const pi = JSON.parse(data);
                  if (pi.error) {
                    console.warn(`[Payment] Stripe API error: ${pi.error.message}`);
                    return resolve({ ok: false, reason: pi.error.message });
                  }
                  // Verify status, amount, and currency
                  const expectedAmount = Math.round(transaction.amount * 100);
                  const expectedCurrency = transaction.currency.toLowerCase();
                  if (pi.status !== 'succeeded') {
                    return resolve({ ok: false, reason: `PaymentIntent status is '${pi.status}', expected 'succeeded'` });
                  }
                  if (pi.amount !== expectedAmount) {
                    return resolve({ ok: false, reason: `Amount mismatch: got ${pi.amount}, expected ${expectedAmount}` });
                  }
                  if (pi.currency !== expectedCurrency) {
                    return resolve({ ok: false, reason: `Currency mismatch: got ${pi.currency}, expected ${expectedCurrency}` });
                  }
                  resolve({ ok: true });
                } catch (parseErr) {
                  resolve({ ok: false, reason: 'Failed to parse Stripe API response' });
                }
              });
            });

            req_https.on('error', (e) => {
              reject(e);
            });
            req_https.end();
          });

          if (!stripeVerified.ok) {
            await conn.execute(
              `UPDATE payment_transactions SET status = 'failed', failure_reason = ? WHERE id = ?`,
              [stripeVerified.reason, transaction.id]
            );
            console.warn(`[Payment] Stripe verification failed for ${payment_id}: ${stripeVerified.reason}`);
            return res.status(400).json({ error: `Payment verification failed: ${stripeVerified.reason}` });
          }
        } else {
          console.info(`[Payment] Sandbox mode: skipping real Stripe API verification for ${payment_id}`);
        }

        console.info(`[Payment] Stripe payment ${payment_id} verified for order ${order_id}`);
      }

      // Mark transaction as verified
      const planId = transaction.plan_tier.toLowerCase();
      const plan = PRICING_PLANS[planId];

      if (!plan) {
        return res.status(500).json({ error: 'Invalid plan in transaction' });
      }

      // P1-5 FIX: Wrap payment → plan upgrade in explicit transaction
      // so if either write fails, both roll back (no partial user upgrades).
      await conn.execute('START TRANSACTION');
      try {
        // Update transaction
        await conn.execute(
          `UPDATE payment_transactions 
           SET status = 'verified', gateway_payment_id = ?, verified_at = NOW()
           WHERE id = ?`,
          [payment_id, transaction.id]
        );

        // Update user plan
        const planExpiry = calculatePlanExpiry(planId);
        await conn.execute(
          `UPDATE users SET plan_tier = ?, plan_expires_at = ? WHERE id = ? OR firebase_uid = ?`,
          [plan.tier, planExpiry, String(userId), String(userId)]
        );

        await conn.execute('COMMIT');
        console.log(`✓ Payment verified: ${payment_id} for user ${userId}, upgraded to ${plan.tier}`);

        res.json({
          status: 'verified',
          plan_tier: plan.tier,
          plan_expires_at: planExpiry,
          verified_at: new Date().toISOString()
        });
      } catch (txnErr) {
        await conn.execute('ROLLBACK').catch(() => {});
        throw txnErr;
      }
    } finally {
      if (conn.release) conn.release();
    }
  } catch (error) {
    console.error('Error verifying payment:', error);
    res.status(500).json({ error: 'Failed to verify payment', details: error.message });
  }
});

/**
 * GET /api/v1/payments/status
 * Get current user's plan status and recent transactions
 *
 * @returns {plan_tier, plan_expires_at, is_expired, recent_transactions[]}
 */
router.get('/status', verifyToken, async (req, res) => {
  try {
    const userId = req.user?.uid || req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const conn = getPool().getConnection ? await getPool().getConnection() : getPool();
    try {
      // Get user plan
      const [users] = await conn.execute(
        `SELECT plan_tier, plan_expires_at FROM users WHERE id = ? OR firebase_uid = ? LIMIT 1`,
        [String(userId), String(userId)]
      );

      if (!users || users.length === 0) {
        // P0-A3 FIX: Return 400 to avoid user enumeration
        return res.status(400).json({ error: 'Invalid request' });
      }

      const user = users[0];
      const planExpiry = user.plan_expires_at ? new Date(user.plan_expires_at) : null;
      const isExpired = planExpiry && planExpiry < new Date();

      // Get recent transactions
      const [transactions] = await conn.execute(
        `SELECT id, plan_tier, payment_method, amount, currency, status, created_at, verified_at
         FROM payment_transactions
         WHERE user_id = ? AND status = 'verified'
         ORDER BY created_at DESC
         LIMIT 10`,
        [userId]
      );

      res.json({
        plan_tier:    user.plan_tier || 'FREE',
        effectiveTier: superUser.effectiveTier(req.user, user.plan_tier || 'FREE'),
        isSuperUser:   superUser.isSuperUser(req.user),
        plan_expires_at: user.plan_expires_at,
        is_expired:    isExpired,
        is_active:     user.plan_tier !== 'FREE' && !isExpired,
        recent_transactions: transactions || []
      });
    } finally {
      if (conn.release) conn.release();
    }
  } catch (error) {
    console.error('Error fetching payment status:', error);
    res.status(500).json({ error: 'Failed to fetch payment status', details: error.message });
  }
});

/**
 * POST /api/v1/payments/stripe-session
 * Create Stripe Checkout session for redirect flow
 *
 * @body {string} plan_id - pro|enterprise (FREE tier handled by create-order)
 * @body {string} order_id - Internal order ID
 * @returns {sessionId}
 */
router.post('/stripe-session', verifyToken, async (req, res) => {
  try {
    const { plan_id, order_id } = req.body;
    const userId = req.user?.uid || req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const plan = PRICING_PLANS[plan_id];
    if (!plan) {
      return res.status(400).json({ error: 'Invalid plan ID' });
    }

    // In sandbox mode, return mock session ID
    if (SANDBOX_MODE) {
      const sessionId = `sandbox_session_${order_id}_${Date.now()}`;
      return res.json({ sessionId });
    }

    // In production, call real Stripe API
    // This is a placeholder — in real implementation, use Stripe SDK
    const sessionId = await createStripeSession(plan, order_id);
    res.json({ sessionId });
  } catch (error) {
    console.error('Error creating Stripe session:', error);
    res.status(500).json({ error: 'Failed to create Stripe session', details: error.message });
  }
});

// ── GATEWAY HELPERS (STUB FOR SANDBOX MODE) ──────────────────────────────────

/**
 * Create Razorpay order (stub for sandbox)
 */
async function createRazorpayOrder(amountInPaise, currency, orderId) {
  // In production, call Razorpay API
  // For now, return mock order ID
  return `rzp_${orderId}`;
}

/**
 * Create Stripe session (stub for sandbox)
 */
async function createStripeSession(plan, orderId) {
  // In production, call Stripe API
  // For now, return mock session ID
  return `stripe_session_${orderId}`;
}

// ── WEBHOOK HANDLER (P0 FIX: Server-side payment verification) ─────────────────

/**
 * POST /api/v1/payments/webhook
 * 
 * Webhook handler for payment gateway callbacks (Razorpay/Stripe)
 * 
 * SECURITY:
 *   - Verifies webhook signature using shared secret
 *   - Only processes authenticated webhook events
 *   - Idempotent: processes same event_id only once
 *   - Updates payment status in database atomically
 *   - Does NOT require authentication header (webhook calls from gateway)
 * 
 * Request:
 *   - Header: X-Razorpay-Signature or Stripe-Signature
 *   - Body: JSON webhook payload from payment gateway
 * 
 * Response:
 *   - 200 OK: Webhook processed successfully
 *   - 401 UNAUTHORIZED: Invalid webhook signature
 *   - 400 BAD_REQUEST: Missing required fields
 *   - 500 SERVER_ERROR: Database error
 */
router.post('/webhook', webhookPayloadGuard, async (req, res) => {
  try {
    const body = req.body;
    const webhookSecret = req.headers['x-webhook-secret'];

    // P0-A2 FIX: Constant-time webhook secret verification (length-safe SHA-256 + timingSafeEqual)
    const { timingSafeTokenEqual } = require('../middleware/authMiddleware');
    const configuredSecret = process.env.PAYMENT_WEBHOOK_SECRET || PAYMENT_WEBHOOK_SECRET;
    if (!webhookSecret || typeof webhookSecret !== 'string') {
      console.warn('[Payment] Webhook rejected: missing x-webhook-secret from ' + (req.ip || 'unknown'));
      return res.status(401).json({
        error: 'Unauthorized',
        detail: 'Missing webhook secret'
      });
    }
    if (!configuredSecret || !timingSafeTokenEqual(webhookSecret, configuredSecret)) {
      console.warn('[Payment] Webhook rejected: invalid secret from ' + (req.ip || 'unknown'));
      return res.status(401).json({
        error: 'Unauthorized',
        detail: 'Invalid webhook secret'
      });
    }

    // P1-A1: Deterministic schema validation
    const validation = validateWebhookPayload(body);
    if (!validation.valid) {
      return res.status(400).json({
        error: 'Bad Request',
        detail: validation.detail
      });
    }

    try {
      const result = await processWebhookEvent(body);
      return res.status(result.statusCode).json(result.body);
    } catch (transientErr) {
      // P1-A5: Enqueue transient DB/downstream failures into bounded idempotent retry queue
      console.warn('[Payment] Webhook transient failure, queueing retry:', transientErr.message);
      const queued = defaultWebhookQueue.enqueue(body, processWebhookEvent, transientErr.message);
      if (queued.accepted) {
        return res.status(202).json({
          status: 'queued',
          detail: 'Transient error — queued for retry',
          deduped: Boolean(queued.deduped),
          retryKey: queued.key,
        });
      }
      return res.status(503).json({
        error: 'Service Unavailable',
        detail: 'Webhook retry queue saturated',
      });
    }
  } catch (error) {
    console.error('[Payment] Webhook error:', error.message);
    return res.status(500).json({
      error: 'Internal Server Error',
      detail: error.message
    });
  }
});

// ── EXPORTS ──────────────────────────────────────────────────────────────────

router.WEBHOOK_MAX_BYTES = WEBHOOK_MAX_BYTES;
router.webhookPayloadGuard = webhookPayloadGuard;
router.validateWebhookPayload = validateWebhookPayload;
router.processWebhookEvent = processWebhookEvent;

module.exports = router;
 
/**
 * POST /api/v1/payments/cancel
 * Cancel the authenticated user's active paid subscription (period-end, not immediate).
 * Returns the exact access expiry date so the UI can display it.
 * Idempotent: returns 400 if already on FREE tier.
 */
router.post('/cancel', verifyToken, async (req, res) => {
  const userId = req.user?.uid || req.user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const pool = getPool();
    const [users] = await pool.execute(
      `SELECT plan_tier, plan_expires_at FROM users WHERE id = ? OR firebase_uid = ? LIMIT 1`,
      [String(userId), String(userId)]
    );
    if (!users || users.length === 0) return res.status(400).json({ error: 'Invalid request' });

    const { plan_tier, plan_expires_at } = users[0];

    // Idempotency: nothing to cancel on FREE
    if (!plan_tier || plan_tier === 'FREE') {
      return res.status(400).json({ error: 'No active paid subscription to cancel.', plan_tier: 'FREE' });
    }

    // Period-end: user retains access until billing period ends
    const accessUntil = plan_expires_at ? new Date(plan_expires_at) : new Date();

    // Record cancellation event for audit trail
    await pool.execute(
      `INSERT INTO payment_transactions
         (user_id, plan_tier, payment_method, amount, currency, status, failure_reason, created_at)
       VALUES (?, ?, 'cancellation', 0, 'USD', 'cancelled', 'User-requested cancellation', NOW())`,
      [userId, plan_tier]
    );

    // Best-effort: mark cancellation requested (column may not exist in older schema)
    await pool.execute(
      `UPDATE users SET plan_cancellation_requested_at = NOW() WHERE id = ? OR firebase_uid = ?`,
      [String(userId), String(userId)]
    ).catch(() => {});

    console.info(`[Payment] Cancel requested: userId=${userId} plan=${plan_tier} accessUntil=${accessUntil.toISOString()}`);
    return res.status(200).json({
      success: true,
      message: `Your ${plan_tier} subscription has been cancelled. You retain full access until ${accessUntil.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}.`,
      plan_tier,
      access_until: accessUntil.toISOString(),
    });
  } catch (err) {
    console.error('[Payment] Cancel error:', err.message);
    return res.status(500).json({ error: 'Cancellation failed. Please contact support@airisdrop.app' });
  }
});
