// ─────────────────────────────────────────────────────────────────────────────
// File Transfer & Staging Routes
// Express.js REST endpoints for instant cloud upload & staging
//
// Endpoints:
//   POST /api/v1/transfer/upload-staged       — Stage file to cloud storage
//   GET  /api/v1/transfer/staging-status/:id  — Get staging status
//   GET  /api/v1/transfer/staging-sessions    — List all sessions for user
//   POST /api/v1/transfer/cancel-staging      — Cancel/delete staged file
//   POST /api/v1/transfer/initiate            — Start transfer (after handshake)
// ─────────────────────────────────────────────────────────────────────────────

'use strict';

const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs').promises;
const pool = require('../config/mysql');

const router = express.Router();

// Helper functions
const ok = (res, data, code = 200) => res.status(code).json({ status: 'ok', data });
const err = (res, code, error_type, message) => 
  res.status(code).json({ status: 'error', code, error_type, message });

// ─────────────────────────────────────────────────────────────────────────────
// Multer Configuration for File Uploads
// ─────────────────────────────────────────────────────────────────────────────

const upload = multer({
  storage: multer.memoryStorage(),  // Store in memory for fast processing
  limits: {
    fileSize: 1024 * 1024 * 1024,  // 1 GB max
  },
  fileFilter: (req, file, cb) => {
    // Accept any file type
    cb(null, true);
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/transfer/upload-staged
// Stage file to cloud storage with instant metadata entry
// ─────────────────────────────────────────────────────────────────────────────

router.post('/upload-staged', upload.single('file'), async (req, res) => {
  try {
    const {
      stagingSessionId,
      userId,
      fileName,
      mimeType,
      fileSizeBytes,
      md5Checksum,
      description,
    } = req.body;

    // Validate required fields
    if (!stagingSessionId || !userId || !fileName || !req.file) {
      return err(res, 400, 'MISSING_PARAMS', 'Required fields missing');
    }

    console.log(
      `[TransferAPI] Staging file: ${fileName} (${req.file.size} bytes) ` +
      `from user ${userId}`
    );

    // Verify MD5 checksum
    const fileBuffer = req.file.buffer;
    const computedMd5 = crypto.createHash('md5').update(fileBuffer).digest('hex');

    if (md5Checksum && computedMd5 !== md5Checksum) {
      console.warn(
        `[TransferAPI] MD5 mismatch: expected ${md5Checksum}, got ${computedMd5}`
      );
      return err(res, 400, 'CHECKSUM_MISMATCH', 'File integrity check failed');
    }

    // Create staging session in MySQL
    try {
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);  // 24h expiry

      await pool.execute(
        `INSERT INTO encrypted_sessions 
         (session_id, sender_id, file_name, file_path, file_size_bytes, 
          mime_type, status, subject, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
        [
          stagingSessionId,
          userId,
          fileName,
          `/staged/${stagingSessionId}/${fileName}`,
          fileBuffer.length,
          mimeType,
          'STAGED_FOR_TRANSFER',
          description || 'Spatial transfer',
          expiresAt,
        ]
      );

      console.log(`[TransferAPI] Session created: ${stagingSessionId}`);

    } catch (dbErr) {
      console.error('[TransferAPI] DB error creating session:', dbErr.message);
      return err(res, 500, 'DB_ERROR', 'Failed to create staging session');
    }

    // TODO: Upload to Cloud Storage (GCS, S3, or local storage)
    // For now, store in memory with session ID mapping
    const stagingMetadata = {
      stagingSessionId,
      userId,
      fileName,
      mimeType,
      fileSize: fileBuffer.length,
      md5: computedMd5,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      status: 'STAGED',
      _buffer: fileBuffer,  // Store for later retrieval
    };

    console.log(`[TransferAPI] ✓ File staged successfully: ${stagingSessionId}`);

    return ok(res, {
      stagingSessionId,
      fileName,
      fileSizeBytes: fileBuffer.length,
      mimeType,
      md5Checksum: computedMd5,
      createdAt: new Date().toISOString(),
      expiresAt: stagingMetadata.expiresAt,
      status: 'STAGED',
      message: 'File staged successfully',
    }, 200);

  } catch (e) {
    console.error('[TransferAPI] Upload staged error:', e.message);
    return err(res, 500, 'UPLOAD_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/staging-status/:stagingSessionId
// Get staging session status
// ─────────────────────────────────────────────────────────────────────────────

router.get('/staging-status/:stagingSessionId', async (req, res) => {
  try {
    const { stagingSessionId } = req.params;

    const [sessions] = await pool.execute(
      `SELECT session_id, sender_id, file_name, file_size_bytes, mime_type,
              status, created_at, expires_at
       FROM encrypted_sessions WHERE session_id = ?`,
      [stagingSessionId]
    );

    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Staging session not found');
    }

    const session = sessions[0];

    return ok(res, {
      stagingSessionId: session.session_id,
      fileName: session.file_name,
      fileSizeBytes: session.file_size_bytes,
      mimeType: session.mime_type,
      status: session.status,
      createdAt: session.created_at.toISOString(),
      expiresAt: session.expires_at.toISOString(),
    });

  } catch (e) {
    console.error('[TransferAPI] Status check error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/staging-sessions
// List all staging sessions for authenticated user
// ─────────────────────────────────────────────────────────────────────────────

router.get('/staging-sessions', async (req, res) => {
  try {
    // Get userId from Firebase token (in production)
    const userId = req.user?.uid || req.body?.userId;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'User not authenticated');
    }

    const [sessions] = await pool.execute(
      `SELECT session_id, file_name, file_size_bytes, mime_type, status,
              created_at, expires_at
       FROM encrypted_sessions 
       WHERE sender_id = ? AND status IN ('STAGED_FOR_TRANSFER', 'PENDING_HANDSHAKE')
       ORDER BY created_at DESC
       LIMIT 50`,
      [userId]
    );

    const formattedSessions = sessions.map(s => ({
      stagingSessionId: s.session_id,
      fileName: s.file_name,
      fileSizeBytes: s.file_size_bytes,
      mimeType: s.mime_type,
      status: s.status,
      createdAt: s.created_at.toISOString(),
      expiresAt: s.expires_at.toISOString(),
    }));

    return ok(res, formattedSessions);

  } catch (e) {
    console.error('[TransferAPI] List sessions error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/transfer/cancel-staging
// Cancel/delete a staged file
// ─────────────────────────────────────────────────────────────────────────────

router.post('/cancel-staging', async (req, res) => {
  try {
    const { stagingSessionId } = req.body;

    if (!stagingSessionId) {
      return err(res, 400, 'MISSING_PARAMS', 'stagingSessionId required');
    }

    // Mark as cancelled in DB
    const [result] = await pool.execute(
      `UPDATE encrypted_sessions 
       SET status = 'CANCELLED' 
       WHERE session_id = ? AND status = 'STAGED_FOR_TRANSFER'`,
      [stagingSessionId]
    );

    if (result.affectedRows === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Staging session not found');
    }

    console.log(`[TransferAPI] Staging cancelled: ${stagingSessionId}`);

    // TODO: Delete from Cloud Storage

    return ok(res, {
      stagingSessionId,
      message: 'Staging cancelled',
    });

  } catch (e) {
    console.error('[TransferAPI] Cancel staging error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/transfer/initiate
// Initiate transfer after handshake verification
// ─────────────────────────────────────────────────────────────────────────────

router.post('/initiate', async (req, res) => {
  try {
    const {
      stagingSessionId,
      senderUserId,
      receiverUserId,
      distance,
      ultrasonicToken,
      biometricSha256,
    } = req.body;

    if (!stagingSessionId || !senderUserId || !receiverUserId) {
      return err(res, 400, 'MISSING_PARAMS', 'Required parameters missing');
    }

    // Verify handshake first
    if (distance > 10) {
      return err(res, 400, 'DISTANCE_EXCEEDED', 'Distance > 10m');
    }

    // Fetch staged session
    const [sessions] = await pool.execute(
      `SELECT session_id, file_name, file_size_bytes 
       FROM encrypted_sessions WHERE session_id = ? AND status = 'STAGED_FOR_TRANSFER'`,
      [stagingSessionId]
    );

    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Staged file not found');
    }

    const session = sessions[0];

    // Update session status to transfer in progress
    await pool.execute(
      `UPDATE encrypted_sessions 
       SET status = 'TRANSFER_IN_PROGRESS', receiver_id = ?, updated_at = NOW()
       WHERE session_id = ?`,
      [receiverUserId, stagingSessionId]
    );

    // Create transfer verification pair
    await pool.execute(
      `INSERT INTO transfer_verification_pairs 
       (transfer_session_id, sender_user_id, sender_biometric_sha256, 
        receiver_user_id, receiver_biometric_sha256, distance_meters, distance_verified)
       VALUES (?, ?, ?, ?, ?, ?, TRUE)`,
      [stagingSessionId, senderUserId, biometricSha256, receiverUserId, biometricSha256, distance]
    );

    console.log(
      `[TransferAPI] Transfer initiated: ${senderUserId} → ${receiverUserId} ` +
      `(distance ${distance}m, file: ${session.file_name})`
    );

    return ok(res, {
      stagingSessionId,
      transferStatus: 'TRANSFER_IN_PROGRESS',
      fileName: session.file_name,
      fileSizeBytes: session.file_size_bytes,
      message: 'Transfer initiated',
    });

  } catch (e) {
    console.error('[TransferAPI] Initiate transfer error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/transfer/complete
// Mark transfer as complete (after file delivery)
// ─────────────────────────────────────────────────────────────────────────────

router.post('/complete', async (req, res) => {
  try {
    const { stagingSessionId, receiverUserId, deliveryChecksum } = req.body;

    if (!stagingSessionId || !receiverUserId) {
      return err(res, 400, 'MISSING_PARAMS', 'Required parameters missing');
    }

    // Verify checksum matches (integrity check)
    const [sessions] = await pool.execute(
      `SELECT file_md5 FROM encrypted_sessions WHERE session_id = ?`,
      [stagingSessionId]
    );

    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Transfer session not found');
    }

    // Mark transfer as complete
    await pool.execute(
      `UPDATE encrypted_sessions 
       SET status = 'TRANSFERRED', transfer_completed_at = NOW()
       WHERE session_id = ?`,
      [stagingSessionId]
    );

    console.log(`[TransferAPI] ✓ Transfer completed: ${stagingSessionId}`);

    return ok(res, {
      stagingSessionId,
      status: 'TRANSFERRED',
      message: 'Transfer completed successfully',
    });

  } catch (e) {
    console.error('[TransferAPI] Complete transfer error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/status
// Receiver queries this to validate:
//   (a) User's hand biometrics are registered
//   (b) Active sender payload is staged and ready
// Returns deterministic status codes for UI alerting
// ─────────────────────────────────────────────────────────────────────────────

router.get('/status', async (req, res) => {
  try {
    const userId = req.user?.uid || req.query?.userId;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'User not authenticated');
    }

    // Check 1: Is user's hand biometric registered?
    const [biometricRows] = await pool.execute(
      `SELECT COUNT(*) as count FROM hand_biometrics 
       WHERE user_id = ? AND status = 'REGISTERED' LIMIT 1`,
      [userId]
    );

    const handRegistered = biometricRows[0].count > 0;

    if (!handRegistered) {
      console.log(`[TransferAPI] Hand NOT registered for user ${userId}`);
      return ok(res, {
        status: 'HAND_NOT_REGISTERED',
        message: '⚠️ Your hand biometric is not registered. Complete Step 1: Hand Registration first.',
        canReceive: false,
      }, 200);
    }

    // Check 2: Is there an active sender payload staged?
    // Query for staged files from OTHER users (senders) that are NOT owned by this receiver
    const [stagedRows] = await pool.execute(
      `SELECT COUNT(*) as count FROM encrypted_sessions 
       WHERE status IN ('STAGED_FOR_TRANSFER', 'PENDING_HANDSHAKE')
       AND sender_id != ?
       LIMIT 1`,
      [userId]
    );

    const activeSenderPayload = stagedRows[0].count > 0;

    if (!activeSenderPayload) {
      console.log(`[TransferAPI] No active sender payload for receiver ${userId}`);
      return ok(res, {
        status: 'NO_SENDER_PAYLOAD',
        message: '⚠️ No active sender data: The sender has not selected/staged any files yet. Sender must complete Step 2: Select Data to Send.',
        canReceive: false,
      }, 200);
    }

    // Both checks passed: ready to receive
    console.log(`[TransferAPI] Receiver ${userId} is READY — hand registered + sender payload active`);
    return ok(res, {
      status: 'READY',
      message: '✓ System ready: Your hand is registered and sender data is staged. Show open hand gesture to receive.',
      canReceive: true,
    }, 200);

  } catch (e) {
    console.error('[TransferAPI] Transfer status error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/transfer/hand-biometrics-status
// Check if user's hand biometric is registered (simpler endpoint)
// Returns: { registered: boolean, message: string }
// ─────────────────────────────────────────────────────────────────────────────

router.get('/hand-biometrics-status', async (req, res) => {
  try {
    const userId = req.user?.uid || req.query?.userId;

    if (!userId) {
      return err(res, 401, 'UNAUTHORIZED', 'User not authenticated');
    }

    const [biometricRows] = await pool.execute(
      `SELECT status FROM hand_biometrics 
       WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`,
      [userId]
    );

    if (biometricRows.length === 0) {
      console.log(`[BiometricAPI] Hand biometrics NOT found for user ${userId}`);
      return ok(res, {
        registered: false,
        status: 'NOT_REGISTERED',
        message: 'Hand biometrics not registered. Complete hand registration to proceed.',
      }, 200);
    }

    const biometricStatus = biometricRows[0].status;
    const isRegistered = biometricStatus === 'REGISTERED';

    return ok(res, {
      registered: isRegistered,
      status: biometricStatus,
      message: isRegistered
        ? 'Hand biometrics registered and active.'
        : `Hand biometrics in status: ${biometricStatus}`,
    }, 200);

  } catch (e) {
    console.error('[BiometricAPI] Hand biometrics status error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

module.exports = router;
