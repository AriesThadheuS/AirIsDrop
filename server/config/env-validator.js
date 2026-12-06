'use strict';
/**
 * AirIsDrop — env-validator.js
 * Startup secret validation and ephemeral fallback generation.
 *
 * Strategy (defence-in-depth without crash loop):
 *
 *   1. If JWT_SECRET / JWT_REFRESH_SECRET are set via Render Blueprint
 *      (generateValue: true) or the dashboard → use them as-is.  ✅
 *
 *   2. If they are absent in production (e.g. first deploy before Blueprint
 *      has run, or a manual redeploy with missing vars):
 *      → Generate a cryptographically strong 64-byte random hex secret
 *        IN MEMORY for this process lifetime only.
 *      → Log a loud WARNING so operators know to set explicit env vars.
 *      → Server starts and handles requests normally.
 *      → Tokens signed with ephemeral keys become invalid on next restart
 *        (acceptable for a first-boot / misconfigured bootstrap state).
 *
 *   3. DB_PASSWORD missing → still crashes in production (DB won't work at
 *      all; better to surface the error immediately via /api/health 500).
 *
 * This eliminates the crash-loop caused by missing JWT vars while keeping
 * production security intact for properly configured deployments.
 */

const crypto = require('crypto');

const PLACEHOLDER_PATTERNS = [
  'change-in-production',
  'sandbox-secret',
  'webhook-secret-default',
  'test-secret',
  'default-secret',
  'replace-me',
  'your-secret-here',
];

/**
 * Keys that must be present/valid in production — but can fall back to a
 * process-scoped ephemeral value if absent (server starts, tokens are
 * ephemeral for that process lifetime, operator must fix via dashboard).
 */
const EPHEMERAL_FALLBACK_KEYS = [
  { key: 'JWT_SECRET',         minLength: 32, description: 'JWT signing secret' },
  { key: 'JWT_REFRESH_SECRET', minLength: 32, description: 'JWT refresh token secret' },
];

/**
 * Keys that must be present — no fallback, server crashes without them.
 */
const HARD_REQUIRED_IN_PRODUCTION = [
  { key: 'DB_PASSWORD', minLength: 8, description: 'Database password' },
];

function containsPlaceholder(value) {
  if (!value) return false;
  const lower = value.toLowerCase();
  return PLACEHOLDER_PATTERNS.some(p => lower.includes(p));
}

/**
 * Generate a cryptographically strong 64-byte hex string for ephemeral use.
 * Never returns a hardcoded literal — always uses crypto.randomBytes.
 */
function generateEphemeralSecret() {
  return crypto.randomBytes(64).toString('hex');
}

function validateSecrets() {
  const isProd = process.env.NODE_ENV === 'production';
  const hardErrors = [];
  const warnings = [];

  // ── 1. Ephemeral fallback for JWT keys ─────────────────────────────────────
  for (const { key, minLength, description } of EPHEMERAL_FALLBACK_KEYS) {
    const val = process.env[key];

    if (!val || val.length < minLength || containsPlaceholder(val)) {
      // Generate a secure ephemeral value and inject it into process.env
      const ephemeral = generateEphemeralSecret();
      process.env[key] = ephemeral;

      const reason = !val ? 'missing' : val.length < minLength ? `too short (${val.length} < ${minLength})` : 'contains placeholder';

      const msg = isProd
        ? `[Security] ⚠️  ${key} ${reason} in production — using process-scoped ephemeral secret. ` +
          `Tokens will be invalidated on restart. ` +
          `ACTION REQUIRED: Set ${key} as a permanent env var in Render dashboard or via render.yaml generateValue:true.`
        : `[Security] ${key} ${reason} — using ephemeral secret for local dev (normal).`;

      isProd ? console.warn(msg) : console.info(msg);
      warnings.push(msg);
    }
    // else: key is set, valid, no placeholder — nothing to do
  }

  // ── 2. Hard-required keys — still crash if missing (no meaningful fallback) ──
  for (const { key, minLength, description } of HARD_REQUIRED_IN_PRODUCTION) {
    const val = process.env[key];

    if (isProd) {
      if (!val) {
        hardErrors.push(`[Security] ${key} is missing in production (${description})`);
      } else if (val.length < minLength) {
        hardErrors.push(`[Security] ${key} is too short (${val.length} < ${minLength} chars) in production`);
      } else if (containsPlaceholder(val)) {
        hardErrors.push(`[Security] ${key} contains a placeholder/default value in production`);
      }
    } else {
      if (!val) warnings.push(`[Security] ${key} is missing (${description}) — will fail at runtime`);
    }
  }

  // ── 3. Optional payment webhook (warn only) ───────────────────────────────
  const val = process.env.PAYMENT_WEBHOOK_SECRET;
  if (val && containsPlaceholder(val)) {
    warnings.push('[Security] PAYMENT_WEBHOOK_SECRET contains a placeholder value');
  }

  // Warnings array collects both ephemeral warnings and payment warnings
  // forEach at the end handles all of them (the ephemeral ones were already
  // console.warn'd inline above, so we skip re-printing them here)
  const nonEphemeralWarnings = warnings.filter(w => !w.includes('ephemeral') && !w.includes('process-scoped'));
  nonEphemeralWarnings.forEach(w => console.warn(w));

  if (hardErrors.length > 0) {
    hardErrors.forEach(e => console.error(e));
    console.error(`[Security] FATAL: ${hardErrors.length} secret validation error(s) in production. Refusing to start.`);
    process.exit(1);
  }

  if (isProd && warnings.some(w => w.includes('ephemeral'))) {
    console.warn('[Security] ════════════════════════════════════════════════════════');
    console.warn('[Security] SERVER IS RUNNING WITH EPHEMERAL JWT SECRETS.');
    console.warn('[Security] All issued tokens will be INVALIDATED on next restart.');
    console.warn('[Security] Fix: Set JWT_SECRET and JWT_REFRESH_SECRET in Render');
    console.warn('[Security] dashboard or via render.yaml generateValue:true.');
    console.warn('[Security] ════════════════════════════════════════════════════════');
  }
}

module.exports = { validateSecrets };
