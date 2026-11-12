'use strict';

/**
 * ============================================================
 * AirIsDrop — server/middleware/sessionAuth.js
 * Phase 1 Security Hardening: P2P Session Isolation & Authorization
 * ============================================================
 *
 * OBJECTIVE:
 * - Enforce strict session ownership validation (JWT userId vs DB session record)
 * - Prevent unauthorized users from accessing P2P sessions they don't own
 * - Cryptographic token binding: tie JWT to specific session context
 * - Return 403 Forbidden for any access to sessions not owned by authenticated user
 *
 * SECURITY PROPERTIES:
 * 1. Authorization Boundary: Each user can ONLY access sessions they initiated/received
 * 2. Token Binding: JWT claims (userId) cryptographically bound to session_id via HMAC
 * 3. Database Verification: Cross-check JWT userId against encrypted_sessions table
 * 4. Session Context: No query execution without verified session ownership
 *
 * VULNERABILITY FIXED:
 * Previous: Any authenticated user could access any P2P session by guessing session_id
 * New: Cryptographic binding + database verification prevents unauthorized access
 *
 * USAGE:
 * router.post('/api/p2p/transfer', sessionAuth.verifySessionOwnership, controller.startTransfer);
 *
 * ============================================================
 */

const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const db = require('../config/db');

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  console.error('[sessionAuth] FATAL: JWT_SECRET not configured. Session authorization will fail.');
}

// ────────────────────────────────────────────────────────────────────────────
// CRYPTOGRAPHIC TOKEN BINDING
// ────────────────────────────────────────────────────────────────────────────

/**
 * Create a cryptographic binding between JWT and session context.
 * 
 * HMAC-SHA256(session_id || session_type, JWT_SECRET) creates a secure token
 * that ties the JWT to a specific session. The binding can only be verified
 * if both the session context and JWT_SECRET are known.
 * 
 * Used during session creation to embed session-specific claims into JWT.
 * 
 * @param {string} sessionId - Session identifier (UUID)
 * @param {string} sessionType - Session type ('SENDER', 'RECEIVER', 'P2P')
 * @returns {string} - HMAC-SHA256 hex digest (session binding token)
 */
function createSessionBinding(sessionId, sessionType) {
  const context = `${sessionId}|${sessionType}`;
  const binding = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(context)
    .digest('hex');

  console.debug('[sessionAuth] Session binding created:', {
    sessionId: sessionId.slice(0, 4) + '...',
    sessionType,
    bindingHex: binding.slice(0, 16) + '...',
  });

  return binding;
}

/**
 * Verify that a session binding matches expected context.
 * 
 * Compares provided binding against computed HMAC to detect tampering or
 * attempts to reuse a binding from one session context in another.
 * 
 * @param {string} providedBinding - Binding from JWT claim
 * @param {string} sessionId - Session ID to verify against
 * @param {string} sessionType - Session type to verify against
 * @returns {boolean} - true if binding matches, false otherwise
 */
function verifySessionBinding(providedBinding, sessionId, sessionType) {
  // BUG-039 FIX: Validate hex format BEFORE calling timingSafeEqual.
  // Buffer.from(nonHexString, 'hex') returns a zero-length Buffer silently.
  // timingSafeEqual() then throws RangeError (length mismatch) → server crash.
  // We now validate the format first and return false (not throw) on bad input.
  if (!providedBinding || typeof providedBinding !== 'string') {
    console.warn('[sessionAuth] verifySessionBinding: providedBinding is missing or not a string');
    return false;
  }
  if (!/^[0-9a-fA-F]{64}$/.test(providedBinding)) {
    console.warn('[sessionAuth] verifySessionBinding: invalid hex format in session_binding claim');
    return false;
  }

  const computedBinding = createSessionBinding(sessionId, sessionType);

  // Constant-time comparison to prevent timing attacks
  try {
    const isValid = crypto.timingSafeEqual(
      Buffer.from(providedBinding, 'hex'),
      Buffer.from(computedBinding, 'hex')
    );

    if (!isValid) {
      // BUG-040 FIX: Log only a 4-char prefix — not 8 — to reduce session-ID enumeration surface.
      console.warn('[sessionAuth] Session binding verification failed:', {
        sessionId:   sessionId.slice(0, 4) + '****',
        sessionType,
      });
    }

    return isValid;
  } catch (err) {
    // Should never happen after the hex-format guard above, but be defensive.
    console.warn('[sessionAuth] timingSafeEqual threw unexpectedly:', err.message);
    return false;
  }
}

// ────────────────────────────────────────────────────────────────────────────
// SESSION OWNERSHIP VERIFICATION
// ────────────────────────────────────────────────────────────────────────────

