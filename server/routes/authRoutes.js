'use strict';

/**
 * Auth Routes
 *
 * POST /api/auth/signup
 * POST /api/auth/login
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

/* Legacy / deprecated stubs */
router.post('/sync',      (req, res) => res.status(410).json({ error: 'Deprecated — use /signup' }));
router.post('/sync-user', (req, res) => res.status(410).json({ error: 'Deprecated — use /login'  }));
router.post('/logout',    (req, res) => res.status(200).json({ message: 'Session cleared client-side.' }));

module.exports = router;
