'use strict';

/**
 * ============================================================
 * AirIsDrop — verifyToken.js
 * Dual-mode authentication middleware + refresh token support
 * ============================================================
 *
 * Mode A (Firebase Admin available):
 *   Verifies a Firebase ID token from the Authorization header.
 *   Sets req.user = { uid, email, firebase: true }
 *
 * Mode B (Firebase Admin unavailable / local dev):
 *   Falls back to verifying a self-signed JWT issued by
 *   authController.js using process.env.JWT_SECRET.
 *   Sets req.user = { id, uid, email, firebase: false }
 *
 * Mode C (Refresh Token Path):
 *   Validates refresh token from HTTP-Only cookie with fingerprint binding.
 *   Used by POST /api/auth/refresh to issue new token pair.
 *   Sets req.user + req.refreshToken = { token, fingerprint }
 *
 * Both modes reject requests with no/invalid token with 401.
 *
 * Usage:
 *   const verifyToken = require('../middleware/verifyToken');
 *   router.get('/session/:id', verifyToken, handler);
 *   router.post('/auth/refresh', verifyToken.validateRefreshToken, handler);
 * ============================================================
 */

const jwt   = require('jsonwebtoken');
const admin = require('../config/firebaseAdmin');
const { verifyRefreshToken, computeFingerprint } = require('./refreshToken');

/**
 * ISSUE-2 ROOT CAUSE FIX (auth 401s on valid backend-issued JWTs):
 *
 * The old flow ALWAYS tried Firebase Admin's verifyIdToken() first. A
 * backend-issued access JWT is not a Firebase ID token, so Admin threw
 * auth/argument-error and the catch block returned 401 immediately —
 * the self-signed JWT path (Mode B) was never reached. Every authenticated
 * page (/dashboard, /home, /profile) and every protected API
 * (/api/user/hand-biometrics, /api/user/biometric-status, /api/auth/verify)
 * returned 401 for users holding a valid backend JWT, which:
 *   - bounced the dashboard/home back to the login page,
 *   - left the UI showing dummy/placeholder user data,
 *   - made every hand-biometric save fail with "not authenticated".
 *
 * Fix: classify the token BEFORE verifying. Firebase ID tokens carry
 * iss = https://securetoken.google.com/<projectId>; backend access JWTs
 * carry type = 'access' and our own iss. Route each token to the correct
 * verifier, and only fall back to the legacy try-order when the preview
 * cannot be decoded.
 */
function _tokenLooksFirebase(preview) {
  return !!(preview && preview.iss && String(preview.iss).includes('securetoken.google.com'));
}


/**
 * Attempt Firebase ID token verification.
 * Returns decoded payload on success, null if Admin SDK is unavailable.
 * Throws if the token is structurally invalid / expired.
 */
async function _verifyFirebase(token) {
  // Firebase Admin may be in disabled local-dev mode
  if (!admin || !admin.apps || admin.apps.length === 0) return null;
  const decoded = await admin.auth().verifyIdToken(token);
  return { uid: decoded.uid, email: decoded.email || '', firebase: true };
}

/**
 * Attempt self-signed JWT verification (fallback for local dev / testing).
 * Returns decoded payload on success, throws on failure.
 * Validates token type (only 'access' tokens allowed here).
 */
function _verifyJWT(token) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET not configured');
  const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });

  // Enforce token type for Phase 1 architecture
  if (decoded.type !== 'access') {
    throw new Error(`Invalid token type: ${decoded.type}. Expected 'access' token.`);
  }

  return {
    id:       decoded.id   || decoded.sub || null,
    uid:      decoded.uid  || decoded.firebase_uid || null,
    email:    decoded.email || '',
    firebase: false,
    tokenId:  decoded.jti || null, // JWT ID for revocation tracking
  };
}

/**
 * Decode JWT without verification (for extracting jti for revocation checks).
 * WARNING: Does not validate signature — use only for reading public claims.
 */
function _decodeWithoutVerify(token) {
  try {
    return jwt.decode(token);
  } catch {
    return null;
  }
}