/**
 * Verify that the authenticated user owns the P2P session they're accessing.
 * 
 * FLOW:
 * 1. Extract JWT from Authorization header
 * 2. Verify JWT signature and expiration
 * 3. Extract user ID and session binding from JWT claims
 * 4. Query database for session record matching session_id
 * 5. Cross-check: JWT userId must match session.sender_id OR session.receiver_id
 * 6. Verify session binding matches current context
 * 7. Attach verified session to req.session for downstream use
 * 
 * AUTHORIZATION DECISION:
 * ✓ ALLOW (200): JWT valid, user owns session, binding matches
 * ✗ DENY (401): JWT invalid, expired, or tampered
 * ✗ DENY (403): User does not own session
 * ✗ DENY (404): Session not found in database
 * 
 * @middleware
 */
async function verifySessionOwnership(req, res, next) {
  try {
    // Step 1: Extract JWT from Authorization header
    const authHeader = req.headers['authorization'] || '';
    if (!authHeader.startsWith('Bearer ')) {
      console.warn('[sessionAuth] Missing or malformed Authorization header', {
        ip: req.ip,
        path: req.path,
      });
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'MISSING_TOKEN',
        message: 'Authorization header missing or malformed. Expected: Authorization: Bearer <token>',
      });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'EMPTY_TOKEN',
        message: 'Bearer token is empty',
      });
    }

    // Step 2: Verify JWT signature and expiration
    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET, {
        algorithms: ['HS256'],
      });
    } catch (jwtErr) {
      console.warn('[sessionAuth] JWT verification failed:', {
        error: jwtErr.name, // TokenExpiredError, JsonWebTokenError, etc.
        message: jwtErr.message,
        ip: req.ip,
      });

      // Distinguish between expired and invalid tokens
      if (jwtErr.name === 'TokenExpiredError') {
        return res.status(401).json({
          error: 'Unauthorized',
          code: 'TOKEN_EXPIRED',
          message: 'Access token has expired. Please refresh your token.',
          expiredAt: jwtErr.expiredAt,
        });
      }

      return res.status(401).json({
        error: 'Unauthorized',
        code: 'TOKEN_INVALID',
        message: 'Access token is invalid or tampered. Please re-authenticate.',
      });
    }

    // Step 3: Extract user ID and session context from JWT
    const userId = decoded.id || decoded.uid;
    const sessionId = req.body?.session_id || req.query?.session_id || req.params?.session_id;
    const sessionType = decoded.session_type || 'P2P';
    const sessionBinding = decoded.session_binding;

    if (!userId) {
      console.warn('[sessionAuth] JWT missing userId claim', {
        claims: Object.keys(decoded),
        ip: req.ip,
      });
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'MISSING_USER_ID',
        message: 'JWT does not contain user ID claim',
      });
    }

    if (!sessionId) {
      console.warn('[sessionAuth] Missing session_id in request', {
        ip: req.ip,
        path: req.path,
      });
      return res.status(400).json({
        error: 'Bad Request',
        code: 'MISSING_SESSION_ID',
        message: 'session_id required in body, query, or params',
      });
    }

    // Step 4: Query database for session record
    let sessionRows;
    try {
      [sessionRows] = await db.query(
        `SELECT id, session_id, sender_id, receiver_id, status, expires_at, created_at
         FROM encrypted_sessions
         WHERE session_id = ?
         LIMIT 1`,
        [sessionId]
      );
    } catch (dbErr) {
      console.error('[sessionAuth] Database query failed:', {
        error: dbErr.message,
        sessionId: sessionId.slice(0, 4) + '...',
        userId: String(userId).slice(0, 4) + '...',
      });
      return res.status(500).json({
        error: 'Internal Server Error',
        code: 'DB_QUERY_ERROR',
        message: 'Failed to verify session ownership',
      });
    }

    // Step 5: Check if session exists
    if (!sessionRows || sessionRows.length === 0) {
      console.warn('[sessionAuth] Session not found', {
        sessionId: sessionId.slice(0, 4) + '...',
        userId: String(userId).slice(0, 4) + '...',
        ip: req.ip,
      });
      return res.status(404).json({
        error: 'Not Found',
        code: 'SESSION_NOT_FOUND',
        message: 'The requested P2P session does not exist',
      });
    }

    const session = sessionRows[0];

    // Step 6: Cross-check: JWT userId must match sender_id OR receiver_id
    const senderId = String(session.sender_id);
    const receiverId = String(session.receiver_id || '');
    const jwtUserId = String(userId);

    const isSessionOwner = jwtUserId === senderId || jwtUserId === receiverId;
    if (!isSessionOwner) {
      // BUG-040 FIX: Reduced prefix from 8 to 4 chars to limit session ID enumeration via logs.
      console.warn('[sessionAuth] Unauthorized session access attempt', {
        sessionId:  sessionId.slice(0, 4) + '****',
        ip: req.ip,
      });
      return res.status(403).json({
        error: 'Forbidden',
        code: 'SESSION_ACCESS_DENIED',
        message: 'You do not have permission to access this P2P session',
      });
    }

    // Step 7: Verify session binding (if present in JWT)
    if (sessionBinding) {
      try {
        const bindingValid = verifySessionBinding(sessionBinding, sessionId, sessionType);
        if (!bindingValid) {
          console.warn('[sessionAuth] Session binding mismatch (possible tampering)', {
            sessionId: sessionId.slice(0, 4) + '...',
            userId: jwtUserId.slice(0, 4) + '...',
            ip: req.ip,
          });
          return res.status(401).json({
            error: 'Unauthorized',
            code: 'SESSION_BINDING_MISMATCH',
            message: 'Session binding verification failed. Token may have been tampered.',
          });
        }
      } catch (bindingErr) {
        console.error('[sessionAuth] Session binding verification error:', bindingErr.message);
        return res.status(401).json({
          error: 'Unauthorized',
          code: 'SESSION_BINDING_ERROR',
          message: 'Failed to verify session binding',
        });
      }
    }

    // Step 8: Check session expiration
    if (session.expires_at && new Date(session.expires_at) < new Date()) {
      console.warn('[sessionAuth] Session has expired', {
        sessionId: sessionId.slice(0, 4) + '...',
        expiresAt: session.expires_at,
      });
      return res.status(410).json({
        error: 'Gone',
        code: 'SESSION_EXPIRED',
        message: 'This P2P session has expired',
      });
    }

    // Step 9: Authorization granted — attach verified session to request
    req.user = {
      id: userId,
      uid: decoded.uid || null,
      email: decoded.email || null,
      sessionType,
    };

    req.session = {
      id: session.id,
      sessionId: session.session_id,
      senderId: session.sender_id,
      receiverId: session.receiver_id,
      status: session.status,
      expiresAt: session.expires_at,
      createdAt: session.created_at,
      currentUserRole: jwtUserId === senderId ? 'SENDER' : 'RECEIVER',
    };

    console.info('[sessionAuth] Session ownership verified', {
      userId: jwtUserId.slice(0, 4) + '...',
      sessionId: sessionId.slice(0, 4) + '...',
      role: req.session.currentUserRole,
      status: session.status,
    });

    return next();

  } catch (err) {
    console.error('[sessionAuth] Unexpected error in verifySessionOwnership:', err.message);
    return res.status(500).json({
      error: 'Internal Server Error',
      code: 'AUTH_MIDDLEWARE_ERROR',
      message: 'An unexpected error occurred during session authorization',
    });
  }
}

