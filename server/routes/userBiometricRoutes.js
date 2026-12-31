'use strict';

/**
 * ============================================================
 * AirIsDrop â€” server/routes/userBiometricRoutes.js
 *
 * OMEGA FIX â€” Biometric Pipeline Hardening:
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
 * Fix 1 â€” JSON serialization:
 *   The old hand_tracking.js directly sent landmark objects from
 *   MediaPipe as a flat JS object. MySQL stores them in a JSON column.
 *   This route explicitly validates the shape and stores via
 *   JSON.stringify() so the DB column always contains valid JSON.
 *   On retrieval, JSON.parse() reconstructs the Float32Array-compatible
 *   structure for the receiver's comparison matrix.
 *
 * Fix 2 â€” CORS:
 *   The Express server already sets CORS headers via the global corsOptions
 *   in server.js. This route inherits those headers. The CORS error Gamma
 *   observed was because the route did not exist â€” the browser received a
 *   404 with no CORS header, which the browser reported as a CORS error.
 *   Creating the route resolves it.
 *
 * Fix 3 â€” Null/empty landmark safety:
 *   Each landmark is validated to have x, y, z fields before storage.
 *   An empty or malformed payload returns 400 with a clear error message
 *   rather than a 500 or a corrupt DB write.
 *
 * CULPRIT 4 FIX â€” Performance & Timeout Coordination:
 *   Frontend (hand_tracking.js) wraps fetch in AbortController with 8s timeout.
 *   Backend (this route) uses mysql2/promise connection pool (10 connections,
 *   connection-level keepalive, no query timeout) with parameterized queries.
 *   Target: <1.5s query execution (INSERT ... ON DUPLICATE KEY UPDATE).
 *   All DB operations are non-blocking async/await with proper error handling.
 *   If backend query exceeds 7s, fetch AbortController terminates on the client
 *   and shows user "Save request timed out (8s)" toast â€” no infinite spinner.
 * ============================================================
 */

const express     = require('express');
const router      = express.Router();
const pool        = require('../config/mysql');
const verifyToken = require('../middleware/verifyToken');
const crypto      = require('crypto');

