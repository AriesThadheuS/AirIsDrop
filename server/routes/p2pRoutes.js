'use strict';

/**
 * AirIsDrop — server/routes/p2pRoutes.js
 *
 * BUG-012 FIX: All endpoints now require authentication via verifyToken middleware.
 * Old code had no auth — any unauthenticated caller could stage sessions, read sessions
 * (including encryption keys), or mark arbitrary sessions as complete.
 *
 * BUG-018 FIX: GET /session/:sessionId no longer returns SELECT * (which exposed the
 * encryptionKey to any authenticated caller). The key is now only returned to the
 * confirmed receiver. All other callers get metadata only.
 */

const express     = require('express');
const router      = express.Router();
const db          = require('../config/db');
const verifyToken = require('../middleware/verifyToken');
const superUser   = require('../middleware/superUser');

// Ensure P2P tables exist on fresh cloud DBs
(async function ensureP2PTables() {
  // PHASE 2 FIX: Skip schema creation for PostgreSQL (uses different syntax)
  if (process.env.USE_POSTGRES === 'true' || (process.env.DATABASE_URL || '').trim().startsWith('postgres')) {
    console.log('[p2pRoutes] Skipping MySQL schema creation — PostgreSQL mode detected');
    return;
  }
  
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS p2p_sessions (
        session_id VARCHAR(64) PRIMARY KEY,
        sender_uid VARCHAR(128) NOT NULL,
        receiver_uid VARCHAR(128) NULL DEFAULT NULL,
        status VARCHAR(32) NOT NULL DEFAULT 'INITIATED',
        expires_at DATETIME NULL DEFAULT NULL,
        signal_type VARCHAR(32) NOT NULL DEFAULT 'CAMERA_WEBRTC',
        encryption_key TEXT NULL,
        initiated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_p2p_status (session_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    const [p2pCols] = await db.execute(
      'SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
      ['p2p_sessions', 'initiated_at']
    );
    if (p2pCols.length === 0) {
      await db.query('ALTER TABLE p2p_sessions ADD COLUMN initiated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP');
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS transfer_logs (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        session_id VARCHAR(64) NOT NULL,
        file_name VARCHAR(255) NULL,
        file_size_bytes BIGINT NULL,
        sha256_checksum VARCHAR(64) NULL,
        transfer_status VARCHAR(32) NOT NULL DEFAULT 'SUCCESS',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_tl_session (session_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  } catch (err) {
    console.warn('[p2pRoutes] ensureP2PTables warning:', err.message);
  }
})();

// BUG-012: All routes require authentication
router.post('/stage', verifyToken, async (req, res) => {
  const { session_id, sender_id, payload_meta, expires_at, encryptionKey } = req.body;
  // Enforce that sender_id (when explicitly provided and not 'anonymous') matches authenticated user
  const authenticatedUserId = String(req.user?.id || req.user?.uid || '');
  const claimedSenderId     = String(sender_id || '');

  if (authenticatedUserId && claimedSenderId && claimedSenderId !== 'anonymous' && authenticatedUserId !== claimedSenderId) {
    return res.status(403).json({ error: 'sender_id must match authenticated user' });
  }

  try {
    // PR4 FIX: Use correct snake_case column name 'encryption_key' matching the
    // MySQL schema defined in create-p2p-sessions-table.js.
    // The old camelCase 'encryptionKey' caused mysql2 to either create a phantom
    // column (strict mode OFF) or throw "Unknown column" (strict mode ON).
    // On a correctly-migrated database, every INSERT silently stored NULL for the
    // key, causing initReceiver() to throw "Encryption key not in session".
    await db.query(
      `INSERT INTO p2p_sessions
         (session_id, sender_uid, status, expires_at, signal_type, encryption_key)
       VALUES (?, ?, 'INITIATED', ?, 'CAMERA_WEBRTC', ?)
       ON DUPLICATE KEY UPDATE status = 'INITIATED', encryption_key = VALUES(encryption_key)`,
      [
        session_id,
        authenticatedUserId || sender_id || 'anonymous',
        expires_at ? new Date(expires_at) : new Date(Date.now() + 300000),
        encryptionKey || null,
      ]
    );
    res.json({ success: true, session_id });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// BUG-012: Auth required. BUG-018: Encryption key only returned to the receiver.
router.get('/session/:sessionId', verifyToken, async (req, res) => {
  try {
    // PR4 FIX: SELECT with AS alias so mysql2 always returns the camelCase key
    // 'encryptionKey' that the frontend's initReceiver() reads. The schema column
    // is snake_case 'encryption_key'; without the alias session.encryptionKey would
    // be undefined and every receiver would throw "Encryption key not in session".
    const [rows] = await db.execute(
      `SELECT session_id, sender_uid, receiver_uid, status, expires_at,
              signal_type, encryption_key AS encryptionKey
       FROM p2p_sessions
       WHERE session_id = ? AND status = 'INITIATED'
         AND (expires_at IS NULL OR expires_at > NOW())`,
      [req.params.sessionId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Session not found or expired' });
    }

    const session = rows[0];
    const requesterId = String(req.user?.id || req.user?.uid || '');

    // BUG-018 + BUG-E2E-7 FIX:
    // If receiver_uid is not yet bound on p2p_sessions and the authenticated requester
    // is NOT the sender, allow them to claim receiver_uid (once) so initReceiver()
    // receives the encryptionKey.
    let isReceiver = session.receiver_uid && String(session.receiver_uid) === requesterId;
    const isSender = String(session.sender_uid) === requesterId;

    if (!session.receiver_uid && requesterId && !isSender) {
      await db.query(
        `UPDATE p2p_sessions SET receiver_uid = ? WHERE session_id = ? AND receiver_uid IS NULL`,
        [requesterId, req.params.sessionId]
      );
      isReceiver = true;
    }

    if (!isReceiver && !isSender) {
      // Third-party authenticated caller — return metadata only, no key
      return res.json({
        session: {
          session_id:  session.session_id,
          status:      session.status,
          signal_type: session.signal_type,
        },
        registered: true,
      });
    }

    // Sender or receiver: return full session but strip key unless receiver
    const responseSession = { ...session };
    if (!isReceiver) {
      delete responseSession.encryptionKey;  // Sender doesn't need their own key back
    }

    res.json({ session: responseSession, registered: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// BUG-012: Auth required + ownership check
router.post('/complete', verifyToken, async (req, res) => {
  const { session_id } = req.body;
  const userId = String(req.user?.id || req.user?.uid || '');

  try {
    // Verify the caller owns this session before marking complete
    // BUG-FIX: p2p_sessions schema uses sender_uid/receiver_uid (not sender_id/receiver_id)
    const [rows] = await db.execute(
      `SELECT sender_uid, receiver_uid FROM p2p_sessions WHERE session_id = ?`,
      [session_id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Session not found' });
    }

    const { sender_uid, receiver_uid } = rows[0];
    const isOwner = String(sender_uid) === userId || String(receiver_uid || '') === userId;

    if (!isOwner) {
      return res.status(403).json({ error: 'Not authorized to complete this session' });
    }

    await db.query(
      "UPDATE p2p_sessions SET status = 'COMPLETED' WHERE session_id = ?",
      [session_id]
    );
    await db.query(
      "INSERT INTO transfer_logs (session_id, transfer_status) VALUES (?, 'SUCCESS')",
      [session_id]
    );
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// TURN credential endpoint — returns short-lived HMAC credentials for coturn
router.get('/turn-credentials', verifyToken, async (req, res) => {
  const secret   = process.env.TURN_STATIC_SECRET;
  const turnHost = process.env.TURN_SERVER || 'turn.airisdrop.com';

  if (!secret) {
    return res.json({ iceServers: [] });  // No TURN configured — STUN-only fallback
  }

  try {
    const crypto   = require('crypto');
    const ttl      = 86400;  // 24 hours
    const username = `${Math.floor(Date.now() / 1000) + ttl}`;
    const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');

    res.json({
      iceServers: [
        { urls: `turn:${turnHost}:3478`,  username, credential },
        { urls: `turns:${turnHost}:5349`, username, credential },
      ],
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