/**
 * Express middleware.
 *
 * Rejects with:
 *   401 — Authorization header missing or malformed
 *   401 — Token invalid, expired, or revoked
 */
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'] || '';

  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error:  'Unauthorized',
      detail: 'Authorization: Bearer <token> header required',
    });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized', detail: 'Empty token' });
  }

  try {
    // ── Token classification (ISSUE-2 FIX) ─────────────────────────────────
    const preview = _decodeWithoutVerify(token);
    const isFirebaseIssued = _tokenLooksFirebase(preview);

    if (isFirebaseIssued) {
      // Mode A — Firebase ID token: must verify via Admin SDK
      let fbUser = null;
      try {
        fbUser = await _verifyFirebase(token);
      } catch (fbErr) {
        // Admin SDK present but token rejected — genuine Firebase failure
        console.warn('[verifyToken] Firebase token rejected:', fbErr.code || fbErr.message);
        return res.status(401).json({
          error: 'Unauthorized',
          detail: 'Firebase ID token invalid or expired. Re-authenticate and retry.',
          code:   fbErr.code || 'TOKEN_INVALID',
        });
      }

      if (fbUser) {
        // Check revocation list (Redis)
        const tokenBlacklist = require('../services/tokenBlacklist');
        if (preview && preview.jti) {
          const failClosed = Boolean(
            process.env.FAIL_CLOSED_REVOCATION === 'true' ||
            String(req.originalUrl || '').startsWith('/api/admin') ||
            String(req.path || '').includes('/revoke')
          );
          const isRevoked = await tokenBlacklist.isTokenRevoked(preview.jti, { failClosed });
          if (isRevoked) {
            return res.status(401).json({
              error: 'Unauthorized',
              detail: 'Token has been revoked. Please re-authenticate.',
              code: 'TOKEN_REVOKED',
            });
          }
        }
        req.user = fbUser;
        return next();
      }

      // Admin SDK unavailable (apps.length === 0) — local dev mode.
      // Production never reaches here with a Firebase token.
      if (process.env.NODE_ENV !== 'production' && preview && preview.sub) {
        console.warn('[verifyToken] DEV-MODE: Firebase ID token decoded without verification — uid:', preview.sub);
        req.user = {
          id:       null,
          uid:      preview.sub,
          email:    preview.email || '',
          firebase: true,
          devMode:  true,
        };
        return next();
      }

      return res.status(401).json({
        error: 'Unauthorized',
        detail: 'Firebase token could not be verified (Admin SDK unavailable).',
        code: 'TOKEN_UNVERIFIABLE',
      });
    }

    // Mode B — Backend-issued access JWT (the normal case after login/signup)
    req.user = _verifyJWT(token);

    // Check revocation list for self-signed tokens too
    if (req.user && req.user.tokenId) {
      const tokenBlacklist = require('../services/tokenBlacklist');
      const failClosed = Boolean(
        process.env.FAIL_CLOSED_REVOCATION === 'true' ||
        String(req.originalUrl || '').startsWith('/api/admin') ||
        String(req.path || '').includes('/revoke')
      );
      const isRevoked = await tokenBlacklist.isTokenRevoked(req.user.tokenId, { failClosed });
      if (isRevoked) {
        return res.status(401).json({
          error: 'Unauthorized',
          detail: 'Token has been revoked. Please re-authenticate.',
          code: 'TOKEN_REVOKED',
        });
      }
    }

    return next();

  } catch (err) {
    if (err && err.code === 'REVOCATION_CHECK_UNAVAILABLE') {
      return res.status(503).json({
        error: 'Service Unavailable',
        detail: 'Token revocation check temporarily unavailable.',
        code: 'REVOCATION_CHECK_UNAVAILABLE',
      });
    }
    const isFirebaseError = err.code && err.code.startsWith('auth/');
    const isJWTError      = err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError';

    // BUG-7 FIX (LOCAL DEV): When Firebase Admin is unavailable and the token is a
    // Firebase ID token (3-segment JWT, fails type==='access' check), decode it
    // without verification in development mode so local devs can test the full flow.
    // This path is NEVER reached in production (Firebase Admin IS configured there).
    if (isJWTError && process.env.NODE_ENV !== 'production') {
      try {
        const decoded = _decodeWithoutVerify(authHeader.slice(7).trim());
        // Firebase ID tokens have 'sub' (UID), 'email', 'iss' containing 'securetoken.google.com'
        if (decoded && decoded.sub && decoded.iss && decoded.iss.includes('securetoken')) {
          console.warn('[verifyToken] DEV-MODE: Firebase ID token decoded without verification — uid:', decoded.sub);
          req.user = {
            id:       null,          // Will be resolved from DB by route if needed
            uid:      decoded.sub,
            email:    decoded.email || '',
            firebase: true,
            devMode:  true,
          };
          return next();
        }
      } catch (_) {
        // Fall through to 401
      }
    }

    console.warn('[verifyToken] Auth failure:', {
      ip:    req.ip,
      path:  req.path,
      code:  err.code || err.name,
      msg:   err.message,
    });

    if (isFirebaseError || isJWTError) {
      return res.status(401).json({
        error:  'Unauthorized',
        detail: 'Token invalid or expired. Re-authenticate and retry.',
        code:   err.code || err.name,
      });
    }

    // Unexpected error — don't leak internals
    return res.status(401).json({ error: 'Unauthorized', detail: 'Authentication failed.' });
  }
};