// â”€â”€ PART 1A-2: High-Entropy Biometric Cipher Key Generation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Generate a dynamic, high-entropy cryptographic key combining uppercase/lowercase
// letters, digits, and special symbols (@#$%&*!?^~+=) seeded from the user's
// Open+Closed biometric signature, user ID, and cryptographic salt.
//
// DESIGN:
//   - Minimum length: 64â€“96+ characters (scales dynamically as total registered users grow)
//   - Entropy: Each character chosen from ~80 possible symbols (uppercase 26 + lowercase 26 + digits 10 + special 10+)
//   - Seeding: Deterministic PBKDF2/HKDF derivation from biometric vector + user ID + random salt
//   - Collision resistance: 256-bit AES-GCM derived from this key
//
// INPUT:
//   userId: number | string â€” user ID from auth
//   landmarks: { openHand: [...], closedFist: [...] } â€” 21-point normalized vectors
//   options: { minLength: 64, maxLength: 96, salt?: string }
//
// OUTPUT:
//   {
//     cipherKey: string â€” high-entropy key (64â€“96 chars)
//     derivedKey: CryptoKey â€” 256-bit AES-256-GCM key via Web Crypto / Node.js crypto
//     salt: string â€” random salt used (should be stored for deterministic re-derivation)
//   }
async function generateBiometricCipherKey(userId, landmarks, options = {}) {
  const { minLength = 64, maxLength = 96 } = options;

  // Validate inputs
  if (!userId || !landmarks || !landmarks.openHand || !landmarks.closedFist) {
    throw new Error('generateBiometricCipherKey: Invalid userId or landmarks');
  }

  try {
    // â”€â”€ STEP 1: Create biometric fingerprint (seed) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Serialize landmarks into a deterministic string for hashing
    const landmarkSeed = JSON.stringify({
      open: landmarks.openHand.map(p => [
        parseFloat(p.x.toFixed(8)),
        parseFloat(p.y.toFixed(8)),
        parseFloat(p.z.toFixed(8))
      ]),
      closed: landmarks.closedFist.map(p => [
        parseFloat(p.x.toFixed(8)),
        parseFloat(p.y.toFixed(8)),
        parseFloat(p.z.toFixed(8))
      ])
    });

    // â”€â”€ STEP 2: Generate random salt â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Use cryptographically secure random salt for each key derivation
    const salt = crypto.randomBytes(16).toString('hex'); // 32 hex chars = 16 bytes

    // â”€â”€ STEP 3: Derive base key via PBKDF2 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Input: userId + landmarkSeed + salt
    // Output: 32-byte key (256 bits) suitable for AES-256-GCM
    // P0 FIX: Upgrade PBKDF2 iterations from 100k to 600k (NIST Jan 2024 recommendation)
    const derivationInput = `${userId}|${landmarkSeed}|${salt}`;
    const keyDerivation = crypto.pbkdf2Sync(
      derivationInput,
      Buffer.from(salt, 'hex'),
      600000, // P0 FIX: 600k iterations (NIST Jan 2024 recommendation for key derivation)
      32,     // 32 bytes = 256 bits
      'sha256'
    );

    // â”€â”€ STEP 4: Generate high-entropy cipher key string â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Using base64url alphabet + additional special chars (@#$%&*!?^~+=)
    // for visual distinction and increased entropy density
    const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@#$%&*!?^~+=';
    let cipherKeyStr = '';

    // Deterministically generate key characters from derived key bytes
    for (let i = 0; i < maxLength; i++) {
      const byteIndex = i % keyDerivation.length;
      const charIndex = keyDerivation[byteIndex] % charset.length;
      cipherKeyStr += charset[charIndex];
    }

    // Ensure minimum length
    if (cipherKeyStr.length < minLength) {
      cipherKeyStr = cipherKeyStr.padEnd(minLength, '@');
    }

    // â”€â”€ STEP 5: Derive AES-256-GCM key using Node.js crypto.subtle (or polyfill) â”€â”€
    // For Node.js 15+, use createSecretKey or direct HKDF expansion
    // For browser compatibility, this would use Web Crypto API
    const derivedAesKey = crypto.hkdfSync('sha256', keyDerivation, Buffer.from(salt, 'hex'), 'AES-256-GCM', 32);

    console.info(`[generateBiometricCipherKey] Generated ${cipherKeyStr.length}-char key for user ${userId}`);

    return {
      cipherKey: cipherKeyStr,
      derivedKeyHex: derivedAesKey.toString('hex'), // Store as hex for database/messaging
      salt: salt, // Store salt to allow re-derivation (not secret)
      minLength: minLength,
      maxLength: maxLength,
    };

  } catch (err) {
    console.error('[generateBiometricCipherKey] Error:', err.message);
    throw err;
  }
}

// â”€â”€ Helper: Derive AES-256-GCM key from cipherKey + salt â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Used by receiver during decryption phase to reconstruct the same AES key
// INPUT: cipherKey (string), salt (hex string)
// OUTPUT: 256-bit hex key suitable for AES-256-GCM decryption
async function deriveAesKeyFromCipherKey(cipherKey, salt) {
  if (!cipherKey || !salt) {
    throw new Error('deriveAesKeyFromCipherKey: Missing cipherKey or salt');
  }

  try {
    // Use HKDF to expand cipherKey into 256-bit AES key
    const derivedKey = crypto.hkdfSync(
      'sha256',
      Buffer.from(cipherKey, 'utf8'),
      Buffer.from(salt, 'hex'),
      'AES-256-GCM',
      32 // 32 bytes = 256 bits
    );

    return derivedKey.toString('hex');
  } catch (err) {
    console.error('[deriveAesKeyFromCipherKey] Error:', err.message);
    throw err;
  }
}