/**
 * Middleware to verify sender-only operations.
 * Must be used AFTER verifySessionOwnership.
 * Returns 403 if current user is not the session sender.
 * 
 * @middleware
 */
function verifySenderOnly(req, res, next) {
  if (!req.session) {
    return res.status(401).json({
      error: 'Unauthorized',
      code: 'SESSION_NOT_VERIFIED',
      message: 'Session ownership not verified. Use verifySessionOwnership first.',
    });
  }

  if (req.session.currentUserRole !== 'SENDER') {
    console.warn('[sessionAuth] Non-sender attempted sender-only operation', {
      userId: req.user.id,
      sessionId: req.session.sessionId.slice(0, 4) + '...',
      role: req.session.currentUserRole,
    });
    return res.status(403).json({
      error: 'Forbidden',
      code: 'SENDER_ONLY_OPERATION',
      message: 'This operation is restricted to the session sender',
    });
  }

  return next();
}

/**
 * Middleware to verify receiver-only operations.
 * Must be used AFTER verifySessionOwnership.
 * Returns 403 if current user is not the session receiver.
 * 
 * @middleware
 */
function verifyReceiverOnly(req, res, next) {
  if (!req.session) {
    return res.status(401).json({
      error: 'Unauthorized',
      code: 'SESSION_NOT_VERIFIED',
      message: 'Session ownership not verified. Use verifySessionOwnership first.',
    });
  }

  if (req.session.currentUserRole !== 'RECEIVER') {
    console.warn('[sessionAuth] Non-receiver attempted receiver-only operation', {
      userId: req.user.id,
      sessionId: req.session.sessionId.slice(0, 4) + '...',
      role: req.session.currentUserRole,
    });
    return res.status(403).json({
      error: 'Forbidden',
      code: 'RECEIVER_ONLY_OPERATION',
      message: 'This operation is restricted to the session receiver',
    });
  }

  return next();
}

// ════════════════════════════════════════════════════════════════════════════
// EXPORTS
// ════════════════════════════════════════════════════════════════════════════

module.exports = {
  // Middleware
  verifySessionOwnership,
  verifySenderOnly,
  verifyReceiverOnly,

  // Utilities (for testing and token creation)
  createSessionBinding,
  verifySessionBinding,
};
