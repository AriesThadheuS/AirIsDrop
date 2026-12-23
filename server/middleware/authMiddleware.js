const crypto = require('crypto');
const admin = require('../config/firebaseAdmin');

/**
 * Constant-time string/token comparison normalized via SHA-256 digests
 * so differing lengths never throw RangeError or leak length timing.
 */
function timingSafeTokenEqual(candidate, expected) {
    if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
    if (!candidate || !expected) return false;
    const digestA = crypto.createHash('sha256').update(candidate, 'utf8').digest();
    const digestB = crypto.createHash('sha256').update(expected, 'utf8').digest();
    return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * P0-A1: Constant-time admin / super-user token guard.
 * Reads expected token strictly from env (ADMIN_API_TOKEN / SUPER_USER_TOKEN).
 */
function requireAdminToken(req, res, next) {
    const provided = req.headers['x-admin-token'] || req.headers['x-super-token'];
    const expected = process.env.ADMIN_API_TOKEN || process.env.SUPER_USER_TOKEN || '';
    if (!provided || typeof provided !== 'string') {
        return res.status(401).json({ error: 'Unauthorized', detail: 'Missing admin token' });
    }
    if (!expected || !timingSafeTokenEqual(provided, expected)) {
        return res.status(403).json({ error: 'Forbidden', detail: 'Invalid admin token' });
    }
    return next();
}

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
        console.error('[AuthMiddleware] Token verification failed:', err.code, err.message);
        return res.status(401).json({ error: 'Invalid or expired Firebase ID token' });
    }
}

module.exports = { verifyFirebaseToken, timingSafeTokenEqual, requireAdminToken };