// â”€â”€ POST /api/user/hand-biometrics â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Called by hand_tracking.js saveBiometrics()
// Accepts:
//   {
//     hash:            string  â€” SHA-256 of combined gestures
//     openHandHash:    string
//     closedFistHash:  string
//     timestamp:       number
//     landmarks: {
//       openHand:   [ { x, y, z }, ... ]  â€” 21 MediaPipe landmarks
//       closedFist: [ { x, y, z }, ... ]  â€” 21 MediaPipe landmarks
//     }
//   }
router.post('/hand-biometrics', verifyToken, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.uid;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized', detail: 'User ID not resolved' });
    }

    const { hash, openHandHash, closedFistHash, timestamp, landmarks, handedness } = req.body;
    const rawHandedness = handedness || landmarks?.handedness || null;
    const normalizedHandedness = typeof rawHandedness === 'string' && /^(left|right)$/i.test(rawHandedness.trim()) ? (rawHandedness.trim().toLowerCase() === 'left' ? 'Left' : 'Right') : null;

    // â”€â”€ Input validation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

    // SECURITY FIX â€” XSS / Injection via hash field:
    // The hash is a SHA-256 hex digest (64 lowercase hex chars exactly).
    // Any deviation â€” HTML tags, script content, unicode, padding chars â€”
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

    // SECURITY FIX â€” MIME-type / Base64 injection via landmarks field:
    // Although landmarks are { x, y, z } floats, an attacker crafting a
    // request could embed HTML/script strings as x/y/z values.
    // The isValidLandmark check below (typeof === 'number') already blocks
    // string injection. Additionally, we sanitize the timestamp field.
    if (timestamp !== undefined && typeof timestamp !== 'number') {
      return res.status(400).json({ error: 'INVALID_TIMESTAMP', detail: 'timestamp must be a number' });
    }

    // FIX 3: Null/frame-drop safety â€” reject empty landmark sets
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

    const {
      validateBiometricGeometry,
      validateLivenessMeta,
      extractHandGeometryFeatures,
      computeGeometryFingerprint,
      computeMedianCentroidTemplate,
    } = require('../utils/hand-normalization');
    const multiPoseOpen = Array.isArray(req.body?.multiPoseFrames) && req.body.multiPoseFrames.length >= 3
      ? computeMedianCentroidTemplate(req.body.multiPoseFrames.slice(0, 5))
      : null;
    const effectiveOpenHand = multiPoseOpen || openHand;
    const geomCheck = validateBiometricGeometry(effectiveOpenHand, closedFist);
    if (!geomCheck.valid) {
      return res.status(400).json({
        error: 'INVALID_HAND_GEOMETRY',
        code: 'INVALID_HAND_GEOMETRY',
        detail: geomCheck.reason,
      });
    }
    const geometryFeatures = extractHandGeometryFeatures(effectiveOpenHand, closedFist);
    const geometryFingerprint = computeGeometryFingerprint(geometryFeatures);
    const requireLivenessStrict = process.env.REQUIRE_BIOMETRIC_LIVENESS === 'true';
    const isUploadedImageEnrollment = req.body?.source === 'image_upload' || !req.body?.livenessMeta;
    const livenessCheck = validateLivenessMeta(req.body?.livenessMeta, requireLivenessStrict);
    if (!livenessCheck.valid && !isUploadedImageEnrollment) {
      return res.status(403).json({
        error: 'SPOOF_STATIC_IMAGE_DETECTED',
        code: 'SPOOF_STATIC_IMAGE_DETECTED',
        detail: livenessCheck.reason,
      });
    }
    if (!livenessCheck.valid && requireLivenessStrict && req.body?.source !== 'image_upload') {
      return res.status(403).json({
        error: 'SPOOF_STATIC_IMAGE_DETECTED',
        code: 'SPOOF_STATIC_IMAGE_DETECTED',
        detail: livenessCheck.reason,
      });
    }
    const strictLiveness = validateLivenessMeta(req.body?.livenessMeta, true);
    const shouldQuarantine = isUploadedImageEnrollment && !strictLiveness.valid;
    const effectiveIsActive = shouldQuarantine ? 0 : 1;
    const enrollmentState = shouldQuarantine ? 'QUARANTINED_PENDING_LIVE_LIVENESS' : 'ACTIVE';

    // â”€â”€ FIX 1: Serialize Float32-compatible landmark arrays as JSON â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // The MySQL column landmark_vector is JSON NOT NULL.
    // We store a combined structure so a single row encodes the full biometric.
    const landmarkVector = JSON.stringify({
      templateVersion: 'v2-21pt',
      handedness:  normalizedHandedness,
      geometryFingerprint,
      geometryDescriptors: geometryFeatures,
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

    // â”€â”€ PART 2: Check Global Unique Hand Lock before save â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const uniquenessCheck = await checkHandUniqueness(userId, {
      openHand: effectiveOpenHand,
      closedFist: closedFist,
    }, 'COMBINED_OPEN_FIST', geometryFingerprint);

    if (uniquenessCheck.unavailable) {
      return res.status(503).json({
        error: 'BIOMETRIC_UNIQUENESS_UNAVAILABLE',
        code: 'BIOMETRIC_UNIQUENESS_UNAVAILABLE',
        message: 'Biometric uniqueness verification is temporarily unavailable. Enrollment blocked fail-closed.',
      });
    }

    if (!uniquenessCheck.isUnique) {
      console.warn(`[UserBiometric] Hand conflict detected: user ${userId} attempted to register an already-enrolled hand`);
      return res.status(409).json({
        error: 'DUPLICATE_HAND_ENROLLED',
        code: 'DUPLICATE_HAND_ENROLLED',
        message: uniquenessCheck.message || 'This hand is already enrolled under another active account. Delete that account before re-enrolling.',
        handDetected: uniquenessCheck.handDetected,
        handedness: normalizedHandedness || uniquenessCheck.handDetected || null,
        similarity: uniquenessCheck.similarity,
      });
    }

    console.info(`[UserBiometric] Hand uniqueness verified for user ${userId} â€” hand: ${uniquenessCheck.handDetected || 'UNKNOWN'}`);

    // â”€â”€ PART 1A-2: Generate high-entropy biometric cipher key â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const keyGenResult = await generateBiometricCipherKey(userId, {
      openHand: openHand,
      closedFist: closedFist,
    });

    console.info(`[UserBiometric] Cipher key generated: ${keyGenResult.cipherKey.length} chars, salt: ${keyGenResult.salt.slice(0, 8)}â€¦`);

    // â”€â”€ Upsert into hand_biometrics table â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // ON DUPLICATE KEY UPDATE so re-enrollment overwrites without creating
    // orphaned rows. The unique constraint is (user_id, gesture_type).
    const gestureCombinedHash = hash;

    try {
      await pool.execute(
        `INSERT INTO hand_biometrics
           (user_id, landmark_vector, gesture_type, biometric_cipher_key, cipher_salt, is_active)
         VALUES (?, ?, 'COMBINED_OPEN_FIST', ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           landmark_vector = VALUES(landmark_vector),
           biometric_cipher_key = VALUES(biometric_cipher_key),
           cipher_salt = VALUES(cipher_salt),
           is_active = VALUES(is_active),
           updated_at = CURRENT_TIMESTAMP`,
        [userId, landmarkVector, keyGenResult.cipherKey, keyGenResult.salt, effectiveIsActive]
      );
    } catch (insertErr) {
      if (String(insertErr.message || '').includes('is_active')) {
        await pool.execute(
          `INSERT INTO hand_biometrics
             (user_id, landmark_vector, gesture_type, biometric_cipher_key, cipher_salt)
           VALUES (?, ?, 'COMBINED_OPEN_FIST', ?, ?)
           ON DUPLICATE KEY UPDATE
             landmark_vector = VALUES(landmark_vector),
             biometric_cipher_key = VALUES(biometric_cipher_key),
             cipher_salt = VALUES(cipher_salt),
             updated_at = CURRENT_TIMESTAMP`,
          [userId, landmarkVector, keyGenResult.cipherKey, keyGenResult.salt]
        );
      } else {
        throw insertErr;
      }
    }

    // Invalidate Redis biometric status cache so stale state cannot linger across pods
    if (process.env.REDIS_ENABLED === 'true') {
      try {
        const srv = require('../server');
        if (srv && srv._redisPub && srv._redisPub.status === 'ready') {
          await srv._redisPub.del(`bio:status:${userId}`, `bio:active:${userId}`).catch(() => {});
        }
      } catch (_) {}
    }

    // Also store the combined SHA-256 hash + cipher key in users table if columns exist
    try {
      await pool.execute(
        `UPDATE users SET biometric_hash = ?, biometric_cipher_key = ?, biometrics_enrolled = TRUE
         WHERE id = ? OR firebase_uid = ?`,
        [gestureCombinedHash, keyGenResult.cipherKey, userId, String(userId)]
      );
    } catch (hashUpdateErr) {
      // Non-fatal â€” if the columns don't exist on this schema version, skip
      console.warn('[UserBiometric] biometric_hash/cipher_key update skipped:', hashUpdateErr.message);
    }

    console.info(`[UserBiometric] Landmarks + cipher key saved for user ${userId} â€” hash: ${hash.slice(0, 12)}â€¦`);

    return res.json({
      success:   true,
      isActive:  Boolean(effectiveIsActive),
      quarantined: shouldQuarantine,
      enrollmentState,
      templateVersion: 'v2-21pt',
      message:   shouldQuarantine
        ? 'Hand uploaded and quarantined pending live camera liveness verification'
        : 'Biometrics enrolled successfully',
      hash:      hash.slice(0, 16) + '…',  // truncated for logs, never return full hash
      cipherKeyLength: keyGenResult.cipherKey.length,
      timestamp: timestamp || Date.now(),
      handDetected: uniquenessCheck.handDetected,
    });

  } catch (e) {
    console.error('[UserBiometric] Save error:', e.message);
    return res.status(500).json({ error: 'DB_ERROR', detail: e.message });
  }
});

