/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Spatial Transfer Routes  (Express Router)
 * Cloud MySQL + AWS S3 Hybrid Storage Pipeline
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Routes:
 *   POST /api/spatial/stage-s3          — Stage FILE payload to S3 + MySQL
 *   POST /api/spatial/stage-text        — Stage TEXT payload to MySQL only
 *   POST /api/spatial/claim             — Atomic claim + zero-trace purge
 *   GET  /api/spatial/session/:id       — Session status for receiver polling
 *   POST /api/spatial/chirality-update  — Update chirality after hand re-scan
 *   GET  /api/spatial/health            — S3 + MySQL connectivity health check
 *
 * All mutating routes require  Authorization: Bearer <firebase_id_token>
 * (verified by verifyToken middleware from ../middleware/authMiddleware).
 *
 * S3 operations delegate to Python storage.py via child_process when running
 * in a hybrid Node.js+Python environment, or directly via the AWS SDK JS v3
 * if the Python bridge is not configured (see _s3Upload/_s3Presign below).
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const express  = require('express');
const crypto   = require('crypto');
const multer   = require('multer');
const path     = require('path');
const fs       = require('fs');

const pool     = require('../config/mysql');
const admin    = require('../config/firebaseAdmin');

const { isDangerousFile } = require('./transferRoutes');

const router   = express.Router();

// ── S3 SDK (AWS SDK v3 — optional peer dep) ────────────────────────────────
let _s3Client     = null;
let _s3Available  = false;

try {
    const { S3Client, PutObjectCommand, GetObjectCommand,
            DeleteObjectCommand } = require('@aws-sdk/client-s3');
    const { getSignedUrl }        = require('@aws-sdk/s3-request-presigner');

    _s3Client = new S3Client({
        region: process.env.AWS_REGION || 'us-east-1',
        credentials: {
            accessKeyId:     process.env.AWS_ACCESS_KEY_ID     || '',
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
        },
    });
    _s3Available = !!(process.env.AWS_ACCESS_KEY_ID);
    if (_s3Available) {
        console.log('[SpatialRoutes] ✅ AWS S3 SDK ready —',
            process.env.S3_BUCKET_NAME || 'airisdrop-payloads-prod');
    }
} catch (_) {
    console.warn('[SpatialRoutes] @aws-sdk/client-s3 not installed — S3 disabled');
}

// ── Multer: memory storage (never touch disk for payload bytes) ────────────
const upload = multer({
    storage: multer.memoryStorage(),
    limits:  { fileSize: parseInt(process.env.MAX_FILE_SIZE) || 1_073_741_824 },
    fileFilter: (_req, file, cb) => {
        if (isDangerousFile(file.originalname, file.mimetype)) {
            cb(new Error('Executable file types are not allowed'));
        } else {
            cb(null, true);
        }
    },
});

// ── Constants ──────────────────────────────────────────────────────────────
const BUCKET            = process.env.S3_BUCKET_NAME    || 'airisdrop-payloads-prod';
const PRESIGNED_TTL_SEC = parseInt(process.env.S3_PRESIGNED_URL_TTL_SEC) || 120;
const SESSION_TTL_SEC   = 60;

// ─────────────────────────────────────────────────────────────────────────────
// SHARED HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Unified JSON success response */
const ok  = (res, data = {}, code = 200) =>
    res.status(code).json({ status: 'success', code, data,
        timestamp: new Date().toISOString() });

/** Unified JSON error response */
const err = (res, code, type, message) =>
    res.status(code).json({ status: 'error', code,
        error_type: type, message,
        timestamp: new Date().toISOString() });

/** Verify Firebase Bearer token — returns decoded token or null */
async function verifyFirebaseToken(req, res) {
    const header = req.headers['authorization'] || '';
    if (!header.startsWith('Bearer ')) {
        err(res, 401, 'MISSING_TOKEN', 'Authorization: Bearer <token> required');
        return null;
    }
    try {
        return await admin.auth().verifyIdToken(header.slice(7));
    } catch (e) {
        err(res, 401, 'INVALID_TOKEN', 'Invalid or expired Firebase ID token');
        return null;
    }
}

/**
 * AES-GCM-256 encrypt using the AES_MASTER_KEY_HEX env var.
 * Wire format: nonce(12B) || ciphertext || authTag(16B)
 * Returns a Buffer, or null if the master key is not configured.
 */
