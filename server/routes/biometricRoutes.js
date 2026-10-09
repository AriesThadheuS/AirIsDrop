// ─────────────────────────────────────────────────────────────────────────────
// Biometric Registration & Verification API Routes
// Express.js REST endpoints for hand gesture registration and verification
//
// Endpoints:
//   POST /api/v1/biometrics/create-session       — Start 2-step registration
//   POST /api/v1/biometrics/register-step-1      — Submit open hand ✋🏻
//   POST /api/v1/biometrics/register-step-2      — Submit closed hand ✊🏻
//   POST /api/v1/biometrics/finalize              — Generate SHA-256 hash
//   POST /api/v1/biometrics/verify-gesture       — Verify hand gesture
//   GET  /api/v1/biometrics/status/:userId       — Get registration status
// ─────────────────────────────────────────────────────────────────────────────

'use strict';

const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const pool = require('../config/mysql');

const router = express.Router();

// Helper functions
const ok = (res, data, code = 200) => res.status(code).json({ status: 'ok', data });
const err = (res, code, error_type, message) => 
  res.status(code).json({ status: 'error', code, error_type, message });

const PYTHON_BACKEND_URL = process.env.PYTHON_BACKEND_URL || 'http://127.0.0.1:8001';

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/biometrics/create-session
// Start a new 2-step hand registration session
// ─────────────────────────────────────────────────────────────────────────────

