'use strict';

/**
 * Auth Routes
 *
 * POST /api/auth/signup
 * POST /api/auth/login
 * POST /api/auth/refresh     [Phase 1] — Refresh token rotation
 * POST /api/auth/logout      [Phase 1] — Clear cookies + revoke
 *
 * Optional Firebase token verification:
 *   If Authorization: Bearer <token> header is present, the
 *   tryVerifyFirebase middleware attempts to decode it via
 *   Firebase Admin SDK and attaches req.user = { uid, email }.
 *   If the header is absent or Admin SDK is unavailable, the
 *   request falls through to legacy bcrypt mode (req.user = null).
 */

const express        = require('express');
const router         = express.Router();
const authController = require('../controllers/authController');
const verifyToken    = require('../middleware/verifyToken');
const { rateLimiterMiddleware: authLimiter } = require('../middleware/rateLimiter');
const { issueAccessToken, issueRefreshToken, setRefreshCookie } = require('../middleware/refreshToken');

/* Optional Firebase token verification (non-blocking) */
async function tryVerifyFirebase (req, res, next) {
  const authHeader = req.headers['authorization'] || '';
  if (!authHeader.startsWith('Bearer ')) {
    // No token supplied — use legacy bcrypt path
    req.user = null;
    return next();
  }

  const idToken = authHeader.slice(7);

  try {
    const admin   = require('../config/firebaseAdmin');
    // Firebase Admin may be in "disabled local dev mode" — check app count
    const apps = admin.apps || [];
    if (apps.length === 0) {
      req.user = null;
      return next();
    }
    const decoded = await admin.auth().verifyIdToken(idToken);
    req.user = { uid: decoded.uid, email: decoded.email || '' };
    return next();
  } catch (err) {
    // Token invalid / expired — do NOT silently fall through to bcrypt for security
    // Return 401 so the client knows the Firebase token was rejected
    console.warn('[AuthRoutes] Firebase token rejected:', err.code, err.message);
    return res.status(401).json({
      error: 'Firebase ID token is invalid or expired. Please re-authenticate.',
      code:  err.code || 'TOKEN_INVALID',
    });
  }
}

/* Routes */
router.post('/signup',    tryVerifyFirebase, authController.signup);
router.post('/login',     tryVerifyFirebase, authController.login);

/**
 * POST /api/auth/refresh
 * Phase 1 Refresh Token Rotation
 * 
 * Validates refresh token from secure HTTP-Only cookie with fingerprint binding.
 * Issues new access + refresh token pair, effectively rotating credentials.
 * Detects device change via fingerprint mismatch and revokes all tokens on compromise.
 * 
 * Request:
 *   - Cookie: refresh_token=<JWT>
 *   - Header: User-Agent, X-Forwarded-For (or detected IP)
 * 
 * Response (200):
 *   - Set-Cookie: refresh_token=<new_JWT> (HttpOnly, Secure, SameSite=Strict)
 *   - Body: { accessToken: <JWT>, expiresIn: 900 }
 * 
 * Response (401):
 *   - No refresh token
 *   - Refresh token invalid/expired
 *   - Fingerprint mismatch (device change → full revocation)
 */
router.post('/refresh', authLimiter, verifyToken.validateRefreshToken, async (req, res) => {
  try {
    const { user, refreshToken } = req;

    // Issue new access token
    const newAccessToken = issueAccessToken(user);

    // Issue new refresh token with fingerprint binding
    const newRefreshToken = issueRefreshToken(
      user,
      refreshToken.fingerprint
    );

    // Set new refresh token in HTTP-Only cookie (rotation)
    setRefreshCookie(res, newRefreshToken, req);

    // Return new access token to client
    res.status(200).json({
      accessToken: newAccessToken,
      expiresIn: 900, // 15 minutes in seconds
      message: 'Token refreshed successfully',
    });

    // Log token rotation event
    console.info('[authRoutes] Token pair rotated:', {
      userId: user.id || user.uid,
      ip: req.ip,
      correlationId: req.correlationId,
    });

  } catch (err) {
    console.error('[authRoutes /refresh] Error:', {
      error: err.message,
      userId: req.user?.id || req.user?.uid,
      ip: req.ip,
    });

    res.status(500).json({
      error: 'Internal Server Error',
      detail: 'Token refresh failed',
    });
  }
});

/**
 * POST /api/auth/logout
 * Phase 1 Logout + Cookie Cleanup
 * 
 * Clears refresh token cookie and marks refresh token for revocation.
 * Does NOT revoke access token — client should discard it.
 * 
 * Request:
 *   - Cookie: refresh_token=<JWT> (optional)
 * 
 * Response (200):
 *   - Set-Cookie: refresh_token="" (clear)
 *   - Body: { message: "Logged out successfully" }
 */
router.post('/logout', (req, res) => {
  try {
    const refreshToken = req.cookies?.refresh_token;

    // Clear refresh token cookie
    res.clearCookie('refresh_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
    });

    // TODO: Add refresh token to revocation list (Redis set for fast lookups)
    // if (refreshToken) {
    //   await tokenRevocationService.revokeToken(refreshToken);
    // }

    console.info('[authRoutes] User logged out:', {
      userId: req.user?.id || req.user?.uid,
      ip: req.ip,
      correlationId: req.correlationId,
    });

    res.status(200).json({
      message: 'Logged out successfully. Please discard your access token.',
    });

  } catch (err) {
    console.error('[authRoutes /logout] Error:', {
      error: err.message,
      ip: req.ip,
    });

    // Even if something fails, clear the cookie
    res.clearCookie('refresh_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
    });

    res.status(200).json({
      message: 'Logout processed. Refresh token cookie cleared.',
    });
  }
});

/* Legacy / deprecated stubs */
router.post('/sync',      (req, res) => res.status(410).json({ error: 'Deprecated — use /signup' }));
router.post('/sync-user', (req, res) => res.status(410).json({ error: 'Deprecated — use /login'  }));

module.exports = router;
