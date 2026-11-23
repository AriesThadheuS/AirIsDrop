'use strict';
/**
 * AirIsDrop — env-validator.js
 * Fail-fast startup validation for production secrets.
 * Called early in server.js before any routes are loaded.
 */

const PLACEHOLDER_PATTERNS = [
  'change-in-production',
  'sandbox-secret',
  'webhook-secret-default',
  'test-secret',
  'default-secret',
  'replace-me',
  'your-secret-here',
];

const REQUIRED_IN_PRODUCTION = [
  { key: 'JWT_SECRET',         minLength: 32, description: 'JWT signing secret' },
  { key: 'JWT_REFRESH_SECRET', minLength: 32, description: 'JWT refresh token secret' },
  { key: 'DB_PASSWORD',        minLength: 8,  description: 'Database password' },
];

function containsPlaceholder(value) {
  if (!value) return false;
  const lower = value.toLowerCase();
  return PLACEHOLDER_PATTERNS.some(p => lower.includes(p));
}

function validateSecrets() {
  const isProd = process.env.NODE_ENV === 'production';
  const errors = [];
  const warnings = [];

  for (const { key, minLength, description } of REQUIRED_IN_PRODUCTION) {
    const val = process.env[key];
    if (!val) {
      const msg = `[Security] ${key} is missing (${description})`;
      isProd ? errors.push(msg) : warnings.push(msg);
    } else if (val.length < minLength) {
      const msg = `[Security] ${key} is too short (${val.length} < ${minLength} chars required)`;
      isProd ? errors.push(msg) : warnings.push(msg);
    } else if (containsPlaceholder(val)) {
      const msg = `[Security] ${key} contains a placeholder/default value — replace with a real secret`;
      isProd ? errors.push(msg) : warnings.push(msg);
    }
  }

  // Check payment webhook secrets in production (warn only — payment keys optional in dev)
  const paymentSecrets = ['PAYMENT_WEBHOOK_SECRET'];
  for (const key of paymentSecrets) {
    const val = process.env[key];
    if (val && containsPlaceholder(val)) {
      warnings.push(`[Security] ${key} contains a placeholder value`);
    }
  }

  warnings.forEach(w => console.warn(w));

  if (errors.length > 0) {
    errors.forEach(e => console.error(e));
    console.error(`[Security] FATAL: ${errors.length} secret validation error(s) in production. Refusing to start.`);
    process.exit(1);
  }
}

module.exports = { validateSecrets };