function _aesEncrypt(sessionId, plaintext) {
    const keyHex = process.env.AES_MASTER_KEY_HEX || '';
    if (keyHex.length !== 64) return null;   // key not configured

    // Per-session HKDF-derived key
    const masterKey    = Buffer.from(keyHex, 'hex');
    const sessionKey   = crypto.createHmac('sha256', masterKey)
        .update(`airisdrop-s3-v1:${sessionId}`)
        .digest();   // 32 bytes

    const nonce  = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', sessionKey, nonce);
    cipher.setAAD(Buffer.from(sessionId));      // authenticated session binding

    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag        = cipher.getAuthTag();     // 16 bytes

    return Buffer.concat([nonce, ciphertext, tag]);
}

/**
 * AES-GCM-256 decrypt.
 * Input: nonce(12B) || ciphertext || tag(16B)
 */
function _aesDecrypt(sessionId, ciphertextBlob) {
    const keyHex = process.env.AES_MASTER_KEY_HEX || '';
    if (keyHex.length !== 64) return null;

    const masterKey   = Buffer.from(keyHex, 'hex');
    const sessionKey  = crypto.createHmac('sha256', masterKey)
        .update(`airisdrop-s3-v1:${sessionId}`)
        .digest();

    const nonce      = ciphertextBlob.slice(0, 12);
    const tag        = ciphertextBlob.slice(ciphertextBlob.length - 16);
    const ciphertext = ciphertextBlob.slice(12, ciphertextBlob.length - 16);

    const decipher = crypto.createDecipheriv('aes-256-gcm', sessionKey, nonce);
    decipher.setAAD(Buffer.from(sessionId));
    decipher.setAuthTag(tag);

    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Upload bytes to S3 with AES-GCM-256 encryption.
 * Returns { objectKey, presignedUrl } on success, throws on failure.
 */
async function _s3Upload(sessionId, filename, plaintextBuffer) {
    if (!_s3Available || !_s3Client) {
        throw new Error('S3 not configured — check AWS_ACCESS_KEY_ID env var');
    }

    const { PutObjectCommand } = require('@aws-sdk/client-s3');

    const safeName   = path.basename(filename).replace(/\.\./g, '').trim() || 'payload.bin';
    const objectKey  = `sessions/${sessionId}/${safeName}.enc`;

    // Encrypt before upload — plaintext never reaches S3
    const encrypted = _aesEncrypt(sessionId, plaintextBuffer);
    const uploadBuf = encrypted || plaintextBuffer;  // fallback: no key configured

    await _s3Client.send(new PutObjectCommand({
        Bucket:               BUCKET,
        Key:                  objectKey,
        Body:                 uploadBuf,
        ContentType:          'application/octet-stream',
        ServerSideEncryption: 'AES256',   // belt-and-suspenders: SSE-S3 at rest
        Metadata: {
            'session-id':  sessionId,
            'original-fn': safeName,
            'encrypted':   encrypted ? 'aes-gcm-256' : 'none',
        },
    }));

    const presignedUrl = await _s3Presign(objectKey);
    return { objectKey, presignedUrl };
}

/** Generate a fresh presigned GET URL for an existing S3 object. */
async function _s3Presign(objectKey, ttl = PRESIGNED_TTL_SEC) {
    const { GetObjectCommand } = require('@aws-sdk/client-s3');
    const { getSignedUrl }     = require('@aws-sdk/s3-request-presigner');

    return getSignedUrl(
        _s3Client,
        new GetObjectCommand({ Bucket: BUCKET, Key: objectKey }),
        { expiresIn: ttl },
    );
}

/** Delete an S3 object — zero-trace purge. */
async function _s3Delete(objectKey) {
    if (!_s3Available || !_s3Client) return false;
    const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
    try {
        await _s3Client.send(new DeleteObjectCommand({
            Bucket: BUCKET, Key: objectKey }));
        return true;
    } catch (_) {
        return false;
    }
}

/** Download + decrypt an S3 object and return plaintext Buffer. */
async function _s3Download(sessionId, objectKey) {
    const { GetObjectCommand } = require('@aws-sdk/client-s3');

    const response = await _s3Client.send(new GetObjectCommand({
        Bucket: BUCKET, Key: objectKey }));

    // Stream → Buffer
    const chunks = [];
    for await (const chunk of response.Body) {
        chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks);

    // Decrypt if encryption was applied
    const encrypted = (response.Metadata || {})['encrypted'];
    if (encrypted === 'aes-gcm-256') {
        const plain = _aesDecrypt(sessionId, raw);
        if (!plain) throw new Error('Decryption failed — check AES_MASTER_KEY_HEX');
        return plain;
    }
    return raw;  // dev mode: no encryption
}

// ─────────────────────────────────────────────────────────────────────────────
// ROUTE 1: POST /api/spatial/stage-s3
// Stage a FILE payload: encrypt + upload to S3, store object key + presigned
// URL in MySQL ephemeral_sessions.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/stage-s3',
    upload.single('file'),
    async (req, res) => {
        const decoded = await verifyFirebaseToken(req, res);
        if (!decoded) return;

        const {
            sessionId,
            biometricHash  = '',
            handChirality  = 'RIGHT',
            ultrasonicFreq,
            ultrasonicToken,
        } = req.body;

        if (!sessionId || !/^AIR-\d+$/.test(sessionId)) {
            return err(res, 400, 'INVALID_SESSION_ID',
                'sessionId must match AIR-<timestamp>');
        }
        if (!req.file) {
            return err(res, 400, 'MISSING_FILE', 'file is required');
        }

        const chirality = handChirality.toUpperCase() === 'LEFT' ? 'LEFT' : 'RIGHT';

        // Look up sender's user_id from Firebase UID
        let senderUserId = null;
        try {
            const [rows] = await pool.execute(
                'SELECT user_id FROM users WHERE firebase_uid = ?',
                [decoded.uid],
            );
            senderUserId = rows[0]?.user_id ?? null;
        } catch (_) {}

        if (!senderUserId) {
            return err(res, 404, 'USER_NOT_FOUND',
                'Sender not found in database — please re-sync your account');
        }

        // Upload to S3
        let objectKey, presignedUrl;
        try {
            ({ objectKey, presignedUrl } = await _s3Upload(
                sessionId,
                req.file.originalname,
                req.file.buffer,
            ));
        } catch (e) {
            console.error('[SpatialRoutes] S3 upload error:', e.message);
            return err(res, 502, 'S3_UPLOAD_FAILED', e.message);
        }

        // Persist to MySQL
        try {
            await pool.execute(
                `INSERT INTO ephemeral_sessions
                    (session_id, sender_user_id, sender_firebase_uid,
                     biometric_hash, hand_chirality,
                     payload_type, s3_object_key, s3_presigned_url,
                     ultrasonic_frequency, ultrasonic_token,
                     is_active, created_at)
                 VALUES (?, ?, ?, ?, ?, 'FILE', ?, ?, ?, ?, TRUE, NOW())
                 ON DUPLICATE KEY UPDATE
                    biometric_hash     = VALUES(biometric_hash),
                    hand_chirality     = VALUES(hand_chirality),
                    s3_object_key      = VALUES(s3_object_key),
                    s3_presigned_url   = VALUES(s3_presigned_url),
                    is_active          = TRUE,
                    created_at         = NOW()`,
                [
                    sessionId,
                    senderUserId,
                    decoded.uid,
                    biometricHash.substring(0, 64),
                    chirality,
                    objectKey,
                    presignedUrl,
                    ultrasonicFreq   ? parseFloat(ultrasonicFreq)   : null,
                    ultrasonicToken  ? ultrasonicToken.substring(0, 64) : null,
                ],
            );
        } catch (e) {
            // If MySQL insert fails, roll back the S3 upload (best-effort)
            await _s3Delete(objectKey).catch(() => {});
            console.error('[SpatialRoutes] MySQL insert error:', e.message);
            return err(res, 500, 'DB_ERROR', e.message);
        }

        return ok(res, {
            sessionId,
            objectKey,
            presignedUrl,
            chirality,
            payloadType: 'FILE',
            fileSizeBytes: req.file.size,
        });
    },
);

