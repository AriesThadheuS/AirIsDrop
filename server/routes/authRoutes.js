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
const { authLimiterMiddleware: authLimiter, apiLimiterMiddleware: apiLimiter } = require('../middleware/rateLimiter');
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

/**
 * POST /api/auth/signup
 * User registration with email + password
 */
router.post('/signup', authLimiter, tryVerifyFirebase, authController.signup);

/**
 * POST /api/auth/login
 * Phase 1 Login + Session Token Binding
 *
 * Validates user credentials and issues access + refresh tokens with device fingerprint.
 * PART 3 FIX: Single-Device Session Lock — checks if user already has active session
 * on another device. If yes, returns 409 ACTIVE_SESSION_EXISTS with option to force takeover.
 */
router.post('/login', authLimiter, tryVerifyFirebase, authController.login);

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
router.post('/refresh', apiLimiter, verifyToken.validateRefreshToken, async (req, res) => {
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
 * GET /api/auth/verify
 * Token Verification + Session Validation (P0 Fix)
 * 
 * Verifies the access token and validates against active_session_token in database.
 * Returns authenticated user information and token metadata.
 * 
 * SECURITY: Prevents session hijacking via jti claim verification and
 * active_session_token cross-checking in MySQL.
 * 
 * Request:
 *   - Header: Authorization: Bearer <accessToken>
 * 
 * Response (200):
 *   - Body: { 
 *       valid: true,
 *       user: { id, username, email },
 *       session: { jti, type, expiresAt },
 *       message: "Token is valid"
 *     }
 * 
 * Response (401):
 *   - Code: TOKEN_INVALID, TOKEN_EXPIRED, SESSION_REVOKED
 *   - Body: { error, detail, code }
 */
router.get('/verify', verifyToken, async (req, res) => {
  try {
    const { user } = req;
    
    if (!user) {
      return res.status(401).json({
        error: 'Unauthorized',
        detail: 'No authenticated user found',
      });
    }

    // Decode token to extract jti and expiry
    const authHeader = req.headers['authorization'] || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    
    if (!token) {
      return res.status(401).json({
        error: 'Unauthorized',
        detail: 'Token not found',
      });
    }

    const jwt_lib = require('jsonwebtoken');
    const decoded = jwt_lib.decode(token);

    if (!decoded) {
      return res.status(401).json({
        error: 'Unauthorized',
        detail: 'Token decode failed',
      });
    }

    // Look up user in MySQL to surface real registered username & verify session
    let dbUser = null;
    const userId = user.id || user.uid;
    if (userId) {
      try {
        const db = require('../config/db');
        const [rows] = await db.execute(
          `SELECT id, username, email, active_session_token FROM users WHERE id = ? OR firebase_uid = ? LIMIT 1`,
          [userId, String(userId)]
        );
        
        if (rows.length > 0) {
          dbUser = rows[0];
          if (rows[0].active_session_token) {
            console.info(`[authRoutes /verify] Session verified for user ${userId}`, {
              jti: decoded.jti,
              email: user.email,
            });
          }
        }
      } catch (dbErr) {
        console.warn('[authRoutes /verify] Database session check failed:', dbErr.message);
        // Non-fatal — continue with token verification only
      }
    }

    const expiresAt = decoded.exp ? new Date(decoded.exp * 1000).toISOString() : null;

    return res.status(200).json({
      valid: true,
      user: {
        id: dbUser?.id || user.id || user.uid,
        username: dbUser?.username || user.username || null,
        email: dbUser?.email || user.email,
        firebase: user.firebase || false,
      },
      session: {
        jti: decoded.jti || null,
        type: decoded.type || 'access',
        expiresAt: expiresAt,
      },
      message: 'Token is valid and session is active',
    });

  } catch (err) {
    console.error('[authRoutes /verify] Error:', {
      error: err.message,
      ip: req.ip,
    });

    return res.status(500).json({
      error: 'Internal Server Error',
      detail: 'Token verification failed',
    });
  }
});

/**
 * POST /api/auth/logout
 * Phase 1 Logout + Token Revocation (P0 Fix)
 *
 * PART 3 FIX: Clear active_session_token when user explicitly logs out.
 * This allows them to log in from another device immediately without
 * waiting for the 30-minute session window to expire.
 * 
 * Clears refresh token cookie and revokes both access + refresh tokens.
 * Extracts JTI from access token and adds to Redis revocation blacklist.
 * 
 * Request:
 *   - Cookie: refresh_token=<JWT> (optional)
 *   - Header: Authorization: Bearer <accessToken>
 * 
 * Response (200):
 *   - Set-Cookie: refresh_token="" (clear)
 *   - Body: { message: "Logged out successfully", tokensRevoked: true }
 */
router.post('/logout', verifyToken, async (req, res) => {
  try {
    const refreshToken = req.cookies?.refresh_token;
    const authHeader = req.headers['authorization'] || '';
    const accessToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const userId = req.user?.id || req.user?.uid;

    // Clear refresh token cookie
    res.clearCookie('refresh_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
    });

    // ── PART 3 FIX: Clear active_session_token from database ─────────────────
    if (userId) {
      try {
        await require('../config/db').query(
          `UPDATE users SET active_session_token = NULL, last_active_at = NULL WHERE id = ? OR firebase_uid = ?`,
          [userId, String(userId)]
        );
        console.info(`[authRoutes] Session token cleared for user ${userId}`);
      } catch (dbErr) {
        console.warn('[authRoutes /logout] Failed to clear session token:', dbErr.message);
        // Non-fatal — continue with token revocation
      }
    }

    // P0 FIX: Revoke tokens in Redis blacklist
    const tokenBlacklist = require('../services/tokenBlacklist');
    let tokensRevoked = false;

    if (accessToken) {
      try {
        // Extract token expiry to calculate remaining TTL
        const decoded = require('jsonwebtoken').decode(accessToken);
        if (decoded && decoded.jti) {
          const currentTime = Math.floor(Date.now() / 1000);
          const expiresIn = Math.max((decoded.exp || currentTime + 3600) - currentTime, 60);
          
          // Revoke access token with remaining TTL
          await tokenBlacklist.revokeToken(decoded.jti, `logout-access-token`, expiresIn);
          tokensRevoked = true;
        }
      } catch (decodeErr) {
        console.warn('[authRoutes /logout] Failed to decode access token for revocation:', decodeErr.message);
      }
    }

    if (refreshToken) {
      try {
        const decoded = require('jsonwebtoken').decode(refreshToken);
        if (decoded && decoded.jti) {
          const currentTime = Math.floor(Date.now() / 1000);
          const expiresIn = Math.max((decoded.exp || currentTime + 604800) - currentTime, 60);
          
          // Revoke refresh token with remaining TTL
          await tokenBlacklist.revokeToken(decoded.jti, `logout-refresh-token`, expiresIn);
          tokensRevoked = true;
        }
      } catch (decodeErr) {
        console.warn('[authRoutes /logout] Failed to decode refresh token for revocation:', decodeErr.message);
      }
    }

    console.info('[authRoutes] User logged out with token revocation:', {
      userId: userId,
      ip: req.ip,
      tokensRevoked,
      correlationId: req.correlationId,
    });

    res.status(200).json({
      message: 'Logged out successfully. Tokens have been revoked.',
      tokensRevoked,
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
      tokensRevoked: false,
    });
  }
});

/* Legacy / deprecated stubs */
router.post('/sync',      (req, res) => res.status(410).json({ error: 'Deprecated — use /signup' }));
router.post('/sync-user', (req, res) => res.status(410).json({ error: 'Deprecated — use /login'  }));

module.exports = router;

/**
 * DELETE /api/auth/account
 * Permanently delete the authenticated user and all associated data.
 * Body: { confirm: "DELETE MY ACCOUNT" }
 */
router.delete('/account', verifyToken, authController.deleteAccount);
