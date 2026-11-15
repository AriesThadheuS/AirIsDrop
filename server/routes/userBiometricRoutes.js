'use strict';

/**
 * ============================================================
 * AirIsDrop — server/routes/userBiometricRoutes.js
 *
 * OMEGA FIX — Biometric Pipeline Hardening:
 *
 *   POST /api/user/hand-biometrics
 *     Called by hand_tracking.js saveBiometrics() on the frontend.
 *     Stores landmark vectors as JSON in the hand_biometrics table.
 *     Previously this route did not exist, causing all frontend
 *     biometric saves to silently 404.
 *
 *   GET  /api/user/biometric-status
 *     Returns the current registration status for the authenticated user.
 *     Used by home.html to show the biometric badge count.
 *
 * Fix 1 — JSON serialization:
 *   The old hand_tracking.js directly sent landmark objects from
 *   MediaPipe as a flat JS object. MySQL stores them in a JSON column.
 *   This route explicitly validates the shape and stores via
 *   JSON.stringify() so the DB column always contains valid JSON.
 *   On retrieval, JSON.parse() reconstructs the Float32Array-compatible
 *   structure for the receiver's comparison matrix.
 *
 * Fix 2 — CORS:
 *   The Express server already sets CORS headers via the global corsOptions
 *   in server.js. This route inherits those headers. The CORS error Gamma
 *   observed was because the route did not exist — the browser received a
 *   404 with no CORS header, which the browser reported as a CORS error.
 *   Creating the route resolves it.
 *
 * Fix 3 — Null/empty landmark safety:
 *   Each landmark is validated to have x, y, z fields before storage.
 *   An empty or malformed payload returns 400 with a clear error message
 *   rather than a 500 or a corrupt DB write.
 *
 * CULPRIT 4 FIX — Performance & Timeout Coordination:
 *   Frontend (hand_tracking.js) wraps fetch in AbortController with 8s timeout.
 *   Backend (this route) uses mysql2/promise connection pool (10 connections,
 *   connection-level keepalive, no query timeout) with parameterized queries.
 *   Target: <1.5s query execution (INSERT ... ON DUPLICATE KEY UPDATE).
 *   All DB operations are non-blocking async/await with proper error handling.
 *   If backend query exceeds 7s, fetch AbortController terminates on the client
 *   and shows user "Save request timed out (8s)" toast — no infinite spinner.
 * ============================================================
 */

const express     = require('express');
const router      = express.Router();
const pool        = require('../config/mysql');
const verifyToken = require('../middleware/verifyToken');