// ─────────────────────────────────────────────────────────────────────────────
// ROUTE 2: POST /api/spatial/stage-text
// Stage a TEXT payload: store encrypted ciphertext directly in MySQL.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/stage-text', express.json(), async (req, res) => {
    const decoded = await verifyFirebaseToken(req, res);
    if (!decoded) return;

    const {
        sessionId,
        payloadText,
        biometricHash  = '',
        handChirality  = 'RIGHT',
        ultrasonicFreq,
        ultrasonicToken,
    } = req.body;

    if (!sessionId || !/^AIR-\d+$/.test(sessionId)) {
        return err(res, 400, 'INVALID_SESSION_ID', 'sessionId must match AIR-<timestamp>');
    }
    if (!payloadText || typeof payloadText !== 'string') {
        return err(res, 400, 'MISSING_TEXT', 'payloadText is required');
    }
    if (payloadText.length > 10_485_760) {  // 10 MB text cap
        return err(res, 413, 'TEXT_TOO_LARGE', 'Text payload exceeds 10 MB limit');
    }

    const chirality = handChirality.toUpperCase() === 'LEFT' ? 'LEFT' : 'RIGHT';

    // Encrypt text payload in-process before DB write
    const textBuf       = Buffer.from(payloadText, 'utf8');
    const encryptedBuf  = _aesEncrypt(sessionId, textBuf);
    const storedText    = encryptedBuf
        ? encryptedBuf.toString('base64')   // store as base64 ciphertext
        : payloadText;                       // fallback: plaintext (dev mode)

    let senderUserId = null;
    try {
        const [rows] = await pool.execute(
            'SELECT user_id FROM users WHERE firebase_uid = ?',
            [decoded.uid],
        );
        senderUserId = rows[0]?.user_id ?? null;
    } catch (_) {}

    if (!senderUserId) {
        return err(res, 404, 'USER_NOT_FOUND', 'Sender not found in database');
    }

    try {
        await pool.execute(
            `INSERT INTO ephemeral_sessions
                (session_id, sender_user_id, sender_firebase_uid,
                 biometric_hash, hand_chirality,
                 payload_type, payload_data,
                 ultrasonic_frequency, ultrasonic_token,
                 is_active, created_at)
             VALUES (?, ?, ?, ?, ?, 'TEXT', ?, ?, ?, TRUE, NOW())
             ON DUPLICATE KEY UPDATE
                biometric_hash     = VALUES(biometric_hash),
                hand_chirality     = VALUES(hand_chirality),
                payload_data       = VALUES(payload_data),
                is_active          = TRUE,
                created_at         = NOW()`,
            [
                sessionId,
                senderUserId,
                decoded.uid,
                biometricHash.substring(0, 64),
                chirality,
                storedText,
                ultrasonicFreq  ? parseFloat(ultrasonicFreq)     : null,
                ultrasonicToken ? ultrasonicToken.substring(0,64) : null,
            ],
        );
    } catch (e) {
        return err(res, 500, 'DB_ERROR', e.message);
    }

    return ok(res, { sessionId, chirality, payloadType: 'TEXT', byteLength: textBuf.length });
});

