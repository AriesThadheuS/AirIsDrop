// ─────────────────────────────────────────────────────────────────────────────
// Biometric Matcher API Routes — Module 5 Receiver Gesture Verification
// Express.js endpoints for receiver hand gesture matching with E2EE authorization
//
// Purpose:
//   Verify receiver's close→open hand gesture matches registered biometric profile
//   with strict cosine similarity threshold (≥0.95) before granting AES-256-GCM
//   decryption key access for file transfer.
//
// Endpoints:
//   POST /api/v1/biometrics/verify-match       — Match receiver gesture against profile
//   GET  /api/v1/biometrics/match-status/:id   — Check match result status
//   POST /api/v1/biometrics/batch-verify       — Verify multiple gestures in parallel
//
// SLA: < 100ms per verification (includes DB roundtrip)
// ─────────────────────────────────────────────────────────────────────────────

'use strict';

const express = require('express');
const axios = require('axios');
const pool = require('../config/mysql');

const router = express.Router();

// Helper functions
const ok = (res, data, code = 200) => res.status(code).json({ status: 'ok', data });
const err = (res, code, error_type, message) => 
  res.status(code).json({ status: 'error', code, error_type, message });

const PYTHON_BACKEND_URL = process.env.PYTHON_BACKEND_URL || 'http://127.0.0.1:8001';
const VERIFICATION_TIMEOUT_MS = 10000;  // Max time for Python backend response

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/biometrics/verify-match
// 
// Verify receiver's hand gesture matches registered biometric profile.
// Called when receiver completes close→open hand gesture during transfer.
//
// Request body:
//   {
//     "userId": "user_123",
//     "landmarks": [{x, y, z, confidence}, ...],  // 21 MediaPipe landmarks
//     "gestureType": "CLOSED_HAND" | "OPEN_HAND" | "DUAL_GESTURE",
//     "sessionId": "transfer_session_abc",
//     "timestampMs": 1698765432123
//   }
//
// Response (200 OK):
//   {
//     "status": "ok",
//     "data": {
//       "isMatch": true,
//       "similarityScore": 0.9743,
//       "threshold": 0.95,
//       "gestureType": "CLOSED_HAND",
//       "userId": "user_123",
//       "verificationDurationMs": 45.2,
//       "confidenceLevel": "HIGH",
//       "message": "Match confirmed (similarity: 0.974)",
//       "timestamp": "2024-10-07T12:34:56.789Z",
//       "e2eeKey": "base64_encrypted_aes_key_for_receiver"  // if matched
//     }
//   }
//
// Response (400 Bad Request):
//   {
//     "status": "error",
//     "code": 400,
//     "error_type": "MISSING_PARAMS",
//     "message": "userId, landmarks, gestureType required"
//   }
//
// Response (401 Unauthorized):
//   {
//     "status": "error",
//     "code": 401,
//     "error_type": "BIOMETRIC_MISMATCH",
//     "message": "No match (similarity: 0.821 < threshold: 0.95)"
//   }
//
// Response (500 Server Error):
//   {
//     "status": "error",
//     "code": 500,
//     "error_type": "VERIFICATION_ERROR",
//     "message": "Python backend timeout"
//   }
// ─────────────────────────────────────────────────────────────────────────────