// ── POST /api/user/hand-biometrics ────────────────────────────────────────────
// Called by hand_tracking.js saveBiometrics()
// Accepts:
//   {
//     hash:            string  — SHA-256 of combined gestures
//     openHandHash:    string
//     closedFistHash:  string
//     timestamp:       number
//     landmarks: {
//       openHand:   [ { x, y, z }, ... ]  — 21 MediaPipe landmarks
//       closedFist: [ { x, y, z }, ... ]  — 21 MediaPipe landmarks
//     }
//   }
router.post('/hand-biometrics', verifyToken, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.uid;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized', detail: 'User ID not resolved' });
    }

    const { hash, openHandHash, closedFistHash, timestamp, landmarks } = req.body;

    // ── Input validation ─────────────────────────────────────────────────────

    // SECURITY FIX — XSS / Injection via hash field:
    // The hash is a SHA-256 hex digest (64 lowercase hex chars exactly).
    // Any deviation — HTML tags, script content, unicode, padding chars —
    // is a sign of injection attempt. Reject anything that isn't /^[a-f0-9]{64}$/.
    // This also applies to openHandHash and closedFistHash.
    const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
    const AEAD_SENTINEL = 'AEAD_ONLY';  // allowed sentinel from p2p-encrypted.js

    if (!hash || typeof hash !== 'string') {
      return res.status(400).json({
        error: 'INVALID_PAYLOAD',
        detail: 'hash field is required',
      });
    }

    // Reject the hash if it is not a valid 64-char hex SHA-256 AND not the AEAD sentinel
    if (!SHA256_HEX_RE.test(hash) && hash !== AEAD_SENTINEL) {
      console.warn('[UserBiometric] SECURITY: Rejected non-hex hash from user', userId, ':', hash.slice(0, 20));
      return res.status(400).json({
        error: 'INVALID_HASH',
        detail: 'hash must be a 64-character lowercase SHA-256 hex digest',
      });
    }

    // Validate sub-hashes if provided (also reject non-hex)
    if (openHandHash && typeof openHandHash === 'string' && !SHA256_HEX_RE.test(openHandHash)) {
      return res.status(400).json({ error: 'INVALID_HASH', detail: 'openHandHash must be a 64-char SHA-256 hex digest' });
    }
    if (closedFistHash && typeof closedFistHash === 'string' && !SHA256_HEX_RE.test(closedFistHash)) {
      return res.status(400).json({ error: 'INVALID_HASH', detail: 'closedFistHash must be a 64-char SHA-256 hex digest' });
    }

    // SECURITY FIX — MIME-type / Base64 injection via landmarks field:
    // Although landmarks are { x, y, z } floats, an attacker crafting a
    // request could embed HTML/script strings as x/y/z values.
    // The isValidLandmark check below (typeof === 'number') already blocks
    // string injection. Additionally, we sanitize the timestamp field.
    if (timestamp !== undefined && typeof timestamp !== 'number') {
      return res.status(400).json({ error: 'INVALID_TIMESTAMP', detail: 'timestamp must be a number' });
    }

    // FIX 3: Null/frame-drop safety — reject empty landmark sets
    if (!landmarks || !landmarks.openHand || !landmarks.closedFist) {
      return res.status(400).json({
        error: 'NO_LANDMARKS',
        detail: 'landmarks.openHand and landmarks.closedFist are required. ' +
                'If MediaPipe returned null, please retry the gesture.',
      });
    }

    const { openHand, closedFist } = landmarks;

    if (!Array.isArray(openHand) || openHand.length !== 21) {
      return res.status(400).json({
        error: 'INVALID_LANDMARKS',
        detail: 'openHand must be an array of exactly 21 MediaPipe landmarks',
      });
    }
    if (!Array.isArray(closedFist) || closedFist.length !== 21) {
      return res.status(400).json({
        error: 'INVALID_LANDMARKS',
        detail: 'closedFist must be an array of exactly 21 MediaPipe landmarks',
      });
    }

    // Validate each landmark has x, y, z (guard against partial/corrupt frames)
    const isValidLandmark = (lm) =>
      lm && typeof lm.x === 'number' && typeof lm.y === 'number' && typeof lm.z === 'number';

    if (!openHand.every(isValidLandmark)) {
      return res.status(400).json({
        error: 'INVALID_LANDMARK_SHAPE',
        detail: 'openHand landmarks must each have numeric x, y, z fields',
      });
    }
    if (!closedFist.every(isValidLandmark)) {
      return res.status(400).json({
        error: 'INVALID_LANDMARK_SHAPE',
        detail: 'closedFist landmarks must each have numeric x, y, z fields',
      });
    }

    // ── FIX 1: Serialize Float32-compatible landmark arrays as JSON ──────────
    // The MySQL column landmark_vector is JSON NOT NULL.
    // We store a combined structure so a single row encodes the full biometric.
    const landmarkVector = JSON.stringify({
      openHand:    openHand.map(lm => [
        parseFloat(lm.x.toFixed(8)),
        parseFloat(lm.y.toFixed(8)),
        parseFloat(lm.z.toFixed(8)),
      ]),
      closedFist:  closedFist.map(lm => [
        parseFloat(lm.x.toFixed(8)),
        parseFloat(lm.y.toFixed(8)),
        parseFloat(lm.z.toFixed(8)),
      ]),
    });

    // ── PART 2: Check Global Unique Hand Lock before save ─────────────────────
    const uniquenessCheck = await checkHandUniqueness(userId, {
      openHand: openHand,
      closedFist: closedFist,
    });

    if (!uniquenessCheck.isUnique) {
      console.warn(`[UserBiometric] Hand conflict detected: user ${userId} attempted to register hand already owned by user ${uniquenessCheck.conflictUserId}`);
      return res.status(409).json({
        error: 'HAND_ALREADY_REGISTERED',
        code: 'BIOMETRIC_CONFLICT',
        message: uniquenessCheck.message,
        handDetected: uniquenessCheck.handDetected,
        conflictUserId: uniquenessCheck.conflictUserId,
        similarity: uniquenessCheck.similarity,
      });
    }

    console.info(`[UserBiometric] Hand uniqueness verified for user ${userId} — hand: ${uniquenessCheck.handDetected || 'UNKNOWN'}`);

    // ── Upsert into hand_biometrics table ────────────────────────────────────
    // ON DUPLICATE KEY UPDATE so re-enrollment overwrites without creating
    // orphaned rows. The unique constraint is (user_id, gesture_type).
    const gestureCombinedHash = hash;

    await pool.execute(
      `INSERT INTO hand_biometrics
         (user_id, landmark_vector, gesture_type)
       VALUES (?, ?, 'COMBINED_OPEN_FIST')
       ON DUPLICATE KEY UPDATE
         landmark_vector = VALUES(landmark_vector),
         updated_at      = CURRENT_TIMESTAMP`,
      [userId, landmarkVector]
    );

    // Also store the combined SHA-256 hash in users table if column exists
    try {
      await pool.execute(
        `UPDATE users SET biometric_hash = ?, biometrics_enrolled = TRUE
         WHERE id = ? OR firebase_uid = ?`,
        [gestureCombinedHash, userId, String(userId)]
      );
    } catch (hashUpdateErr) {
      // Non-fatal — if the column doesn't exist on this schema version, skip
      console.warn('[UserBiometric] biometric_hash update skipped:', hashUpdateErr.message);
    }

    console.info(`[UserBiometric] Landmarks saved for user ${userId} — hash: ${hash.slice(0, 12)}…`);

    return res.json({
      success:   true,
      message:   'Biometrics enrolled successfully',
      hash:      hash.slice(0, 16) + '…',  // truncated for logs, never return full hash
      timestamp: timestamp || Date.now(),
      handDetected: uniquenessCheck.handDetected,
    });

  } catch (e) {
    console.error('[UserBiometric] Save error:', e.message);
    return res.status(500).json({ error: 'DB_ERROR', detail: e.message });
  }
});

