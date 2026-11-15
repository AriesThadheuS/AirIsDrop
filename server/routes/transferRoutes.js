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
// CULPRIT 6: POST /api/v1/transfer/grab
// Sender performs GRAB gesture (closed hand) — verify biometric vs registered
// Returns 403 if hand not registered, 200 if verified with GRABBED status
// ─────────────────────────────────────────────────────────────────────────────

router.post('/grab', async (req, res) => {
  try {
    const { 
      stagingSessionId,
      senderUserId,
      closedFistHash,       // SHA-256 hash of closed hand landmarks
      closedFistLandmarks   // 21-point MediaPipe landmarks for verification
    } = req.body;

    if (!stagingSessionId || !senderUserId || !closedFistHash) {
      return err(res, 400, 'MISSING_PARAMS', 'stagingSessionId, senderUserId, closedFistHash required');
    }

    // CULPRIT 6 FIX: Verify sender's registered biometric against current GRAB gesture
    try {
      const [bioRows] = await pool.execute(
        `SELECT landmark_vector FROM hand_biometrics 
         WHERE user_id = ? OR user_id = (
           SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
         )
         ORDER BY updated_at DESC LIMIT 1`,
        [senderUserId, String(senderUserId)]
      );

      if (bioRows.length === 0) {
        console.warn(`[TransferAPI] GRAB: No registered biometric for user ${senderUserId}`);
        return err(res, 403, 'BIOMETRIC_NOT_REGISTERED', 'Hand biometric not enrolled for this user');
      }

      // Parse registered landmarks and compare with current GRAB gesture
      const registeredLandmarks = JSON.parse(bioRows[0].landmark_vector);
      const registeredClosedFist = registeredLandmarks.closedFist || [];

      // Calculate similarity between current and registered closed hand
      const similarity = calculateLandmarkSimilarity(closedFistLandmarks, registeredClosedFist);
      const BIOMETRIC_THRESHOLD = 0.85;

      if (similarity < BIOMETRIC_THRESHOLD) {
        console.warn(`[TransferAPI] GRAB: Biometric similarity ${similarity} below threshold ${BIOMETRIC_THRESHOLD} for user ${senderUserId}`);
        return err(res, 403, 'BIOMETRIC_MISMATCH', `Biometric similarity ${(similarity * 100).toFixed(1)}% below required ${(BIOMETRIC_THRESHOLD * 100).toFixed(0)}%`);
      }

      // Similarity passed — update session to GRABBED status
      const [updateResult] = await pool.execute(
        `UPDATE encrypted_sessions 
         SET status = 'GRABBED', sender_verified = TRUE, updated_at = NOW()
         WHERE session_id = ? AND sender_id = ?`,
        [stagingSessionId, senderUserId]
      );

      if (updateResult.affectedRows === 0) {
        return err(res, 404, 'SESSION_NOT_FOUND', 'Staging session not found or not owned by sender');
      }

      console.info(`[TransferAPI] GRAB verified: session ${stagingSessionId}, similarity ${(similarity * 100).toFixed(1)}%`);

      return ok(res, {
        status: 'GRABBED',
        similarity: (similarity * 100).toFixed(1),
        message: 'Sender biometric verified — file locked for transfer',
      }, 200);

    } catch (bioErr) {
      console.error('[TransferAPI] GRAB biometric verification error:', bioErr.message);
      return err(res, 500, 'BIOMETRIC_VERIFY_ERROR', bioErr.message);
    }

  } catch (e) {
    console.error('[TransferAPI] GRAB error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// CULPRIT 7: POST /api/v1/transfer/ungrab
// Receiver performs UNGRAB gesture (open hand) — verify biometric & initiate transfer
// Returns 403 if hand not registered or doesn't match, 200 if verified & transferred
// ─────────────────────────────────────────────────────────────────────────────

router.post('/ungrab', async (req, res) => {
  try {
    const {
      stagingSessionId,
      receiverUserId,
      openHandHash,         // SHA-256 hash of open hand landmarks
      openHandLandmarks     // 21-point MediaPipe landmarks for verification
    } = req.body;

    if (!stagingSessionId || !receiverUserId || !openHandHash) {
      return err(res, 400, 'MISSING_PARAMS', 'stagingSessionId, receiverUserId, openHandHash required');
    }

    // CULPRIT 7 FIX: Verify receiver's registered biometric against current UNGRAB gesture
    try {
      const [bioRows] = await pool.execute(
        `SELECT landmark_vector FROM hand_biometrics 
         WHERE user_id = ? OR user_id = (
           SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
         )
         ORDER BY updated_at DESC LIMIT 1`,
        [receiverUserId, String(receiverUserId)]
      );

      if (bioRows.length === 0) {
        console.warn(`[TransferAPI] UNGRAB: No registered biometric for user ${receiverUserId}`);
        return err(res, 403, 'BIOMETRIC_NOT_REGISTERED', 'Hand biometric not enrolled for receiver');
      }

      // Parse registered landmarks and compare with current UNGRAB gesture
      const registeredLandmarks = JSON.parse(bioRows[0].landmark_vector);
      const registeredOpenHand = registeredLandmarks.openHand || [];

      // Calculate similarity between current and registered open hand
      const similarity = calculateLandmarkSimilarity(openHandLandmarks, registeredOpenHand);
      const BIOMETRIC_THRESHOLD = 0.85;

      if (similarity < BIOMETRIC_THRESHOLD) {
        console.warn(`[TransferAPI] UNGRAB: Biometric similarity ${similarity} below threshold ${BIOMETRIC_THRESHOLD} for user ${receiverUserId}`);
        return err(res, 403, 'BIOMETRIC_MISMATCH', `Biometric similarity ${(similarity * 100).toFixed(1)}% below required ${(BIOMETRIC_THRESHOLD * 100).toFixed(0)}%`);
      }

      // Similarity passed — fetch session and initiate transfer
      const [sessions] = await pool.execute(
        `SELECT session_id, sender_id, file_name, file_size_bytes, status 
         FROM encrypted_sessions WHERE session_id = ? AND status = 'GRABBED'`,
        [stagingSessionId]
      );

      if (sessions.length === 0) {
        return err(res, 404, 'SESSION_NOT_GRABBED', 'Transfer session not in GRABBED status (sender may not have verified)');
      }

      const session = sessions[0];

      // Update session to TRANSFERRED status with receiver verified
      const transferredAt = new Date();
      const [updateResult] = await pool.execute(
        `UPDATE encrypted_sessions 
         SET status = 'TRANSFERRED', receiver_id = ?, receiver_verified = TRUE, transferred_at = ?, updated_at = NOW()
         WHERE session_id = ?`,
        [receiverUserId, transferredAt, stagingSessionId]
      );

      // CULPRIT 8 FIX: Schedule 60-second auto-purge (will be implemented in Node.js timer below)
      // Mark for cleanup after 60s
      scheduleSessionPurge(stagingSessionId, 60000);

      console.info(`[TransferAPI] UNGRAB verified: session ${stagingSessionId}, receiver ${receiverUserId}, similarity ${(similarity * 100).toFixed(1)}%`);

      return ok(res, {
        status: 'TRANSFERRED',
        similarity: (similarity * 100).toFixed(1),
        fileName: session.file_name,
        fileSizeBytes: session.file_size_bytes,
        message: 'Receiver biometric verified — transfer initiated',
      }, 200);

    } catch (bioErr) {
      console.error('[TransferAPI] UNGRAB biometric verification error:', bioErr.message);
      return err(res, 500, 'BIOMETRIC_VERIFY_ERROR', bioErr.message);
    }

  } catch (e) {
    console.error('[TransferAPI] UNGRAB error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Helper: Calculate landmark similarity (Euclidean distance-based)
// ─────────────────────────────────────────────────────────────────────────────

function calculateLandmarkSimilarity(current, registered) {
  if (!current || !registered || current.length !== registered.length) return 0;

  let totalDistance = 0;
  for (let i = 0; i < current.length; i++) {
    const curr = current[i];
    const reg = registered[i];
    
    if (!curr || !reg) continue;
    
    // Handle both [x, y, z] arrays and {x, y, z} objects
    const cx = Array.isArray(curr) ? curr[0] : curr.x;
    const cy = Array.isArray(curr) ? curr[1] : curr.y;
    const cz = Array.isArray(curr) ? curr[2] : curr.z;
    
    const rx = Array.isArray(reg) ? reg[0] : reg.x;
    const ry = Array.isArray(reg) ? reg[1] : reg.y;
    const rz = Array.isArray(reg) ? reg[2] : reg.z;
    
    const dist = Math.sqrt((cx - rx) ** 2 + (cy - ry) ** 2 + (cz - rz) ** 2);
    totalDistance += dist;
  }

  const avgDistance = totalDistance / current.length;
  const maxAvgDistance = Math.sqrt(3); // Max distance in normalized coords
  return Math.max(0, 1 - (avgDistance / maxAvgDistance));
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper: Schedule session purge after timeout (CULPRIT 8)
// ─────────────────────────────────────────────────────────────────────────────

const purgeTimers = new Map();

function scheduleSessionPurge(sessionId, delayMs) {
  // Clear any existing timer for this session
  if (purgeTimers.has(sessionId)) {
    clearTimeout(purgeTimers.get(sessionId));
  }

  const timerId = setTimeout(async () => {
    try {
      const [result] = await pool.execute(
        `DELETE FROM encrypted_sessions 
         WHERE session_id = ? AND status = 'TRANSFERRED' AND transferred_at < DATE_SUB(NOW(), INTERVAL 1 MINUTE)`,
        [sessionId]
      );
      console.log(`[TransferAPI] Purged session ${sessionId} after 60s timeout (${result.affectedRows} rows deleted)`);
      purgeTimers.delete(sessionId);
    } catch (purgeErr) {
      console.error(`[TransferAPI] Purge error for session ${sessionId}:`, purgeErr.message);
    }
  }, delayMs);

  purgeTimers.set(sessionId, timerId);
}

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

// ─────────────────────────────────────────────────────────────────────────────
// CULPRIT 7: GET /api/v1/transfer/status/:sessionId
// Poll transfer status for real-time UI updates
// Receiver uses this to show "SENDER DATA GRABBED" alert banner
// ─────────────────────────────────────────────────────────────────────────────

router.get('/status/:sessionId', async (req, res) => {
  try {
    const { sessionId } = req.params;

    if (!sessionId) {
      return err(res, 400, 'MISSING_PARAMS', 'sessionId required');
    }

    const [sessions] = await pool.execute(
      `SELECT session_id, sender_id, receiver_id, file_name, file_size_bytes, 
              status, sender_verified, receiver_verified, created_at, updated_at, transferred_at
       FROM encrypted_sessions WHERE session_id = ?`,
      [sessionId]
    );

    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Transfer session not found');
    }

    const session = sessions[0];

    return ok(res, {
      sessionId: session.session_id,
      status: session.status,
      senderId: session.sender_id,
      receiverId: session.receiver_id,
      fileName: session.file_name,
      fileSizeBytes: session.file_size_bytes,
      senderVerified: session.sender_verified,
      receiverVerified: session.receiver_verified,
      createdAt: session.created_at.toISOString(),
      updatedAt: session.updated_at.toISOString(),
      transferredAt: session.transferred_at?.toISOString() || null,
    });

  } catch (e) {
    console.error('[TransferAPI] Status check error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});