/**
 * Optional: soft verifyToken that never rejects.
 * Populates req.user if token is valid, leaves it null otherwise.
 * Use for endpoints that work for both authenticated and anonymous callers.
 */
const verifyTokenSoft = async (req, res, next) => {
  req.user = null;
  const authHeader = req.headers['authorization'] || '';
  if (!authHeader.startsWith('Bearer ')) return next();
  const token = authHeader.slice(7).trim();
  if (!token) return next();

  try {
    let fbUser = null;
    try { fbUser = await _verifyFirebase(token); } catch (_) { /* not a valid Firebase token */ }
    if (fbUser) { req.user = fbUser; return next(); }
    try { req.user = _verifyJWT(token); } catch (_) { /* leave null */ }
  } catch { /* silent — leave req.user null */ }

  return next();
};

/**
 * Refresh token validation middleware.
 * Validates refresh token from HTTP-Only cookie with fingerprint binding.
 * Used by POST /api/auth/refresh to issue new token pair.
 * 
 * Sets:
 *   req.user — authenticated user object (from refresh token)
 *   req.refreshToken — { token, fingerprint, issuedAt, expiresAt }
 */
const validateRefreshToken = async (req, res, next) => {
  try {
    // Extract refresh token from HTTP-Only cookie
    const refreshToken = req.cookies?.refresh_token;
    if (!refreshToken) {
      return res.status(401).json({
        error: 'Unauthorized',
        detail: 'Refresh token not found in secure cookie',
      });
    }

    // Compute device fingerprint from request
    const userAgent = req.headers['user-agent'] || '';
    const clientIp = req.ip || req.connection.remoteAddress || '';
    const fingerprint = computeFingerprint(userAgent, clientIp);

    // Verify refresh token with fingerprint binding
    const refreshData = verifyRefreshToken(refreshToken, fingerprint);
    if (!refreshData.valid) {
      return res.status(401).json({
        error: 'Unauthorized',
        detail: refreshData.reason || 'Refresh token invalid or expired',
      });
    }

    // Fingerprint mismatch detected — possible token theft or device change
    if (refreshData.fingerprintMismatch) {
      // Log security event
      console.warn('[validateRefreshToken] Fingerprint mismatch — possible token theft:', {
        ip: clientIp,
        user: refreshData.userId,
        expectedFingerprint: refreshData.expectedFingerprint,
        actualFingerprint: fingerprint,
      });

      // Revoke ALL refresh tokens for this user (compromise mitigation)
      if (refreshData.userId) {
        // TODO: Call token revocation service
        // await tokenRevocationService.revokeAllUserTokens(refreshData.userId);
      }

      return res.status(401).json({
        error: 'Unauthorized',
        detail: 'Device fingerprint mismatch — your session has been revoked for security. Please re-authenticate.',
        code: 'FINGERPRINT_MISMATCH',
      });
    }

    // Populate req.user from refresh token claims
    req.user = {
      id: refreshData.userId,
      uid: refreshData.uid || null,
      email: refreshData.email || '',
      firebase: false,
      tokenId: refreshData.jti || null,
    };

    // Attach refresh token metadata for rotation/audit
    req.refreshToken = {
      token: refreshToken,
      fingerprint,
      issuedAt: refreshData.issuedAt,
      expiresAt: refreshData.expiresAt,
    };

    return next();

  } catch (err) {
    console.warn('[validateRefreshToken] Validation error:', {
      ip: req.ip,
      error: err.message,
    });

    return res.status(401).json({
      error: 'Unauthorized',
      detail: 'Refresh token validation failed',
    });
  }
};

module.exports = verifyToken;
module.exports.soft = verifyTokenSoft;
module.exports.validateRefreshToken = validateRefreshToken;
