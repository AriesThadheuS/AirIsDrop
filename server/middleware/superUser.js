'use strict';

/**
 * ============================================================
 * AirIsDrop — server/middleware/superUser.js
 *
 * .env-driven super-user full-access resolver.
 *
 * NEVER hardcode emails, passwords, or secrets in this file.
 * All privileged account identifiers are read exclusively from
 * environment variables at runtime.
 *
 * Environment variables consumed (set in server/.env or Render dashboard):
 *
 *   SUPER_USER_ENABLED   — "true" to activate the super-user system (default: false)
 *   SUPER_USER_EMAILS    — Comma-separated list of privileged email addresses.
 *                          Example: SUPER_USER_EMAILS=admin@example.com,ops@example.com
 *                          Never commit real values — use .env.example placeholders only.
 *
 * Usage:
 *   const superUser = require('../middleware/superUser');
 *
 *   // 1. After verifyToken in route handlers:
 *   if (superUser.isSuperUser(req.user)) { /* bypass plan gates *\/ }
 *
 *   // 2. As Express middleware that injects req.isSuperUser:
 *   router.get('/status', verifyToken, superUser.middleware, handler);
 *
 * Super-user status is NEVER derived from the client request body or headers —
 * only from server-side .env configuration matched against the authenticated
 * user's email after standard password verification has completed.
 * ============================================================
 */

/* ── Load config once at module initialisation ─────────────────────────────
 * Parse the env vars a single time so repeated calls don't re-split strings.
 * No credential values are stored — only a normalised Set for O(1) lookup.
 */
const _enabled = (process.env.SUPER_USER_ENABLED || '').toLowerCase() === 'true';

const _privilegedEmails = (() => {
  if (!_enabled) return new Set();
  const raw = process.env.SUPER_USER_EMAILS || '';
  return new Set(
    raw.split(',')
      .map(e => e.trim().toLowerCase())
      .filter(Boolean)
  );
})();

/**
 * Returns true when:
 *   1. SUPER_USER_ENABLED=true
 *   2. The authenticated user's email is in SUPER_USER_EMAILS
 *
 * @param {object|null} user  — req.user populated by verifyToken middleware
 * @returns {boolean}
 */
function isSuperUser(user) {
  if (!_enabled) return false;
  if (!user) return false;
  const email = (user.email || '').toLowerCase().trim();
  if (!email) return false;
  return _privilegedEmails.has(email);
}

/**
 * Express middleware.
 * Must be placed AFTER verifyToken so req.user is already populated.
 *
 * Sets:
 *   req.isSuperUser {boolean}
 *
 * Never rejects — routes decide what to do with the flag.
 */
function middleware(req, _res, next) {
  req.isSuperUser = isSuperUser(req.user);
  return next();
}

/**
 * Returns the effective plan tier for a user.
 * Super-users always receive 'SUPER_USER' (unrestricted entitlement).
 *
 * @param {object|null} user
 * @param {string}      dbTier  — plan_tier stored in DB (FREE|PRO|ENTERPRISE)
 * @returns {string}
 */
function effectiveTier(user, dbTier) {
  if (isSuperUser(user)) return 'SUPER_USER';
  return dbTier || 'FREE';
}

/**
 * Builds a plan-limits object for the effective tier.
 * Super-users get null quotas (unlimited).
 */
function planLimits(user, dbTier) {
  if (isSuperUser(user)) {
    return {
      tier:                 'SUPER_USER',
      unlimited:            true,
      monthlyTransferCount: null,  // unlimited
      maxFileSizeBytes:     null,  // unlimited
      multiReceiverWindowS: 60,    // full Pro 60s window
      proximityGateEnabled: false, // proximity gate disabled
      isSuperUser:          true,
    };
  }
  const tier = (dbTier || 'FREE').toUpperCase();
  const LIMITS = {
    FREE:       { tier: 'FREE',       unlimited: false, monthlyTransferCount: 5,    maxFileSizeBytes: 100 * 1024 * 1024,      multiReceiverWindowS: 30, proximityGateEnabled: true,  isSuperUser: false },
    PRO:        { tier: 'PRO',        unlimited: false, monthlyTransferCount: 100,  maxFileSizeBytes: 5 * 1024 * 1024 * 1024, multiReceiverWindowS: 60, proximityGateEnabled: false, isSuperUser: false },
    ENTERPRISE: { tier: 'ENTERPRISE', unlimited: false, monthlyTransferCount: null, maxFileSizeBytes: 50 * 1024 * 1024 * 1024, multiReceiverWindowS: 60, proximityGateEnabled: false, isSuperUser: false },
  };
  return LIMITS[tier] || LIMITS.FREE;
}

module.exports = { isSuperUser, middleware, effectiveTier, planLimits };