// ── GET /api/user/biometric-status ───────────────────────────────────────────
// Returns enrollment count for the badge on home.html / profile.html
router.get('/biometric-status', verifyToken, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.uid;

    const [rows] = await pool.execute(
      `SELECT COUNT(*) AS count FROM hand_biometrics
       WHERE user_id = ? OR user_id = (
         SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
       )`,
      [userId, String(userId)]
    );

    const count = rows[0]?.count ?? 0;

    return res.json({
      enrolled: count > 0,
      gestureCount: count,
      message: count > 0
        ? `${count} gesture set(s) registered`
        : 'No biometrics enrolled',
    });
  } catch (e) {
    return res.status(500).json({ error: 'DB_ERROR', detail: e.message });
  }
});

// ── FIX 2 helper: Retrieve and deserialize for the comparison matrix ─────────
// Called internally by biometricMatcher.js / receiver_orchestrator for
// gesture verification. Returns Float32-compatible nested arrays.
async function getUserLandmarks(userId) {
  const [rows] = await pool.execute(
    `SELECT landmark_vector FROM hand_biometrics
     WHERE user_id = ? OR user_id = (
       SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
     )
     ORDER BY updated_at DESC LIMIT 1`,
    [userId, String(userId)]
  );

  if (rows.length === 0) return null;

  try {
    // JSON.parse reconstructs the array — compatible with Float32Array conversion
    const parsed = JSON.parse(rows[0].landmark_vector);
    return {
      openHand:   parsed.openHand?.map(arr => ({ x: arr[0], y: arr[1], z: arr[2] })) || [],
      closedFist: parsed.closedFist?.map(arr => ({ x: arr[0], y: arr[1], z: arr[2] })) || [],
    };
  } catch (parseErr) {
    console.error('[UserBiometric] JSON.parse failed on landmark_vector:', parseErr.message);
    return null;
  }
}

// ── PART 2 FIX: Global Unique Hand Lock ──────────────────────────────────────
// Prevents cross-user hand reuse by comparing new biometric vectors against
// ALL registered users' landmarks using Euclidean similarity (85% threshold).
// Returns: { isUnique: boolean, conflictUserId: string | null, handDetected: string | null, message: string }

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

