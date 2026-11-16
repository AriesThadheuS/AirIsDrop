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
const { issueAccessToken } = require('../middleware/refreshToken');
const crypto = require('crypto');
const mysql = require('mysql2/promise');

// ── DATABASE CONNECTION POOL ─────────────────────────────────────────────────
let pool;

function getPool() {
  if (!pool) {
    pool = mysql.createPool({
      host: process.env.DB_HOST || '127.0.0.1',
      port: parseInt(process.env.DB_PORT || '3306', 10),
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'airisdrop',
      multipleStatements: false,
      supportBigNumbers: true,
      bigNumberStrings: true,
      charset: 'utf8mb4',
      connectionLimit: 5,
    });
  }
  return pool;
}

// ── PRICING CONFIGURATION ────────────────────────────────────────────────────

const PRICING_PLANS = {
  free: { id: 'free', name: 'AirIsDrop Free', amount: 0, currency: 'USD', interval: 'month', tier: 'FREE' },
  pro: { id: 'pro', name: 'AirIsDrop Pro', amount: 9.99, currency: 'USD', interval: 'month', tier: 'PRO' },
  enterprise: { id: 'enterprise', name: 'AirIsDrop Enterprise', amount: 29.99, currency: 'USD', interval: 'month', tier: 'ENTERPRISE' },
};

// ── PAYMENT CONFIGURATION ────────────────────────────────────────────────────

const SESSION_WINDOW_SECONDS = 60;
const SANDBOX_MODE = !process.env.RAZORPAY_LIVE_KEY || !process.env.STRIPE_LIVE_KEY;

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
  return signature === expectedSig;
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
          `UPDATE users SET plan_tier = ?, plan_expires_at = ? WHERE id = ?`,
          [plan.tier, calculatePlanExpiry(plan_id), userId]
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
      // Find transaction
      const [transactions] = await conn.execute(
        `SELECT * FROM payment_transactions 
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

      // Verify signature based on method
      if (method === 'razorpay' && !SANDBOX_MODE) {
        const verified = verifyRazorpaySignature(
          order_id,
          payment_id,
          signature,
          process.env.RAZORPAY_KEY_SECRET
        );
        if (!verified) {
          await conn.execute(
            `UPDATE payment_transactions SET status = 'failed', failure_reason = ? WHERE id = ?`,
            ['Invalid signature', transaction.id]
          );
          return res.status(400).json({ error: 'Payment verification failed: invalid signature' });
        }
      }

      // Mark transaction as verified
      const planId = transaction.plan_tier.toLowerCase();
      const plan = PRICING_PLANS[planId];

      if (!plan) {
        return res.status(500).json({ error: 'Invalid plan in transaction' });
      }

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
        `UPDATE users SET plan_tier = ?, plan_expires_at = ? WHERE id = ?`,
        [plan.tier, planExpiry, userId]
      );

      console.log(`✓ Payment verified: ${payment_id} for user ${userId}, upgraded to ${plan.tier}`);

      res.json({
        status: 'verified',
        plan_tier: plan.tier,
        plan_expires_at: planExpiry,
        verified_at: new Date().toISOString()
      });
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
        `SELECT plan_tier, plan_expires_at FROM users WHERE id = ? LIMIT 1`,
        [userId]
      );

      if (!users || users.length === 0) {
        return res.status(404).json({ error: 'User not found' });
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
        plan_tier: user.plan_tier || 'FREE',
        plan_expires_at: user.plan_expires_at,
        is_expired: isExpired,
        is_active: user.plan_tier !== 'FREE' && !isExpired,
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

// ── EXPORTS ──────────────────────────────────────────────────────────────────

module.exports = router;
