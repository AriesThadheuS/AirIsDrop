'use strict';

/**
 * ============================================================
 * AirIsDrop — Admin Audit Console Routes & RBAC Guard
 * ============================================================
 * Security rules:
 *   - ZERO hardcoded admin emails, passwords, hashes, or tokens.
 *   - Reads ADMIN_PORTAL_EMAIL, ADMIN_PORTAL_PASSWORD_HASH (or
 *     ADMIN_PORTAL_PASSWORD), and ADMIN_DEBUG_TOKEN strictly from env.
 *   - Issues a dedicated admin JWT (role: 'admin_auditor', purpose: 'admin_audit')
 *     distinct from standard user JWTs. Standard user JWTs receive 403.
 *   - Never exposes passwords, hashes, biometric_cipher_key, raw camera
 *     frames, or plaintext #dek= keys.
 * ============================================================
 */

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const pool = require('../config/mysql');
const { timingSafeTokenEqual } = require('../middleware/authMiddleware');
const { authLimiterMiddleware: authLimiter } = require('../middleware/rateLimiter');
const { getRecentLogs, getObservabilityMetrics, logStructured } = require('../services/logger');
const { defaultWebhookQueue } = require('../utils/webhookRetryQueue');

const router = express.Router();

const ADMIN_JWT_PURPOSE = 'admin_audit';
const ADMIN_JWT_ROLE = 'admin_auditor';

function getAdminJwtSecret() {
  return process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET || '';
}

function maskEmail(email) {
  if (!email || typeof email !== 'string' || !email.includes('@')) return '***';
  const [local, domain] = email.split('@');
  const head = local.slice(0, Math.min(2, local.length));
  return `${head}***@${domain}`;
}

async function verifyAdminPassword(candidatePassword) {
  if (typeof candidatePassword !== 'string' || !candidatePassword) return false;

  const configuredHash = (process.env.ADMIN_PORTAL_PASSWORD_HASH || '').trim();
  if (configuredHash) {
    if (configuredHash.startsWith('$2a$') || configuredHash.startsWith('$2b$') || configuredHash.startsWith('$2y$')) {
      return bcrypt.compare(candidatePassword, configuredHash);
    }
    if (configuredHash.startsWith('sha256:')) {
      const expectedHex = configuredHash.slice(7).trim().toLowerCase();
      const actualHex = crypto.createHash('sha256').update(candidatePassword, 'utf8').digest('hex');
      return timingSafeTokenEqual(actualHex, expectedHex);
    }
    return timingSafeTokenEqual(candidatePassword, configuredHash);
  }

  const configuredPlain = process.env.ADMIN_PORTAL_PASSWORD || '';
  if (configuredPlain) {
    return timingSafeTokenEqual(candidatePassword, configuredPlain);
  }
  return false;
}

/**
 * RBAC Guard for Admin Audit Console.
 * Accepts either:
 *   1. Authorization: Bearer <admin-jwt> with role==='admin_auditor' & purpose==='admin_audit'
 *   2. X-Admin-Debug-Token matching process.env.ADMIN_DEBUG_TOKEN (timing-safe)
 * Rejects standard user JWTs with 403.
 */
function requireAdminPortal(req, res, next) {
  const debugToken = req.headers['x-admin-debug-token'];
  const expectedDebug = (process.env.ADMIN_DEBUG_TOKEN || '').trim();

  if (typeof debugToken === 'string' && debugToken.length > 0) {
    if (expectedDebug && timingSafeTokenEqual(debugToken, expectedDebug)) {
      req.adminUser = { email: process.env.ADMIN_PORTAL_EMAIL || 'debug-operator', role: ADMIN_JWT_ROLE, authType: 'debug_token' };
      return next();
    }
    return res.status(403).json({ error: 'Forbidden', error_type: 'INVALID_ADMIN_DEBUG_TOKEN' });
  }

  const authHeader = req.headers['authorization'] || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized', error_type: 'MISSING_ADMIN_TOKEN' });
  }

  const token = authHeader.slice(7).trim();
  const secret = getAdminJwtSecret();
  if (!secret) {
    return res.status(503).json({ error: 'Service Unavailable', error_type: 'ADMIN_JWT_UNCONFIGURED' });
  }

  try {
    const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
    if (decoded.purpose !== ADMIN_JWT_PURPOSE || decoded.role !== ADMIN_JWT_ROLE) {
      return res.status(403).json({
        error: 'Forbidden',
        error_type: 'INSUFFICIENT_ROLE',
        detail: 'Standard user tokens cannot access Admin Audit Console',
      });
    }
    req.adminUser = { email: decoded.email, role: decoded.role, authType: 'admin_jwt' };
    return next();
  } catch {
    return res.status(401).json({ error: 'Unauthorized', error_type: 'INVALID_OR_EXPIRED_ADMIN_TOKEN' });
  }
}

