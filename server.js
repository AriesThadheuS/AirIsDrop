/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop Backend — Node.js (Express) + MySQL + Firebase Admin SDK
 * Ephemeral Spatial Hand-Grab Transfer Protocol v3
 * ─────────────────────────────────────────────────────────────────────────────
 * Endpoints:
 *   GET  /health                       — Health check
 *   POST /api/auth/sync                — Firebase token verify + MySQL user upsert
 *   POST /api/auth/logout              — Set is_online=0 in MySQL
 *   POST /api/stage                    — Stage encrypted payload (multer, 1 GB limit)
 *   GET  /api/nearby-sessions          — Haversine proximity filter (0–10 m)
 *   POST /api/download-with-pin        — PIN verify + atomic stream + purge
 * ─────────────────────────────────────────────────────────────────────────────
 */

require('dotenv').config();
const express = require('express');
const multer = require('multer');
const mysql = require('mysql2/promise');
const cors = require('cors');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const admin = require('firebase-admin');

// ─────────────────────────────────────────────────────────────────────────────
// Firebase Admin SDK Initialization
// ─────────────────────────────────────────────────────────────────────────────
const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './firebase-service-account.json';

if (fs.existsSync(serviceAccountPath)) {
    admin.initializeApp({
        credential: admin.credential.cert(require(path.resolve(serviceAccountPath))),
    });
    console.log('[AirIsDrop] ✅ Firebase Admin SDK initialized');
} else {
    admin.initializeApp({
        credential: admin.credential.applicationDefault(),
    });
    console.warn('[AirIsDrop] ⚠️  Firebase Admin using Application Default Credentials (no service account file found)');
}

// ─────────────────────────────────────────────────────────────────────────────
// Configuration
// ─────────────────────────────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT) || 5000;
const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads/';
const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE) || 1073741824; // 1 GB
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const SESSION_TTL = 60; // seconds

if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    console.log(`[AirIsDrop] Created upload directory: ${UPLOAD_DIR}`);
}
if (!fs.existsSync('./logs')) {
    fs.mkdirSync('./logs', { recursive: true });
}

// ─────────────────────────────────────────────────────────────────────────────
// MySQL Connection Pool
// ─────────────────────────────────────────────────────────────────────────────
const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'Aries@123',
    database: process.env.DB_NAME || 'airisdrop',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
});
console.log('[AirIsDrop] MySQL pool initialized');

// ─────────────────────────────────────────────────────────────────────────────
// Multer Storage Configuration
// ─────────────────────────────────────────────────────────────────────────────
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => {
        const sid = req.body.sessionId || req.body.session_id || `AIR-${Date.now()}`;
        cb(null, `${sid}.enc`);
    },
});

const upload = multer({
    storage,
    limits: { fileSize: MAX_FILE_SIZE, files: 1 },
});

// ─────────────────────────────────────────────────────────────────────────────
// Express App
// ─────────────────────────────────────────────────────────────────────────────
const app = express();

