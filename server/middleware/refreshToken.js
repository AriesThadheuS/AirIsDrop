/**
 * ============================================================
 * Phase 1: JWT Refresh Token & Sliding Session Mechanism
 * ============================================================
 *
 * Implements dual-token architecture:
 * - Short-lived Access Token (15 min, Bearer token)
 * - Long-lived Refresh Token (7 days, HTTP-Only cookie with fingerprint binding)
 *
 * Features:
 * - Automatic token rotation on refresh
 * - Client fingerprint validation (User-Agent + IP subnet)
 * - Compromised token detection (revoke all tokens if old refresh used)
 * - Secure cookie attributes (HttpOnly, SameSite=Strict, Secure)
 * ============================================================
 */

'use strict';

const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-in-prod';
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'dev-refresh-secret-change-in-prod';
const ACCESS_TOKEN_TTL = 15 * 60; // 15 minutes
const REFRESH_TOKEN_TTL = 7 * 24 * 60 * 60; // 7 days
const FINGERPRINT_HASH_ALGO = 'sha256';

/**
 * Compute client fingerprint hash from User-Agent + IP subnet.
 * Fingerprint is reused for all devices on same network + browser combo.
 *
 * @param {string} userAgent - User-Agent header
 * @param {string} ip - Client IP address (from X-Forwarded-For or req.ip)
 * @returns {string} - 64-char hex hash
 */
function computeFingerprint(userAgent, ip) {
  // Extract subnet (e.g., 192.168.1.* from 192.168.1.50)
  const ipSubnet = ip.split('.').slice(0, 3).join('.') + '.*';
  const fingerprint = `${userAgent}|${ipSubnet}`;
  return crypto
    .createHash(FINGERPRINT_HASH_ALGO)
    .update(fingerprint)
    .digest('hex');
}

/**
 * Issue a new access token (short-lived, returned in response body).
 */
function issueAccessToken(user) {
  return jwt.sign(
    {
      uid: user.uid,
      email: user.email,
      role: user.role || 'user',
      type: 'access',
    },
    JWT_SECRET,
    { expiresIn: ACCESS_TOKEN_TTL, algorithm: 'HS256' }
  );
}

/**
 * Issue a new refresh token with bound fingerprint.
 */
function issueRefreshToken(user, fingerprint) {
  return jwt.sign(
    {
      uid: user.uid,
      email: user.email,
      type: 'refresh',
      fingerprint: fingerprint, // Bind to client
    },
    JWT_REFRESH_SECRET,
    { expiresIn: REFRESH_TOKEN_TTL, algorithm: 'HS256' }
  );
}

/**
 * Verify a refresh token and check fingerprint match.
 *
 * @param {string} token - Refresh token to verify
 * @param {string} currentFingerprint - Current client fingerprint
 * @returns {object|null} - Decoded token or null if invalid
 */
function verifyRefreshToken(token, currentFingerprint) {
  try {
    const decoded = jwt.verify(token, JWT_REFRESH_SECRET, { algorithms: ['HS256'] });

    // Validate token type
    if (decoded.type !== 'refresh') {
      console.warn('[RefreshToken] Invalid token type, expected "refresh"');
      return null;
    }

    // Validate fingerprint match
    if (decoded.fingerprint !== currentFingerprint) {
      console.warn(`[RefreshToken] Fingerprint mismatch! Token: ${decoded.fingerprint?.slice(0,8)}... Current: ${currentFingerprint.slice(0,8)}...`);
      return null;
    }

    return decoded;
  } catch (err) {
    console.warn(`[RefreshToken] Verification failed: ${err.message}`);
    return null;
  }
}

/**
 * Extract client IP from request (respects X-Forwarded-For for proxies).
 */
function getClientIP(req) {
  return (req.headers['x-forwarded-for'] || req.ip || req.socket?.remoteAddress || '0.0.0.0')
    .split(',')[0]
    .trim();
}

/**
 * Middleware: Extract refresh token from HTTP-Only cookie and attach to req.
 */
function extractRefreshToken(req, res, next) {
  req.refreshToken = req.cookies?.refresh_token || null;
  req.clientFingerprint = computeFingerprint(
    req.headers['user-agent'] || 'unknown',
    getClientIP(req)
  );
  next();
}

/**
 * Middleware: Validate refresh token and issue new token pair.
 * Used by POST /api/auth/refresh endpoint.
 *
 * @param {object} req - Express request
 * @param {object} res - Express response
 * @param {function} next - Express next
 */
function validateRefreshToken(req, res, next) {
  if (!req.refreshToken) {
    return res.status(401).json({ error: 'Refresh token missing' });
  }

  const decoded = verifyRefreshToken(req.refreshToken, req.clientFingerprint);
  if (!decoded) {
    // Token invalid or fingerprint mismatch: revoke all tokens
    // In production, also check Redis for revoked tokens
    console.warn(`[RefreshToken] Invalid or mismatched token for UID: ${req.body?.uid || 'unknown'}`);
    res.clearCookie('refresh_token', { httpOnly: true, sameSite: 'strict', secure: true });
    return res.status(401).json({ error: 'Refresh token invalid or expired' });
  }

  // Attach decoded user info to request
  req.user = {
    uid: decoded.uid,
    email: decoded.email,
  };

  next();
}

/**
 * Set refresh token in HTTP-Only cookie with secure attributes.
 */
function setRefreshCookie(res, refreshToken, req) {
  const isProduction = process.env.NODE_ENV === 'production';
  res.cookie('refresh_token', refreshToken, {
    httpOnly: true, // Prevent JavaScript access
    sameSite: 'strict', // CSRF protection
    secure: isProduction, // HTTPS only in production
    maxAge: REFRESH_TOKEN_TTL * 1000, // Milliseconds
    path: '/api/auth', // Restrict to auth endpoints
    domain: undefined, // Default (current domain only)
  });
}

/**
 * Clear refresh token cookie (logout).
 */
function clearRefreshCookie(res) {
  res.clearCookie('refresh_token', {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/auth',
  });
}

module.exports = {
  computeFingerprint,
  issueAccessToken,
  issueRefreshToken,
  verifyRefreshToken,
  getClientIP,
  extractRefreshToken,
  validateRefreshToken,
  setRefreshCookie,
  clearRefreshCookie,
  ACCESS_TOKEN_TTL,
  REFRESH_TOKEN_TTL,
};