router.post('/verify-match', async (req, res) => {
  const requestStartTime = Date.now();
  
  try {
    const { userId, landmarks, gestureType, sessionId, timestampMs } = req.body;
    
    // ── INPUT VALIDATION ──────────────────────────────────────────────────────
    if (!userId || !landmarks || !gestureType) {
      return err(res, 400, 'MISSING_PARAMS', 'userId, landmarks, gestureType required');
    }
    
    if (!Array.isArray(landmarks) || landmarks.length !== 21) {
      return err(res, 400, 'INVALID_LANDMARKS', 'Expected array of 21 landmarks');
    }
    
    const validGestures = ['OPEN_HAND', 'CLOSED_HAND', 'DUAL_GESTURE'];
    if (!validGestures.includes(gestureType)) {
      return err(res, 400, 'INVALID_GESTURE', `gestureType must be one of: ${validGestures.join(', ')}`);
    }
    
    // Validate landmarks structure (each should have x, y, z, confidence)
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i];
      if (typeof lm.x !== 'number' || typeof lm.y !== 'number') {
        return err(
          res,
          400,
          'INVALID_LANDMARK_STRUCTURE',
          `Landmark ${i} missing x/y/z coordinates`
        );
      }
    }
    
    console.log(
      `[BiometricMatcher] 🔑 Verify-match request: user=${userId}, ` +
      `gesture=${gestureType}, session=${sessionId || 'none'}`
    );
    
    // ── CALL PYTHON BACKEND FOR MATCHING ──────────────────────────────────────
    let matchResult;
    try {
      const pythonResponse = await axios.post(
        `${PYTHON_BACKEND_URL}/api/v1/biometrics/match-gesture`,
        {
          userId,
          landmarks,
          gestureType,
          sessionId: sessionId || null,
          timestampMs: timestampMs || Date.now(),
        },
        { timeout: VERIFICATION_TIMEOUT_MS }
      );
      
      matchResult = pythonResponse.data;
      
      if (!matchResult || !('isMatch' in matchResult)) {
        console.error('[BiometricMatcher] Invalid Python response:', matchResult);
        return err(
          res,
          500,
          'VERIFICATION_ERROR',
          'Invalid response from biometric matcher'
        );
      }
    } catch (pythonErr) {
      console.error('[BiometricMatcher] Python backend error:', pythonErr.message);
      
      if (pythonErr.code === 'ECONNREFUSED') {
        return err(
          res,
          503,
          'SERVICE_UNAVAILABLE',
          'Biometric matcher service unavailable'
        );
      }
      if (pythonErr.code === 'ECONNABORTED') {
        return err(
          res,
          504,
          'VERIFICATION_TIMEOUT',
          `Biometric matching timeout (>${VERIFICATION_TIMEOUT_MS}ms)`
        );
      }
      
      return err(
        res,
        500,
        'VERIFICATION_ERROR',
        pythonErr.message
      );
    }
    
    // ── INTERPRET MATCH RESULT ────────────────────────────────────────────────
    const { isMatch, similarityScore, threshold, confidenceLevel, message } = matchResult;
    const verificationDurationMs = Date.now() - requestStartTime;
    
    // ── LOG MATCH ATTEMPT TO AUDIT TRAIL ──────────────────────────────────────
    try {
      await pool.execute(
        `INSERT INTO biometric_matcher_audit_log
         (user_id, is_match, similarity_score, gesture_type, session_id, verification_duration_ms, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, NOW())`,
        [userId, isMatch ? 1 : 0, similarityScore, gestureType, sessionId || null, verificationDurationMs]
      );
    } catch (auditErr) {
      // Don't fail the request if audit logging fails
      console.warn('[BiometricMatcher] Audit log failed:', auditErr.message);
    }
    
    // ── BUILD RESPONSE ────────────────────────────────────────────────────────
    const responseData = {
      isMatch,
      similarityScore: Math.round(similarityScore * 10000) / 10000,  // 4 decimals
      threshold: Math.round(threshold * 10000) / 10000,
      gestureType,
      userId,
      verificationDurationMs: Math.round(verificationDurationMs * 10) / 10,
      confidenceLevel,
      message,
      timestamp: new Date().toISOString(),
    };
    
    // ── IF MATCHED: GRANT ACCESS TO E2EE KEY ──────────────────────────────────
    if (isMatch) {
      // Retrieve the sender's public key from the transfer session
      // This key will be used to derive the shared AES-256-GCM key
      if (sessionId) {
        try {
          const [sessions] = await pool.execute(
            `SELECT sender_public_key_b64, transfer_nonce
             FROM spatial_transfer_sessions
             WHERE session_id = ?
             LIMIT 1`,
            [sessionId]
          );
          
          if (sessions.length > 0) {
            const session = sessions[0];
            // Return sender's public key so receiver can derive shared secret
            responseData.senderPublicKeyB64 = session.sender_public_key_b64;
            responseData.transferNonce = session.transfer_nonce;
          }
        } catch (e) {
          console.warn('[BiometricMatcher] Could not retrieve transfer session:', e.message);
        }
      }
      
      console.log(
        `[BiometricMatcher] ✅ MATCH CONFIRMED — user=${userId}, ` +
        `similarity=${similarityScore.toFixed(3)}, duration=${verificationDurationMs.toFixed(1)}ms`
      );
      
      return ok(res, responseData, 200);
    } else {
      // ── MATCH FAILED ──────────────────────────────────────────────────────
      console.log(
        `[BiometricMatcher] ❌ NO MATCH — user=${userId}, ` +
        `similarity=${similarityScore.toFixed(3)} < threshold=${threshold.toFixed(3)}`
      );
      
      // Return 401 Unauthorized for failed biometric match
      return err(
        res,
        401,
        'BIOMETRIC_MISMATCH',
        message
      );
    }
    
  } catch (e) {
    console.error('[BiometricMatcher] Unexpected error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/biometrics/match-status/:matchId
// Check the status of a previously submitted match verification
// ─────────────────────────────────────────────────────────────────────────────

router.get('/match-status/:matchId', async (req, res) => {
  try {
    const { matchId } = req.params;
    
    if (!matchId) {
      return err(res, 400, 'MISSING_PARAMS', 'matchId required');
    }
    
    try {
      const [matches] = await pool.execute(
        `SELECT user_id, is_match, similarity_score, gesture_type, 
                confidence_level, verification_duration_ms, timestamp
         FROM biometric_matcher_audit_log
         WHERE verification_id = ?
         LIMIT 1`,
        [matchId]
      );
      
      if (matches.length === 0) {
        return err(res, 404, 'NOT_FOUND', 'Match result not found');
      }
      
      const match = matches[0];
      
      return ok(res, {
        matchId,
        userId: match.user_id,
        isMatch: Boolean(match.is_match),
        similarityScore: match.similarity_score,
        gestureType: match.gesture_type,
        confidenceLevel: match.confidence_level,
        verificationDurationMs: match.verification_duration_ms,
        timestamp: match.timestamp.toISOString(),
      });
      
    } catch (dbErr) {
      console.error('[BiometricMatcher] DB query error:', dbErr.message);
      return err(res, 500, 'DB_ERROR', dbErr.message);
    }
    
  } catch (e) {
    console.error('[BiometricMatcher] Status check error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/biometrics/batch-verify
// Verify multiple receiver gestures in parallel (for multi-user scenarios)
//
// Request body:
//   {
//     "verifications": [
//       {
//         "userId": "user_123",
//         "landmarks": [...],
//         "gestureType": "CLOSED_HAND",
//         "sessionId": "session_abc"
//       },
//       ...
//     ]
//   }
//
// Response (200 OK):
//   {
//     "status": "ok",
//     "data": {
//       "results": [
//         {
//           "userId": "user_123",
//           "isMatch": true,
//           "similarityScore": 0.9743,
//           ...
//         },
//         ...
//       ],
//       "successCount": 2,
//       "failureCount": 0,
//       "totalDurationMs": 156.3
//     }
//   }
// ─────────────────────────────────────────────────────────────────────────────

router.post('/batch-verify', async (req, res) => {
  const batchStartTime = Date.now();
  
  try {
    const { verifications } = req.body;
    
    if (!Array.isArray(verifications) || verifications.length === 0) {
      return err(res, 400, 'MISSING_PARAMS', 'verifications array required');
    }
    
    if (verifications.length > 50) {
      return err(
        res,
        400,
        'BATCH_TOO_LARGE',
        'Maximum 50 verifications per batch'
      );
    }
    
    console.log(`[BiometricMatcher] 📊 Batch verify: ${verifications.length} items`);
    
    // ── VERIFY IN PARALLEL ────────────────────────────────────────────────────
    const verifyPromises = verifications.map(v =>
      axios.post(
        `${PYTHON_BACKEND_URL}/api/v1/biometrics/match-gesture`,
        {
          userId: v.userId,
          landmarks: v.landmarks,
          gestureType: v.gestureType || 'DUAL_GESTURE',
          sessionId: v.sessionId || null,
          timestampMs: v.timestampMs || Date.now(),
        },
        { timeout: VERIFICATION_TIMEOUT_MS }
      ).then(response => ({
        success: true,
        data: response.data,
        userId: v.userId,
        sessionId: v.sessionId,
      })).catch(error => ({
        success: false,
        error: error.message,
        userId: v.userId,
        sessionId: v.sessionId,
      }))
    );
    
    const results = await Promise.all(verifyPromises);
    
    // ── LOG ALL BATCH ATTEMPTS ────────────────────────────────────────────────
    for (const result of results) {
      try {
        if (result.success) {
          await pool.execute(
            `INSERT INTO biometric_matcher_audit_log
             (user_id, is_match, similarity_score, gesture_type, session_id, timestamp)
             VALUES (?, ?, ?, ?, ?, NOW())`,
            [
              result.userId,
              result.data.isMatch ? 1 : 0,
              result.data.similarityScore,
              result.data.gestureType,
              result.sessionId || null,
            ]
          );
        }
      } catch (e) {
        console.warn('[BiometricMatcher] Batch audit log failed:', e.message);
      }
    }
    
    // ── BUILD BATCH RESPONSE ──────────────────────────────────────────────────
    const successResults = results.filter(r => r.success).map(r => ({
      userId: r.userId,
      isMatch: r.data.isMatch,
      similarityScore: Math.round(r.data.similarityScore * 10000) / 10000,
      threshold: Math.round(r.data.threshold * 10000) / 10000,
      gestureType: r.data.gestureType,
      confidenceLevel: r.data.confidenceLevel,
      message: r.data.message,
    }));
    
    const failureResults = results.filter(r => !r.success).map(r => ({
      userId: r.userId,
      error: r.error,
      sessionId: r.sessionId,
    }));
    
    const totalDurationMs = Date.now() - batchStartTime;
    
    console.log(
      `[BiometricMatcher] ✅ Batch complete: ${successResults.length} successes, ` +
      `${failureResults.length} failures, ${totalDurationMs.toFixed(1)}ms`
    );
    
    return ok(res, {
      results: successResults,
      failures: failureResults.length > 0 ? failureResults : undefined,
      successCount: successResults.length,
      failureCount: failureResults.length,
      totalDurationMs: Math.round(totalDurationMs * 10) / 10,
      timestamp: new Date().toISOString(),
    });
    
  } catch (e) {
    console.error('[BiometricMatcher] Batch verify error:', e.message);
    return err(res, 500, 'SERVER_ERROR', e.message);
  }
});

module.exports = router;