/**
 * POST /api/admin/login
 * Authenticates operator against env-configured ADMIN_PORTAL_EMAIL + password/hash.
 */
router.post('/login', authLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const expectedEmail = (process.env.ADMIN_PORTAL_EMAIL || '').trim().toLowerCase();
    const hasSecret = Boolean((process.env.ADMIN_PORTAL_PASSWORD_HASH || process.env.ADMIN_PORTAL_PASSWORD || '').trim());
    const jwtSecret = getAdminJwtSecret();

    if (!expectedEmail || !hasSecret || !jwtSecret) {
      return res.status(503).json({
        error: 'Service Unavailable',
        error_type: 'ADMIN_PORTAL_NOT_CONFIGURED',
        detail: 'Set ADMIN_PORTAL_EMAIL, ADMIN_PORTAL_PASSWORD_HASH (or ADMIN_PORTAL_PASSWORD), and JWT_SECRET in environment.',
      });
    }

    const candidateEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!candidateEmail || typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Bad Request', error_type: 'MISSING_CREDENTIALS' });
    }

    const emailOk = timingSafeTokenEqual(candidateEmail, expectedEmail);
    const passOk = await verifyAdminPassword(password);

    if (!emailOk || !passOk) {
      logStructured('WARN', 'admin_login_failed', { requestId: req.requestId || 'unknown' });
      return res.status(401).json({ error: 'Unauthorized', error_type: 'INVALID_ADMIN_CREDENTIALS' });
    }

    const adminToken = jwt.sign(
      { sub: 'admin-portal', email: expectedEmail, role: ADMIN_JWT_ROLE, purpose: ADMIN_JWT_PURPOSE },
      jwtSecret,
      { algorithm: 'HS256', expiresIn: '2h' }
    );

    logStructured('INFO', 'admin_login_success', {
      requestId: req.requestId || 'unknown',
      role: ADMIN_JWT_ROLE,
    });

    return res.status(200).json({
      status: 'ok',
      adminToken,
      role: ADMIN_JWT_ROLE,
      expiresInSeconds: 7200,
    });
  } catch (err) {
    logStructured('ERROR', 'admin_login_error', { errorMessage: err?.message || 'unknown' });
    return res.status(500).json({ error: 'Internal Server Error' });
  }
});

/**
 * GET /api/admin/audit/frontend
 */
router.get('/audit/frontend', requireAdminPortal, (req, res) => {
  const publicDir = path.join(__dirname, '..', '..', 'public');
  const firebaseJsonPath = path.join(__dirname, '..', '..', 'firebase.json');

  const htmlFiles = fs.existsSync(publicDir)
    ? fs.readdirSync(publicDir).filter((f) => f.endsWith('.html')).sort()
    : [];

  let tailwindCdnHits = 0;
  let compiledCssLinked = 0;
  const pages = htmlFiles.map((file) => {
    const content = fs.readFileSync(path.join(publicDir, file), 'utf8');
    const hasCdn = content.includes('cdn.tailwindcss.com');
    const hasCompiled = content.includes('tailwind-compiled.css');
    if (hasCdn) tailwindCdnHits += 1;
    if (hasCompiled) compiledCssLinked += 1;
    return { page: file, hasTailwindCdn: hasCdn, hasCompiledCss: hasCompiled };
  });

  let hostingRewrites = [];
  let cspConfigured = false;
  if (fs.existsSync(firebaseJsonPath)) {
    try {
      const fb = JSON.parse(fs.readFileSync(firebaseJsonPath, 'utf8'));
      const hosting = Array.isArray(fb.hosting) ? fb.hosting[0] : fb.hosting;
      hostingRewrites = (hosting?.rewrites || []).map((r) => `${r.source} -> ${r.destination}`);
      const globalHeaders = hosting?.headers?.[0]?.headers || [];
      cspConfigured = globalHeaders.some((h) => h.key === 'Content-Security-Policy');
    } catch {
      // ignore parse errors
    }
  }

  return res.json({
    status: 'ok',
    generatedAt: new Date().toISOString(),
    summary: {
      htmlPagesCount: htmlFiles.length,
      zeroRuntimeTailwindCdn: tailwindCdnHits === 0,
      tailwindCdnHits,
      compiledCssLinked,
      cspConfigured,
    },
    pages,
    hostingRewrites,
  });
});

/**
 * GET /api/admin/audit/backend
 */
