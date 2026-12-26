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

function _cleanEnvValue(val) {
  if (typeof val !== 'string') return '';
  let s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function getAdminJwtSecret() {
  return _cleanEnvValue(process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET || '');
}

function isAdminPortalConfigured() {
  const email = _cleanEnvValue(process.env.ADMIN_PORTAL_EMAIL || '');
  const hasSecret = Boolean(_cleanEnvValue(process.env.ADMIN_PORTAL_PASSWORD_HASH || '') || _cleanEnvValue(process.env.ADMIN_PORTAL_PASSWORD || ''));
  return Boolean(email && hasSecret && getAdminJwtSecret());
}

function isAdminPortalEmail(email) {
  const expectedEmail = _cleanEnvValue(process.env.ADMIN_PORTAL_EMAIL || '').toLowerCase();
  const candidateEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!expectedEmail || !candidateEmail) return false;
  return timingSafeTokenEqual(candidateEmail, expectedEmail);
}

async function verifyAdminPassword(candidatePassword) {
  if (typeof candidatePassword !== 'string' || !candidatePassword) return false;

  const configuredHash = _cleanEnvValue(process.env.ADMIN_PORTAL_PASSWORD_HASH || '');
  if (configuredHash) {
    if (configuredHash.startsWith('$2a$') || configuredHash.startsWith('$2b$') || configuredHash.startsWith('$2y$')) {
      if (await bcrypt.compare(candidatePassword, configuredHash)) return true;
    } else if (configuredHash.startsWith('sha256:')) {
      const expectedHex = configuredHash.slice(7).trim().toLowerCase();
      const actualHex = crypto.createHash('sha256').update(candidatePassword, 'utf8').digest('hex');
      if (timingSafeTokenEqual(actualHex, expectedHex)) return true;
    } else if (/^[0-9a-fA-F]{64}$/.test(configuredHash)) {
      const actualHex = crypto.createHash('sha256').update(candidatePassword, 'utf8').digest('hex');
      if (timingSafeTokenEqual(actualHex, configuredHash.toLowerCase())) return true;
    } else {
      if (timingSafeTokenEqual(candidatePassword, configuredHash)) return true;
    }
  }

  const configuredPlain = _cleanEnvValue(process.env.ADMIN_PORTAL_PASSWORD || '');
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