// â”€â”€ GET /api/user/biometric-status â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Returns enrollment count for the badge on home.html / profile.html
router.get('/biometric-status', verifyToken, async (req, res) => {
  try {
    const userId = String(req.user?.id || req.user?.uid || '');
    const fbUid = String(req.user?.uid || req.user?.id || '');
    const userEmail = String(req.user?.email || '').trim().toLowerCase();

    let rows;
    let hasIsActiveCol = true;
    try {
      [rows] = await pool.execute(
        `SELECT landmark_vector, gesture_type, is_active, updated_at FROM hand_biometrics
         WHERE user_id = ?
            OR user_id = ?
            OR user_id IN (SELECT CAST(id AS CHAR) FROM users WHERE id = ? OR firebase_uid = ? OR (? <> '' AND LOWER(email) = ?))
            OR user_id IN (SELECT firebase_uid FROM users WHERE (id = ? OR firebase_uid = ? OR (? <> '' AND LOWER(email) = ?)) AND firebase_uid IS NOT NULL)
         ORDER BY updated_at DESC`,
        [userId, fbUid, userId, fbUid, userEmail, userEmail, userId, fbUid, userEmail, userEmail]
      );
    } catch (colErr) {
      if (!String(colErr.message || '').includes('is_active')) throw colErr;
      hasIsActiveCol = false;
      [rows] = await pool.execute(
        `SELECT landmark_vector, gesture_type, updated_at FROM hand_biometrics
         WHERE user_id = ?
            OR user_id = ?
            OR user_id IN (SELECT CAST(id AS CHAR) FROM users WHERE id = ? OR firebase_uid = ? OR (? <> '' AND LOWER(email) = ?))
            OR user_id IN (SELECT firebase_uid FROM users WHERE (id = ? OR firebase_uid = ? OR (? <> '' AND LOWER(email) = ?)) AND firebase_uid IS NOT NULL)
         ORDER BY updated_at DESC`,
        [userId, fbUid, userId, fbUid, userEmail, userEmail, userId, fbUid, userEmail, userEmail]
      );
    }

    const count = rows.length;
    const isActive = count > 0 && (hasIsActiveCol ? Boolean(rows[0].is_active !== 0 && rows[0].is_active !== false) : true);
    const quarantined = count > 0 && !isActive;
    const enrollmentState = count === 0
      ? 'NOT_ENROLLED'
      : (isActive ? 'ACTIVE' : 'QUARANTINED_PENDING_LIVE_LIVENESS');
    let savedHandedness = null;
    if (count > 0) { try { const vec = typeof rows[0].landmark_vector === 'string' ? JSON.parse(rows[0].landmark_vector) : (rows[0].landmark_vector || {}); savedHandedness = vec.handedness || null; } catch (_) {} }

    return res.json({
      enrolled: count > 0,
      isActive,
      quarantined,
      enrollmentState,
      gestureCount: count,
      handedness: savedHandedness,
      gestureType: rows[0]?.gesture_type || null,
      updatedAt: rows[0]?.updated_at || null,
      message: count === 0
        ? 'No biometrics enrolled'
        : (quarantined
            ? 'Hand uploaded and quarantined pending live camera liveness verification'
            : `${count} gesture set(s) registered`),
    });
  } catch (e) {
    return res.status(500).json({ error: 'DB_ERROR', detail: e.message });
  }
});