function detectHandedness(landmarks) {
  if (!landmarks || !Array.isArray(landmarks) || landmarks.length < 21) return null;

  // MediaPipe hand indices: 17 (pinky tip) on left side of hand = LEFT HAND
  // Right side landmarks (index 5, 9, 13, 17) — if pinky (17) is toward left → LEFT HAND
  // For selfie mode (mirrored), check x-coordinate: x < 0.5 → RIGHT HAND (mirrored left)

  const pinkyTip = landmarks[20]; // Index 20 is pinky tip
  const indexTip = landmarks[8];  // Index 8 is index finger tip

  if (!pinkyTip || !indexTip) return null;

  // Simplified: if pinky is to the left of index finger, it's a RIGHT HAND (user's right)
  // In selfie mode (mirrored), coordinates are already corrected by MediaPipe
  const isRightHand = pinkyTip.x < indexTip.x;

  return isRightHand ? 'RIGHT' : 'LEFT';
}

async function checkHandUniqueness(userId, landmarks, gestureType = 'COMBINED_OPEN_FIST') {
  try {
    const BIOMETRIC_THRESHOLD = 0.85;

    // Convert landmarks to standard format if needed
    let openHandLandmarks = [];
    let closedFistLandmarks = [];

    if (gestureType === 'COMBINED_OPEN_FIST' || gestureType === 'OPEN_HAND') {
      openHandLandmarks = landmarks.openHand || [];
    }
    if (gestureType === 'COMBINED_OPEN_FIST' || gestureType === 'CLOSED_FIST') {
      closedFistLandmarks = landmarks.closedFist || [];
    }

    // Detect which hand is being registered
    const detectedHand = detectHandedness(openHandLandmarks.length > 0 ? openHandLandmarks : closedFistLandmarks);

    // Query ALL other users' biometrics
    const [otherUsersRows] = await pool.execute(
      `SELECT user_id, landmark_vector FROM hand_biometrics
       WHERE user_id != ? AND user_id != (
         SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
       )`,
      [userId, String(userId)]
    );

    // Compare against each other user's landmarks
    for (const row of otherUsersRows) {
      try {
        const otherLandmarks = JSON.parse(row.landmark_vector);

        // Compare open hand (if provided)
        if (openHandLandmarks.length > 0 && otherLandmarks.openHand) {
          const similarity = calculateLandmarkSimilarity(openHandLandmarks, otherLandmarks.openHand);
          if (similarity >= BIOMETRIC_THRESHOLD) {
            return {
              isUnique: false,
              conflictUserId: row.user_id,
              handDetected: detectedHand,
              message: detectedHand
                ? `⚠️ BIOMETRIC CONFLICT: This ${detectedHand} Hand is already registered to another user. Please try registering your ${detectedHand === 'RIGHT' ? 'LEFT' : 'RIGHT'} HAND instead.`
                : `⚠️ BIOMETRIC CONFLICT: This hand biometric matches another user's registered hand. Please use a different hand.`,
              similarity: (similarity * 100).toFixed(1),
            };
          }
        }

        // Compare closed fist (if provided)
        if (closedFistLandmarks.length > 0 && otherLandmarks.closedFist) {
          const similarity = calculateLandmarkSimilarity(closedFistLandmarks, otherLandmarks.closedFist);
          if (similarity >= BIOMETRIC_THRESHOLD) {
            return {
              isUnique: false,
              conflictUserId: row.user_id,
              handDetected: detectedHand,
              message: detectedHand
                ? `⚠️ BIOMETRIC CONFLICT: This ${detectedHand} Hand is already registered to another user. Please try registering your ${detectedHand === 'RIGHT' ? 'LEFT' : 'RIGHT'} HAND instead.`
                : `⚠️ BIOMETRIC CONFLICT: This hand biometric matches another user's registered hand. Please use a different hand.`,
              similarity: (similarity * 100).toFixed(1),
            };
          }
        }
      } catch (parseErr) {
        console.warn('[UserBiometric] JSON.parse failed for user', row.user_id, ':', parseErr.message);
        continue; // Skip corrupt records
      }
    }

    return {
      isUnique: true,
      conflictUserId: null,
      handDetected: detectedHand,
      message: 'Hand biometric is unique across all registered users ✓',
      similarity: 0,
    };
  } catch (err) {
    console.error('[UserBiometric] checkHandUniqueness error:', err.message);
    // Return isUnique=true on error (fail-open, don't block user)
    return {
      isUnique: true,
      conflictUserId: null,
      handDetected: null,
      message: 'Uniqueness check skipped (server error)',
      similarity: 0,
    };
  }
}

module.exports = router;
module.exports.getUserLandmarks = getUserLandmarks;
module.exports.checkHandUniqueness = checkHandUniqueness;
module.exports.calculateLandmarkSimilarity = calculateLandmarkSimilarity;
module.exports.detectHandedness = detectHandedness;