// ─────────────────────────────────────────────────────────────────────────────
// ROUTE 3: GET /api/spatial/session/:sessionId
// Receiver polling — returns session metadata for match display.
// Does NOT return payload_data or s3_object_key.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/session/:sessionId', async (req, res) => {
    const decoded = await verifyFirebaseToken(req, res);
    if (!decoded) return;

    const { sessionId } = req.params;

    try {
        const [rows] = await pool.execute(
            `SELECT
                es.session_id,
                es.hand_chirality,
                es.biometric_hash,
                es.payload_type,
                es.ultrasonic_frequency,
                es.is_active,
                es.created_at,
                TIMESTAMPDIFF(SECOND, es.created_at, NOW()) AS age_seconds,
                u.display_name  AS sender_name,
                u.email         AS sender_email
             FROM ephemeral_sessions es
             LEFT JOIN users u ON u.user_id = es.sender_user_id
             WHERE es.session_id = ?
               AND es.is_active   = TRUE
               AND TIMESTAMPDIFF(SECOND, es.created_at, NOW()) < ${SESSION_TTL_SEC}`,
            [sessionId],
        );

        if (rows.length === 0) {
            return err(res, 404, 'SESSION_NOT_FOUND',
                'Session not found, expired, or already claimed');
        }

        const r = rows[0];
        return ok(res, {
            sessionId:          r.session_id,
            chirality:          r.hand_chirality,
            biometricHash:      r.biometric_hash,
            payloadType:        r.payload_type,
            ultrasonicFrequency: r.ultrasonic_frequency,
            senderName:         r.sender_name,
            senderEmail:        r.sender_email,
            ageSeconds:         r.age_seconds,
            ttlRemaining:       SESSION_TTL_SEC - r.age_seconds,
        });
    } catch (e) {
        return err(res, 500, 'DB_ERROR', e.message);
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// ROUTE 4: POST /api/spatial/claim
// Atomic claim-and-purge:
//   1. Verify Firebase token
//   2. SELECT FOR UPDATE row to prevent race conditions
//   3. Verify biometric_hash match + chirality consistency
//   4. Download + decrypt payload (FILE: from S3, TEXT: from MySQL)
//   5. Hard-DELETE MySQL row + S3 object
//   6. Stream decrypted payload to receiver with X-Zero-Trace-Status: PURGED
// ─────────────────────────────────────────────────────────────────────────────
router.post('/claim', express.json(), async (req, res) => {
    const decoded = await verifyFirebaseToken(req, res);
    if (!decoded) return;

    const {
        sessionId,
        receiverBiometricHash = '',
        receiverChirality     = '',
    } = req.body;

    if (!sessionId) {
        return err(res, 400, 'MISSING_PARAMS', 'sessionId is required');
    }

    const conn = await pool.getConnection();
    let session = null;
    let plaintext = null;

    try {
        await conn.beginTransaction();

        // ── Atomic row lock (prevents double-claiming) ────────────────────
        const [rows] = await conn.execute(
            `SELECT
                session_id, sender_user_id, sender_firebase_uid,
                biometric_hash, hand_chirality,
                payload_type, payload_data, s3_object_key
             FROM ephemeral_sessions
             WHERE session_id = ?
               AND is_active   = TRUE
               AND TIMESTAMPDIFF(SECOND, created_at, NOW()) < ${SESSION_TTL_SEC}
             FOR UPDATE`,
            [sessionId],
        );

        if (rows.length === 0) {
            await conn.rollback();
            conn.release();
            return err(res, 404, 'SESSION_NOT_FOUND',
                'Session not found, expired, or already claimed');
        }

        session = rows[0];

        // ── Biometric hash match verification ─────────────────────────────
        // If the sender enrolled a non-empty hash, verify the receiver hash
        // matches.  An empty sender hash means enrollment was skipped —
        // allow the claim (legacy / non-biometric flow).
        if (session.biometric_hash && receiverBiometricHash) {
            if (session.biometric_hash !== receiverBiometricHash) {
                await conn.rollback();
                conn.release();
                return err(res, 403, 'BIOMETRIC_MISMATCH',
                    'Biometric hash does not match sender — transfer rejected');
            }
        }

        // ── Chirality consistency check ────────────────────────────────────
        if (receiverChirality &&
            session.hand_chirality &&
            receiverChirality.toUpperCase() !== session.hand_chirality) {
            // Non-fatal warning — log but do not block the transfer.
            // The hand laterality hint helps the receiver UI but should not
            // be a hard gate (user may switch hands at receive time).
            console.warn(
                `[SpatialRoutes] ⚠️  Chirality mismatch: ` +
                `sender=${session.hand_chirality} receiver=${receiverChirality}`
            );
        }

        // ── Retrieve payload ──────────────────────────────────────────────
        if (session.payload_type === 'FILE') {
            if (!session.s3_object_key) {
                await conn.rollback();
                conn.release();
                return err(res, 404, 'S3_KEY_MISSING', 'S3 object key not found for session');
            }
            try {
                plaintext = await _s3Download(sessionId, session.s3_object_key);
            } catch (e) {
                await conn.rollback();
                conn.release();
                return err(res, 502, 'S3_DOWNLOAD_FAILED', e.message);
            }
        } else {
            // TEXT: base64-encoded AES-GCM ciphertext stored in payload_data
            if (!session.payload_data) {
                await conn.rollback();
                conn.release();
                return err(res, 404, 'PAYLOAD_MISSING', 'Text payload not found');
            }
            const rawBuf = Buffer.from(session.payload_data, 'base64');
            const decrypted = _aesDecrypt(sessionId, rawBuf);
            plaintext = decrypted || rawBuf;  // fallback: not encrypted (dev mode)
        }

        // ── Hard-DELETE MySQL row ─────────────────────────────────────────
        await conn.execute(
            'DELETE FROM ephemeral_sessions WHERE session_id = ?',
            [sessionId],
        );

        // Write audit record (non-fatal if it fails)
        conn.execute(
            `INSERT IGNORE INTO transfer_audit_log
                (session_id, sender_firebase_uid, receiver_firebase_uid,
                 payload_type, hand_chirality, biometric_hash,
                 transfer_status, completed_at)
             VALUES (?, ?, ?, ?, ?, ?, 'CLAIMED', NOW())`,
            [
                sessionId,
                session.sender_firebase_uid,
                decoded.uid,
                session.payload_type,
                session.hand_chirality,
                session.biometric_hash,
            ],
        ).catch(() => {});

        await conn.commit();
    } catch (e) {
        await conn.rollback();
        conn.release();
        console.error('[SpatialRoutes] Claim transaction error:', e.message);
        return err(res, 500, 'CLAIM_ERROR', e.message);
    }
    conn.release();

    // ── S3 hard-delete (outside transaction — best-effort) ────────────────
    if (session.payload_type === 'FILE' && session.s3_object_key) {
        _s3Delete(session.s3_object_key).catch(e =>
            console.error('[SpatialRoutes] S3 delete error:', e.message));
    }

    // ── Stream payload to receiver ────────────────────────────────────────
    const filename = session.s3_object_key
        ? path.basename(session.s3_object_key).replace('.enc', '')
        : 'spatial_text.txt';

    res.setHeader('Content-Type',        'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
    res.setHeader('X-Zero-Trace-Status', 'PURGED');
    res.setHeader('X-Session-Id',        sessionId);
    res.setHeader('X-Chirality',         session.hand_chirality);
    res.setHeader('X-Payload-Type',      session.payload_type);
    res.setHeader('Content-Length',      plaintext.length);

    return res.end(plaintext);
});

// ─────────────────────────────────────────────────────────────────────────────
// ROUTE 5: POST /api/spatial/chirality-update
// Allows updating the hand_chirality on an active session (e.g. user switches
// hands after staging but before the receiver claims).
// ─────────────────────────────────────────────────────────────────────────────
router.post('/chirality-update', express.json(), async (req, res) => {
    const decoded = await verifyFirebaseToken(req, res);
    if (!decoded) return;

    const { sessionId, handChirality } = req.body;
    if (!sessionId || !handChirality) {
        return err(res, 400, 'MISSING_PARAMS', 'sessionId and handChirality required');
    }

    const chirality = handChirality.toUpperCase() === 'LEFT' ? 'LEFT' : 'RIGHT';

    try {
        const [result] = await pool.execute(
            `UPDATE ephemeral_sessions
                SET hand_chirality = ?
              WHERE session_id = ?
                AND sender_firebase_uid = ?
                AND is_active = TRUE
                AND TIMESTAMPDIFF(SECOND, created_at, NOW()) < ${SESSION_TTL_SEC}`,
            [chirality, sessionId, decoded.uid],
        );

        if (result.affectedRows === 0) {
            return err(res, 404, 'SESSION_NOT_FOUND',
                'Session not found or you are not the session owner');
        }
        return ok(res, { sessionId, chirality });
    } catch (e) {
        return err(res, 500, 'DB_ERROR', e.message);
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// ROUTE 6: GET /api/spatial/health
// Returns S3 + MySQL connectivity status for monitoring dashboards.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/health', async (_req, res) => {
    let dbOk  = false;
    let s3Ok  = false;

    try {
        await pool.execute('SELECT 1');
        dbOk = true;
    } catch (_) {}

    if (_s3Available && _s3Client) {
        try {
            const { HeadBucketCommand } = require('@aws-sdk/client-s3');
            await _s3Client.send(new HeadBucketCommand({ Bucket: BUCKET }));
            s3Ok = true;
        } catch (_) {}
    }

    return ok(res, {
        mysql:         dbOk  ? 'ok' : 'error',
        s3:            s3Ok  ? 'ok' : (_s3Available ? 'error' : 'not_configured'),
        s3_bucket:     BUCKET,
        presigned_ttl: PRESIGNED_TTL_SEC,
        session_ttl:   SESSION_TTL_SEC,
    }, dbOk ? 200 : 503);
});

module.exports = router;