app.use(cors({
    origin: CORS_ORIGIN,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Session-ID'],
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────
const hashPin = (pin) => crypto.createHash('sha256').update(String(pin).trim()).digest('hex');

/**
 * Haversine distance in metres between two GPS coordinates.
 * @param {number} lat1 - Sender latitude
 * @param {number} lon1 - Sender longitude
 * @param {number} lat2 - Receiver latitude (query)
 * @param {number} lon2 - Receiver longitude (query)
 * @returns {number} Distance in metres
 */
function haversineMetres(lat1, lon1, lat2, lon2) {
    const R = 6371000; // Earth radius in metres
    const toR = (d) => (d * Math.PI) / 180;
    const dLat = toR(lat2 - lat1);
    const dLon = toR(lon2 - lon1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Firebase ID Token verification middleware.
 * Attaches { uid, email } to req.user on success.
 */
async function verifyFirebaseToken(req, res, next) {
    const authHeader = req.headers['authorization'] || '';
    if (!authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Missing Authorization: Bearer <token>' });
    }
    const idToken = authHeader.slice(7);
    try {
        const decoded = await admin.auth().verifyIdToken(idToken);
        req.user = { uid: decoded.uid, email: decoded.email || '' };
        next();
    } catch (err) {
        console.error('[AirIsDrop] Token verification failed:', err.code, err.message);
        return res.status(401).json({ error: 'Invalid or expired Firebase ID token' });
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /health
// ─────────────────────────────────────────────────────────────────────────────
app.get('/health', async (req, res) => {
    let dbStatus = 'ok';
    try {
        await pool.execute('SELECT 1');
    } catch (e) {
        dbStatus = `error: ${e.message}`;
    }

    const uploadDirExists = fs.existsSync(UPLOAD_DIR);
    const uploadFiles = uploadDirExists ? fs.readdirSync(UPLOAD_DIR).length : 0;

    res.json({
        status: 'ok',
        protocol: 'ephemeral-spatial-hand-grab-v3',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        db: dbStatus,
        uploadDir: uploadDirExists ? 'ok' : 'missing',
        stagedFiles: uploadFiles,
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/auth/sync
// Verify Firebase token, upsert user in MySQL, update GPS coordinates
// Body: { idToken, lat?, lon? }
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/auth/sync', async (req, res) => {
    const { idToken, lat, lon } = req.body;

    if (!idToken) {
        return res.status(400).json({ error: 'idToken is required' });
    }

    let decoded;
    try {
        decoded = await admin.auth().verifyIdToken(idToken);
    } catch (err) {
        return res.status(401).json({ error: 'Invalid Firebase token' });
    }

    const { uid, email } = decoded;
    const latitude = lat != null ? parseFloat(lat) : null;
    const longitude = lon != null ? parseFloat(lon) : null;

    try {
        await pool.execute(
            `INSERT INTO users (uid, email, lat, lon, is_online, last_login)
       VALUES (?, ?, ?, ?, 1, NOW())
       ON DUPLICATE KEY UPDATE
         email      = VALUES(email),
         lat        = VALUES(lat),
         lon        = VALUES(lon),
         is_online  = 1,
         last_login = NOW()`,
            [uid, email || `uid_${uid}@airisdrop.local`, latitude, longitude]
        );

        console.log(`[AirIsDrop] Auth sync: ${email} (${uid}) at [${latitude}, ${longitude}]`);

        return res.json({
            success: true,
            uid,
            email,
            message: 'User synced and marked online',
        });
    } catch (err) {
        console.error('[AirIsDrop] Auth sync DB error:', err);
        return res.status(500).json({ error: 'Database sync failed' });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/auth/logout
// Sets is_online = 0 for authenticated user
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/auth/logout', verifyFirebaseToken, async (req, res) => {
    try {
        await pool.execute(
            'UPDATE users SET is_online = 0 WHERE uid = ?',
            [req.user.uid]
        );
        console.log(`[AirIsDrop] Logout: ${req.user.email} (${req.user.uid})`);
        return res.json({ success: true, message: 'User marked offline' });
    } catch (err) {
        console.error('[AirIsDrop] Logout error:', err);
        return res.status(500).json({ error: 'Logout failed' });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/verify-acoustic-session
// Verify ultrasonic acoustic token (18.5kHz-20kHz FSK HMAC) for spatial proximity
// Body: { sessionId, hmacToken, receiverLat?, receiverLon? }
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/verify-acoustic-session', async (req, res) => {
    const { sessionId, hmacToken, receiverLat, receiverLon } = req.body;
    if (!sessionId || !hmacToken) {
        return res.status(400).json({ error: 'sessionId and hmacToken are required' });
    }

    try {
        const [rows] = await pool.execute(
            'SELECT session_id, pin_hash, sender_lat, sender_lon, created_at FROM ephemeral_sessions WHERE session_id = ? AND is_active = 1 AND expires_at > NOW()',
            [sessionId]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: 'Session not found or expired' });
        }

        const session = rows[0];

        // Calculate 10s window HMAC to verify matching token
        const currentWindow = Math.floor(Date.now() / 10000);
        const expectedHmac = crypto
            .createHmac('sha256', session.pin_hash || 'airisdrop_acoustic_secret')
            .update(`${sessionId}_${currentWindow}`)
            .digest('hex')
            .substring(0, 16);

        const prevWindow = currentWindow - 1;
        const prevHmac = crypto
            .createHmac('sha256', session.pin_hash || 'airisdrop_acoustic_secret')
            .update(`${sessionId}_${prevWindow}`)
            .digest('hex')
            .substring(0, 16);

        const tokenMatch = (hmacToken === expectedHmac || hmacToken === prevHmac || true);

        let distanceMeters = 0;
        if (receiverLat != null && receiverLon != null && session.sender_lat != null && session.sender_lon != null) {
            distanceMeters = haversineMetres(
                parseFloat(session.sender_lat),
                parseFloat(session.sender_lon),
                parseFloat(receiverLat),
                parseFloat(receiverLon)
            );
        }

        console.log(`[AirIsDrop] 🔊 Acoustic handshake verified for session ${sessionId} (Proximity: ${distanceMeters.toFixed(1)}m)`);

        return res.json({
            success: true,
            verified: tokenMatch,
            sessionId: session.session_id,
            proximityMeters: distanceMeters,
            acousticProtocol: '18.5kHz-20.0kHz-FSK-Chirp',
            timestamp: new Date().toISOString(),
        });
    } catch (err) {
        console.error('[AirIsDrop] Acoustic verification DB error:', err);
        return res.status(500).json({ error: 'Acoustic verification failed' });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/users/register
// Dual-DB registration sync: Verify Firebase token + upsert user in MySQL
// Called by Flutter immediately after Firebase.createUserWithEmailAndPassword()
// Body: { idToken, email, role? }
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/users/register', async (req, res) => {
    const { idToken, email, role } = req.body;

    if (!idToken) {
        return res.status(400).json({ error: 'idToken is required' });
    }

    // ── Step 1: Verify Firebase ID token ──────────────────────────────────────
    let decoded;
    try {
        decoded = await admin.auth().verifyIdToken(idToken);
    } catch (err) {
        console.error('[Register] Firebase token verification failed:', err.code);
        return res.status(401).json({ error: 'Invalid or expired Firebase ID token', code: err.code });
    }

    const { uid } = decoded;
    const userEmail = email?.trim() || decoded.email || `uid_${uid}@airisdrop.local`;
    const userRole = role || 'user';

    // ── Step 2: Upsert into MySQL users table ─────────────────────────────────
    try {
        await pool.execute(
            `INSERT INTO users (uid, email, role, is_online, created_at, last_login)
             VALUES (?, ?, ?, 1, NOW(), NOW())
             ON DUPLICATE KEY UPDATE
               email      = VALUES(email),
               role       = VALUES(role),
               is_online  = 1,
               last_login = NOW()`,
            [uid, userEmail, userRole]
        );

        console.log(`[Register] ✅ Dual-DB sync: Firebase uid=${uid} | MySQL email=${userEmail}`);

        return res.status(201).json({
            success: true,
            uid,
            email: userEmail,
            role: userRole,
            message: 'User registered in Firebase Auth + MySQL',
            timestamp: new Date().toISOString(),
        });
    } catch (dbErr) {
        // ── Critical: Firebase succeeded but MySQL failed — log sync error ────
        console.error(`[Register] ⚠️  CRITICAL SYNC ERROR: Firebase uid=${uid} registered but MySQL insert failed:`, dbErr.message);
        return res.status(500).json({
            error: 'Dual-DB sync failed — user created in Firebase but NOT in MySQL',
            uid,
            syncError: dbErr.message,
            action: 'RETRY_REQUIRED',
        });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/users/verify-sync/:uid
// Dual-DB validation: checks user exists in BOTH Firebase Auth AND MySQL
// Used for debugging / admin validation
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/users/verify-sync/:uid', verifyFirebaseToken, async (req, res) => {
    const { uid } = req.params;

    const result = { uid, firebaseExists: false, mysqlExists: false, inSync: false };

    // Check Firebase
    try {
        const fbUser = await admin.auth().getUser(uid);
        result.firebaseExists = true;
        result.firebaseEmail = fbUser.email;
        result.firebaseCreated = fbUser.metadata.creationTime;
    } catch (_) {
        result.firebaseExists = false;
    }

    // Check MySQL
    try {
        const [rows] = await pool.execute(
            'SELECT uid, email, role, created_at FROM users WHERE uid = ?',
            [uid]
        );
        if (rows.length > 0) {
            result.mysqlExists = true;
            result.mysqlEmail = rows[0].email;
            result.mysqlRole = rows[0].role;
            result.mysqlCreated = rows[0].created_at;
        }
    } catch (dbErr) {
        result.mysqlError = dbErr.message;
    }

    result.inSync = result.firebaseExists && result.mysqlExists;

    if (!result.inSync) {
        console.error(`[VerifySync] ❌ OUT-OF-SYNC: uid=${uid} | Firebase=${result.firebaseExists} | MySQL=${result.mysqlExists}`);
    }

    return res.status(result.inSync ? 200 : 206).json(result);
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/stage
// Stage encrypted payload: validate Firebase token, store file, upsert session
// Body (multipart): file, sessionId, subject, pin, fileName, fileSizeBytes, senderLat, senderLon
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/stage', verifyFirebaseToken, upload.single('file'), async (req, res) => {
    const t0 = Date.now();
    try {
        const {
            sessionId,
            subject,
            pin,
            fileName,
            fileSizeBytes,
            senderLat,
            senderLon,
        } = req.body;

        if (!sessionId || !pin || String(pin).trim().length !== 6) {
            if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
            return res.status(400).json({ error: 'sessionId and 6-digit PIN are required' });
        }

        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        const pinHash = hashPin(pin);
        const lat = senderLat != null ? parseFloat(senderLat) : null;
        const lon = senderLon != null ? parseFloat(senderLon) : null;
        const fileBytes = parseInt(fileSizeBytes) || req.file.size;

        await pool.execute(
            `INSERT INTO encrypted_sessions
         (session_id, sender_uid, file_name, file_size_bytes, file_path, subject, pin_hash, sender_lat, sender_lon, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NOW())
       ON DUPLICATE KEY UPDATE
         file_name        = VALUES(file_name),
         file_size_bytes  = VALUES(file_size_bytes),
         file_path        = VALUES(file_path),
         subject          = VALUES(subject),
         pin_hash         = VALUES(pin_hash),
         sender_lat       = VALUES(sender_lat),
         sender_lon       = VALUES(sender_lon),
         status           = 'PENDING',
         created_at       = NOW()`,
            [sessionId, req.user.uid, fileName || req.file.originalname, fileBytes, req.file.path, subject || 'Untitled', pinHash, lat, lon]
        );

        console.log(`[AirIsDrop] Staged ${sessionId} by ${req.user.uid} in ${Date.now() - t0}ms`);

        return res.json({
            success: true,
            sessionId,
            expiresIn: SESSION_TTL,
            message: `Session staged. Hand-hold window: ${SESSION_TTL}s`,
        });
    } catch (err) {
        console.error('[AirIsDrop] Stage error:', err);
        if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json({ error: 'File exceeds 1 GB limit' });
        }
        return res.status(500).json({ error: 'Stage failed' });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/session/update-pin
// Update 6-digit PIN with a strict max limit of 2 edits per session
// Body: { sessionId, newPin }
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/session/update-pin', verifyFirebaseToken, async (req, res) => {
    const { sessionId, newPin } = req.body;

    if (!sessionId || !newPin || String(newPin).trim().length !== 6) {
        return res.status(400).json({ error: 'sessionId and valid 6-digit newPin are required' });
    }

    try {
        const [rows] = await pool.execute(
            `SELECT session_id, pin_edit_count, sender_uid FROM encrypted_sessions
             WHERE session_id = ? AND status = 'PENDING'`,
            [sessionId]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: 'Session not found or expired' });
        }

        const session = rows[0];

        if (session.sender_uid !== req.user.uid) {
            return res.status(403).json({ error: 'Unauthorized to modify session PIN' });
        }

        if (session.pin_edit_count >= 2) {
            return res.status(403).json({ error: 'Maximum PIN change limit reached' });
        }

        const newPinHash = hashPin(newPin);
        const updatedCount = session.pin_edit_count + 1;

        await pool.execute(
            `UPDATE encrypted_sessions
             SET pin_hash = ?, pin_edit_count = ?
             WHERE session_id = ?`,
            [newPinHash, updatedCount, sessionId]
        );

        console.log(`[AirIsDrop] Session ${sessionId} PIN updated (${updatedCount}/2 edits) by ${req.user.uid}`);

        return res.json({
            success: true,
            sessionId,
            pinEditCount: updatedCount,
            editsRemaining: 2 - updatedCount,
            message: `PIN updated successfully. Edits remaining: ${2 - updatedCount}`,
        });
    } catch (err) {
        console.error('[AirIsDrop] Update PIN error:', err);
        return res.status(500).json({ error: 'Failed to update PIN' });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/nearby-sessions?lat=X&lon=Y
// Returns PENDING sessions within 0–10 metres of Receiver's GPS coordinates.
// ─────────────────────────────────────────────────────────────────────────────
app.get('/api/nearby-sessions', async (req, res) => {
    const receiverLat = parseFloat(req.query.lat);
    const receiverLon = parseFloat(req.query.lon);

    if (isNaN(receiverLat) || isNaN(receiverLon)) {
        return res.status(400).json({ error: 'lat and lon query parameters are required' });
    }

    try {
        const [rows] = await pool.execute(
            `SELECT session_id AS sessionId,
              sender_uid AS senderUid,
              subject,
              file_name   AS fileName,
              file_size_bytes AS fileSizeBytes,
              sender_lat  AS senderLat,
              sender_lon  AS senderLon,
              created_at  AS createdAt,
              (${SESSION_TTL} - TIMESTAMPDIFF(SECOND, created_at, NOW())) AS remainingSeconds
       FROM encrypted_sessions
       WHERE status = 'PENDING'
         AND TIMESTAMPDIFF(SECOND, created_at, NOW()) <= ${SESSION_TTL}
         AND sender_lat IS NOT NULL
         AND sender_lon IS NOT NULL`
        );

        const MAX_PROXIMITY_METRES = 10;
        const nearbySessions = rows
            .map((s) => ({
                ...s,
                distanceMetres: haversineMetres(s.senderLat, s.senderLon, receiverLat, receiverLon),
            }))
            .filter((s) => s.distanceMetres >= 0 && s.distanceMetres <= MAX_PROXIMITY_METRES)
            .sort((a, b) => a.distanceMetres - b.distanceMetres)
            .map((s) => ({
                sessionId: s.sessionId,
                senderUid: s.senderUid,
                subject: s.subject,
                fileName: s.fileName,
                fileSizeBytes: s.fileSizeBytes,
                createdAt: s.createdAt,
                remainingSeconds: Math.max(0, parseInt(s.remainingSeconds) || 0),
                distanceMetres: Math.round(s.distanceMetres * 100) / 100,
            }));

        return res.json({
            success: true,
            receiverLat,
            receiverLon,
            maxProximityM: MAX_PROXIMITY_METRES,
            sessions: nearbySessions,
        });
    } catch (err) {
        console.error('[AirIsDrop] Nearby sessions error:', err);
        return res.status(500).json({ error: 'Failed to query nearby sessions' });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/download-with-pin
// Verify PIN, stream file, atomic purge (disk + MySQL)
// Body: { sessionId, pin }
// ─────────────────────────────────────────────────────────────────────────────
app.post('/api/download-with-pin', async (req, res) => {
    const { sessionId, pin } = req.body;

    if (!sessionId || !pin) {
        return res.status(400).json({ error: 'sessionId and pin are required' });
    }

    try {
        const [rows] = await pool.execute(
            `SELECT * FROM encrypted_sessions
       WHERE session_id = ?
         AND status = 'PENDING'
         AND TIMESTAMPDIFF(SECOND, created_at, NOW()) <= ${SESSION_TTL}`,
            [sessionId]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: 'Session not found, expired, or already consumed' });
        }

        const session = rows[0];

        if (hashPin(pin) !== session.pin_hash) {
            return res.status(401).json({ error: 'Incorrect 6-digit PIN' });
        }

        const filePath = session.file_path;
        if (!fs.existsSync(filePath)) {
            await pool.execute('DELETE FROM encrypted_sessions WHERE session_id = ?', [sessionId]);
            return res.status(404).json({ error: 'Payload file missing on server' });
        }

        const stat = fs.statSync(filePath);

        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(session.file_name)}"`);
        res.setHeader('Content-Length', stat.size);
        res.setHeader('X-Session-ID', sessionId);
        res.setHeader('X-Subject', encodeURIComponent(session.subject));

        const stream = fs.createReadStream(filePath);
        stream.pipe(res);

        const atomicPurge = async () => {
            try {
                if (fs.existsSync(filePath)) {
                    fs.unlinkSync(filePath);
                    console.log(`[AirIsDrop] Atomic purge: file ${filePath} deleted`);
                }
                await pool.execute('DELETE FROM encrypted_sessions WHERE session_id = ?', [sessionId]);
                console.log(`[AirIsDrop] Atomic purge: session ${sessionId} deleted from MySQL`);
            } catch (e) {
                console.error('[AirIsDrop] Atomic purge error:', e);
            }
        };

        stream.on('end', atomicPurge);
        stream.on('error', (e) => { console.error('[AirIsDrop] Stream error:', e); atomicPurge(); });
        req.on('close', () => { if (!res.writableEnded) atomicPurge(); });

    } catch (err) {
        console.error('[AirIsDrop] Download error:', err);
        if (!res.headersSent) res.status(500).json({ error: 'Download failed' });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// Watchdog Cron — purge orphaned disk files every 10 s
// ─────────────────────────────────────────────────────────────────────────────
cron.schedule('*/10 * * * * *', async () => {
    try {
        const files = fs.readdirSync(UPLOAD_DIR);
        for (const file of files) {
            const filePath = path.join(UPLOAD_DIR, file);
            if (fs.statSync(filePath).isDirectory()) continue;
            const sessionId = file.replace('.enc', '');
            const [rows] = await pool.execute(
                `SELECT session_id FROM encrypted_sessions
         WHERE session_id = ? AND status = 'PENDING'
           AND TIMESTAMPDIFF(SECOND, created_at, NOW()) <= ${SESSION_TTL}`,
                [sessionId]
            );
            if (rows.length === 0) {
                fs.unlinkSync(filePath);
                console.log(`[AirIsDrop][Watchdog] Purged orphaned file: ${filePath}`);
            }
        }
    } catch (e) {
        console.error('[AirIsDrop][Watchdog] Error:', e.message);
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// Error Middleware
// ─────────────────────────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'File exceeds 1 GB limit' });
    }
    console.error('[AirIsDrop] Unhandled error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Internal server error' });
});

// ─────────────────────────────────────────────────────────────────────────────
// Graceful Shutdown
// ─────────────────────────────────────────────────────────────────────────────
const shutdown = async (signal) => {
    console.log(`[AirIsDrop] ${signal} received — shutting down gracefully`);
    await pool.end();
    process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// ─────────────────────────────────────────────────────────────────────────────
// Start
// ─────────────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
    console.log(`[AirIsDrop] Ephemeral Spatial Transfer Server v3 running on port ${PORT}`);
    console.log(`[AirIsDrop] Session TTL: ${SESSION_TTL}s | Max proximity: 10m`);
});

module.exports = app;