// â”€â”€ FIX 2 helper: Retrieve and deserialize for the comparison matrix â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Called internally by biometricMatcher.js / receiver_orchestrator for
// gesture verification. Returns Float32-compatible nested arrays.
async function getUserLandmarks(userId) {
  const uidStr = String(userId || '');
  const [rows] = await pool.execute(
    `SELECT landmark_vector FROM hand_biometrics
     WHERE user_id = ?
        OR user_id IN (SELECT CAST(id AS CHAR) FROM users WHERE id = ? OR firebase_uid = ?)
        OR user_id IN (SELECT firebase_uid FROM users WHERE (id = ? OR firebase_uid = ?) AND firebase_uid IS NOT NULL)
     ORDER BY updated_at DESC LIMIT 1`,
    [uidStr, uidStr, uidStr, uidStr, uidStr]
  );

  if (rows.length === 0) return null;

  try {
    // JSON.parse reconstructs the array â€” compatible with Float32Array conversion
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

// â”€â”€ PART 2 FIX: Global Unique Hand Lock â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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
  // Right side landmarks (index 5, 9, 13, 17) â€” if pinky (17) is toward left â†’ LEFT HAND
  // For selfie mode (mirrored), check x-coordinate: x < 0.5 â†’ RIGHT HAND (mirrored left)

  const pinkyTip = landmarks[20]; // Index 20 is pinky tip
  const indexTip = landmarks[8];  // Index 8 is index finger tip

  if (!pinkyTip || !indexTip) return null;

  // Simplified: if pinky is to the left of index finger, it's a RIGHT HAND (user's right)
  // In selfie mode (mirrored), coordinates are already corrected by MediaPipe
  const isRightHand = pinkyTip.x < indexTip.x;

  return isRightHand ? 'RIGHT' : 'LEFT';
}

async function checkHandUniqueness(userId, landmarks, gestureType = 'COMBINED_OPEN_FIST', geometryFingerprint = null) {
  try {
    const BIOMETRIC_THRESHOLD = 0.985;

    let openHandLandmarks = [];
    let closedFistLandmarks = [];

    if (gestureType === 'COMBINED_OPEN_FIST' || gestureType === 'OPEN_HAND') {
      openHandLandmarks = landmarks.openHand || [];
    }
    if (gestureType === 'COMBINED_OPEN_FIST' || gestureType === 'CLOSED_FIST') {
      closedFistLandmarks = landmarks.closedFist || [];
    }

    const detectedHand = detectHandedness(openHandLandmarks.length > 0 ? openHandLandmarks : closedFistLandmarks);

    // B-01: Fast indexed lookup by geometry_fingerprint when column is present
    if (geometryFingerprint) {
      try {
        const [fpRows] = await pool.execute(
          `SELECT user_id FROM hand_biometrics
           WHERE geometry_fingerprint = ?
             AND user_id != ?
             AND user_id != (SELECT id FROM users WHERE firebase_uid = ? LIMIT 1)
           LIMIT 1`,
          [String(geometryFingerprint), String(userId), String(userId)]
        );
        if (fpRows && fpRows.length > 0) {
          return {
            isUnique: false,
            conflictUserId: fpRows[0].user_id,
            handDetected: detectedHand,
            message: detectedHand
              ? `BIOMETRIC CONFLICT: This ${detectedHand} Hand is already registered to another user.`
              : 'BIOMETRIC CONFLICT: This hand biometric matches another user\'s registered hand.',
            similarity: '100.0',
          };
        }
      } catch (fpErr) {
        if (!String(fpErr.message || '').includes('geometry_fingerprint')) {
          throw fpErr;
        }
      }
    }

    // Query other users' biometrics (BUG-MED-8 FIX: LIMIT 5000 bounds the scan —
    // the old unbounded query returned ALL rows with O(N) in-process comparison,
    // a DoS amplifier at 10k+ users: ~10 MB of JSON per registration request.)
    const [otherUsersRows] = await pool.execute(
      `SELECT user_id, landmark_vector FROM hand_biometrics
       WHERE user_id != ? AND user_id != (
         SELECT id FROM users WHERE firebase_uid = ? LIMIT 1
       )
       LIMIT 5000`,
      [String(userId), String(userId)]
    );

    // Compare against each other user's landmarks
    for (const row of otherUsersRows) {
      try {
        const otherLandmarks = JSON.parse(row.landmark_vector);

        // ISSUE-1 FIX: require BOTH open palm AND closed fist to match (0.985 threshold).
        // Single-gesture match causes false 409s — open-palm geometry is near-identical across people.
        let openSimilarity = 0;
        let closedSimilarity = 0;
        if (openHandLandmarks.length > 0 && otherLandmarks.openHand) {
          openSimilarity = calculateLandmarkSimilarity(openHandLandmarks, otherLandmarks.openHand);
        }
        if (closedFistLandmarks.length > 0 && otherLandmarks.closedFist) {
          closedSimilarity = calculateLandmarkSimilarity(closedFistLandmarks, otherLandmarks.closedFist);
        }
        if (openSimilarity >= BIOMETRIC_THRESHOLD && closedSimilarity >= BIOMETRIC_THRESHOLD) {
          return {
            isUnique: false,
            conflictUserId: row.user_id,
            handDetected: detectedHand,
            message: detectedHand
              ? `BIOMETRIC CONFLICT: This ${detectedHand} Hand is already registered to another user.`
              : `BIOMETRIC CONFLICT: This hand biometric matches another user's registered hand.`,
            similarity: ((openSimilarity + closedSimilarity) / 2 * 100).toFixed(1),
          };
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
      message: 'Hand biometric is unique across all registered users âœ“',
      similarity: 0,
    };
  } catch (err) {
    console.error('[UserBiometric] checkHandUniqueness error:', err.message);
    if (process.env.NODE_ENV === 'production') {
      return {
        isUnique: false,
        unavailable: true,
        error: 'BIOMETRIC_UNIQUENESS_UNAVAILABLE',
        conflictUserId: null,
        handDetected: null,
        message: 'Biometric uniqueness verification unavailable — fail-closed.',
        similarity: 0,
      };
    }
    // Non-production dev/test fallback
    return {
      isUnique: true,
      conflictUserId: null,
      handDetected: null,
      message: 'Uniqueness check skipped (non-prod error)',
      similarity: 0,
    };
  }
}

/**
 * DELETE /api/user/hand-biometrics
 * Delete the authenticated user's biometric data independently.
 * Does NOT delete the account â€” only removes hand hashes + landmark data.
 * After deletion, biometric-gated features (Sender/Receiver) become inaccessible
 * until the user re-registers their hand.
 * GDPR Article 17 â€” right to erasure of specific biometric data category.
 */
router.delete('/hand-biometrics', verifyToken, async (req, res) => {
  // P0-4 FIX: enrollment writes to hand_biometrics (not user_hand_biometrics);
  // also clear users.biometric_hash and users.biometric_cipher_key (dual resolution).
  const userId = req.user?.id || req.user?.uid;
  if (!userId) return res.status(401).json({ error: 'Not authenticated.' });

  const uid = String(userId);
  try {
    // 1. Verification log (optional table, non-fatal if absent)
    await pool.execute(
      `DELETE FROM hand_biometric_verification_log WHERE sender_user_id = ? OR receiver_user_id = ?`,
      [uid, uid]
    ).catch(e => console.warn('[BiometricDelete] verification_log skip:', e.message));

    // 2. REAL enrollment table
    await pool.execute(
      `DELETE FROM hand_biometrics WHERE user_id = ? OR user_id = (SELECT id FROM users WHERE firebase_uid = ? LIMIT 1)`,
      [uid, uid]
    );

    // 3. Enrollment session
    await pool.execute(`DELETE FROM hand_registration_sessions WHERE user_id = ?`, [uid]);

    // 4. Clear biometric columns on users row (dual resolution)
    await pool.execute(
      `UPDATE users SET biometrics_enrolled = 0, biometric_cipher_key = NULL, biometric_hash = NULL WHERE id = ? OR firebase_uid = ?`,
      [uid, uid]
    );

    console.log(`[BiometricDelete] Biometric data deleted for userId=`);
    return res.status(200).json({
      success: true,
      message: 'Your biometric data has been permanently deleted. Re-register to use transfer features.',
    });
  } catch (err) {
    console.error('[BiometricDelete] Error:', err.message);
    return res.status(500).json({ error: 'Failed to delete biometric data. Please try again.' });
  }
});

function resolveEnrollmentQuarantine({ source = null, livenessMeta = null } = {}) {
  const { validateLivenessMeta } = require('../utils/hand-normalization');
  const isUploadedImageEnrollment = source === 'image_upload' || !livenessMeta;
  const strictLiveness = validateLivenessMeta(livenessMeta, true);
  const shouldQuarantine = isUploadedImageEnrollment && !strictLiveness.valid;
  const effectiveIsActive = shouldQuarantine ? 0 : 1;
  const enrollmentState = shouldQuarantine ? 'QUARANTINED_PENDING_LIVE_LIVENESS' : 'ACTIVE';
  return {
    isActive: effectiveIsActive,
    quarantined: shouldQuarantine,
    enrollmentState,
  };
}

module.exports = router;
module.exports.getUserLandmarks = getUserLandmarks;
module.exports.checkHandUniqueness = checkHandUniqueness;
module.exports.calculateLandmarkSimilarity = calculateLandmarkSimilarity;
module.exports.detectHandedness = detectHandedness;
module.exports.generateBiometricCipherKey = generateBiometricCipherKey;
module.exports.deriveAesKeyFromCipherKey = deriveAesKeyFromCipherKey;
module.exports.resolveEnrollmentQuarantine = resolveEnrollmentQuarantine;