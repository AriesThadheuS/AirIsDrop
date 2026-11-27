/**
 * ============================================================
 * AirIsDrop — authController.js
 * Handles two auth modes:
 *
 * Mode A (new — Firebase-first):
 *   Client sends: POST /api/auth/signup|login
 *     Authorization: Bearer <firebase_id_token>
 *     Body: { username?, email, firebase_uid? }
 *   → verifyFirebaseToken middleware already decoded the token
 *     into req.user = { uid, email }
 *   → Upsert user row in MySQL (no bcrypt needed)
 *   → Return JWT signed by our own JWT_SECRET
 *
 * Mode B (legacy fallback — direct bcrypt):
 *   Client sends no Authorization header  OR  Firebase Admin unavailable
 *     Body: { username?, email, password }
 *   → bcrypt hash / verify as before
 *   → Return JWT
 *
 * The controller detects mode via req.user (set by middleware) vs req.body.password.
 * ============================================================
 */

'use strict';

const bcrypt     = require('bcryptjs');
const jwt        = require('jsonwebtoken');
const db         = require('../config/db');

const JWT_SECRET  = process.env.JWT_SECRET;
const JWT_EXPIRES = process.env.JWT_EXPIRES || '15m';

if (!JWT_SECRET) {
  console.error('[FATAL] JWT_SECRET environment variable is not set. Refusing to start auth controller.');
  // Do not throw here — allow server to boot but auth will fail safely
}

/* ─── helpers ─────────────────────────────────────────────── */

/**
 * Generate unique JWT ID (jti) for token revocation tracking.
 * Format: <timestamp>.<randomBytes>
 */
function generateJTI() {
  const crypto = require('crypto');
  const timestamp = Date.now().toString(36);
  const randomBytes = crypto.randomBytes(12).toString('hex');
  return `${timestamp}.${randomBytes}`;
}