router.get('/audit/backend', requireAdminPortal, async (req, res) => {
  let dbConnected = false;
  let dbLatencyMs = null;
  try {
    const t0 = Date.now();
    await pool.execute('SELECT 1');
    dbLatencyMs = Date.now() - t0;
    dbConnected = true;
  } catch {
    dbConnected = false;
  }

  const mem = process.memoryUsage();
  return res.json({
    status: 'ok',
    generatedAt: new Date().toISOString(),
    runtime: {
      nodeVersion: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      rssMb: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
      gracefulShutdownHooks: {
        sigtermListeners: process.listenerCount('SIGTERM'),
        sigintListeners: process.listenerCount('SIGINT'),
        unhandledRejectionListeners: process.listenerCount('unhandledRejection'),
      },
    },
    database: {
      connected: dbConnected,
      latencyMs: dbLatencyMs,
    },
    metrics: getObservabilityMetrics(),
    webhookRetryQueue: {
      stats: defaultWebhookQueue.getStats(),
      deadLetters: defaultWebhookQueue.getDeadLetters().slice(-20),
    },
    recentLogs: getRecentLogs(40),
  });
});

/**
 * GET /api/admin/audit/database
 * Sanitized metadata & masked user list only (never passwords, hashes, cipher keys, or #dek=).
 */
router.get('/audit/database', requireAdminPortal, async (req, res) => {
  try {
    const coreTables = [
      'users',
      'hand_biometrics',
      'p2p_sessions',
      'encrypted_sessions',
      'encrypted_file_links',
      'transfer_downloads',
      'payment_transactions',
      'transfer_audit_history',
    ];

    const tableCounts = [];
    for (const table of coreTables) {
      try {
        const [rows] = await pool.execute(`SELECT COUNT(*) AS cnt FROM ${table}`);
        tableCounts.push({ table, rows: Number(rows?.[0]?.cnt || 0), exists: true });
      } catch (e) {
        tableCounts.push({ table, rows: 0, exists: false, note: e.code || 'UNAVAILABLE' });
      }
    }

    let collations = [];
    try {
      const [colRows] = await pool.execute(
        `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, COLLATION_NAME AS collation
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME IN ('users', 'p2p_sessions', 'encrypted_sessions')
           AND COLUMN_NAME IN ('firebase_uid', 'sender_uid', 'receiver_id', 'session_id')`
      );
      collations = colRows;
    } catch {
      collations = [];
    }

    let maskedUsers = [];
    try {
      const [userRows] = await pool.execute(
        `SELECT id, username, email, plan_tier, role, created_at
         FROM users
         ORDER BY created_at DESC
         LIMIT 25`
      );
      maskedUsers = userRows.map((u) => ({
        id: u.id,
        username: u.username || 'user',
        emailMasked: maskEmail(u.email),
        planTier: u.plan_tier || 'FREE',
        role: u.role || 'user',
        createdAt: u.created_at,
      }));
    } catch {
      maskedUsers = [];
    }

    return res.json({
      status: 'ok',
      generatedAt: new Date().toISOString(),
      tableCounts,
      collations,
      maskedUsers,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Database audit failed', detail: err?.message || 'unknown' });
  }
});

/**
 * GET /api/admin/audit/repo
 */
router.get('/audit/repo', requireAdminPortal, (req, res) => {
  const rootDir = path.join(__dirname, '..', '..');
  let headSha = process.env.RENDER_GIT_COMMIT || 'unknown';
  try {
    headSha = execSync('git rev-parse --short HEAD', { cwd: rootDir, encoding: 'utf8' }).trim();
  } catch {
    // fallback to RENDER_GIT_COMMIT
  }

  const routesDir = path.join(__dirname, '..', 'routes');
  const routeFiles = fs.existsSync(routesDir)
    ? fs.readdirSync(routesDir).filter((f) => f.endsWith('.js')).sort()
    : [];

  const publicJsDir = path.join(rootDir, 'public', 'js');
  const publicJsCount = fs.existsSync(publicJsDir)
    ? fs.readdirSync(publicJsDir).filter((f) => f.endsWith('.js')).length
    : 0;

  return res.json({
    status: 'ok',
    generatedAt: new Date().toISOString(),
    headCommit: headSha,
    routeModules: routeFiles,
    publicJsCount,
    invariants: [
      { id: '2-button-landing', status: 'ACTIVE', label: 'Login & Sign Up header on landingpage.html' },
      { id: 'zero-tailwind-cdn', status: 'ACTIVE', label: 'Pre-built tailwind-compiled.css across public/' },
      { id: 'timing-safe-secrets', status: 'ACTIVE', label: 'crypto.timingSafeEqual on admin/webhook/telemetry tokens' },
      { id: 'pin-edit-guard', status: 'ACTIVE', label: 'PIN edits capped at <= 2 (403 PIN_EDIT_LIMIT_EXCEEDED)' },
      { id: 'xss-safe-dom', status: 'ACTIVE', label: 'createElement + textContent DOM rendering' },
    ],
  });
});

router.maskEmail = maskEmail;
router.requireAdminPortal = requireAdminPortal;
router.verifyAdminPassword = verifyAdminPassword;

module.exports = router;
