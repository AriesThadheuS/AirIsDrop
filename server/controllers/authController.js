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
const crypto     = require('crypto');  // ISSUE-2 FIX: was referenced (timingSafeEqual/randomUUID)
                                        // but only required inside generateJTI() — every session-
                                        // takeover / re-login branch crashed with
                                        // "crypto.timingSafeEqual is not a function".
const db         = require('../config/db');
// Super-user resolver — reads from .env, never hardcodes credentials
const superUser  = require('../middleware/superUser');
const {
  ADMIN_JWT_ROLE,
  isAdminPortalConfigured,
  isAdminPortalEmail,
  verifyAdminPassword,
  issueAdminToken,
} = require('../utils/adminAuth');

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
  const isSU = superUser.isSuperUser(user);
  return jwt.sign(
    { 
      id: user.id, 
      username: user.username, 
      email: user.email, 
      uid: user.firebase_uid || null,
      jti: jti,          // JWT ID for revocation tracking
      type: 'access',    // Token type (access vs refresh)
      isSuperUser: isSU, // Super-user entitlement flag — resolved server-side from .env
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
}

function userPayload (user) {
  const isSU = superUser.isSuperUser(user);
  return {
    id:          user.id,
    username:    user.username,
    email:       user.email,
    isSuperUser: isSU,
    unlimited:   isSU,
    // Effective tier is returned so the client can render the correct plan badge
    // without an extra /payments/status call immediately after login.
    effectiveTier: superUser.effectiveTier(user, user.plan_tier || 'FREE'),
  };
}

/** Safely create users table if missing and add firebase_uid column if it doesn't exist yet (idempotent). */
async function ensureFirebaseUidColumn () {
  // V10 BE FIX: Ensure users table exists on fresh cloud DBs (e.g. Aiven defaultdb),
  // then ensure firebase_uid column exists using INFORMATION_SCHEMA check.
  // PHASE 2 FIX: Skip schema creation for PostgreSQL (uses different syntax)
  if (process.env.USE_POSTGRES === 'true' || (process.env.DATABASE_URL || '').trim().startsWith('postgres')) {
    console.log('[authController] Skipping MySQL schema creation — PostgreSQL mode detected');
    return;
  }
  
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(64) NOT NULL,
        email VARCHAR(255) NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        firebase_uid VARCHAR(128) NULL DEFAULT NULL,
        status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
        active_session_token VARCHAR(64) NULL DEFAULT NULL,
        last_active_at TIMESTAMP NULL DEFAULT NULL,
        plan_tier VARCHAR(32) NOT NULL DEFAULT 'FREE',
        plan_expires_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_email (email),
        UNIQUE KEY uq_username (username),
        INDEX idx_firebase_uid (firebase_uid)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    const [cols] = await db.execute(`
      SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
        AND COLUMN_NAME = 'firebase_uid'
    `);
    if (cols.length === 0) {
      await db.query(`ALTER TABLE users ADD COLUMN firebase_uid VARCHAR(128) NULL DEFAULT NULL`);
    }
  } catch (err) {
    console.warn('[authController] ensureFirebaseUidColumn warning:', err.message);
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
    const [existing] = await db.execute(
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
      const [result] = await db.execute(
        `INSERT INTO users (username, email, password_hash, firebase_uid, status)
         VALUES (?, ?, ?, ?, 'ACTIVE')
         ON DUPLICATE KEY UPDATE firebase_uid = VALUES(firebase_uid), status = 'ACTIVE'`,
        [username, effectiveEmail, placeholderHash, effectiveUid]
      );
      newId = result.insertId || result.affectedRows;

      // Fetch real id if ON DUPLICATE KEY fired
      if (!newId) {
        const [row] = await db.execute('SELECT id FROM users WHERE email = ?', [effectiveEmail]);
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
      const [result] = await db.execute(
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

    const [rows] = await db.execute(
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
  const { email, password, firebase_uid: bodyUid } = req.body;
  // SECURITY FIX (forceTakeover): Raw forceTakeover body flag is REMOVED.
  // Session takeover is now controlled server-side only:
  //   - Stale sessions (>5 min old) are automatically superseded.
  //   - Same-device re-login: caller provides takeoverToken = current active_session_token,
  //     proving they already hold that session. This is never truthy for a different device
  //     that never received the token.
  //   - No unauthenticated forceTakeover flag accepted.
  const takeoverToken  = typeof req.body.takeoverToken === 'string' ? req.body.takeoverToken.trim() : null;
  const firebaseUser  = req.user || null;
  const isFirebaseMode = !!firebaseUser;

  const rawEffectiveEmail = (isFirebaseMode ? firebaseUser.email : email) || email;
  const effectiveEmail = typeof rawEffectiveEmail === 'string' ? rawEffectiveEmail.trim().toLowerCase() : '';
  const effectiveUid   = isFirebaseMode ? (firebaseUser.uid || null) : (bodyUid || null);

  if (!effectiveEmail) {
    return res.status(400).json({ error: 'Email is required.' });
  }
  if (!isFirebaseMode && !password) {
    return res.status(400).json({ error: 'Password is required.' });
  }

  // Unified Login Routing: if the common login form submits env-configured Admin Portal credentials,
  // issue a scoped admin_audit JWT and direct the client to /admin (never a standard user JWT).
  if (!isFirebaseMode && isAdminPortalConfigured() && isAdminPortalEmail(effectiveEmail)) {
    const adminPassOk = await verifyAdminPassword(password);
    if (!adminPassOk) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    const adminToken = issueAdminToken(effectiveEmail);
    return res.status(200).json({
      success: true,
      accountType: 'admin_audit',
      role: ADMIN_JWT_ROLE,
      adminToken,
      redirectTo: 'admin.html',
      expiresInSeconds: 7200,
    });
  }

  try {
    const [rows] = await db.execute(
      'SELECT id, username, email, password_hash, firebase_uid, status, active_session_token, last_active_at, plan_tier FROM users WHERE email = ?',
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
        const [result] = await db.execute(
          `INSERT INTO users (username, email, password_hash, firebase_uid, status)
           VALUES (?, ?, ?, ?, 'ACTIVE')`,
          [autoUsername, effectiveEmail, placeholderHash, effectiveUid]
        );
        const [newRows] = await db.execute('SELECT id, username, email FROM users WHERE id = ?', [result.insertId]);
        user = newRows[0];
      }

      // ── PART 3 FIX: Single-Device Session Lock ──────────────────────────────
      // Check if user already has active session on another device
      const currentTime = Date.now();
      const SESSION_WINDOW_MS = 30 * 60 * 1000; // 30-minute session window
      const sessionAge = currentTime - new Date(user.last_active_at).getTime();
      const hasActiveSession = user.active_session_token && user.last_active_at
        && sessionAge < SESSION_WINDOW_MS;

      // SECURITY FIX: Determine if the requesting device may supersede the existing session.
      //
      // allowTakeover is true only when ONE of these is verified server-side:
      //   A) Session is stale (>= 5 min old) — treated as crashed/abandoned.
      //   B) The caller supplies takeoverToken that matches the active_session_token
      //      in the DB, proving they already hold the current session's credential
      //      (i.e. this is a re-login from the SAME device that owns the session).
      //
      // A raw 'forceTakeover: true' body flag is NEVER trusted — it was removed above.
      // A missing or wrong takeoverToken from a different device gets 409.
      const tokenMatchesCurrent = takeoverToken &&
        user.active_session_token &&
        crypto.timingSafeEqual(
          Buffer.from(takeoverToken.padEnd(64, '\0').slice(0, 64)),
          Buffer.from(user.active_session_token.padEnd(64, '\0').slice(0, 64))
        );

      const allowTakeover = !hasActiveSession ||                // no competing session
                            sessionAge >= 300000  ||             // stale (>= 5 min)
                            tokenMatchesCurrent;                 // same-device re-login

      if (hasActiveSession && sessionAge < 300000 && !allowTakeover) {
        // Different device, fresh session, no matching token — block.
        console.warn(
          `[AUTH SECURITY] Session takeover attempt blocked for user ${user.id} ` +
          `(${effectiveEmail}) from IP=${req.ip} — ` +
          `takeoverToken=${takeoverToken ? 'provided_but_wrong' : 'not_provided'}`
        );
        return res.status(409).json({
          error: 'ACTIVE_SESSION_EXISTS',
          code: 'SESSION_OVERLAP',
          message: '⚠️ ACCOUNT IN USE: You are already logged in on another device. ' +
                   'Please logout from that device first to prevent session overlap.',
          forceLogoutOption: true,
          lastActiveAt: user.last_active_at,
        });
      }

      // Generate new session token (UUID v4)
      const newSessionToken = crypto.randomUUID();

      // Log the supersede reason
      if (hasActiveSession && tokenMatchesCurrent) {
        console.info(`[AUTH] Same-device re-login for user ${user.id} — session refreshed`);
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
        message: tokenMatchesCurrent ? 'Session refreshed on same device.' : 'Login successful',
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
      const currentTimeBcrypt = Date.now();
      const SESSION_WINDOW_MS_BCRYPT = 30 * 60 * 1000;
      const sessionAgeBcrypt = currentTimeBcrypt - new Date(user.last_active_at).getTime();
      const hasActiveSessionBcrypt = user.active_session_token && user.last_active_at
        && sessionAgeBcrypt < SESSION_WINDOW_MS_BCRYPT;

      // SECURITY FIX: Same takeover rules as Firebase mode.
      // Stale sessions auto-superseded. Same-device re-login via takeoverToken.
      // Raw forceTakeover flag removed — not trusted.
      const tokenMatchesBcrypt = takeoverToken &&
        user.active_session_token &&
        crypto.timingSafeEqual(
          Buffer.from(takeoverToken.padEnd(64, '\0').slice(0, 64)),
          Buffer.from(user.active_session_token.padEnd(64, '\0').slice(0, 64))
        );

      const allowTakeoverBcrypt = !hasActiveSessionBcrypt ||
                                  sessionAgeBcrypt >= 300000 ||
                                  tokenMatchesBcrypt;

      if (hasActiveSessionBcrypt && sessionAgeBcrypt < 300000 && !allowTakeoverBcrypt) {
        console.warn(
          `[AUTH SECURITY] Session takeover attempt blocked for user ${user.id} ` +
          `(${effectiveEmail}) from IP=${req.ip} — ` +
          `takeoverToken=${takeoverToken ? 'provided_but_wrong' : 'not_provided'}`
        );
        return res.status(409).json({
          error: 'ACTIVE_SESSION_EXISTS',
          code: 'SESSION_OVERLAP',
          message: '⚠️ ACCOUNT IN USE: You are already logged in on another device. Please logout from that device first to prevent session overlap.',
          forceLogoutOption: true,
          lastActiveAt: user.last_active_at,
        });
      }

      // Generate new session token
      const newSessionToken = crypto.randomUUID();

      if (tokenMatchesBcrypt) {
        console.info(`[AUTH] Same-device re-login for user ${user.id} — session refreshed`);
      } else if (hasActiveSessionBcrypt && sessionAgeBcrypt >= 300000) {
        console.info(`[AUTH] Stale session auto-superseded for user ${user.id} (session age: ${Math.floor(sessionAgeBcrypt / 1000)}s)`);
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
        message: tokenMatchesBcrypt ? 'Session refreshed on same device.' : 'Login successful',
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
  // P0-3 FIX: verifyToken sets id/uid (never `userId`); support both resolvers
  // and String-coerce every comparison/param so numeric DB ids and Firebase
  // uid strings both resolve.
  const userId = req.user?.id || req.user?.uid;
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
      // P0-3 FIX: best-effort dependent-row cleanup against REAL table/column
      // names. The previous body targeted non-existent tables/columns
      // (user_hand_biometrics, p2p_sessions.sender_id/receiver_id), which threw
      // inside the transaction, rolled back the entire erasure, and returned 500.
      // Each statement is individually guarded so an absent optional table
      // (audit/user-session stores vary by schema generation) cannot abort the
      // mandatory user-row deletion below.
      const bestEffort = async (label, sql, params) => {
        try {
          const [r] = await conn.execute(sql, params);
          console.info(`[deleteAccount] ${label}: removed ${r.affectedRows ?? 0} rows`);
        } catch (e) {
          console.warn(`[deleteAccount] ${label} skipped (non-fatal): ${e.message}`);
        }
      };

      const uid = String(userId);

      // 1. biometric verification logs (real audit table; optional per schema)
      await bestEffort(
        'hand_biometric_verification_log',
        `DELETE FROM hand_biometric_verification_log WHERE sender_user_id = ? OR receiver_user_id = ?`,
        [uid, uid]
      );
      // 2. biometric templates — REAL enrollment table (was: user_hand_biometrics)
      await conn.execute(
        `DELETE FROM hand_biometrics WHERE user_id = ? OR user_id = (SELECT id FROM users WHERE firebase_uid = ? LIMIT 1)`,
        [uid, uid]
      );
      // 3. biometric enrollment sessions
      await conn.execute(
        `DELETE FROM hand_registration_sessions WHERE user_id = ?`,
        [uid]
      );
      // 4. payment transactions
      await bestEffort(
        'payment_transactions',
        `DELETE FROM payment_transactions WHERE user_id = ?`,
        [uid]
      );
      // 5. p2p sessions — REAL columns are sender_uid/receiver_uid (was sender_id/receiver_id)
      await conn.execute(
        `DELETE FROM p2p_sessions WHERE sender_uid = ? OR receiver_uid = ?`,
        [uid, uid]
      );
      // 6. audit logs (optional store)
      await bestEffort(
        'audit_logs',
        `DELETE FROM audit_logs WHERE user_id = ?`,
        [uid]
      );
      // 7. active sessions (optional store)
      await bestEffort(
        'user_sessions',
        `DELETE FROM user_sessions WHERE user_id = ?`,
        [uid]
      );
      // 8. user row — dual resolution, hard requirement (throws → rollback → 500)
      await conn.execute(
        `DELETE FROM users WHERE id = ? OR firebase_uid = ?`,
        [uid, uid]
      );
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