router.post('/create-session', async (req, res) => {
  try {
    const { userId, chirality, deviceInfo } = req.body;
    
    if (!userId || !chirality) {
      return err(res, 400, 'MISSING_PARAMS', 'userId and chirality required');
    }
    
    if (!['LEFT', 'RIGHT'].includes(chirality.toUpperCase())) {
      return err(res, 400, 'INVALID_CHIRALITY', 'chirality must be LEFT or RIGHT');
    }
    
    // Generate session ID
    const sessionId = `reg_${userId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    
    try {
      await pool.execute(
        `INSERT INTO hand_registration_sessions 
         (session_id, user_id, chirality, device_info) 
         VALUES (?, ?, ?, ?)`,
        [sessionId, userId, chirality.toUpperCase(), JSON.stringify(deviceInfo || {})]
      );
      
      console.log(`[BiometricAPI] Session created: ${sessionId} for user ${userId}`);
      
      return ok(res, {
        sessionId,
        userId,
        chirality: chirality.toUpperCase(),
        expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        message: 'Registration session created'
      });
      
    } catch (dbErr) {
      console.error('[BiometricAPI] DB error creating session:', dbErr.message);
      return err(res, 500, 'DB_ERROR', dbErr.message);
    }
    
  } catch (e) {
    console.error('[BiometricAPI] Create session error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/biometrics/register-step-1
// Submit OPEN HAND ✋🏻 gesture landmarks
// ─────────────────────────────────────────────────────────────────────────────

router.post('/register-step-1', async (req, res) => {
  try {
    const { sessionId, userId, landmarks } = req.body;
    
    if (!sessionId || !userId || !landmarks || !Array.isArray(landmarks)) {
      return err(res, 400, 'MISSING_PARAMS', 'sessionId, userId, landmarks required');
    }
    
    if (landmarks.length !== 21) {
      return err(res, 400, 'INVALID_LANDMARKS', 'Expected 21 landmarks');
    }
    
    // Call Python backend for feature extraction
    try {
      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/v1/biometrics/extract-open-hand`,
        { landmarks },
        { timeout: 5000 }
      );
      
      const { ratios, average, std_dev, confidence } = response.data;
      
      // Save Step 1 result to session table
      await pool.execute(
        `UPDATE hand_registration_sessions 
         SET step_1_open_hand_completed = TRUE,
             step_1_open_hand_ratio_vector = ?,
             step_1_timestamp = NOW()
         WHERE session_id = ? AND user_id = ?`,
        [JSON.stringify(ratios), sessionId, userId]
      );
      
      console.log(`[BiometricAPI] Step 1 completed - ratios: ${ratios}`);
      
      return ok(res, {
        step: 1,
        gestureType: 'OPEN_HAND',
        ratios,
        average,
        stdDev: std_dev,
        confidence,
        message: 'Open hand registered successfully'
      });
      
    } catch (pythonErr) {
      console.error('[BiometricAPI] Python backend error:', pythonErr.message);
      return err(res, 500, 'EXTRACTION_ERROR', 'Failed to extract hand features');
    }
    
  } catch (e) {
    console.error('[BiometricAPI] Step 1 error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/biometrics/register-step-2
// Submit CLOSED HAND ✊🏻 gesture landmarks
// ─────────────────────────────────────────────────────────────────────────────

router.post('/register-step-2', async (req, res) => {
  try {
    const { sessionId, userId, landmarks } = req.body;
    
    if (!sessionId || !userId || !landmarks || !Array.isArray(landmarks)) {
      return err(res, 400, 'MISSING_PARAMS', 'sessionId, userId, landmarks required');
    }
    
    if (landmarks.length !== 21) {
      return err(res, 400, 'INVALID_LANDMARKS', 'Expected 21 landmarks');
    }
    
    // Call Python backend for feature extraction
    try {
      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/v1/biometrics/extract-closed-hand`,
        { landmarks },
        { timeout: 5000 }
      );
      
      const { ratios, average, std_dev, confidence } = response.data;
      
      // Save Step 2 result to session table
      await pool.execute(
        `UPDATE hand_registration_sessions 
         SET step_2_close_hand_completed = TRUE,
             step_2_close_hand_ratio_vector = ?,
             step_2_timestamp = NOW()
         WHERE session_id = ? AND user_id = ?`,
        [JSON.stringify(ratios), sessionId, userId]
      );
      
      console.log(`[BiometricAPI] Step 2 completed - ratios: ${ratios}`);
      
      return ok(res, {
        step: 2,
        gestureType: 'CLOSED_HAND',
        ratios,
        average,
        stdDev: std_dev,
        confidence,
        message: 'Closed hand registered successfully'
      });
      
    } catch (pythonErr) {
      console.error('[BiometricAPI] Python backend error:', pythonErr.message);
      return err(res, 500, 'EXTRACTION_ERROR', 'Failed to extract hand features');
    }
    
  } catch (e) {
    console.error('[BiometricAPI] Step 2 error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/biometrics/finalize
// Generate SHA-256 biometric hash and finalize registration
// ─────────────────────────────────────────────────────────────────────────────

router.post('/finalize', async (req, res) => {
  try {
    const { sessionId, userId } = req.body;
    
    if (!sessionId || !userId) {
      return err(res, 400, 'MISSING_PARAMS', 'sessionId and userId required');
    }
    
    // Fetch session data
    const [sessions] = await pool.execute(
      `SELECT session_id, chirality, step_1_open_hand_ratio_vector, step_2_close_hand_ratio_vector
       FROM hand_registration_sessions
       WHERE session_id = ? AND user_id = ?`,
      [sessionId, userId]
    );
    
    if (sessions.length === 0) {
      return err(res, 404, 'SESSION_NOT_FOUND', 'Registration session not found');
    }
    
    const session = sessions[0];
    
    if (!session.step_1_open_hand_ratio_vector || !session.step_2_close_hand_ratio_vector) {
      return err(res, 400, 'INCOMPLETE_REGISTRATION', 'Both steps not completed yet');
    }
    
    // Call Python backend to generate biometric hash
    try {
      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/v1/biometrics/compute-hash`,
        {
          chirality: session.chirality,
          openHandRatios: JSON.parse(session.step_1_open_hand_ratio_vector),
          closeHandRatios: JSON.parse(session.step_2_close_hand_ratio_vector)
        },
        { timeout: 5000 }
      );
      
      const { biometricSha256 } = response.data;
      
      // Insert into user_hand_biometrics table
      await pool.execute(
        `INSERT INTO user_hand_biometrics 
         (user_id, chirality, open_hand_ratio_vector, close_hand_ratio_vector, 
          biometric_sha256, open_hand_threshold, close_hand_threshold, biometric_confidence)
         VALUES (?, ?, ?, ?, ?, 0.92, 0.88, 0.95)
         ON DUPLICATE KEY UPDATE
         open_hand_ratio_vector = VALUES(open_hand_ratio_vector),
         close_hand_ratio_vector = VALUES(close_hand_ratio_vector),
         biometric_sha256 = VALUES(biometric_sha256),
         last_verified_at = NOW()`,
        [
          userId,
          session.chirality,
          session.step_1_open_hand_ratio_vector,
          session.step_2_close_hand_ratio_vector,
          biometricSha256
        ]
      );
      
      // Mark session as finalized
      await pool.execute(
        `UPDATE hand_registration_sessions 
         SET registration_finalized = TRUE,
             biometric_sha256_generated = ?,
             finalized_at = NOW()
         WHERE session_id = ?`,
        [biometricSha256, sessionId]
      );
      
      console.log(`[BiometricAPI] Registration finalized for ${userId} - Hash: ${biometricSha256}`);
      
      return ok(res, {
        userId,
        chirality: session.chirality,
        biometricSha256,
        message: 'Registration finalized and stored'
      });
      
    } catch (pythonErr) {
      console.error('[BiometricAPI] Hash computation error:', pythonErr.message);
      return err(res, 500, 'HASH_ERROR', 'Failed to compute biometric hash');
    }
    
  } catch (e) {
    console.error('[BiometricAPI] Finalize error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/biometrics/verify-gesture
// Verify hand gesture against registered profile
// ─────────────────────────────────────────────────────────────────────────────

router.post('/verify-gesture', async (req, res) => {
  try {
    const { userId, landmarks, gestureType = 'DUAL_GESTURE' } = req.body;
    
    if (!userId || !landmarks) {
      return err(res, 400, 'MISSING_PARAMS', 'userId and landmarks required');
    }
    
    // Call Python backend for verification
    try {
      const response = await axios.post(
        `${PYTHON_BACKEND_URL}/api/v1/biometrics/verify`,
        {
          userId,
          landmarks,
          gestureType
        },
        { timeout: 5000 }
      );
      
      const {
        is_verified,
        similarity_score,
        confidence_level,
        gesture_type,
        verification_duration_ms
      } = response.data;
      
      // Log verification attempt
      const [registrations] = await pool.execute(
        `SELECT biometric_sha256 FROM user_hand_biometrics WHERE user_id = ?`,
        [userId]
      );
      
      if (registrations.length > 0) {
        await pool.execute(
          `INSERT INTO hand_biometric_verification_log 
           (user_id, verification_type, is_verified, similarity_score, confidence_level, 
            session_id, verification_duration_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [userId, gesture_type, is_verified, similarity_score, confidence_level, null, verification_duration_ms]
        );
      }
      
      console.log(
        `[BiometricAPI] Verification: ${userId} - similarity=${similarity_score.toFixed(3)}, ` +
        `verified=${is_verified}, duration=${verification_duration_ms.toFixed(1)}ms`
      );
      
      return ok(res, {
        userId,
        isVerified: is_verified,
        similarityScore: similarity_score,
        confidenceLevel: confidence_level,
        gestureType: gesture_type,
        verificationDurationMs: verification_duration_ms
      });
      
    } catch (pythonErr) {
      console.error('[BiometricAPI] Verification error:', pythonErr.message);
      return err(res, 500, 'VERIFICATION_ERROR', 'Failed to verify gesture');
    }
    
  } catch (e) {
    console.error('[BiometricAPI] Verify gesture error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/biometrics/status/:userId
// Get registration status
// ─────────────────────────────────────────────────────────────────────────────

router.get('/status/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    
    const [registrations] = await pool.execute(
      `SELECT user_id, chirality, biometric_sha256, registered_at, 
              last_verified_at, verification_count, biometric_confidence
       FROM user_hand_biometrics WHERE user_id = ?`,
      [userId]
    );
    
    if (registrations.length === 0) {
      return ok(res, {
        userId,
        isRegistered: false,
        message: 'No biometric profile registered'
      });
    }
    
    const reg = registrations[0];
    
    return ok(res, {
      userId,
      isRegistered: true,
      chirality: reg.chirality,
      registeredAt: reg.registered_at,
      lastVerifiedAt: reg.last_verified_at,
      verificationCount: reg.verification_count,
      biometricConfidence: reg.biometric_confidence
    });
    
  } catch (e) {
    console.error('[BiometricAPI] Status error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

module.exports = router;
