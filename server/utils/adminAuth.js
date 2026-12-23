'use strict';

/**
 * ============================================================
 * AirIsDrop — Shared Env-Driven Admin Portal Auth Helper
 * ============================================================
 * Zero hardcoded emails, passwords, hashes, or tokens.
 * Consumes:
 *   ADMIN_PORTAL_EMAIL
 *   ADMIN_PORTAL_PASSWORD_HASH (bcrypt $2a$/$2b$/$2y$ or sha256:<hex>)
 *   ADMIN_PORTAL_PASSWORD      (fallback env secret, timing-safe)
 *   ADMIN_JWT_SECRET || JWT_SECRET
 * ============================================================
 */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { timingSafeTokenEqual } = require('../middleware/authMiddleware');

const ADMIN_JWT_PURPOSE = 'admin_audit';
const ADMIN_JWT_ROLE = 'admin_auditor';

function getAdminJwtSecret() {
  return process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET || '';
}

function isAdminPortalConfigured() {
  const email = (process.env.ADMIN_PORTAL_EMAIL || '').trim();
  const hasSecret = Boolean((process.env.ADMIN_PORTAL_PASSWORD_HASH || process.env.ADMIN_PORTAL_PASSWORD || '').trim());
  return Boolean(email && hasSecret && getAdminJwtSecret());
}

function isAdminPortalEmail(email) {
  const expectedEmail = (process.env.ADMIN_PORTAL_EMAIL || '').trim().toLowerCase();
  const candidateEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!expectedEmail || !candidateEmail) return false;
  return timingSafeTokenEqual(candidateEmail, expectedEmail);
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

function issueAdminToken(email) {
  const secret = getAdminJwtSecret();
  if (!secret) throw new Error('ADMIN_JWT_UNCONFIGURED');
  const normalized = (email || process.env.ADMIN_PORTAL_EMAIL || '').trim().toLowerCase();
  return jwt.sign(
    { sub: 'admin-portal', email: normalized, role: ADMIN_JWT_ROLE, purpose: ADMIN_JWT_PURPOSE },
    secret,
    { algorithm: 'HS256', expiresIn: '2h' }
  );
}

module.exports = {
  ADMIN_JWT_PURPOSE,
  ADMIN_JWT_ROLE,
  getAdminJwtSecret,
  isAdminPortalConfigured,
  isAdminPortalEmail,
  verifyAdminPassword,
  issueAdminToken,
};