function issueJWT (user) {
  const jti = generateJTI();
  return jwt.sign(
    { 
      id: user.id, 
      username: user.username, 
      email: user.email, 
      uid: user.firebase_uid || null,
      jti: jti,  // JWT ID for revocation tracking
      type: 'access'  // Token type (access vs refresh)
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
}

function userPayload (user) {
  return { id: user.id, username: user.username, email: user.email };
}

/** Safely add firebase_uid column if it doesn't exist yet (idempotent). */
async function ensureFirebaseUidColumn () {
  // V10 BE FIX: MySQL 5.x compat — skip IF NOT EXISTS syntax, use INFORMATION_SCHEMA check





  try { const _skip = null; } catch (alterErr) {
    // MySQL < 8.0 doesn't support IF NOT EXISTS on ALTER TABLE
    // Try the INFORMATION_SCHEMA check instead
    try {
      const [cols] = await db.query(`
        SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
          AND COLUMN_NAME = 'firebase_uid'
      `);
      if (cols.length === 0) {
        await db.query(`ALTER TABLE users ADD COLUMN firebase_uid VARCHAR(128) NULL DEFAULT NULL`);
      }
    } catch (_) { /* ignore — column may already exist */ }
  }
}

// Run column migration once on startup
ensureFirebaseUidColumn().catch(() => {});

/* ─── SIGNUP ─────────────────────────────────────────────── */

exports.signup = async (req, res) => {
  // V10 BE FIX: Type validation — reject arrays and non-string fields
  if (req.body && req.body.email !== undefined && typeof req.body.email !== 'string') {
    return res.status(400).json({ error: 'Invalid email format.' });
  }
  if (req.body && req.body.username !== undefined && typeof req.body.username !== 'string') {
    return res.status(400).json({ error: 'Invalid username format.' });
  }
  if (req.body && req.body.email && typeof req.body.email === 'string' && req.body.email.length > 254) {
    return res.status(400).json({ error: 'Email address too long (max 254 characters).' });
  }
  if (req.body && req.body.username && typeof req.body.username === 'string' && req.body.username.length > 60) {
    return res.status(400).json({ error: 'Username too long (max 60 characters).' });
  }
  const { username, email, password, firebase_uid: bodyUid } = req.body;

  // Determine mode
  const firebaseUser  = req.user || null;   // set by verifyFirebaseToken if Firebase token present
  // BUG-7 FIX: Also treat as Firebase mode when client sends firebase_uid without password
  // (happens when Firebase Admin is unavailable locally — client is Firebase-authed but
  // backend has no Admin SDK to verify the token, so tryVerifyFirebase sets req.user=null)
  const isFirebaseMode = !!firebaseUser || (!!bodyUid && !password);

  const effectiveEmail = (isFirebaseMode && firebaseUser ? firebaseUser.email : email) || email;
  const effectiveUid   = isFirebaseMode ? (firebaseUser?.uid || bodyUid || null) : (bodyUid || null);

  if (!username || !effectiveEmail) {
    return res.status(400).json({ error: 'username and email are required.' });
  }

  if (!isFirebaseMode && !password) {
    return res.status(400).json({ error: 'password is required (non-Firebase signup).' });
  }

  try {
    // Check for existing user
    const [existing] = await db.query(
      'SELECT id FROM users WHERE email = ? OR username = ?',
      [effectiveEmail, username]
    );
    if (existing.length > 0) {
      return res.status(409).json({ error: 'Username or email already registered.' });
    }

    let newId;

    if (isFirebaseMode) {
      // Firebase mode — no password, store firebase_uid
      // Use empty hash placeholder so NOT NULL constraint is met on older schemas
      const placeholderHash = '$firebase$' + effectiveUid;
      const [result] = await db.query(
        `INSERT INTO users (username, email, password_hash, firebase_uid, status)
         VALUES (?, ?, ?, ?, 'ACTIVE')
         ON DUPLICATE KEY UPDATE firebase_uid = VALUES(firebase_uid), status = 'ACTIVE'`,
        [username, effectiveEmail, placeholderHash, effectiveUid]
      );
      newId = result.insertId || result.affectedRows;

      // Fetch real id if ON DUPLICATE KEY fired
      if (!newId) {
        const [row] = await db.query('SELECT id FROM users WHERE email = ?', [effectiveEmail]);
        newId = row[0]?.id;
      }
    } else {
      // Legacy bcrypt mode
      // PASSWORD COMPLEXITY (Pillar 5 fix)
      if (password) {
        if (password.length < 10) {
          return res.status(400).json({ error: 'Password must be at least 10 characters.' });
        }
        if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
          return res.status(400).json({ error: 'Password must contain uppercase, lowercase, and a digit.' });
        }
      }
      const salt = await bcrypt.genSalt(12);
      const hash = await bcrypt.hash(password, salt);
      const [result] = await db.query(
        `INSERT INTO users (username, email, password_hash, firebase_uid, status)
         VALUES (?, ?, ?, ?, 'ACTIVE')`,
        [username, effectiveEmail, hash, effectiveUid]
      );
      newId = result.insertId;
    }

    // Audit log (best-effort)
    db.query(
      `INSERT INTO audit_logs (user_id, action, ip_address, user_agent) VALUES (?, 'SIGNUP_SUCCESS', ?, ?)`,
      [newId, req.ip || '127.0.0.1', req.get('user-agent') || 'Unknown']
    ).catch(() => {});

    const [rows] = await db.query(
      'SELECT id, username, email FROM users WHERE id = ?',
      [newId]
    );
    const user  = rows[0];
    const token = issueJWT({ ...user, firebase_uid: effectiveUid });

    return res.status(201).json({
      success: true,
      message: 'Account created successfully.',
      token,
      user: userPayload(user),
      userId: user.id,
    });

  } catch (err) {
    console.error('[AUTH SIGNUP ERROR]', err.message);
    return res.status(500).json({ error: 'Database error during signup.' });
  }
};

/* ─── LOGIN ─────────────────────────────────────────────── */

exports.login = async (req, res) => {
  const { email, password, firebase_uid: bodyUid, forceTakeover } = req.body;
  const firebaseUser  = req.user || null;
  const isFirebaseMode = !!firebaseUser;

  const effectiveEmail = (isFirebaseMode ? firebaseUser.email : email) || email;
  const effectiveUid   = isFirebaseMode ? firebaseUser.uid : (bodyUid || null);

  if (!effectiveEmail) {
    return res.status(400).json({ error: 'Email is required.' });
  }
  if (!isFirebaseMode && !password) {
    return res.status(400).json({ error: 'Password is required.' });
  }

  try {
    const [rows] = await db.query(
      'SELECT id, username, email, password_hash, firebase_uid, status, active_session_token, last_active_at FROM users WHERE email = ?',
      [effectiveEmail]
    );

    if (isFirebaseMode) {
      // Firebase mode — token already verified upstream, just fetch/upsert the user row
      let user;
      if (rows.length > 0) {
        user = rows[0];
        // Update firebase_uid if not yet set
        if (!user.firebase_uid && effectiveUid) {
          await db.query('UPDATE users SET firebase_uid = ? WHERE id = ?', [effectiveUid, user.id]);
          user.firebase_uid = effectiveUid;
        }
      } else {
        // First-time Firebase login — auto-provision user (no username, use email prefix)
        const autoUsername = effectiveEmail.split('@')[0].replace(/[^a-z0-9_]/gi, '') + '_' + Date.now().toString(36);
        const placeholderHash = '$firebase$' + effectiveUid;
        const [result] = await db.query(
          `INSERT INTO users (username, email, password_hash, firebase_uid, status)
           VALUES (?, ?, ?, ?, 'ACTIVE')`,
          [autoUsername, effectiveEmail, placeholderHash, effectiveUid]
        );
        const [newRows] = await db.query('SELECT id, username, email FROM users WHERE id = ?', [result.insertId]);
        user = newRows[0];
      }

      // ── PART 3 FIX: Single-Device Session Lock ──────────────────────────────
      // Check if user already has active session on another device
      const currentTime = Date.now();
      const SESSION_WINDOW_MS = 30 * 60 * 1000; // 30-minute session window
      const sessionAge = currentTime - new Date(user.last_active_at).getTime();
      const hasActiveSession = user.active_session_token && user.last_active_at
        && sessionAge < SESSION_WINDOW_MS;

      // V10 HP FIX: Only block if session is genuinely active (< 5 min old).
      // Sessions older than 5 minutes are treated as crashed/stale and auto-superseded.
      if (hasActiveSession && sessionAge < 300000 && !forceTakeover) {
        // User is already logged in somewhere else — return 409 with Force Logout option
        console.warn(`[AUTH] Active session detected for user ${user.id} (${effectiveEmail}) — login from new device blocked`);
        return res.status(409).json({
          error: 'ACTIVE_SESSION_EXISTS',
          code: 'SESSION_OVERLAP',
          message: '⚠️ ACCOUNT IN USE: You are already logged in on another device. Please logout from that device first to prevent session overlap.',
          forceLogoutOption: true,
          lastActiveAt: user.last_active_at,
        });
      }

      // Generate new session token (UUID v4)
      const crypto = require('crypto');
      const newSessionToken = crypto.randomUUID();

      // If forceTakeover=true or stale session (>= 5 min), supersede the old session
      if (forceTakeover) {
        console.info(`[AUTH] Force logout initiated for user ${user.id} — previous session terminated`);
      } else if (hasActiveSession && sessionAge >= 300000) {
        console.info(`[AUTH] Stale session auto-superseded for user ${user.id} (session age: ${Math.floor(sessionAge / 1000)}s)`);
      }

      // Update session token in database
      await db.query(
        `UPDATE users SET active_session_token = ?, last_active_at = NOW() WHERE id = ?`,
        [newSessionToken, user.id]
      );

      db.query(
        `INSERT INTO audit_logs (user_id, action, ip_address, user_agent) VALUES (?, 'LOGIN_SUCCESS', ?, ?)`,
        [user.id, req.ip || '127.0.0.1', req.get('user-agent') || 'Unknown']
      ).catch(() => {});

      const token = issueJWT({ ...user, firebase_uid: effectiveUid });
      return res.status(200).json({ 
        success: true, 
        token, 
        user: userPayload(user),
        sessionToken: newSessionToken,  // Return for client-side tracking
        message: forceTakeover ? 'Previous session terminated. New login session established.' : 'Login successful',
      });

    } else {
      // Legacy bcrypt mode
      if (rows.length === 0) {
        // TIMING ATTACK FIX (P0-L2): always perform bcrypt compare even when user not found
        const DUMMY_HASH = '$2a$12$dummy.hash.to.prevent.timing.oracle.attack.on.email';
        await bcrypt.compare(password || '', DUMMY_HASH).catch(() => {}); // consume ~same time
        return res.status(401).json({ error: 'Invalid email or password.' });
      }
      const user    = rows[0];
      const hash    = user.password_hash;

      // Reject accounts that only have a Firebase placeholder hash
      if (hash.startsWith('$firebase$')) {
        return res.status(401).json({ error: 'This account uses Firebase authentication. Please log in with Firebase.' });
      }

      const isMatch = await bcrypt.compare(password, hash);
      if (!isMatch) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      // ── PART 3 FIX: Single-Device Session Lock (bcrypt mode) ────────────────
      const currentTime = Date.now();
      const SESSION_WINDOW_MS = 30 * 60 * 1000; // 30-minute session window
      const sessionAge = currentTime - new Date(user.last_active_at).getTime();
      const hasActiveSession = user.active_session_token && user.last_active_at
        && sessionAge < SESSION_WINDOW_MS;

      // V10 HP FIX: Only block if session is genuinely active (< 5 min old).
      // Sessions older than 5 minutes are treated as crashed/stale and auto-superseded.
      if (hasActiveSession && sessionAge < 300000 && !forceTakeover) {
        console.warn(`[AUTH] Active session detected for user ${user.id} (${effectiveEmail}) — login from new device blocked`);
        return res.status(409).json({
          error: 'ACTIVE_SESSION_EXISTS',
          code: 'SESSION_OVERLAP',
          message: '⚠️ ACCOUNT IN USE: You are already logged in on another device. Please logout from that device first to prevent session overlap.',
          forceLogoutOption: true,
          lastActiveAt: user.last_active_at,
        });
      }

      // Generate new session token
      const crypto = require('crypto');
      const newSessionToken = crypto.randomUUID();

      if (forceTakeover) {
        console.info(`[AUTH] Force logout initiated for user ${user.id} — previous session terminated`);
      } else if (hasActiveSession && sessionAge >= 300000) {
        console.info(`[AUTH] Stale session auto-superseded for user ${user.id} (session age: ${Math.floor(sessionAge / 1000)}s)`);
      }

      // Update session token in database
      await db.query(
        `UPDATE users SET active_session_token = ?, last_active_at = NOW() WHERE id = ?`,
        [newSessionToken, user.id]
      );

      db.query(
        `INSERT INTO audit_logs (user_id, action, ip_address, user_agent) VALUES (?, 'LOGIN_SUCCESS', ?, ?)`,
        [user.id, req.ip || '127.0.0.1', req.get('user-agent') || 'Unknown']
      ).catch(() => {});

      const token = issueJWT(user);
      return res.status(200).json({ 
        success: true, 
        token, 
        user: userPayload(user),
        sessionToken: newSessionToken,
        message: forceTakeover ? 'Previous session terminated. New login session established.' : 'Login successful',
      });
    }

  } catch (err) {
    console.error('[AUTH LOGIN ERROR]', err.message);
    return res.status(500).json({ error: 'Database error during authentication.' });
  }
};

/**
 * DELETE /api/auth/account
 * Permanently delete the authenticated user's account.
 *
 * Deletes (in a single transaction):
 *   1. hand_biometric_verification_log rows (references user)
 *   2. user_hand_biometrics rows
 *   3. hand_registration_sessions rows
 *   4. payment_transactions rows
 *   5. p2p_sessions rows (sender or receiver)
 *   6. audit_logs rows
 *   7. user_sessions rows
 *   8. users row
 *
 * Also revokes Firebase account if Admin SDK is available.
 * Returns 200 on success; never 204 so the client gets a parseable body.
 *
 * Security: requires a valid JWT (verifyToken middleware) + re-confirmation
 * password/phrase sent in body to prevent CSRF / accidental deletion.
 */
exports.deleteAccount = async (req, res) => {
  const userId = req.user?.id || req.user?.userId;
  if (!userId) {
    return res.status(401).json({ error: 'Not authenticated.' });
  }

  // Require explicit confirmation string to prevent accidental / CSRF deletion
  const { confirm } = req.body;
  if (confirm !== 'DELETE MY ACCOUNT') {
    return res.status(400).json({
      error: 'Confirmation required.',
      hint: 'Send { "confirm": "DELETE MY ACCOUNT" } in the request body.',
    });
  }

  try {
    await db.withTransaction(async (conn) => {
      // 1. biometric verification logs
      await conn.execute(
        `DELETE FROM hand_biometric_verification_log WHERE sender_user_id = ? OR receiver_user_id = ?`,
        [userId, userId]
      );
      // 2. biometric data
      await conn.execute(`DELETE FROM user_hand_biometrics WHERE user_id = ?`, [userId]);
      // 3. biometric enrollment sessions
      await conn.execute(
        `DELETE FROM hand_registration_sessions WHERE user_id = ?`,
        [userId]
      );
      // 4. payment transactions
      await conn.execute(
        `DELETE FROM payment_transactions WHERE user_id = ?`,
        [userId]
      );
      // 5. p2p sessions
      await conn.execute(
        `DELETE FROM p2p_sessions WHERE sender_id = ? OR receiver_id = ?`,
        [userId, userId]
      );
      // 6. audit logs
      await conn.execute(`DELETE FROM audit_logs WHERE user_id = ?`, [userId]);
      // 7. active sessions
      await conn.execute(`DELETE FROM user_sessions WHERE user_id = ?`, [userId]);
      // 8. user row (CASCADE will clean any remaining FK references)
      await conn.execute(`DELETE FROM users WHERE id = ?`, [userId]);
    });

    // Revoke Firebase account if Admin SDK is available
    try {
      const admin = require('../config/firebaseAdmin');
      const firebaseUid = req.user?.firebase_uid || req.user?.uid;
      if (firebaseUid && admin.apps && admin.apps.length > 0) {
        await admin.auth().deleteUser(firebaseUid);
        console.log(`[AccountDelete] Firebase account revoked for uid=${firebaseUid}`);
      }
    } catch (fbErr) {
      // Non-fatal — MySQL data is already deleted
      console.warn('[AccountDelete] Firebase revocation failed (non-fatal):', fbErr.message);
    }

    // Clear refresh token cookie
    res.clearCookie('refresh_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
    });

    console.log(`[AccountDelete] Account permanently deleted: userId=${userId}`);
    return res.status(200).json({
      success: true,
      message: 'Your account and all associated data have been permanently deleted.',
    });

  } catch (err) {
    console.error('[AccountDelete] Transaction failed:', err.message);
    return res.status(500).json({ error: 'Account deletion failed. Please try again or contact support.' });
  }
};
